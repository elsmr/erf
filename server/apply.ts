// Applies queued app changes: patch state.json, commit, build, switch, check health, revert what fails.
//
// INFLIGHT is on disk before anything changes and goes away last, and every step can be repeated. A crash or reboot at
// any point therefore ends with the same requests being processed again (erf-apply.path starts this while it exists).
//
// Apart from requests, it downloads what the running apps are missing: at boot and every 10 minutes (erf-apply.timer).

import { execFileSync, spawn } from "node:child_process";
import * as fs from "node:fs";
import { basename, dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { ADMIN_SOCKET, answers, INFLIGHT, jsonFiles, readJson, readSpooled, REQUESTS, STATUS, syncDir, wait, write } from "./lib.ts";
import {
  ACTIONS,
  type AppPatch,
  type ApplyStatus,
  PLACE,
  type PlaceSetting,
  isSetting,
  mergePatch,
  parseRequest,
  REQUEST_ID,
} from "./request.ts";

type Conf = {
  dashboardPort: number;
  /** Unit that must be active -> what to tell the user when it is not. */
  platformUnits: Record<string, string>;
  apps: Record<string, App>;
};
type App = {
  target: string;
  slice: string;
  images: string[];
  login: { registry: string; username: string; passwordFile: string } | null;
  port: number;
  path: string;
};
type Entry = AppPatch | undefined;
type State = { version: number; apps: Record<string, AppPatch>; backup?: { places?: Record<string, PlaceSetting> } };
type Claimed = { id: string; app: string; patch: AppPatch; by: string };
type Job = {
  attempt: number;
  started: number;
  commit: string;
  system: string;
  requests: Claimed[];
  /** Why the change is being undone, when undoing it failed too: from then on only that is retried. */
  undoing?: { reason: string; log: string };
};

const CONF = readJson<Conf>(process.argv[2]!);
const REPO = "/etc/nixos";
const NEXT = "/var/lib/erf/next";
const CURRENT = "/run/current-system";
const PROFILES = "/nix/var/nix/profiles";

const PLATFORM_TIMEOUT = 90;
const APP_TIMEOUT = 180;
// Apart from the start of an app, which has 10 minutes: a slow connection must not make an app impossible to install.
const DOWNLOAD_TIMEOUT = 3600;
const ATTEMPTS = 2;
const KEEP_STATUS = 100;
const LOG_LIMIT = 16_384;

const NO_DOWNLOAD = "couldn't download the app";
const TROUBLE = "something went wrong on the box; try again, or ask whoever set it up";

class Failed extends Error {
  readonly log: string;
  constructor(reason: string, log = "") {
    super(reason);
    this.log = log.slice(-LOG_LIMIT);
  }
}

/** For logs of the box's own steps. An app that reports a full disk means its data, which removing apps doesn't free. */
const stepFailed = (reason: string, log: string) =>
  new Failed(/no space left on device/i.test(log) ? "the box is full; remove an app you don't use" : reason, log);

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
  execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 2 ** 28 }).trim();

const git = (...args: string[]) =>
  // Git does not fsync loose objects by default; a power cut could leave HEAD pointing at an empty file.
  output("git", "-C", REPO, "-c", "core.fsync=all", "-c", "user.name=erf", "-c", "user.email=erf@localhost", ...args);

const unitProperty = (unit: string, name: string) => output("systemctl", "show", "-p", name, "--value", unit);
const unitState = (unit: string) => unitProperty(unit, "ActiveState");

// --- requests ---

function userName(uid: number) {
  try {
    return output("id", "-nu", String(uid));
  } catch {
    return String(uid);
  }
}

function readRequest(path: string): Omit<Claimed, "id"> {
  const { text, uid } = readSpooled(path);
  const { app, ...patch } = parseRequest(text, (id) => Object.hasOwn(CONF.apps, id));
  return { app, patch, by: userName(uid) };
}

const setStatus = (status: Omit<ApplyStatus, "time">) =>
  write(join(STATUS, `${status.id}.json`), { ...status, time: now() } satisfies ApplyStatus);

/** What runs now, unless that is a deploy still being tried out: going back to it would make it permanent. */
function keptSystem() {
  const links = fs.readdirSync(PROFILES).filter((name) => /^system-\d+-link$/.test(name));
  const generations = links.map((name) => fs.readlinkSync(join(PROFILES, name)));
  const current = fs.realpathSync(CURRENT);
  return generations.includes(current)
    ? current
    : fs.realpathSync(join(PROFILES, "system"));
}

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
    system: keptSystem(),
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

/** `app` can also be PLACE and a name: a backup place, which has its own part of the state. */
function entryOf(state: State, app: string): Entry {
  if (!app.startsWith(PLACE)) return state.apps[app];
  const place = state.backup?.places?.[app.slice(PLACE.length)];
  return place && { place };
}
function withEntry(state: State, app: string, entry: Entry): State {
  if (!app.startsWith(PLACE)) {
    const { [app]: _, ...others } = state.apps;
    return { ...state, apps: entry ? { ...others, [app]: entry } : others };
  }
  const name = app.slice(PLACE.length);
  const { [name]: _, ...others } = state.backup?.places ?? {};
  const { place } = entry ?? {};
  return { ...state, backup: { ...state.backup, places: place ? { ...others, [name]: place } : others } };
}

