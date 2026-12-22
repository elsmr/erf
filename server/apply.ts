// Applies queued app changes: patch state.json, commit, build, switch, check health, revert what fails.
//
// INFLIGHT is on disk before anything changes and goes away last, and every step can be repeated. A crash or reboot at
// any point therefore ends with the same requests being processed again (erf-apply.path starts this while it exists).

import { execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import { basename, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { type AppPatch, type ApplyStatus, parseRequest, REQUEST_ID } from "./request.ts";

type Conf = {
  dashboardPort: number;
  /** Unit that must be active -> what to tell the user when it is not. */
  platformUnits: Record<string, string>;
  apps: Record<string, { target: string; slice: string; images: string[]; port: number; path: string }>;
};
type Entry = AppPatch | undefined;
type State = { version: number; apps: Record<string, AppPatch> };
type Claimed = { id: string; app: string; patch: AppPatch; by: string };
type Job = { attempt: number; started: number; commit: string; system: string; requests: Claimed[] };

const readJson = <T>(path: string): T => JSON.parse(fs.readFileSync(path, "utf8"));

const CONF = readJson<Conf>(process.argv[2]!);
const REPO = "/etc/nixos";
const REQUESTS = "/run/erf/requests";
const STATUS = "/var/lib/erf/apply";
const INFLIGHT = "/var/lib/erf/inflight.json";
const NEXT = "/var/lib/erf/next";
const CURRENT = "/run/current-system";

const PLATFORM_TIMEOUT = 90;
const APP_TIMEOUT = 180;
const ATTEMPTS = 2;
const KEEP_STATUS = 100;

class Failed extends Error {
  readonly log: string;
  constructor(reason: string, log = "") {
    super(reason);
    this.log = log;
  }
}

const now = () => Math.floor(Date.now() / 1000);
const unique = <T>(values: T[]) => [...new Set(values)];
const specOf = (app: string) => CONF.apps[app]!;

/** Echoes output to the journal; resolves to success and the last lines. */
function run(command: string, ...args: string[]): Promise<{ ok: boolean; log: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    const chunks: string[] = [];
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding("utf8").on("data", (chunk: string) => {
        process.stdout.write(chunk);
        chunks.push(chunk);
      });
    }
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({ ok: code === 0, log: chunks.join("").trimEnd().split("\n").slice(-40).join("\n") });
    });
  });
}

const output = (command: string, ...args: string[]) =>
  execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();

const git = (...args: string[]) =>
  // Git does not fsync loose objects by default; a power cut could leave HEAD pointing at an empty file.
  output("git", "-C", REPO, "-c", "core.fsync=all", "-c", "user.name=erf", "-c", "user.email=erf@localhost", ...args);

function write(path: string, value: unknown) {
  const tmp = join(dirname(path), `.${basename(path)}.tmp`);
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { flush: true });
  fs.renameSync(tmp, path);
  const dir = fs.openSync(dirname(path), "r");
  fs.fsyncSync(dir);
  fs.closeSync(dir);
}

/** Polls until `problem` finds nothing; resolves to the last problem otherwise. */
async function wait(problem: () => Promise<string | null>, seconds: number): Promise<string | null> {
  const deadline = performance.now() + seconds * 1000;
  for (;;) {
    const found = await problem();
    if (!found || performance.now() >= deadline) return found;
    await sleep(1000);
  }
}

const unitProperty = (unit: string, name: string) => output("systemctl", "show", "-p", name, "--value", unit);
const unitState = (unit: string) => unitProperty(unit, "ActiveState");

async function answers(port: number, path: string) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
    });
    await response.body?.cancel();
    return response.status < 500;
  } catch {
    return false;
  }
}

// --- requests ---

const jsonFiles = (dir: string) =>
  fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => join(dir, name))
    .map((path) => ({ path, mtime: fs.lstatSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0 }))
    .sort((a, b) => a.mtime - b.mtime)
    .map(({ path }) => path);

function userName(uid: number) {
  try {
    return output("id", "-nu", String(uid));
  } catch {
    return String(uid);
  }
}

