// Applies queued app changes: patch state.json, commit, build, switch, check health, revert what fails.
//
// INFLIGHT is on disk before anything changes and goes away last, and every step can be repeated. A crash or reboot at
// any point therefore ends with the same requests being processed again (erf-apply.path starts this while it exists).
//
// Apart from requests, it goes to the version of the platform that UPDATE names, the same way, and downloads what the
// running apps are missing: at boot and every 10 minutes (erf-apply.timer).

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { basename, dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  ADMIN_SOCKET,
  answers,
  Failed,
  INFLIGHT,
  jsonFiles,
  readJson,
  readSpooled,
  REQUESTS,
  run,
  STATUS,
  stepFailed,
  syncDir,
  wait,
  write,
} from "./lib.ts";
import { type App, clear, download, leave, missingImages, prune, refusal, restarts, TROUBLE } from "./realm.ts";
import type { Version } from "./release.ts";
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
type Entry = AppPatch | undefined;
type State = { version: number; apps: Record<string, AppPatch>; backup?: { places?: Record<string, PlaceSetting> } };
type Claimed = { id: string; app: string; patch: AppPatch; by: string };
/** A version of the platform; `source` is where Nix gets it, with the hash of what has to be in there. */
type Wanted = { version: string; source: string };
type Update = Wanted & { id: string; /** The apps that worked before it. */ healthy: string[] };
type Job = {
  attempt: number;
  commit: string;
  system: string;
  requests: Claimed[];
  /** Instead of requests. */
  update?: Update;
  /** Why the change is being undone: from then on only that is retried. `isStuck`: undoing it failed too, see api.ts. */
  undoing?: { reason: string; log: string; isStuck: boolean };
};

const CONF = readJson<Conf>(process.argv[2]!);
const REPO = "/etc/nixos";
const LOCK = "flake.lock";
/** `version`, `url` and `narHash` of where to go, as in the index of releases. Made by the admin, and one day by a timer. */
const UPDATE = "/var/lib/erf/update";
const NEXT = "/var/lib/erf/next";
const CURRENT = "/run/current-system";
const PROFILES = "/nix/var/nix/profiles";
const EGRESS = "erf-egress.service";

const PLATFORM_TIMEOUT = 90;
const APP_TIMEOUT = 180;
// Docker waits longer and longer before it starts a container again: this many take half a minute. Fewer are normal for an
// app that comes up before its database.
const HOPELESS_RESTARTS = 8;
const NO_RULES = "the rules for what apps can reach do not load";
const ATTEMPTS = 2;
const KEEP_STATUS = 100;

const now = () => Math.floor(Date.now() / 1000);
const unique = <T>(values: T[]) => [...new Set(values)];
const specOf = (app: string, conf = CONF) => conf.apps[app]!;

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

const newJob = (requests: Claimed[]): Job => ({
  attempt: 0,
  commit: git("rev-parse", "HEAD"),
  system: keptSystem(),
  requests,
});

/** Null without a hash: Nix would then install whatever is there. */
function readWanted(): Wanted | null {
  try {
    const { version, url, narHash } = readJson<Pick<Version, "version" | "url" | "narHash">>(UPDATE);
    const source = new URL(url);
    source.searchParams.set("narHash", narHash);
    const isNamed = typeof version === "string" && /^[\w.-]+$/.test(version);
    return isNamed && /^sha256-[\w+/]{43}=$/.test(narHash) ? { version, source: source.href } : null;
  } catch {
    return null;
  }
}