/** HEAD is the truth, not the working tree: a crash may have left state.json written but not committed. */
function commit(app: string, entry: Entry, message: string) {
  const state = stateAt("HEAD");
  const next = withEntry(state, app, entry);
  if (isDeepStrictEqual(next, state)) {
    git("checkout", "-q", "HEAD", "--", "state.json");
    return;
  }
  write(join(REPO, "state.json"), next);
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
  if (!ok) throw stepFailed(TROUBLE, log);
  return fs.realpathSync(NEXT);
}

async function platformProblem() {
  const down = Object.entries(CONF.platformUnits).find(([unit]) => unitState(unit) !== "active");
  if (down) return down[1];
  // Over the network everything but this needs someone who is signed in.
  const reachable = await answers(CONF.dashboardPort, "/api/session");
  const works = reachable && (await answers(CONF.dashboardPort, "/api/apps", 5000, ADMIN_SOCKET));
  return works ? null : "the dashboard stopped answering";
}

async function switchTo(system: string) {
  const profile = await run("nix-env", "-p", "/nix/var/nix/profiles/system", "--set", system);
  if (!profile.ok) throw stepFailed(TROUBLE, profile.log);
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
  if (fs.realpathSync(CURRENT) !== system) throw stepFailed(TROUBLE, log);
  const problem = await wait(platformProblem, PLATFORM_TIMEOUT);
  if (problem) throw stepFailed(problem, log);
}

async function signInFailure({ registry, username, passwordFile }: NonNullable<App["login"]>, authFile: string) {
  if (!fs.existsSync(passwordFile)) {
    return new Failed("this app needs a sign-in to download; ask whoever set up the box", `${passwordFile} is missing`);
  }
  const script = 'timeout 60 podman login --authfile "$1" --username "$2" --password-stdin "$3" < "$4"';
  const { ok, log } = await run("/bin/sh", "-c", script, "sh", authFile, username, registry, passwordFile);
  return ok ? null : signedInFailure(log);
}

const signedInFailure = (log: string) =>
  /invalid username\/password|unauthorized|access to the resource is denied|forbidden/i.test(log)
    ? new Failed("the sign-in to download this app no longer works; ask whoever set up the box", log)
    : stepFailed(NO_DOWNLOAD, log);

async function missingImages(app: string) {
  const { images } = specOf(app);
  const present = await Promise.all(images.map(async (image) => (await run("podman", "image", "exists", image)).ok));
  return images.filter((_, index) => !present[index]);
}

async function downloadFailure(app: string): Promise<Failed | null> {
  const { login } = specOf(app);
  const missing = await missingImages(app);
  if (missing.length === 0) return null;
  // Its own file: two apps can have different sign-ins for one registry.
  const authFile = `/run/erf/auth-${app}.json`;
  try {
    const refused = login && (await signInFailure(login, authFile));
    if (refused) return refused;
    const pull = ["podman", "pull", "--quiet", ...(login ? ["--authfile", authFile] : [])];
    for (const image of missing) {
      const { ok, log } = await run("timeout", String(DOWNLOAD_TIMEOUT), ...pull, image);
      if (!ok) return login ? signedInFailure(log) : stepFailed(NO_DOWNLOAD, log);
    }
    return null;
  } finally {
    fs.rmSync(authFile, { force: true });
  }
}

/** What to tell the user about an app that should run but does not answer. */
async function diagnose(app: string) {
  if ((await missingImages(app)).length > 0) return "the app needs to be downloaded again; stop it, then start it";
  const services = unitProperty(specOf(app).target, "Wants").split(" ").filter((unit) => unit.endsWith(".service"));
  // A crash-looping service is active for a moment on every try.
  const crashing = services.some((unit) => unitState(unit) !== "active" || Number(unitProperty(unit, "NRestarts")) > 1);
  return crashing ? "the app keeps crashing" : "the app started but doesn't respond";
}

