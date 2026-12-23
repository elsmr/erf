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
import { answers, INFLIGHT, jsonFiles, readJson, type RealmImage, REQUESTS, STATUS, wait } from "./lib.ts";
import { ACTIONS, type AppPatch, type ApplyStatus, parseRequest, REQUEST_ID } from "./request.ts";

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
  realm: Realm | null;
};
/** An app with its own Docker; see realms.nix. */
type Realm = {
  uid: number;
  dataDir: string;
  engineGid: number;
  /** Output of compose.ts. */
  compose: string;
};
type Entry = AppPatch | undefined;
type State = { version: number; apps: Record<string, AppPatch> };
type Claimed = { id: string; app: string; patch: AppPatch; by: string };
type Job = {
  attempt: number;
  started: number;
  commit: string;
  system: string;
  requests: Claimed[];
  /** A new version of the platform instead of requests; with the apps that worked before it. */
  update?: { id: string; healthy: string[] };
  /** Why the change is being undone, when undoing it failed too: from then on only that is retried. */
  undoing?: { reason: string; log: string };
};

const CONF = readJson<Conf>(process.argv[2]!);
const REPO = "/etc/nixos";
const NEXT = "/var/lib/erf/next";
const CURRENT = "/run/current-system";
const UPDATE = "/var/lib/erf/update";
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
const specOf = (app: string, conf = CONF) => conf.apps[app]!;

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

function syncDir(path: string) {
  const dir = fs.openSync(path, "r");
  fs.fsyncSync(dir);
  fs.closeSync(dir);
}

function write(path: string, value: unknown) {
  const tmp = join(dirname(path), `.${basename(path)}.tmp`);
  fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { flush: true });
  fs.renameSync(tmp, path);
  syncDir(dirname(path));
}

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

/** What runs now, unless that is a deploy still being tried out: going back to it would make it permanent. */
function keptSystem() {
  const links = fs.readdirSync(PROFILES).filter((name) => /^system-\d+-link$/.test(name));
  const generations = links.map((name) => fs.readlinkSync(join(PROFILES, name)));
  const current = fs.realpathSync(CURRENT);
  return generations.includes(current)
    ? current
    : fs.realpathSync(join(PROFILES, "system"));
}

const isHealthy = async (app: string) =>
  shouldRun(stateAt("HEAD").apps[app]) && (await appFailure(app, { enabled: true, running: true }, now(), CONF, 1)) === null;