async function claimUpdate(): Promise<Job | null> {
  if (!fs.existsSync(UPDATE)) return null;
  const { apps } = stateAt("HEAD");
  const works = async ([app, { port, path }]: [string, App]) => shouldRun(apps[app]) && (await answers(port, path));
  const all = Object.entries(CONF.apps);
  const working = await Promise.all(all.map(works));
  const healthy = all.filter((_, index) => working[index]).map(([app]) => app);
  // Only now: another one can come in while the apps answer.
  const id = `update-${now()}`;
  const wanted = readWanted();
  if (!wanted) {
    setStatus({ id, state: "rejected", reason: "this doesn't say which version to install" });
    fs.rmSync(UPDATE);
    return null;
  }
  const job = { ...newJob([]), update: { id, healthy, ...wanted } };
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
  const job = newJob(requests);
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
  // Always: when a reload fails systemd keeps it active, with the old rules, and a next switch forgets that it failed.
  if (!(await run("systemctl", "reload", EGRESS)).ok) return NO_RULES;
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

const serviceOf = ({ target }: App) => target.replace(/target$/, "service");

/** `docker compose up` said since then that a part is not healthy. The service would try again, for as long as it takes. */
function hasFailed(app: App, since: number) {
  const service = serviceOf(app);
  const ended = output("systemctl", "show", "-p", "InactiveEnterTimestamp", "--timestamp=unix", "--value", service);
  return ["auto-restart", "failed"].includes(unitProperty(service, "SubState")) && Number(ended.slice(1)) >= since;
}

async function appFailure(app: App, entry: Entry, since: number): Promise<Failed | null> {
  const { target, port, path, slice } = app;
  const failure = (reason: string) =>
    new Failed(reason, output("journalctl", "--namespace=+erf-apps", "-q", "-n", "40", "-o", "cat", `--since=@${since}`, `_SYSTEMD_SLICE=${slice}`));
  if (!shouldRun(entry)) {
    const problem = await wait(async () => (unitState(target) === "active" ? "active" : null), APP_TIMEOUT);
    return problem ? failure("the app didn't stop") : null;
  }
  // Until its service is done, which has a time limit of its own.
  if (!hasFailed(app, since)) await run("systemctl", "start", target, serviceOf(app));
  const isHopeless = async () => hasFailed(app, since) || (await restarts(app)) >= HOPELESS_RESTARTS;
  const isHealthy = async () => unitState(serviceOf(app)) === "active" && (await answers(port, path));
  await wait(async () => ((await isHealthy()) || (await isHopeless()) ? null : "unhealthy"), APP_TIMEOUT);
  if (await isHealthy()) return null;
  if ((await missingImages(app)).length > 0) return failure("the app needs to be downloaded again; stop it, then start it");
  const isCrashing = unitState(serviceOf(app)) !== "active" || (await restarts(app)) > 1;
  return failure(isCrashing ? "the app keeps crashing" : "the app started but doesn't respond");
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

const asFailed = (error: unknown) => {
  if (error instanceof Failed) return error;
  throw error;
};

const failuresOf = async (changes: Change[], check: (change: Change) => Promise<Failed | null>) => {
  const checked = await Promise.all(changes.map(async (change) => [change.app, await check(change).catch(asFailed)] as const));
  return new Map(checked.flatMap(([app, failure]) => (failure ? [[app, failure] as const] : [])));
};

/** Resolves to the apps whose change did not survive. */
async function apply(changes: Change[], job: Job): Promise<Map<string, Failed>> {
  if (job.attempt > ATTEMPTS) throw new Failed(TROUBLE, `interrupted ${ATTEMPTS} times`);
  // Not after the downloads: stopping an app should not wait for another one's.
  for (const { app, wanted, settingOnly } of changes) if (!settingOnly && !shouldRun(wanted)) await setRuntime(app, wanted);

  const missing = await failuresOf(changes, async ({ app, wanted, settingOnly }) =>
    shouldRun(wanted) && !settingOnly ? download(specOf(app)) : null,
  );
  const ready = changes.filter(({ app }) => !missing.has(app));
  // Only an interrupted attempt has anything to undo here.
  await undo(changes, missing);
  if (ready.length === 0 && git("rev-parse", "HEAD") === job.commit) return missing;

  // From here on: an app that waited for its image may have failed during the download.
  const since = now();
  for (const { app, wanted, message, settingOnly } of ready) {
    commit(app, wanted, message);
    if (!settingOnly) await setRuntime(app, wanted);
  }
  await switchTo(await build());
  const unhealthy = await failuresOf(ready, async ({ app, wanted, settingOnly }) =>
    settingOnly ? null : appFailure(specOf(app), wanted, since),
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
      write(INFLIGHT, { ...job, undoing: { reason: cause.message, log: cause.log, isStuck: true } });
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

const subjectOf = (version: string) => `box: erf ${version}`;
/** Not just whether there is a new commit: the admin can make one as well. */
const isCommitted = ({ commit }: Job, { version }: Wanted) =>
  git("log", "--format=%s", `${commit}..HEAD`).split("\n").includes(subjectOf(version));

/** All or nothing: a version of the platform has one version of every app. */
async function update(job: Job, wanted: Update) {
  const { version, source, healthy } = wanted;
  // Nix doesn't write it in one go, so a power cut can leave half of it.
  git("checkout", "-q", "HEAD", "--", LOCK);
  if (job.attempt > ATTEMPTS) throw new Failed(TROUBLE, `interrupted ${ATTEMPTS} times`);
  if (!isCommitted(job, wanted)) {
    const { ok, log } = await run("nix", "flake", "lock", "--override-input", "erf", source, REPO);
    if (!ok) throw stepFailed(/hash mismatch/i.test(log) ? `version ${version} is not the one that was published` : `couldn't download version ${version}`, log);
    if (git("status", "--porcelain", "--", LOCK) === "") return;
    git("commit", "-q", "-m", subjectOf(version), "--", LOCK);
  }
  const system = await build();
  const next = readJson<Conf>(join(system, "etc/erf/apply.json"));
  // Without those that the new version refuses, which it leaves off: a security update must not wait for them.
  const apps = healthy.filter((app) => Object.hasOwn(next.apps, app) && !refusal(specOf(app, next)));
  const check = async (failureOf: (app: App) => Promise<Failed | null>) => {
    const failures = await Promise.all(apps.map((app) => failureOf(specOf(app, next)).catch(asFailed)));
    const index = failures.findIndex(Boolean);
    if (index >= 0) throw new Failed(`${apps[index]}: ${failures[index]!.message}`, failures[index]!.log);
  };
  await check(download);
  const since = now();
  await switchTo(system);
  await check((app) => appFailure(app, ACTIONS.install, since));
  for (const app of apps) await prune(specOf(app, next));
  for (const app of healthy) if (Object.hasOwn(next.apps, app)) tellRefusal(app, specOf(app, next));
}

/** Shows with the app. Resolves to whether there was something to tell. */
function tellRefusal(app: string, spec: App) {
  const reason = refusal(spec)?.message;
  const id = `refused-${app}`;
  const file = join(STATUS, `${id}.json`);
  const isTold = fs.existsSync(file) && readJson<ApplyStatus>(file).reason === reason;
  if (reason && !isTold) setStatus({ id, state: "failed", app, patch: ACTIONS.start, reason });
  if (!reason) fs.rmSync(file, { force: true });
  return reason !== undefined;
}

async function undoUpdate(job: Job, { version, healthy }: Update, { message }: Failed) {
  // Their next try would come in between, and Compose does not like being interrupted.
  const failing = healthy.map((app) => serviceOf(specOf(app))).filter((unit) => unitState(unit) !== "active");
  if (failing.length > 0) await run("systemctl", "stop", ...failing);
  git("checkout", "-q", job.commit, "--", LOCK);
  if (git("status", "--porcelain", "--", LOCK) !== "") git("commit", "-q", "-m", `Revert "${subjectOf(version)}"\n\n${message}`, "--", LOCK);
  // A switch can fail after it set the profile, which is where `erf deploy` goes back to.
  const isBack = [CURRENT, join(PROFILES, "system")].every((path) => fs.realpathSync(path) === job.system);
  if (!isBack || (await platformProblem())) await switchTo(job.system);
  const failures = await Promise.all(healthy.map((app) => appFailure(specOf(app), ACTIONS.install, now()).catch(asFailed)));
  for (const failure of failures) if (failure) console.log(`after undoing the update: ${failure.message}`);
}

async function processUpdate(job: Job, wanted: Update) {
  const { id, version } = wanted;
  setStatus({ id, version, state: "applying" });
  const { undoing } = job;
  const attempt = undoing ? Promise.reject(new Failed(undoing.reason, undoing.log)) : update(job, wanted);
  const failure = await attempt.then(() => null, asFailed);
  const hasChanged = isCommitted(job, wanted);
  if (failure && hasChanged) {
    // First: once git has the old version again, an interrupted undo looks like an update that worked.
    const why = { reason: failure.message, log: failure.log };
    write(INFLIGHT, { ...job, undoing: undoing ?? { ...why, isStuck: false } });
    await undoUpdate(job, wanted, failure).catch((error: unknown) => {
      write(INFLIGHT, { ...job, undoing: { ...why, isStuck: true } });
      throw error;
    });
  }
  const result = failure && ({ state: hasChanged ? "reverted" : "failed", reason: failure.message, log: failure.log } as const);
  setStatus({ id, version, ...(result ?? { state: "applied" }) });
  fs.rmSync(INFLIGHT);
  syncDir(dirname(INFLIGHT));
}

async function tidy(app: App, entry: Entry, hasBeenUndone: boolean) {
  if (!entry?.enabled) await (hasBeenUndone ? leave(app, true) : clear(app));
  else if (!shouldRun(entry)) await leave(app, false);
  else if (!hasBeenUndone) await prune(app);
}

async function processJob(claimed: Job) {
  const job = { ...claimed, attempt: claimed.attempt + 1 };
  write(INFLIGHT, job);
  if (job.attempt > 1) await recover();
  if (job.update) return processUpdate(job, job.update);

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
  const failures = await attempt.catch((error: unknown) => rollBack(changes, job, asFailed(error)));

  for (const { app, before, wanted, settingOnly } of changes) {
    if (settingOnly) continue;
    await tidy(specOf(app), failures.has(app) ? before : wanted, failures.has(app)).catch((error: unknown) => {
      // Not worth holding up every other change; clearUnused tries again.
      console.log(`tidying up ${app}: ${asFailed(error).message}`);
    });
  }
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
}

/** After booting an older system, restoring a box or rebuilding by hand, an app can lack its image; units don't pull. */
async function downloadMissing() {
  // Of the running system, which is not always the one HEAD describes.
  const { apps } = readJson<State>("/etc/erf/apps.json");
  for (const [app, spec] of Object.entries(CONF.apps)) {
    // An engine that does not start shows as an app that is down; here it must not stop the other apps.
    if (!shouldRun(apps[app]) || tellRefusal(app, spec) || (await missingImages(spec).catch(() => [])).length === 0) continue;
    // Not `applying`, which would lock the app's controls for good if the power went out now.
    const status = { id: `download-${app}`, state: "failed", app, patch: ACTIONS.start } as const;
    setStatus({ ...status, reason: "it has to be downloaded again, which is happening now" });
    const failure = await download(spec).catch(asFailed);
    if (failure) setStatus({ ...status, reason: failure.message, log: failure.log });
    // It may be waiting for its next try.
    else await run("systemctl", "restart", "--no-block", serviceOf(spec));
  }
}

/** Images of apps that were removed another way than here, or whose install failed and was not tried again for a day. */
async function clearUnused() {
  const { apps } = readJson<State>("/etc/erf/apps.json");
  for (const [app, spec] of Object.entries(CONF.apps)) {
    const used = fs.statSync(spec.realmDir, { throwIfNoEntry: false })?.mtimeMs;
    if (!apps[app]?.enabled && used !== undefined && Date.now() - used > 86_400_000) await clear(spec);
  }
}

for (;;) {
  // The update first: app changes come from the dashboard, and one that was broken into could keep them coming.
  const job = fs.existsSync(INFLIGHT) ? readJson<Job>(INFLIGHT) : ((await claimUpdate()) ?? claim());
  if (!job) break;
  await processJob(job);
  // CONF is of the previous version. erf-apply.path starts the new one if there is more to do.
  if (job.update) process.exit();
}
await downloadMissing();
await clearUnused();