async function appFailure(app: string, entry: Entry, since: number): Promise<Failed | null> {
  const { target, port, path, slice } = specOf(app);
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

type Change = { app: string; before: Entry; wanted: AppPatch; message: string; /** Nothing about the app itself changes. */ settingOnly: boolean };

async function undo(changes: Change[], failures: Map<string, Failed>) {
  for (const { app, before, message, settingOnly } of changes) {
    const failure = failures.get(app);
    if (!failure) continue;
    commit(app, before, `Revert "${message}"\n\n${failure.message}`);
    if (!settingOnly) await setRuntime(app, before);
  }
}

const failuresOf = async (changes: Change[], check: (change: Change) => Promise<Failed | null>) => {
  const checked = await Promise.all(changes.map(async (change) => [change.app, await check(change)] as const));
  return new Map(checked.flatMap(([app, failure]) => (failure ? [[app, failure] as const] : [])));
};

/** Resolves to the apps whose change did not survive. */
async function apply(changes: Change[], job: Job): Promise<Map<string, Failed>> {
  if (job.attempt > ATTEMPTS) throw new Failed(TROUBLE, `interrupted ${ATTEMPTS} times`);
  // Not after the downloads: stopping an app should not wait for another one's.
  for (const { app, wanted, settingOnly } of changes) if (!settingOnly && !shouldRun(wanted)) await setRuntime(app, wanted);

  const missing = await failuresOf(changes, async ({ app, wanted, settingOnly }) =>
    shouldRun(wanted) && !settingOnly ? downloadFailure(app) : null,
  );
  const ready = changes.filter(({ app }) => !missing.has(app));
  // Only an interrupted attempt has anything to undo here.
  await undo(changes, missing);
  if (ready.length === 0 && git("rev-parse", "HEAD") === job.commit) return missing;

  for (const { app, wanted, message, settingOnly } of ready) {
    commit(app, wanted, message);
    if (!settingOnly) await setRuntime(app, wanted);
  }
  await switchTo(await build());
  const unhealthy = await failuresOf(ready, async ({ app, wanted, settingOnly }) =>
    settingOnly ? null : appFailure(app, wanted, job.started),
  );
  if (unhealthy.size > 0) {
    await undo(changes, unhealthy);
    await switchTo(await build());
  }
  return new Map([...missing, ...unhealthy]);
}

/** Back to the system from before the job. Throws, leaving INFLIGHT, when that fails: the service tries again. */
async function rollBack(changes: Change[], job: Job, cause: Failed): Promise<Map<string, Failed>> {
  const failures = new Map(changes.map(({ app }) => [app, cause]));
  await undo(changes, failures)
    .then(() => switchTo(job.system))
    .catch((error: unknown) => {
      write(INFLIGHT, { ...job, undoing: { reason: cause.message, log: cause.log } });
      const reason = `${cause.message}. Undoing it didn't work either: switch the box off and on again`;
      for (const request of job.requests) setStatus({ ...request, state: "failed", reason, log: cause.log });
      throw error;
    });
  return failures;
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

  const state = stateAt(job.commit);
  const changes = unique(job.requests.map(({ app }) => app)).map((app): Change => {
    const requests = job.requests.filter((request) => request.app === app);
    const patch = requests.map((request) => request.patch).reduce(mergePatch);
    const what = Object.entries(patch).map(([key, value]) => `${key}=${JSON.stringify(value)}`);
    const by = unique(requests.map((request) => request.by));
    return {
      app,
      before: entryOf(state, app),
      wanted: mergePatch(entryOf(state, app) ?? {}, patch),
      message: `${app}: ${what.join(", ")} (by ${by.join(", ")})`,
      settingOnly: isSetting(patch),
    };
  });

  const { undoing } = job;
  const attempt = undoing ? Promise.reject(new Failed(undoing.reason, undoing.log)) : apply(changes, job);
  const failures = await attempt.catch((error: unknown) => {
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
  syncDir(dirname(INFLIGHT));
  for (const path of jsonFiles(STATUS).slice(0, -KEEP_STATUS)) fs.rmSync(path);
  // Frees the space of its images, as soon as this process ends: podman-prune waits for that.
  if (changes.some(({ app, wanted, settingOnly }) => !settingOnly && !wanted.enabled && !failures.has(app))) {
    await run("systemctl", "start", "--no-block", "podman-prune.service");
  }
}

/** After booting an older system, restoring a box or rebuilding by hand, an app can lack its image; units don't pull. */
async function downloadMissing() {
  // Of the running system, which is not always the one HEAD describes.
  const { apps } = readJson<State>("/etc/erf/apps.json");
  for (const app of Object.keys(CONF.apps)) {
    if (!shouldRun(apps[app]) || (await missingImages(app)).length === 0) continue;
    // Not `applying`, which would lock the app's controls for good if the power went out now.
    const status = { id: `download-${app}`, state: "failed", app, patch: ACTIONS.start } as const;
    setStatus({ ...status, reason: "it has to be downloaded again, which is happening now" });
    const failure = await downloadFailure(app);
    if (failure) {
      setStatus({ ...status, reason: failure.message, log: failure.log });
      continue;
    }
    const { target } = specOf(app);
    // Its services tried without the image until systemd gave up on them.
    await run("systemctl", "reset-failed", ...unitProperty(target, "Wants").split(" "));
    await run("systemctl", "start", "--no-block", target);
  }
}

// One that is already running could still take away an image found present here; new ones wait for this process.
await wait(async () => (unitState("podman-prune.service") === "activating" ? "still pruning" : null), Infinity);
for (;;) {
  const job = fs.existsSync(INFLIGHT) ? readJson<Job>(INFLIGHT) : claim();
  if (!job) break;
  await processJob(job);
}
await downloadMissing();