async function claimUpdate(): Promise<Job | null> {
  if (!fs.existsSync(UPDATE)) return null;
  const apps = Object.keys(CONF.apps);
  const healthy = await Promise.all(apps.map(isHealthy));
  const job: Job = {
    attempt: 0,
    started: now(),
    commit: git("rev-parse", "HEAD"),
    system: keptSystem(),
    requests: [],
    update: { id: `update-${now()}`, healthy: apps.filter((_, index) => healthy[index]) },
  };
  write(INFLIGHT, job);
  fs.rmSync(UPDATE);
  return job;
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
  // compose.ts refused an app.
  if (!ok) throw stepFailed(/\berf: (\S+ can't be installed: .*)/.exec(log)?.[1] ?? TROUBLE, log);
  return fs.realpathSync(NEXT);
}

async function platformProblem() {
  const down = Object.entries(CONF.platformUnits).find(([unit]) => unitState(unit) !== "active");
  if (down) return down[1];
  return (await answers(CONF.dashboardPort, "/api/apps")) ? null : "the dashboard stopped answering";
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

/** A command inside an app's realm, as its user. */
const inRealm = ({ uid }: Realm, env: Record<string, string>, ...command: string[]) => {
  const all = { DOCKER_HOST: `unix:///run/user/${uid}/docker.sock`, DOCKER_CONFIG: `/run/user/${uid}/cli`, ...env };
  const user = [`--reuid=${uid}`, `--regid=${uid}`, "--clear-groups"];
  return run("setpriv", ...user, "env", ...Object.entries(all).map(([name, value]) => `${name}=${value}`), ...command);
};

async function startEngine({ uid }: Realm) {
  const { ok, log } = await run("systemctl", "start", `user@${uid}.service`);
  if (!ok) throw new Failed(TROUBLE, log);
}

const realmImages = ({ compose }: Realm) => readJson<RealmImage[]>(join(compose, "images.json"));

const inspects = async (realm: Realm, image: string) => (await inRealm(realm, {}, "docker", "image", "inspect", "-f", "{{.Id}}", image)).ok;

/** Lets something of the app on the internet for as long as `work` takes. */
async function online<T>(set: "downloading" | "building", id: number, work: () => Promise<T>) {
  const element = ["element", "inet", "erf", set];
  await run("nft", "add", ...element, `{ ${id} timeout ${DOWNLOAD_TIMEOUT}s }`);
  try {
    return await work();
  } finally {
    await run("nft", "delete", ...element, `{ ${id} }`);
  }
}

/** Docker's image store does not survive a power cut during a download, so keep a snapshot; realms.nix goes back to it. */
async function downloadToRealm(realm: Realm, login: App["login"], missing: string[]): Promise<Failed | null> {
  const [store, before] = [join(realm.dataDir, "docker"), join(realm.dataDir, "docker.before")];
  const snapshot = fs.existsSync(before) ? { ok: true, log: "" } : await run("btrfs", "subvolume", "snapshot", store, before);
  if (!snapshot.ok) throw stepFailed(TROUBLE, snapshot.log);
  // Readable by the app's user only, and only now: the sign-in never gets into its realm's files.
  const auth = `/run/erf/auth-${realm.uid}`;
  try {
    fs.mkdirSync(auth, { mode: 0o700, recursive: true });
    const plugins = { cliPluginsExtraDirs: [process.env.DOCKER_PLUGINS] };
    fs.writeFileSync(join(auth, "config.json"), JSON.stringify(plugins));
    if (login) {
      if (!fs.existsSync(login.passwordFile)) {
        return new Failed("this app needs a sign-in to download; ask whoever set up the box", `${login.passwordFile} is missing`);
      }
      const registry = login.registry === "docker.io" ? "https://index.docker.io/v1/" : login.registry;
      const token = Buffer.from(`${login.username}:${fs.readFileSync(login.passwordFile, "utf8").trim()}`).toString("base64");
      fs.writeFileSync(join(auth, "config.json"), JSON.stringify({ ...plugins, auths: { [registry]: { auth: token } } }));
    }
    for (const path of [auth, join(auth, "config.json")]) fs.chownSync(path, realm.uid, realm.uid);
    for (const { image, platform, build } of realmImages(realm).filter(({ image }) => missing.includes(image))) {
      const pull = ["docker", "pull", "--quiet", ...(platform ? ["--platform", platform] : []), image];
      const compose = ["docker-compose", "--project-directory", realm.dataDir, "-f", join(realm.compose, "compose.json")];
      const { ok, log } = await (build
        ? online("building", realm.uid, () =>
            online("downloading", realm.engineGid, () =>
              inRealm(realm, { DOCKER_CONFIG: auth }, "timeout", String(DOWNLOAD_TIMEOUT), ...compose, "build", build),
            ),
          )
        : online("downloading", realm.engineGid, () =>
            inRealm(realm, { DOCKER_CONFIG: auth }, "timeout", String(DOWNLOAD_TIMEOUT), ...pull),
          ));
      if (!ok) return login ? signedInFailure(log) : stepFailed(NO_DOWNLOAD, log);
    }
    // Docker does not wait for all of it to be on disk; the snapshot may only go once it is.
    await run("btrfs", "filesystem", "sync", realm.dataDir);
    return null;
  } finally {
    fs.rmSync(auth, { recursive: true, force: true });
    await run("btrfs", "subvolume", "delete", before);
  }
}

/** Frees what only the previous version used. Never before the new one is healthy: an undo should not need a download. */
async function pruneRealm(app: string, conf = CONF) {
  const { realm } = specOf(app, conf);
  if (!realm) return;
  await inRealm(realm, {}, "docker", "image", "prune", "--all", "--force");
  await inRealm(realm, {}, "docker", "builder", "prune", "--all", "--force");
}

/** A removed app keeps its data, not its images. */
async function clearRealm(app: string) {
  const { realm } = specOf(app);
  if (!realm) return;
  await run("systemctl", "stop", `user@${realm.uid}.service`);
  await run("btrfs", "subvolume", "delete", join(realm.dataDir, "docker"));
}

/** After an install that failed: the images stay, a second try may be all it takes; its containers would come back. */
async function abandonRealm(app: string) {
  const { realm } = specOf(app);
  if (!realm) return;
  await startEngine(realm);
  await inRealm(realm, {}, "sh", "-c", "docker ps --all --quiet | xargs --no-run-if-empty docker rm --force");
  await run("systemctl", "stop", `user@${realm.uid}.service`);
}

async function missingImages(app: string, conf = CONF) {
  const { images, realm } = specOf(app, conf);
  if (realm) {
    await startEngine(realm);
    const wanted = realmImages(realm).map(({ image }) => image);
    const present = await Promise.all(wanted.map((image) => inspects(realm, image)));
    return wanted.filter((_, index) => !present[index]);
  }
  const present = await Promise.all(images.map(async (image) => (await run("podman", "image", "exists", image)).ok));
  return images.filter((_, index) => !present[index]);
}

async function downloadFailure(app: string, conf = CONF): Promise<Failed | null> {
  const { login, realm } = specOf(app, conf);
  const missing = await missingImages(app, conf);
  if (missing.length === 0) return null;
  if (realm) return downloadToRealm(realm, login, missing);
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

async function appFailure(app: string, entry: Entry, since: number, conf = CONF, timeout = APP_TIMEOUT): Promise<Failed | null> {
  const { target, port, path, slice, realm } = specOf(app, conf);
  if (shouldRun(entry)) await run("systemctl", "start", target);
  const healthy = async () => {
    // A realm's service is only active when every part of the app got healthy.
    const active = unitState(target) === "active" && (!realm || unitState(`erf-app-${app}.service`) === "active");
    return shouldRun(entry) ? active && (await answers(port, path)) : !active;
  };
  if (!(await wait(async () => ((await healthy()) ? null : "unhealthy"), timeout))) return null;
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

const failuresOf = async (changes: Change[], check: (change: Change) => Promise<Failed | null>) => {
  const checked = await Promise.all(changes.map(async (change) => [change.app, await check(change)] as const));
  return new Map(checked.flatMap(([app, failure]) => (failure ? [[app, failure] as const] : [])));
};

/** Resolves to the apps whose change did not survive. */
async function apply(changes: Change[], job: Job): Promise<Map<string, Failed>> {
  if (job.attempt > ATTEMPTS) throw new Failed(TROUBLE, `interrupted ${ATTEMPTS} times`);
  // Not after the downloads: stopping an app should not wait for another one's.
  for (const { app, wanted } of changes) if (!shouldRun(wanted)) await setRuntime(app, wanted);

  const missing = await failuresOf(changes, async ({ app, wanted }) => (shouldRun(wanted) ? downloadFailure(app) : null));
  const ready = changes.filter(({ app }) => !missing.has(app));
  // Only an interrupted attempt has anything to undo here.
  await undo(changes, missing);
  if (ready.length === 0 && git("rev-parse", "HEAD") === job.commit) return missing;

  for (const { app, wanted, message } of ready) {
    commit(app, wanted, message);
    await setRuntime(app, wanted);
  }
  await switchTo(await build());
  const unhealthy = await failuresOf(ready, ({ app, wanted }) => appFailure(app, wanted, job.started));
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

const LOCK = "flake.lock";

/** All or nothing: one version of the platform has one version of every app. */
async function update(job: Job, { healthy }: NonNullable<Job["update"]>) {
  if (job.attempt > ATTEMPTS) throw new Failed(TROUBLE, `interrupted ${ATTEMPTS} times`);
  if (git("rev-parse", "HEAD") === job.commit) {
    const { ok, log } = await run("nix", "flake", "update", "erf", "--flake", REPO);
    if (!ok) throw new Failed("couldn't look for a new version", log);
    if (git("status", "--porcelain", "--", LOCK) === "") return;
    git("commit", "-q", "-m", "box: update", "--", LOCK);
  }
  const system = await build();
  const next = readJson<Conf>(join(system, "etc/erf/apply.json"));
  const running = healthy.filter((app) => Object.hasOwn(next.apps, app));
  const failures = async (check: (app: string) => Promise<Failed | null>) => {
    const found = (await Promise.all(running.map(async (app) => ({ app, failure: await check(app) })))).find(({ failure }) => failure);
    if (found) throw new Failed(`${found.app}: ${found.failure!.message}`, found.failure!.log);
  };
  await failures((app) => downloadFailure(app, next));
  await switchTo(system);
  await failures((app) => appFailure(app, { enabled: true, running: true }, job.started, next));
  for (const app of running) await pruneRealm(app, next);
}

async function undoUpdate(job: Job, healthy: string[], cause: Failed) {
  // Their retries would come in between, and Compose does not like being interrupted.
  const failing = healthy.map((app) => `erf-app-${app}.service`).filter((unit) => unitState(unit) !== "active");
  if (failing.length > 0) await run("systemctl", "stop", ...failing);
  if (git("rev-parse", "HEAD") !== job.commit) {
    git("checkout", "-q", job.commit, "--", LOCK);
    if (git("status", "--porcelain", "--", LOCK) !== "") git("commit", "-q", "-m", `Revert "box: update"\n\n${cause.message}`, "--", LOCK);
  }
  if (fs.realpathSync(CURRENT) === job.system) return;
  await switchTo(job.system);
  const stillDown = (await Promise.all(healthy.map((app) => appFailure(app, { enabled: true, running: true }, now())))).find(Boolean);
  if (stillDown) console.log(`after undoing: ${stillDown.message}`);
}

async function processUpdate(job: Job, { id, healthy }: NonNullable<Job["update"]>) {
  setStatus({ id, state: "applying" });
  const { undoing } = job;
  const attempt = undoing ? Promise.reject(new Failed(undoing.reason, undoing.log)) : update(job, { id, healthy });
  const failure = await attempt.then(
    () => null,
    (error: unknown) => {
      if (error instanceof Failed) return error;
      throw error;
    },
  );
  if (failure) {
    await undoUpdate(job, healthy, failure).catch((error: unknown) => {
      write(INFLIGHT, { ...job, undoing: { reason: failure.message, log: failure.log } });
      throw error;
    });
  }
  setStatus(failure ? { id, state: "reverted", reason: failure.message, log: failure.log } : { id, state: "applied" });
  fs.rmSync(INFLIGHT);
  syncDir(dirname(INFLIGHT));
}

async function processJob(claimed: Job) {
  const job = { ...claimed, attempt: claimed.attempt + 1 };
  write(INFLIGHT, job);
  if (job.attempt > 1) await recover();
  if (job.update) return processUpdate(job, job.update);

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
  for (const { app, before, wanted } of changes) {
    if (failures.has(app)) {
      if (!before?.enabled) await abandonRealm(app);
    } else if (!wanted.enabled) await clearRealm(app);
    else if (shouldRun(wanted)) await pruneRealm(app);
  }
  // Frees the space of its images, as soon as this process ends: podman-prune waits for that.
  if (changes.some(({ app, wanted }) => !wanted.enabled && !failures.has(app))) {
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
  const job = fs.existsSync(INFLIGHT) ? readJson<Job>(INFLIGHT) : (claim() ?? (await claimUpdate()));
  if (!job) break;
  await processJob(job);
}
await downloadMissing();