/** The spool is writable by the unprivileged dashboard, so nothing about the file can be assumed. */
function readRequest(path: string): Omit<Claimed, "id"> {
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  const fd = fs.openSync(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  try {
    const info = fs.fstatSync(fd);
    if (!info.isFile()) throw new Error("not a regular file");
    const buffer = Buffer.alloc(4097);
    const size = fs.readSync(fd, buffer);
    if (size === buffer.length) throw new Error("request too large");
    const { app, ...patch } = parseRequest(buffer.toString("utf8", 0, size), (id) => Object.hasOwn(CONF.apps, id));
    return { app, patch, by: userName(info.uid) };
  } finally {
    fs.closeSync(fd);
  }
}

const setStatus = (status: Omit<ApplyStatus, "time">) =>
  write(join(STATUS, `${status.id}.json`), { ...status, time: now() } satisfies ApplyStatus);

/** Moves everything queued into INFLIGHT; null if there is nothing valid to do. */
function claim(): Job | null {
  const files = jsonFiles(REQUESTS);
  const requests = files.flatMap((path): Claimed[] => {
    const id = basename(path, ".json");
    if (!REQUEST_ID.test(id)) {
      console.log(`ignoring request with invalid id ${JSON.stringify(id)}`);
      return [];
    }
    try {
      return [{ id, ...readRequest(path) }];
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.log(`rejecting request ${id}: ${reason}`);
      setStatus({ id, state: "rejected", reason });
      return [];
    }
  });
  const job: Job = {
    attempt: 0,
    started: now(),
    commit: git("rev-parse", "HEAD"),
    system: fs.realpathSync(CURRENT),
    requests,
  };
  if (requests.length > 0) {
    write(INFLIGHT, job);
    for (const request of requests) setStatus({ ...request, state: "applying" });
  }
  // Anything left behind would make erf-apply.path start this unit forever.
  for (const path of files) fs.rmSync(path, { recursive: true, force: true });
  return requests.length > 0 ? job : null;
}

// --- desired state ---

const stateAt = (commit: string): State => JSON.parse(git("show", `${commit}:state.json`));

/** HEAD is the truth, not the working tree: a crash may have left state.json written but not committed. */
function commit(app: string, entry: Entry, message: string) {
  const state = stateAt("HEAD");
  const { [app]: current, ...others } = state.apps;
  if (isDeepStrictEqual(current, entry)) {
    git("checkout", "-q", "HEAD", "--", "state.json");
    return;
  }
  write(join(REPO, "state.json"), { ...state, apps: entry ? { ...others, [app]: entry } : others });
  git("commit", "-q", "-m", message, "--", "state.json");
}

// Same defaults as erf.apps.<id>.enable and .running.
const shouldRun = (entry: Entry) => (entry?.enabled ?? false) && (entry?.running ?? true);

/** Makes start and stop take effect now instead of after the build; units of a new app don't exist yet. */
const setRuntime = (app: string, entry: Entry) =>
  shouldRun(entry)
    ? run("systemctl", "start", "--no-block", specOf(app).target)
    : run("systemctl", "stop", specOf(app).target);

// --- system ---

async function build() {
  // By commit, so what runs is always something git has; a dirty tree never leaks in.
  const source = `git+file://${REPO}?rev=${git("rev-parse", "HEAD")}`;
  const attribute = "nixosConfigurations.box.config.system.build.toplevel";
  const { ok, log } = await run("nix", "build", "--out-link", NEXT, `${source}#${attribute}`);
  if (!ok) throw new Failed("the new configuration does not build", log);
  return fs.realpathSync(NEXT);
}

async function platformProblem() {
  const down = Object.entries(CONF.platformUnits).find(([unit]) => unitState(unit) !== "active");
  if (down) return down[1];
  return (await answers(CONF.dashboardPort, "/apps.json")) ? null : "the dashboard stopped answering";
}

async function switchTo(system: string) {
  await run("nix-env", "-p", "/nix/var/nix/profiles/system", "--set", system);
  // Its own unit, logging to the journal instead of a pipe to us: it must finish even if this process dies.
  const options = "--unit=erf-switch --collect --quiet --service-type=exec --wait --verbose --output=cat";
  const { log } = await run(
    "systemd-run",
    ...options.split(" "),
    "--property=RuntimeMaxSec=45min",
    `${system}/bin/switch-to-configuration`,
    "switch",
  );
  // Not the exit code: it is non-zero when any app fails and zero when a failed app is being restarted.
  if (fs.realpathSync(CURRENT) !== system) throw new Failed("the new configuration did not activate", log);
  const problem = await wait(platformProblem, PLATFORM_TIMEOUT);
  if (problem) throw new Failed(problem, log);
}

/** What to tell the user about an app that should run but does not answer. */
async function diagnose(app: string) {
  const { target, images, port } = specOf(app);
  for (const image of images) {
    if (!(await run("podman", "image", "exists", image)).ok) return "couldn't download the app";
  }
  const services = unitProperty(target, "Wants").split(" ").filter((unit) => unit.endsWith(".service"));
  // A crash-looping service is active for a moment on every try.
  const crashing = services.some((unit) => unitState(unit) !== "active" || Number(unitProperty(unit, "NRestarts")) > 1);
  return crashing ? "the app keeps crashing" : `the app runs but doesn't answer on port ${port}`;
}

async function appFailure(app: string, entry: Entry, since: number): Promise<Failed | null> {
  const { target, port, path, slice } = specOf(app);
  // Blocks while images are pulled, bounded by the units' TimeoutStartSec.
  if (shouldRun(entry)) await run("systemctl", "start", target);
  const healthy = async () => {
    const active = unitState(target) === "active";
    return shouldRun(entry) ? active && (await answers(port, path)) : !active;
  };
  if (!(await wait(async () => ((await healthy()) ? null : "unhealthy"), APP_TIMEOUT))) return null;
  const reason = shouldRun(entry) ? await diagnose(app) : "the app didn't stop";
  const log = output("journalctl", "-q", "-n", "40", "-o", "cat", `--since=@${since}`, `_SYSTEMD_SLICE=${slice}`);
  return new Failed(reason, log);
}

type Change = { app: string; before: Entry; wanted: AppPatch; message: string };

async function undo(changes: Change[], failures: Map<string, Failed>) {
  for (const { app, before, message } of changes) {
    const failure = failures.get(app);
    if (!failure) continue;
    commit(app, before, `Revert "${message}"\n\n${failure.message}`);
    await setRuntime(app, before);
  }
}

/** Resolves to the apps whose change did not survive. */
async function apply(changes: Change[], job: Job): Promise<Map<string, Failed>> {
  if (job.attempt > ATTEMPTS) throw new Failed(`interrupted ${ATTEMPTS} times while applying`);
  for (const { app, wanted, message } of changes) {
    commit(app, wanted, message);
    await setRuntime(app, wanted);
  }
  await switchTo(await build());
  const checked = await Promise.all(
    changes.map(async ({ app, wanted }) => [app, await appFailure(app, wanted, job.started)] as const),
  );
  const failures = new Map(checked.flatMap(([app, failure]) => (failure ? [[app, failure] as const] : [])));
  if (failures.size > 0) {
    await undo(changes, failures);
    await switchTo(await build());
  }
  return failures;
}

async function rollBack(changes: Change[], job: Job, cause: Failed): Promise<Map<string, Failed>> {
  const all = (failure: Failed) => new Map(changes.map(({ app }) => [app, failure]));
  await undo(changes, all(cause));
  try {
    await switchTo(job.system);
    return all(cause);
  } catch (error) {
    if (!(error instanceof Failed)) throw error;
    return all(new Failed(`${cause.message}; rolling back: ${error.message}`, cause.log || error.log));
  }
}

async function recover() {
  console.log("resuming an interrupted apply");
  const running = ["active", "activating", "deactivating"];
  await wait(async () => (running.includes(unitState("erf-switch.service")) ? "still switching" : null), Infinity);
  for (const name of fs.readdirSync(join(REPO, ".git"), { recursive: true, encoding: "utf8" })) {
    if (name.endsWith(".lock")) fs.rmSync(join(REPO, ".git", name));
  }
}

async function processJob(claimed: Job) {
  const job = { ...claimed, attempt: claimed.attempt + 1 };
  write(INFLIGHT, job);
  if (job.attempt > 1) await recover();

  const before = stateAt(job.commit).apps;
  const changes = unique(job.requests.map(({ app }) => app)).map((app): Change => {
    const requests = job.requests.filter((request) => request.app === app);
    const patch: AppPatch = Object.assign({}, ...requests.map((request) => request.patch));
    const what = Object.entries(patch).map(([key, value]) => `${key}=${value}`);
    const by = unique(requests.map((request) => request.by));
    return {
      app,
      before: before[app],
      wanted: { ...before[app], ...patch },
      message: `${app}: ${what.join(", ")} (by ${by.join(", ")})`,
    };
  });

  const failures = await apply(changes, job).catch((error: unknown) => {
    if (error instanceof Failed) return rollBack(changes, job, error);
    throw error;
  });

  for (const request of job.requests) {
    const failure = failures.get(request.app);
    const change = changes.find(({ app }) => app === request.app)!;
    if (failure) {
      const state = isDeepStrictEqual(change.wanted, change.before) ? "failed" : "reverted";
      setStatus({ ...request, state, reason: failure.message, log: failure.log });
    } else {
      setStatus({ ...request, state: "applied" });
    }
  }
  fs.rmSync(INFLIGHT);
  for (const path of jsonFiles(STATUS).slice(0, -KEEP_STATUS)) fs.rmSync(path);
}

for (;;) {
  const job = fs.existsSync(INFLIGHT) ? readJson<Job>(INFLIGHT) : claim();
  if (!job) break;
  await processJob(job);
}
