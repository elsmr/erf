// Applies queued app changes: patch state.json, commit, build, switch, check health, revert what fails.
//
// INFLIGHT is on disk before anything changes and goes away last, and every step can be repeated. A crash or reboot at
// any point therefore ends with the same requests being processed again (erf-apply.path starts this while it exists).
//
// Apart from requests, it goes to the version of the platform that UPDATE names, the same way, and restarts the box when
// that has another kernel. It also downloads what the running apps are missing: at boot and every 10 minutes
// (erf-apply.timer).
//
// The dashboard starts and stops apps through this too, in a process of its own: see `startOrStop`.
//
// One app goes to another version the same way, when someone asks for that or for their own code: see Wanted. The other apps
// run on meanwhile. Once a day, apps that are not installed get the newest version that GitHub published, in apps.lock.
//
// Before all of that it looks whether the box started an older system by itself, and then makes that the one in git.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { basename, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import {
  ADMIN_SOCKET,
  answers,
  APP_UPDATES,
  APPS_FOUND,
  drivesAwaited,
  exec,
  Failed,
  HOME_BRIDGE,
  INFLIGHT,
  isStopped,
  isStoppedByHand,
  jsonFiles,
  LOOK_ASKED,
  ownFolders,
  PATIENCE,
  readIfThere,
  readJson,
  readSpooled,
  REQUESTS,
  run,
  setStopped,
  STATUS,
  stepFailed,
  syncDir,
  UPDATE,
  wait,
  write,
  works,
} from "@erf/common/lib.ts";
import { isClockSet, KEEP_REPLACED_DAYS, readConf, waitingList, whyWaiting } from "@erf/common/backup-api.ts";
import { cantMount, folderOfDrive, isHere, mountOfDrive, plugged, readDrives, runsWithout, troubleOf, troubleText } from "@erf/common/drives.ts";
import { drop, forgetRestores, isBeingRestored, leaveLimit, move, type Move, WORK } from "./backup.ts";
import { accessChanged, claimedBy, reachChanged, record, recordNoted, withBy } from "@erf/common/changes.ts";
import { accountIn, askedBy, enter, enteredIn, forgetAsked, keepAsked, nameAccount, takeBack } from "./inputs.ts";
import { givenIn, isSame } from "@erf/common/devices.ts";
import { isId, isUid, ownApps, type Uids, uidsIn, withUids } from "@erf/common/app-file.ts";
import { type App, clear, digestsOf, download, forget, halt, leave, missingImages, pinsOf, prune, refusal, restarts, TROUBLE } from "./realm.ts";
import type { AppVersion, Version } from "@erf/common/release.ts";
import { appLine, type AppsFound, type AppsLock, type AppUpdates, fetchRepo, filesIn, limited, isOfErf, newAsks, newerThan, versionsToTake } from "@erf/common/versions.ts";
import {
  type Access,
  accessAfter,
  type AccessChange,
  accessIn,
  accessProblem,
  ACTIONS,
  type AppNetwork,
  type AppPatch,
  type AppRequest,
  type ApplyStatus,
  type By,
  type Change as Told,
  type Device,
  DRIVE,
  type DriveSetting,
  foldersIn,
  foldersInBoth,
  idIn,
  inputProblem,
  type InputValues,
  PLACE,
  type PlaceSetting,
  readVariable,
  secretsIn,
  variablesAfter,
  variablesProblem,
  isAboutNetwork,
  isObject,
  isOneOfMany,
  isSameName,
  isSetting,
  mergePatch,
  ingressProblem,
  closedAgain,
  nameIn,
  NO_ADDRESS,
  HOME_DNS,
  type HomeDnsSetting,
  OWN_ADDRESS,
  publicName,
  withoutPublic,
  type AddressInfo,
  networkAfter,
  overlapping,
  parseRequest,
  REQUEST_ID,
  SHARED_FOLDER,
  type SharedFolderSetting,
  staysStopped,
  takenAway,
  withoutValues,
  withPorts,
} from "@erf/contract/request.ts";

type Conf = {
  dashboardPort: number;
  /** Unit that must be active -> what to tell the user when it is not. */
  platformUnits: Record<string, string>;
  /** Own apps that are off because of a mistake, with what it is. Not all of them are in `apps`. */
  broken: Record<string, string>;
  apps: Record<string, App & { /** Its folder. Missing in versions from before apps.lock. */ source?: string }>;
};
type Entry = AppPatch | undefined;
type State = { version: number; apps: Record<string, AppPatch>; folders?: Record<string, SharedFolderSetting>; drives?: Record<string, DriveSetting>; backup?: { places?: Record<string, PlaceSetting> }; address?: string; homeDns?: HomeDnsSetting; /** Of own apps; see giveUids. */ uids?: Uids };
type Claimed = { id: string; app: string; patch: AppPatch; by: string; /** For the history, once it is known how it went. */ line?: Told & { by: By } };
/** A version of the platform; `source` is where Nix gets it, with the hash of what has to be in there. */
type Wanted = {
  version: string;
  source: string;
  /** Who asked for it. */
  by?: By;
  /** Instead of a version of the platform: what apps.lock gets. */
  lines?: AppsLock;
  /** Or OWN_FILES, for an app of the box's own. */
  files?: Record<string, string>;
  /** The one app that changes. Missing for `lines` of apps that are not installed, which nobody asked for. */
  app?: string;
  /** The version of the app before it, for the history. */
  from?: string;
};
type Update = Wanted & { id: string; /** The apps that worked before it. */ healthy: string[] };
type Copy = { app: string; data: string; copy: string; /** When it was made, in Unix seconds. */ time: number; /** Of what the app was then, see idOf. */ madeBy: string };
/** Of an update that worked, beside its copies: the box can still go back from it by itself. `commit`: the last one before it. */
type Kept = { commit: string; copies: Copy[]; /** Of an update of one app: its images of before stay as long as this. */ hasImages?: true; /** Of `files`: only the newest stays. */ isPushed?: true };
/** On disk across a restart into another version, which has to understand it: only add to this. */
type Job = {
  attempt: number;
  commit: string;
  system: string;
  requests: Claimed[];
  /** The apps that were stopped before it. */
  stopped?: string[];
  /** Whether the version in git has started well before. If not, the start menu keeps counting its starts. */
  hasStarted?: boolean;
  /** Before the requests, which are then those that were waiting when the box had to restart. */
  update?: Update;
  /** The box restarts to run this system's kernel; `boot` is the start before that. */
  restarting?: { system: string; boot: string };
  /** The data of apps from just before the switch to `update`. Not here: not complete, and the switch has not begun. */
  copies?: Copy[];
  /** The apps have those copies as their data again. Only counts when the version from before runs: the other one can have changed it since. */
  isDataBack?: boolean;
  /** Why the change is being undone: from then on only that is retried. `isStuck`: undoing it failed too, see api.ts. */
  undoing?: { reason: string; log: string; isStuck: boolean };
  /** The box started `system` by itself, which is of `commit`. What people changed in apps since then is in neither. */
  wentBack?: boolean;
};

const CONF = readJson<Conf>(process.argv[2]!);
const REPO = "/etc/nixos";
const LOCK = "flake.lock";
/** Which version the box has of each app of the catalog, see lib/apps.nix. One without a line is as erf itself has it. */
const APPS_LOCK = "apps.lock";
const OWN_FILES = ["app.toml", "compose.yml"];
/** Unix seconds: when apps that are not installed last got another version, or would have. */
const APPS_TAKEN = "/var/lib/erf/apps-taken";
const STATE = "state.json";
const NEXT = "/var/lib/erf/next";
const CURRENT = "/run/current-system";
const BOOTED = "/run/booted-system";
const PROFILES = "/nix/var/nix/profiles";
/** Has its own line in the start menu, which NixOS makes at each switch, next to the last ten systems. */
const BEFORE_UPDATE = join(PROFILES, "system-profiles/before-update");
/** What a power cut can leave when it comes while NixOS writes the menu, or Nix cleans up. With either, NixOS never writes it again. */
const LEFTOVERS = ["/boot/loader/loader.tmp", `${BEFORE_UPDATE}.lock`];
/** The lines of the start menu. `+3` in a name: systemd-boot tries it that often, then takes an older one. `+0-3`: used up. */
const ENTRIES = "/boot/loader/entries";
/** `{ system, reason }`, of erf-started in modules/apply.nix. Only when that ended the start: a kernel that stops says nothing. */
const FAILED_START = "/var/lib/erf/failed-start.json";
const EGRESS = "erf-egress.service";
const COPIES = join(WORK, "before-update");
/**
 * The list of shared folders that an app had when one was taken away, for as long as the system that runs still has it: with
 * that list modules/folders.nix doesn't let the app start.
 */
const TAKEN = "/var/lib/erf/taken";
/** The names of the apps that have to wait, see erf-app-<id> in modules/realms.nix. */
const HELD = "/run/erf-held";
/** With less than this free on the data disk, copies go before their time. */
const MIN_FREE = 5 * 2 ** 30;

const PLATFORM_TIMEOUT = 90 * PATIENCE;
const APP_TIMEOUT = 180 * PATIENCE;
/** Milliseconds. */
const CRASHES_IN = 10_000;
/** An app can be silent for a while, during its backup or right after it started, without being broken. */
const BUSY_TIMEOUT = 60 * PATIENCE;
// Docker waits longer and longer before it starts a container again: this many take half a minute. Fewer are normal for an
// app that comes up before its database.
const HOPELESS_RESTARTS = 8;
const NOT_STARTED = "the box didn't start with this version";
const CHANGES_DROPPED = "box: changes to apps undone, which the version from before can't have";
const UIDS_GIVEN = "box: users for apps";
const NO_RULES = "the rules for what apps can reach do not load";
const RESTORING_APP = "the app is being put back from a backup; try again after that";
const ATTEMPTS = 2;
const KEEP_STATUS = 100;

const LIMITED = limited("erf-download", 10, "erf-apply.service");
/** For all of erf's repo, less than a MB: others wait for this. */
const LIMITED_REPO = limited("erf-download", 2, "erf-apply.service");
/** The first puts it in the store, or the build would download it without these limits. The second doesn't look there, and downloads it again. */
const LOCK_SOURCE = 'nix flake prefetch "$0" && nix flake lock --override-input erf "$0" "$1"';
const DOWNLOAD_FAILURES: [sign: RegExp, reason: (version: string) => string][] = [
  [/hash mismatch/i, (version) => `version ${version} is not the one that was published`],
  [/result: oom-kill/, (version) => `version ${version} is far larger than it should be`],
  [/result: timeout/, (version) => `downloading version ${version} took too long`],
];

const now = () => Math.floor(Date.now() / 1000);
const unique = <T>(values: T[]) => [...new Set(values)];
const specOf = (app: string, conf = CONF) => conf.apps[app]!;

const output = (command: string, ...args: string[]) =>
  execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 2 ** 28 }).trim();

const git = (...args: string[]) =>
  // Git does not fsync loose objects by default; a power cut could leave HEAD pointing at an empty file.
  output("git", "--literal-pathspecs", "-C", REPO, "-c", "core.fsync=all", "-c", "user.name=erf", "-c", "user.email=erf@localhost", ...args);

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

/**
 * People have accounts in what is there of it, and would get an empty one besides. Not when it was made with those of the box:
 * then it has a secret for that, also after an install that failed.
 */
const hasOwnAccounts = ({ dataDir, secretsFile }: App) =>
  fs.existsSync(dataDir) && !(fs.existsSync(secretsFile) && /^SIGN_IN_SECRET=/m.test(fs.readFileSync(secretsFile, "utf8")));

/** Null when it can't be now, which shows with the app. `state`: with what was asked before it, in `earlier`. */
async function readRequest(path: string, id: string, state: State, earlier: Claimed[]): Promise<Claimed | null> {
  // A hundred websites, or what people enter, can be more than the usual limit.
  const { text, uid } = readSpooled(path, 2 ** 16);
  const request = parseRequest(text, (id) => Object.hasOwn(CONF.apps, id));
  const { app, inputs = {}, enabled } = request;
  const { by } = JSON.parse(text) as { by?: unknown };
  // Of root itself it says so only when someone asked root for it.
  const asked = claimedBy(by) ?? (uid === 0 ? "root" : null);
  const line = lineOf(app, withoutValues(request), asked, state);
  const refuse = (reason: string) => {
    setStatus({ id, app, patch: withoutValues(request), by: userName(uid), state: "failed", reason });
    if (line) record({ ...line, failure: { reason, reverted: false } });
    return null;
  };
  const cant = (await machineProblem(request)) ?? (await driveProblem(request, state)) ?? placeProblem(request, state) ?? dataProblem(request, state, earlier) ?? folderProblem(request, state) ?? publicProblem(request, state) ?? httpsProblem(request, state) ?? portsProblem(request) ?? homeDnsProblem(request, state);
  if (cant) return refuse(cant);
  if (request.folders && isBeingRestored(app)) return refuse(RESTORING_APP);
  if (Object.hasOwn(CONF.apps, app) && (request.inputs || enabled)) {
    const there = enteredIn(specOf(app));
    const problem = inputProblem(specOf(app).inputs, inputs, (name) => !enabled || Object.hasOwn(there, name));
    if (problem) throw new Error(problem);
    if (request.inputs && isBeingRestored(app)) {
      return refuse("the app is being put back from a backup; enter it again after that");
    }
  }
  if (request.variables) {
    const before = state.apps[app]?.variables;
    const problem = specOf(app).vm ? "the app is a virtual machine, which has no variables" : variablesProblem(partNames(specOf(app)), request.variables, isObject(before) ? before : {});
    if (problem) throw new Error(problem);
    if (isBeingRestored(app)) return refuse("the app is being put back from a backup; change it again after that");
  }
  if (request.inputs || request.variables) keepAsked(id, { ...inputs, ...secretsIn(request.variables) });
  if (enabled && !fs.existsSync(specOf(app).dataDir)) nameAccount(specOf(app), by);
  const signIn = enabled && specOf(app).canSignIn && !hasOwnAccounts(specOf(app)) && { signIn: true as const };
  // Or it would be open again as soon as someone installs it once more.
  const before = state.apps[app]?.ingress;
  const closed = enabled === false && before?.from === "public" && { ingress: closedAgain(before) };
  // One that is the app's page by now, after an update, follows the app.
  const ports = isObject(before?.ports) ? Object.fromEntries(Object.entries(before.ports).filter(([port]) => appsNow()[app]?.ports?.[port]?.type !== "web")) : undefined;
  const opened = request.ingress && { ingress: { ...withPorts({ ports }, request.ingress), ...(request.ingress.from === "public" && { name: publicName(app, tunnelNow()!) }) } };
  return { id, app, patch: { ...withoutValues(request), ...signIn, ...closed, ...opened }, by: userName(uid), ...(line && { line }) };
}

type Running = { name: string; enabled: boolean; ports?: Record<string, { type: string | null; name: string | null }>; needsHttps?: object; sharesLinks?: boolean; canOpenWhole?: boolean; network: AppNetwork; standard: AppNetwork; /** What its folders are called. */ folders: Record<string, string | null>; hints?: Record<string, { many?: boolean }>; access?: unknown };
/** As the running system has it. */
const boxNow = () => readJson<{ dataDir: string; sharedFolders?: unknown; apps: Record<string, Running> }>("/etc/erf/apps.json");
const appsNow = () => boxNow().apps;
/** What an app can do in shared folders now, whatever state.json says. */
const accessNow = (app: string) => foldersIn(appsNow()[app]?.access);
const accessOf = (entry: Entry) => foldersIn(entry?.enabled ? entry.folders : undefined);

const folderPath = (id: string) => join(boxNow().dataDir, "folders", id);
/** The names of the apps that can use a shared folder, or still could a moment ago. */
const usersOf = (id: string, state: State) =>
  Object.keys(CONF.apps)
    .filter((app) => [accessNow(app), accessOf(state.apps[app])].flatMap((folders) => Object.values(folders)).some((value) => accessIn(value) && idIn(accessIn(value)!) === id))
    .map((app) => appsNow()[app]?.name ?? app);

/** The network of the home, by cable: the box's address there and its router. */
async function homeNow() {
  const { stdout } = await exec("ip", ["-4", "-json", "route", "show", "default"]);
  const [route] = (JSON.parse(stdout || "[]") as { dev: string; gateway?: string; prefsrc?: string }[]).filter(({ dev }) => dev === HOME_BRIDGE || (fs.existsSync(`/sys/class/net/${dev}/device`) && !fs.existsSync(`/sys/class/net/${dev}/wireless`)));
  return route?.gateway && route.prefsrc ? { address: route.prefsrc, router: route.gateway, card: route.dev } : null;
}

/** What a virtual machine needs, or can't have. */
async function machineProblem({ app, enabled, devices }: AppRequest): Promise<string | null> {
  const { vm } = Object.hasOwn(CONF.apps, app) ? specOf(app) : {};
  if (!vm) return devices ? "the app can't be given devices" : null;
  if (!enabled) return null;
  if (!fs.existsSync("/dev/kvm")) return "the app is a virtual machine, and this box can't run one. If its processor can, it is switched off in the setup of the machine (BIOS), as VT-x or SVM";
  return (await homeNow()) ? null : "the app needs the box to have a network cable: it gets its own place on the home network, and Wi-Fi can't do that";
}

/** Whether the box is where it was: a machine's first start makes a bridge of its network card. */
async function homeProblem(before: NonNullable<Awaited<ReturnType<typeof homeNow>>>) {
  const now = await homeNow();
  if (now?.address !== before.address) return "it has another address, or none";
  // Not whether it answers this, as some don't: only whether it is there.
  await run("ping", "-c", "1", "-W", "1", before.router);
  const { stdout } = await exec("ip", ["neigh", "show", before.router]);
  return /\b(REACHABLE|DELAY|PROBE|STALE)\b/.test(stdout) ? null : "its router is out of reach";
}

function dataProblem({ app, enabled, deleteData }: AppRequest, state: State, earlier: Claimed[]): string | null {
  // All that is asked at once becomes one change, which deletes last: also what an install after it would make.
  if (earlier.some((one) => one.app === app && one.patch.deleteData)) return "its data is being deleted; try again after that";
  if (!deleteData) return null;
  if (isBeingRestored(app)) return RESTORING_APP;
  if (enabled === false) return null;
  if (state.apps[app]?.enabled) return "first remove the app";
  const { dataDir, secretsFile } = specOf(app);
  return [dataDir, secretsFile].some((path) => fs.existsSync(path)) ? null : "the app has no data here";
}

/** null: there is no way for strangers. */
function tunnelNow() {
  const file = "/var/lib/erf/address-now.json";
  const info = fs.existsSync(file) && readJson<AddressInfo>(file);
  return info && info.state === "on" && info.hasTunnel ? info : null;
}

/** The dashboard said it already, as for the ones below. */
function publicProblem({ app, ingress }: AppRequest, state: State): string | null {
  if (ingress?.from !== "public") return null;
  if (!state.apps[app]?.enabled) return "the app is not installed";
  const { sharesLinks, canOpenWhole } = appsNow()[app] ?? {};
  if (!(ingress.whole ? canOpenWhole : sharesLinks)) return "the app doesn't say what strangers need of it";
  return state.address && tunnelNow() ? null : "the box has no tunnel for that yet";
}

const portsProblem = ({ app, ingress }: AppRequest) => (ingress ? ingressProblem(ingress, { ports: appsNow()[app]?.ports, isMachine: specOf(app).vm !== undefined }) : null);
const homeDnsProblem = ({ homeDns }: AppRequest, state: State) =>
  homeDns?.app === undefined || (state.apps[homeDns.app]?.enabled && Object.values(appsNow()[homeDns.app]?.ports ?? {}).some(({ type }) => type === "dns")) ? null : "that app can't answer lookups for the home";
const httpsProblem = ({ app, enabled }: AppRequest, { address }: State) => (enabled && !address && appsNow()[app]?.needsHttps ? NO_ADDRESS : null);

/** What is wrong with adding or removing a drive. */
async function driveProblem({ app, drive }: AppRequest, state: State): Promise<string | null> {
  if (!app.startsWith(DRIVE)) return null;
  const id = app.slice(DRIVE.length);
  const drives = foldersIn(state.drives);
  if (!drive) {
    const on = Object.values(state.folders ?? {}).filter((folder) => folder.drive === id).map(({ name }) => name);
    if (on.length > 0) return `first remove the shared folders on it: ${on.join(", ")}`;
    return Object.hasOwn(drives, id) ? null : "that drive is not there";
  }
  if (Object.hasOwn(drives, id) || Object.values(drives).some((one) => isObject(one) && one.uuid === drive.uuid)) return "that drive was added already";
  const all = await plugged();
  const found = all.find(({ uuid }) => uuid === drive.uuid);
  if (!found) return "that drive is not plugged in";
  const places = Object.values(state.backup?.places ?? {}).flatMap((place) => ("disk" in place ? [place.disk] : []));
  const presets = Object.values(readConf().places).flatMap(({ disk }) => disk ?? []);
  return troubleText(troubleOf(found, all, [...places, ...presets]), found.format);
}

const placeProblem = ({ place }: AppRequest, { drives = {} }: State) =>
  place && "disk" in place && Object.values(drives).some(({ uuid }) => uuid === place.disk) ? "apps have files on that drive" : null;

/** Of one that was just added. A repair can take half an hour, and then other changes don't wait for how that ends. */
async function driveFailure(app: string) {
  const id = app.slice(DRIVE.length);
  await wait(async () => (isHere(id) || cantMount(id) ? null : "not yet"), 30);
  return cantMount(id) ? new Failed("the box can't read what is on that drive. Does it still work on a computer?", output("journalctl", "-q", "-n", "40", "-o", "cat", "-u", mountOfDrive(id))) : null;
}

/** What the dashboard said already, unless something changed since; and it can't be trusted. */
function folderProblem({ app, enabled, running, folders, sharedFolder }: AppRequest, state: State): string | null {
  const shared = foldersIn(state.folders);
  const isBusy = (id: string) => isBeingRestored(`${SHARED_FOLDER}${id}`);
  const RESTORING = "that shared folder is being put back from a backup; try again after that";
  if (app.startsWith(SHARED_FOLDER)) {
    const id = app.slice(SHARED_FOLDER.length);
    if (sharedFolder && !("name" in sharedFolder)) return !Object.hasOwn(shared, id) ? "that shared folder is not there" : state.folders?.[id]?.drive ? "what is on a drive is never in the backups" : null;
    if (sharedFolder?.drive !== undefined) {
      if (!Object.hasOwn(foldersIn(state.drives), sharedFolder.drive)) return "that drive is not there";
      const other = overlapping(sharedFolder, shared);
      if (other) return `"${nameIn({ use: other, can: "read" }, shared)}" has files there already`;
    }
    // Files that stayed behind are not for who makes a folder with that id.
    if (sharedFolder) return Object.hasOwn(shared, id) || fs.existsSync(folderPath(id)) ? "that shared folder is there already" : null;
    if (!Object.hasOwn(shared, id) && !fs.existsSync(folderPath(id))) return "that shared folder is not there";
    if (isBusy(id)) return RESTORING;
    const users = usersOf(id, state);
    return users.length > 0 ? `first take it away from ${users.join(", ")}` : null;
  }
  // Everyone can read this one.
  const why = running && !app.startsWith(PLACE) ? whyWaiting(app, false) : null;
  if (why) return `the app ${why}`;
  if (!folders) return null;
  const ids = Object.values(folders).flatMap((access) => access ? [idIn(access)] : []);
  if (ids.some(isBusy)) return RESTORING;
  if (ids.some((id) => waitingList().includes(`${SHARED_FOLDER}${id}`))) return "the files of that shared folder are not back from the backups yet";
  if (!(enabled ?? state.apps[app]?.enabled)) return "the app is not installed";
  const hints = appsNow()[app]?.hints ?? {};
  const many = Object.keys(hints).filter((path) => hints[path]!.many);
  return accessProblem(folders, accessOf(state.apps[app]), ownFolders(specOf(app)), shared, many) ?? inTheWay(app, folders, state, many) ?? driveAway(folders, accessOf(state.apps[app]), state);
}

/** The app would no longer see its own. What it was given there before is an empty folder, until it starts without that. */
function inTheWay(app: string, folders: Record<string, Access | null>, state: State, many: string[]): string | null {
  const { dataDir } = specOf(app);
  const given = readGiven(dataDir);
  const taken = Object.entries(folders).find(([name, access]) => {
    if (!access || !isOneOfMany(name, many) || Object.hasOwn(accessOf(state.apps[app]), name) || given.includes(name)) return false;
    const around = join(dataDir, dirname(name));
    return fs.existsSync(around) && fs.readdirSync(around).some((one) => isSameName(one, basename(name)));
  });
  return taken ? `the app has a "${basename(taken[0])}" of its own there; choose another name` : null;
}
/** See makeDirectories in modules/realms.nix. */
function readGiven(dataDir: string): string[] {
  const file = join(dataDir, ".erf-given");
  return fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() ? fs.readFileSync(file, "utf8").split("\n") : [];
}

/** Those that the app didn't have, as far as they are on a drive. */
function newOnDrives(folders: Record<string, unknown>, before: Record<string, unknown>, state: State) {
  const had = Object.values(before).flatMap((value) => accessIn(value)?.use ?? []);
  return Object.values(folders).flatMap((value) => {
    const access = accessIn(value);
    const { drive, path } = state.folders?.[access ? idIn(access) : ""] ?? {};
    return access && drive && !had.includes(access.use) ? [{ access, drive, parts: [...(path?.split("/") ?? []), ...access.use.split("/").slice(1)] }] : [];
  });
}
/** Nobody can see then whether the folder is there. */
function driveAway(folders: Record<string, Access | null>, before: Record<string, unknown>, state: State) {
  const away = newOnDrives(folders, before, state).find(({ drive }) => !isHere(drive));
  return away ? `first plug in the drive "${state.drives?.[away.drive]?.name ?? away.drive}"` : null;
}
/** Only when the app gets it: one that is gone later was renamed, or is on another drive. Nothing else on the drive changes. */
function makeOnDrives({ before, wanted }: Change, state: State): Failed | null {
  for (const { access, drive, parts } of newOnDrives(accessOf(wanted), accessOf(before), state)) {
    try {
      // The drive is mounted without following links.
      parts.reduce((around, part) => {
        const path = join(around, part);
        if (fs.lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) return path;
        if (access.can === "read") throw new Error("it is not there");
        fs.mkdirSync(path);
        const { uid, gid, mode } = fs.statSync(around);
        fs.chownSync(path, uid, gid);
        fs.chmodSync(path, mode & 0o777);
        return path;
      }, folderOfDrive(drive));
    } catch (error) {
      return new Failed(`there is no folder "${nameIn(access, foldersIn(state.folders))}" on that drive${access.can === "change" ? ", and it can't be made" : ""}`, String(error));
    }
  }
  return null;
}
/** Of the system that runs: a folder that someone renamed on another computer, for instance. Null when all is well. */
function lostFolder(app: string): string | null {
  const { folders } = readDrives();
  const lost = Object.values(accessNow(app)).flatMap((value) => accessIn(value) ?? []).find((access) => {
    const on = folders[idIn(access)]?.split("/");
    return on && isHere(on[0]!) && !fs.existsSync(join(folderOfDrive(on[0]!), ...on.slice(1), ...access.use.split("/").slice(1)));
  });
  return lost ? `there is no folder "${nameIn(lost, foldersIn(boxNow().sharedFolders))}" on the drive any more. Put it back, or let the app use another one` : null;
}

/** Nothing when nothing changes, and for a backup place: backup.ts asks for that, and knows more about it. */
function lineOf(app: string, patch: AppPatch, by: By, state: State): Claimed["line"] {
  if (app.startsWith(PLACE)) return undefined;
  if (app === OWN_ADDRESS) return patch.address ? { what: "address-on", address: patch.address, by } : { what: "address-off", address: state.address ?? "", by };
  if (app === HOME_DNS) {
    if (!patch.homeDns) return { what: "home-dns-off", by };
    const id = patch.homeDns.app;
    return state.homeDns ? { what: "home-dns-app", app: id === undefined ? null : (appsNow()[id]?.name ?? id), by } : { what: "home-dns-on", by };
  }
  if (app.startsWith(DRIVE)) return patch.drive ? { what: "drive-add", drive: patch.drive.name, by } : { what: "drive-remove", drive: state.drives?.[app.slice(DRIVE.length)]?.name ?? app.slice(DRIVE.length), by };
  const shared = foldersIn(state.folders);
  if (app.startsWith(SHARED_FOLDER)) {
    const id = app.slice(SHARED_FOLDER.length);
    const { sharedFolder } = patch;
    if (sharedFolder && "name" in sharedFolder) return { what: "folder-add", folder: sharedFolder.name, by };
    const name = nameIn({ use: id, can: "read" }, shared);
    return sharedFolder ? { what: "backup", app: name, by } : { what: "folder-remove", folder: name, by };
  }
  const apps = appsNow();
  const { name, network, standard } = apps[app]!;
  if (patch.devices) {
    const [has, had] = [patch.devices, givenIn(state.apps[app]?.devices)];
    const without = (some: Device[], others: Device[]) => some.filter((one) => !others.some((other) => isSame(one, other))).map((one) => one.name).join(", ");
    const [added, gone] = [without(has, had), without(had, has)];
    return added || gone ? { what: added ? "device-add" : "device-remove", app: name, device: added || gone, by } : undefined;
  }
  const { enabled, running, inputs, variables, backup, deleteData } = patch;
  if (deleteData && enabled === undefined) return { what: "delete-data", app: name, by };
  const reach = isAboutNetwork(patch) ? reachChanged(network, networkAfter(network, standard, patch), (id) => apps[id]?.name ?? id, (port) => apps[app]!.ports?.[port]?.name ?? port) : {};
  // What the box could not take away before is only in the running system.
  const unfinished = Object.entries(accessNow(app)).filter(([folder]) => patch.folders?.[folder] === null);
  const before = { enabled: state.apps[app]?.enabled ?? false, folders: { ...Object.fromEntries(unfinished), ...accessOf(state.apps[app]) } };
  const folders = accessChanged(before.folders, accessAfter(before, patch).folders, shared, (folder) => apps[app]!.folders[folder] ?? folder);
  const more = { app: name, by, ...reach, ...(folders.length > 0 && { folders }), ...(inputs && { inputs: inputs.map((id) => specOf(app).inputs[id]?.name ?? id) }), ...(variables && { variables: Object.keys(variables).map((key) => readVariable(key)!.name) }) };
  if (enabled !== undefined) return { what: enabled ? "install" : "remove", ...more };
  if (running !== undefined) return { what: running ? "start" : "stop", ...more };
  if (inputs) return { what: "inputs", ...more };
  if (variables) return { what: "variables", ...more };
  if (backup) return { what: "backup", ...more };
  if (folders.length > 0) return { what: "folders", ...more };
  return Object.keys(reach).length > 0 ? { what: "network", ...more } : undefined;
}

const setStatus = (status: Omit<ApplyStatus, "time">) =>
  write(join(STATUS, `${status.id}.json`), { ...status, time: now() } satisfies ApplyStatus);

/** What runs now, unless that is a deploy still being tried out: going back to it would make it permanent. */
function keptSystem() {
  const links = fs.readdirSync(PROFILES).filter((name) => /^system-\d+-link$/.test(name));
  const generations = [...links.map((name) => join(PROFILES, name)), BEFORE_UPDATE].filter((path) => fs.existsSync(path)).map((path) => fs.realpathSync(path));
  const current = fs.realpathSync(CURRENT);
  return generations.includes(current)
    ? current
    : fs.realpathSync(join(PROFILES, "system"));
}

const entries = () =>
  (fs.existsSync(ENTRIES) ? fs.readdirSync(ENTRIES) : []).map((name) => ({ name, text: fs.readFileSync(join(ENTRIES, name), "utf8") }));

/** One system can have several lines: the same version again gets a new one, with new tries. */
function isUsedUp(system: string) {
  const lines = entries().filter(({ text }) => text.includes(`init=${system}/init`));
  return lines.length > 0 && lines.every(({ name }) => name.includes("+0-"));
}

const systemOf = (text: string) => /init=(\S+)\/init/.exec(text)?.[1] ?? "";

/** Only a good start takes the count off a line, and stopCounting for what comes after that. */
const startedSystems = () => entries().filter(({ name }) => !name.includes("+")).map(({ text }) => systemOf(text));
const hasStarted = (system: string) => startedSystems().includes(system);

/** Otherwise three power cuts in a row, each during a good start, would bring back an older system. */
function stopCounting(systems: string[], counts = /\+[1-9]/) {
  try {
    for (const { name, text } of entries()) {
      if (!systems.includes(systemOf(text)) || !counts.test(name)) continue;
      const uncounted = join(ENTRIES, name.replace(/\+.*/, ".conf"));
      fs.renameSync(join(ENTRIES, name), uncounted);
      // The file as well as its directory: on FAT a renamed file is an empty one until then, and the box starts an older system.
      syncDir(uncounted);
    }
    syncDir(ENTRIES);
  } catch (error) {
    // Not worth undoing a change that works.
    console.log(`the start menu still counts: ${error}`);
  }
}

/** With what was added to it since it was claimed. */
const latest = () => readJson<Job>(INFLIGHT);

const newJob = (requests: Claimed[]): Job => ({
  attempt: 0,
  commit: git("rev-parse", "HEAD"),
  system: keptSystem(),
  // Not of what runs: that is an older one when the version in git did not start.
  hasStarted: hasStarted(fs.realpathSync(join(PROFILES, "system"))),
  requests,
  stopped: Object.keys(CONF.apps).filter(isStoppedByHand),
});

/** Null without a hash: Nix would then install whatever is there. */
function readWanted(): Wanted | null {
  try {
    const { version, url, narHash, by = null } = readJson<Pick<Version, "version" | "url" | "narHash"> & { by?: By }>(UPDATE);
    const source = new URL(url);
    source.searchParams.set("narHash", narHash);
    const isNamed = typeof version === "string" && /^[\w.-]+$/.test(version);
    return isNamed && /^sha256-[\w+/]{43}=$/.test(narHash) ? { version, source: source.href, by } : null;
  } catch {
    return null;
  }
}

/** Files of `erf apps push`: what is wrong in them the build says, as for any app of the box's own. */
function readPushed(): Required<Pick<Wanted, "app" | "files" | "by">> | null {
  const { app, files, by = null } = readIfThere<Partial<Wanted>>(UPDATE) ?? {};
  const isRight = typeof app === "string" && isId(app) && isObject(files) && isDeepStrictEqual(Object.keys(files).toSorted(), OWN_FILES) && Object.values(files).every((text) => typeof text === "string" && text.length <= 2 ** 16);
  return isRight ? { app, files: files as Record<string, string>, by } : null;
}

const isInstalled = (app: string) => stateAt("HEAD").apps[app]?.enabled ?? false;
/** `erf boxes deploy` can't go on from a commit that comes in between. */
const isDeploying = () => unitState("erf-deploy-undo.timer") === "active";
const updateOfApp = (app: string, more: Pick<Wanted, "by" | "lines" | "files" | "from"> & { version: string }): Job => ({
  ...newJob([]),
  update: { id: `update-${now()}`, source: "", healthy: isInstalled(app) ? [app] : [], app, ...more },
});

async function claimUpdate(): Promise<Job | null> {
  if (!fs.existsSync(UPDATE)) return null;
  const pushed = readPushed();
  if (pushed) {
    const { app } = pushed;
    if (isDeploying()) return null;
    const job = updateOfApp(app, { version: "", ...pushed });
    const reason = isBeingRestored(app) ? RESTORING_APP : canGoBackTooFar() ? "the box has to restart once with this version first" : null;
    if (reason) tellUpdate(job.update!, { state: "failed", reason });
    else write(INFLIGHT, job);
    fs.rmSync(UPDATE);
    return reason ? null : job;
  }
  const { apps } = stateAt("HEAD");
  const silence = async (app: App) => ((await works(app)) ? null : "it doesn't work");
  const hasWorked = async ([app, spec]: [string, App]) => shouldRun(app, apps[app]) && !(await wait(() => silence(spec), BUSY_TIMEOUT)) && (await restarts(spec)) < HOPELESS_RESTARTS;
  const all = Object.entries(CONF.apps);
  const working = await Promise.all(all.map(hasWorked));
  const healthy = all.filter((_, index) => working[index]).map(([app]) => app);
  // One can have begun while the apps had their time.
  if (await isRestoring()) return null;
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

/** A version from before apps.lock takes its commits for someone's own. Gone back to that, a box would leave apps the data of newer versions. */
const canGoBackTooFar = () =>
  !hasStarted(fs.realpathSync(join(PROFILES, "system"))) && Object.values(readIfThere<Conf>(join(BEFORE_UPDATE, "etc/erf/apply.json"))?.apps ?? {}).some(({ source }) => source === undefined);

/**
 * What GitHub published of apps that are not installed, so that people get the newest; and of the others which version they
 * have. Nobody asked for it, so it makes way for who does, and only the journal says how it went. Once a day: for a version
 * that doesn't build, each time costs a build.
 */
async function claimVersions(): Promise<Job | null> {
  const found = readIfThere<AppsFound>(APPS_FOUND);
  const ago = now() - (readIfThere<number>(APPS_TAKEN) ?? 0);
  if (!found || (ago >= 0 && ago < 86_400) || isDeploying() || canGoBackTooFar()) return null;
  const { apps } = stateAt("HEAD");
  const versions = versionsToTake(found.apps, lockAt("HEAD"), (app) => {
    // Also of one that this erf can't read, which isn't in CONF.
    const hasData = fs.existsSync(join(boxNow().dataDir, "apps", app));
    return { isInstalled: apps[app]?.enabled ?? false, hasData, files: Object.hasOwn(CONF.apps, app) ? filesIn(specOf(app).source ?? "") : {} };
  });
  const { repos, isAway } = await fetched(versions);
  // They may have changed what this goes by, meanwhile.
  if (isAsked() || (await isRestoring())) return null;
  // What is wrong already would undo this, and then be in the way of that.
  if (versions.length > 0 && (await platformProblem())) return null;
  // Again in an hour, when GitHub may be there.
  write(APPS_TAKEN, isAway ? now() - 86_400 + 3600 : now());
  const lines = Object.fromEntries(versions.flatMap((version) => (repos[version.app] ? [[version.app, appLine(version)]] : [])));
  if (Object.keys(lines).length === 0) return null;
  const job = { ...newJob([]), update: { id: `apps-${now()}`, version: "", source: "", healthy: [], lines } };
  write(INFLIGHT, job);
  return job;
}

function isAppUpdate(path: string) {
  try {
    return (JSON.parse(readSpooled(path, 2 ** 16).text) as AppRequest).update !== undefined;
  } catch {
    // For `claim`, which says what is wrong with it.
    return false;
  }
}
const appUpdates = () => jsonFiles(REQUESTS).filter(isAppUpdate);

/** The list as it is now: since the page was made, a version can have been withdrawn. Null when GitHub can't be reached. */
async function lookNow(): Promise<AppVersion[] | null> {
  const since = now() - 90;
  try {
    // The dashboard can put a link there, and this doesn't follow one.
    fs.writeFileSync(LOOK_ASKED, "", { flag: "wx" });
  } catch {}
  // Not for ever: it can wait for this in turn, see isPushWaiting.
  await run("timeout", "240", "systemctl", "start", "erf-updates.service");
  const found = readIfThere<AppsFound>(APPS_FOUND);
  return found && found.checked >= since ? found.apps : null;
}

/** The first of the apps that someone wants to update, if it goes to the version that they saw. */
async function claimAppUpdate(): Promise<Job | null> {
  const [path] = appUpdates();
  if (!path || isDeploying()) return null;
  const done = () => fs.rmSync(path, { recursive: true, force: true });
  try {
    const { text } = readSpooled(path);
    const { app, update: version = "" } = parseRequest(text, (id) => Object.hasOwn(CONF.apps, id));
    const line = lockAt("HEAD")[app];
    const update = { ...updateOfApp(app, { version, by: claimedBy((JSON.parse(text) as { by?: unknown }).by), from: line?.version }).update!, app };
    const refuse = (reason: string, code?: ApplyStatus["code"]) => {
      tellUpdate(update, { state: "failed", reason, ...(code && { code }) });
      done();
      return null;
    };
    if (!isInstalled(app)) return refuse("the app is not installed");
    if (isBeingRestored(app)) return refuse(RESTORING_APP);
    if (!line || specOf(app).pins) return refuse("the app only changes together with the box");
    // Two people can press it.
    if (line.version === version) {
      done();
      return null;
    }
    const list = await lookNow();
    if (!list) return refuse("can't reach GitHub to see which versions there are. Is the internet working? Otherwise try again later");
    const newest = newerThan(list, app, line);
    if (newest?.version !== version) return refuse(newest ? "there is a newer version by now; look at that one first" : "that version is not there any more", "newer");
    // One can have begun meanwhile.
    if (await isRestoring()) return null;
    const { repos, isAway } = await fetched([newest], true);
    if (!repos[app]) return refuse(isAway ? `couldn't download version ${version}` : `version ${version} is not the one that was published`);
    const job: Job = { ...newJob([]), update: { ...update, lines: { [app]: appLine(newest) } } };
    write(INFLIGHT, job);
    // First, or for a moment the page would say that nothing happens.
    tellUpdate(job.update!, { state: "applying" });
    done();
    return job;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.log(`rejecting ${basename(path)}: ${reason}`);
    setStatus({ id: `update-${now()}`, state: "rejected", reason });
    done();
    return null;
  }
}

const isAsked = () => jsonFiles(REQUESTS).length > 0 || fs.existsSync(UPDATE);

/**
 * By app, where erf's repo of then is in the Nix store, of those that have the files that the list says. `isAway`: GitHub
 * couldn't be reached for some. Without `isWaitedFor` it ends as soon as someone asks for something.
 */
async function fetched(versions: AppVersion[], isWaitedFor = false): Promise<{ repos: Record<string, string>; isAway: boolean }> {
  const found = new Map<string, Awaited<ReturnType<typeof fetchRepo>>>();
  const keyOf = ({ commit, narHash }: AppVersion) => commit + narHash;
  for (const version of versions) {
    if (!isWaitedFor && isAsked()) break;
    if (!found.has(keyOf(version))) found.set(keyOf(version), await fetchRepo(version, LIMITED_REPO));
  }
  const repos = versions.flatMap((version) => {
    const { app, files } = version;
    const repo = found.get(keyOf(version));
    if (repo && "path" in repo && isDeepStrictEqual(filesIn(join(repo.path, "apps", app)), files)) return [[app, repo.path] as const];
    if (repo && !("problem" in repo && repo.problem === "away")) console.log(`${app} ${version.version} is not what was published, so it is left out`);
    return [];
  });
  return { repos: Object.fromEntries(repos), isAway: found.size === 0 ? versions.length > 0 : [...found.values()].some((repo) => "problem" in repo && repo.problem === "away") };
}

/** Moves everything queued into INFLIGHT, as part of the job that `jobOf` makes; null if there is nothing valid to do. */
async function claim(jobOf = newJob): Promise<Job | null> {
  // Each of the others is a job of its own: see claimAppUpdate.
  const files = jsonFiles(REQUESTS).filter((path) => !isAppUpdate(path));
  const requests = await files.reduce<Promise<Claimed[]>>(async (before, path) => {
    const earlier = await before;
    const id = basename(path, ".json");
    if (!REQUEST_ID.test(id)) {
      console.log(`ignoring request with invalid id ${JSON.stringify(id)}`);
      return earlier;
    }
    try {
      const state = earlier.reduce((state, { app, patch }) => withEntry(state, app, entryAfter(entryOf(state, app), patch)), stateAt("HEAD"));
      const request = await readRequest(path, id, state, earlier);
      return request ? [...earlier, request] : earlier;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      console.log(`rejecting request ${id}: ${reason}`);
      setStatus({ id, state: "rejected", reason });
      return earlier;
    }
  }, Promise.resolve([]));
  const job = jobOf(requests);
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
const filesAt = (commit: string, paths: string[]) => git("ls-tree", "-r", "-z", "--name-only", commit, "--", ...paths).split("\0").filter(Boolean);
const lockAt = (commit: string): AppsLock => (git("ls-tree", commit, "--", APPS_LOCK) === "" ? {} : JSON.parse(git("show", `${commit}:${APPS_LOCK}`)));

/** `app` can also be PLACE and a name, SHARED_FOLDER or DRIVE and an id, OWN_ADDRESS or HOME_DNS: these have their own part of the state. */
function entryOf(state: State, app: string): Entry {
  if (app === OWN_ADDRESS) return state.address ? { address: state.address } : undefined;
  if (app === HOME_DNS) return state.homeDns ? { homeDns: state.homeDns } : undefined;
  if (app.startsWith(SHARED_FOLDER)) {
    const sharedFolder = state.folders?.[app.slice(SHARED_FOLDER.length)];
    return sharedFolder && { sharedFolder };
  }
  if (app.startsWith(DRIVE)) {
    const drive = state.drives?.[app.slice(DRIVE.length)];
    return drive && { drive };
  }
  if (!app.startsWith(PLACE)) return state.apps[app];
  const place = state.backup?.places?.[app.slice(PLACE.length)];
  return place && { place };
}
function withEntry(state: State, app: string, entry: Entry): State {
  if (app === OWN_ADDRESS) {
    const { address: _, ...others } = state;
    return entry?.address ? { ...others, address: entry.address } : { ...others, apps: withoutPublic(state.apps) };
  }
  if (app === HOME_DNS) {
    const { homeDns: _, ...others } = state;
    return entry?.homeDns ? { ...others, homeDns: entry.homeDns } : others;
  }
  if (app.startsWith(SHARED_FOLDER)) {
    const id = app.slice(SHARED_FOLDER.length);
    const { [id]: _, ...others } = foldersIn(state.folders) as NonNullable<State["folders"]>;
    return { ...state, folders: entry?.sharedFolder ? { ...others, [id]: entry.sharedFolder as SharedFolderSetting } : others };
  }
  if (app.startsWith(DRIVE)) {
    const id = app.slice(DRIVE.length);
    const { [id]: _, ...others } = state.drives ?? {};
    return { ...state, drives: entry?.drive ? { ...others, [id]: entry.drive } : others };
  }
  if (!app.startsWith(PLACE)) {
    const { [app]: _, ...others } = state.apps;
    // Installed again, it is not to get everyone's lookups before someone says so.
    const homeDns = state.homeDns?.app === app && !entry?.enabled && { homeDns: { ip: state.homeDns.ip } };
    return { ...state, ...homeDns, apps: entry && Object.keys(entry).length > 0 ? { ...others, [app]: entry } : others };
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

/**
 * For an own app whose compose.yml only has a tag: which exact image that is now. From the next build on it stays that one,
 * also after a restore, until someone empties its line in the file. What runs then has the same images, but is not made of
 * the newest commit: beforeUpdate knows that. A build and a switch here could fail, for a difference that nobody sees.
 */
async function writeDown(app: string, spec: App) {
  const { pins } = spec;
  if (!pins || !fs.existsSync(dirname(pins)) || isDeploying()) return;
  const before = pinsOf(spec);
  const next = { ...before, ...Object.fromEntries(Object.entries(await digestsOf(spec)).filter(([image]) => !before[image])) };
  if (!isDeepStrictEqual(next, before)) write(pins, next);
  if (Object.keys(next).length === 0 || git("status", "--porcelain", "--", pins) === "") return;
  git("add", "--", pins);
  git("commit", "-q", "-m", `box: the exact images of ${app}`, "--", pins);
}

/** Not worth stopping a change or an update of the box. The next time it is tried again. */
const tryWriteDown = (app: string, spec: App) => writeDown(app, spec).catch((error: unknown) => console.log(`the exact images of ${app} are not written down: ${error}`));

/** NixOS never gives a user another uid. With the id of an app in the catalog, there is one before the app is. */
function userNow(app: string) {
  const line = fs.readFileSync("/etc/passwd", "utf8").split("\n").find((one) => one.startsWith(`erf-${app}:`));
  return line === undefined ? undefined : Number(line.split(":")[2]);
}

/** For the box's own apps, before a build: without one an app has no user, so the box doesn't have it. */
function giveUids() {
  if (isDeploying()) return;
  const state = stateAt("HEAD");
  const given = uidsIn(state);
  const { dataDir } = boxNow();
  const apps = ownApps(REPO).map(({ app, wish }) => {
    const owner = fs.statSync(join(dataDir, "apps", app), { throwIfNoEntry: false })?.uid;
    return { app, wish: isUid(owner) ? owner : (userNow(app) ?? wish), hasData: isUid(owner) };
  });
  // Also of an app that was removed: whoever has its uid can read what it left.
  const taken = Object.entries(CONF.apps).flatMap(([app, { uid, pins, dataDir }]) => (!pins && (state.apps[app]?.enabled || fs.existsSync(dataDir)) && !apps.some((own) => own.app === app) ? [uid] : []));
  const uids = withUids(given, apps.toSorted((a, b) => Number(b.hasData) - Number(a.hasData)), taken);
  if (isDeepStrictEqual(uids, given)) return;
  write(join(REPO, STATE), { ...state, uids });
  git("commit", "-q", "-m", UIDS_GIVEN, "--", STATE);
}

/** Resolves to why it did not work. */
async function getImages(app: string, spec: App) {
  const failure = await download(spec).catch(asFailed);
  if (!failure) await tryWriteDown(app, spec);
  // The box stops its Docker when a drive goes, which is no reason to undo something: see downloadMissing for later.
  return drivesAwaited(app).length > 0 ? null : failure;
}

/** Without what goes back to how the catalog has it: state.json does not have that. */
function withoutNulls({ ingress, egress, mdns, variables, ...rest }: AppPatch): AppPatch {
  const chosen = variablesAfter({}, variables);
  const parts = Object.entries(egress ?? {}).filter(([, part]) => part !== null);
  return { ...rest, ...(ingress && { ingress }), ...(mdns !== undefined && mdns !== null && { mdns }), ...(parts.length > 0 && { egress: Object.fromEntries(parts) }), ...(Object.keys(chosen).length > 0 && { variables: chosen }) };
}

const withFolders = ({ folders: _, ...entry }: AppPatch, folders: Record<string, unknown>): AppPatch => ({
  ...entry,
  ...(Object.keys(folders).length > 0 && { folders: folders as AppPatch["folders"] }),
});

function entryAfter(before: Entry, { running: _, inputs: __, deleteData, ...patch }: AppPatch): NonNullable<Entry> {
  if (deleteData) return {};
  const { folders } = accessAfter({ enabled: before?.enabled ?? false, folders: accessOf(before) }, patch);
  return withFolders(withoutNulls(mergePatch(before ?? {}, patch)), folders);
}

const shouldRun = (app: string, entry: Entry) => (entry?.enabled ?? false) && !isStopped(app);

/** Once the drive is there, its Docker has to start again to get the folder. */
async function startAnew(app: string) {
  if (runsWithout(app) && !isStopped(app)) await halt(specOf(app)).catch((error: unknown) => console.log(`${app}: ${asFailed(error).message}`));
}

/** Makes start and stop take effect now instead of after the build; units of a new app don't exist yet. */
async function setRuntime(app: string, entry: Entry) {
  await startAnew(app);
  if (!shouldRun(app, entry)) await run("systemctl", "stop", specOf(app).target);
  // Not `else`: someone can have started it in the meantime. One that was stopped in the meantime, systemd doesn't start.
  if (shouldRun(app, entry)) await run("systemctl", "start", "--no-block", specOf(app).target);
}

// --- system ---

async function build(commit = "HEAD") {
  // By commit, so what runs is always something git has; a dirty tree never leaks in.
  const source = `git+file://${REPO}?rev=${git("rev-parse", commit)}`;
  const attribute = "nixosConfigurations.box.config.system.build.toplevel";
  const { ok, log } = await run("nix", "build", "--out-link", NEXT, `${source}#${attribute}`);
  if (!ok) throw stepFailed(TROUBLE, log);
  return fs.realpathSync(NEXT);
}

const runningConf = () => readJson<Conf>(join(CURRENT, "etc/erf/apply.json"));

async function platformProblem() {
  // Not CONF: another version can have other units.
  const { platformUnits, dashboardPort } = runningConf();
  const down = Object.entries(platformUnits).find(([unit]) => unitState(unit) !== "active");
  if (down) return down[1];
  // Always: when a reload fails systemd keeps it active, with the old rules, and a next switch forgets that it failed.
  if (!(await run("systemctl", "reload", EGRESS)).ok) return NO_RULES;
  // Over the network everything but this needs someone who is signed in.
  const reachable = await answers(dashboardPort, "/api/session");
  const answersRoot = reachable && (await answers(dashboardPort, "/api/apps", 5000, ADMIN_SOCKET));
  return answersRoot ? null : "the dashboard stopped answering";
}

async function switchTo(system: string, isCounted: boolean) {
  for (const path of LEFTOVERS) fs.rmSync(path, { force: true });
  // A line has the date of its system, which changes when Nix saves space there. NixOS then makes it again, with new tries.
  const started = startedSystems();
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
  stopCounting(isCounted ? started.filter((one) => one !== system) : [...started, system]);
  // Not the exit code: it is non-zero when any app fails and zero when a failed app is being restarted.
  if (fs.realpathSync(CURRENT) !== system) throw stepFailed(TROUBLE, log);
  const problem = await wait(platformProblem, PLATFORM_TIMEOUT);
  if (problem) throw stepFailed(problem, log);
}

const switchBack = (job: Job) => switchTo(job.system, !job.hasStarted && !hasStarted(job.system));

/** The menu has this line from the next switch on. Until then the system is one of the last ten. */
async function keepBeforeUpdate(system: string) {
  fs.mkdirSync(dirname(BEFORE_UPDATE), { recursive: true });
  // Without the second, the menu has ten of these as well.
  for (const args of [["--set", system], ["--delete-generations", "old"]]) {
    const { ok, log } = await run("nix-env", "-p", BEFORE_UPDATE, ...args);
    // Not worth undoing an update that works.
    if (!ok) return console.log(`the start menu does not keep the system from before the update: ${log}`);
  }
}

const serviceOf = ({ target }: App) => target.replace(/target$/, "service");

/** `docker compose up` said since then that a part is not healthy. The service would try again, for as long as it takes. */
function hasFailed(app: App, since: number) {
  const service = serviceOf(app);
  const ended = output("systemctl", "show", "-p", "InactiveEnterTimestamp", "--timestamp=unix", "--value", service);
  return ["auto-restart", "failed"].includes(unitProperty(service, "SubState")) && Number(ended.slice(1)) >= since;
}

const isUp = async (app: App) => unitState(serviceOf(app)) === "active" && (await works(app));

/** At the box itself: what the router and others know of the name is not up to this. */
async function addressFailure(address: string) {
  const isThere = async () => (await run("curl", "-sSf", "-m", "10", "-o", "/dev/null", "--resolve", `${address}:443:127.0.0.1`, `https://${address}/`)).ok;
  return (await wait(async () => ((await isThere()) ? null : "no answer"), 60)) ? new Failed("the box doesn't answer at its new address") : null;
}

/** Only for a change of this: were it part of the platform, no other change could be made while it is broken, nor could it be turned off. */
const homeDnsFailure = async () =>
  (await wait(async () => (unitState("erf-home-dns.service") === "active" ? null : "no answer"), 30)) ? new Failed("the box can't answer DNS for the home") : null;

async function appFailure(id: string, app: App, entry: Entry, since: number): Promise<Failed | null> {
  const { target, slice } = app;
  const failure = (reason: string) =>
    new Failed(reason, output("journalctl", "--namespace=+erf-apps", "-q", "-n", "40", "-o", "cat", `--since=@${since}`, `_SYSTEMD_SLICE=${slice}`));
  if (!shouldRun(id, entry)) {
    await run("systemctl", "stop", target);
    const problem = await wait(async () => (unitState(target) === "active" ? "active" : null), APP_TIMEOUT);
    return problem ? failure("the app didn't stop") : null;
  }
  await startAnew(id);
  // Until its service is done, which has a time limit of its own.
  if (!hasFailed(app, since)) await run("systemctl", "start", target, serviceOf(app));
  const isHopeless = async () => hasFailed(app, since) || (await restarts(app)) >= HOPELESS_RESTARTS;
  await wait(async () => (isStopped(id) || (await isUp(app)) || (await isHopeless()) ? null : "unhealthy"), APP_TIMEOUT);
  // Without a page nothing says that it goes on, once Docker has started it.
  const before = app.port === undefined && (await isUp(app)) ? await restarts(app) : null;
  if (before !== null) await sleep(CRASHES_IN);
  const hasCrashed = before !== null && (await restarts(app)) > before;
  // Someone who stops it meanwhile must not undo an update with that.
  if (isStopped(id) || (!hasCrashed && (await isUp(app)))) return null;
  if ((await missingImages(app)).length > 0) return failure("the app needs to be downloaded again; stop it, then start it");
  const isCrashing = hasCrashed || unitState(serviceOf(app)) !== "active" || (await restarts(app)) > 1;
  return failure(isCrashing ? "the app keeps crashing" : "the app started but doesn't respond");
}

type Change = { app: string; before: Entry; wanted: AppPatch; message: string; /** Nothing about the app itself changes. */ settingOnly: boolean; /** What it can reach, or who can open it. */ network: boolean; /** Not in git. */ running?: boolean; wasStopped: boolean; /** The shared folders in which it can do less, by name. */ taken: string[]; /** With the secret variables. Never to be logged, or written anywhere but by inputs.ts. */ inputs?: InputValues; /** Nothing else changes, so there is nothing to build. */ inputsOnly: boolean };

/** The app gets what someone entered when it starts. One that is being installed starts after the build. */
async function startAgain(app: string, before: Entry) {
  if (shouldRun(app, before)) await run("systemctl", "restart", "--no-block", serviceOf(specOf(app)));
}

/**
 * Ends all of an app: a program with a file open would go on writing in it. And it stays off for as long as the system that
 * runs would give it back what was taken away, also when that system starts again.
 */
async function cutOff(app: string, folders: Record<string, unknown>) {
  if (!hasMore(app, folders)) return halt(specOf(app));
  keepOff(app);
  // Those too: apps that share a folder can hand each other files that they have open.
  const others = sharingWith(app);
  const failures = await Promise.all([app, ...others].map((one) => halt(specOf(one)).then(() => null, asFailed)));
  for (const one of others) if (!fs.existsSync(join(TAKEN, one)) && !isBeingRestored(one)) await setRuntime(one, { enabled: true });
  const failure = failures.find((failure) => failure !== null);
  if (failure) throw failure;
}
/** The other apps that share a folder with it in the system that runs, or with one that does. */
function sharingWith(app: string): string[] {
  const apps = appsNow();
  const idsOf = (one: string) => Object.values(foldersIn(apps[one]?.access)).flatMap((value) => (accessIn(value) ? [idIn(accessIn(value)!)] : []));
  const more = (found: string[]): string[] => {
    const ids = found.flatMap(idsOf);
    const all = [...found, ...Object.keys(CONF.apps).filter((one) => !found.includes(one) && idsOf(one).some((id) => ids.includes(id)))];
    return all.length > found.length ? more(all) : all;
  };
  return more([app]).slice(1);
}
/** Whether the system that runs gives it more than this. */
const hasMore = (app: string, folders: Record<string, unknown>) => takenAway(accessNow(app), folders).length > 0;
function keepOff(app: string) {
  const list = join(specOf(app, runningConf()).compose, "folders");
  if (!fs.existsSync(list)) return;
  fs.mkdirSync(TAKEN, { recursive: true, mode: 0o700 });
  fs.writeFileSync(join(TAKEN, app), fs.readFileSync(list), { flush: true });
  syncDir(TAKEN);
}

/** Right after the start, before any app: an older system can still have what was taken away since. */
function keepTaken() {
  dropTaken();
  const using = Object.entries(appsNow()).flatMap(([app, { access }]) => (Object.keys(foldersIn(access)).length > 0 ? [app] : []));
  if (using.length === 0) return;
  const { apps } = stateAt("HEAD");
  for (const app of using) if (hasMore(app, accessOf(apps[app]))) keepOff(app);
}

/** Once another system runs, that has another list. */
function dropTaken() {
  const { apps } = runningConf();
  for (const app of fs.existsSync(TAKEN) ? fs.readdirSync(TAKEN) : []) {
    const [taken, list] = [join(TAKEN, app), join(apps[app]?.compose ?? "", "folders")];
    if (!fs.existsSync(list) || !fs.readFileSync(list).equals(fs.readFileSync(taken))) fs.rmSync(taken);
  }
}

/** Its access once the change is undone. */
const leftOf = ({ before, wanted, taken }: Change) => (taken.length > 0 ? foldersInBoth(accessOf(before), accessOf(wanted)) : accessOf(before));

async function undo(changes: Change[], failures: Map<string, Failed>) {
  for (const change of changes) {
    const { app, before, message, settingOnly, running, wasStopped, taken, inputs } = change;
    const failure = failures.get(app);
    if (!failure) continue;
    // What was taken away stays away, and so the app stays off: it doesn't work like that, or the box couldn't do it.
    const left = leftOf(change);
    commit(app, taken.length > 0 ? withFolders(before ?? {}, left) : before, `Revert "${message}"\n\n${failure.message}`);
    if (taken.length > 0) setStopped(app, true);
    else if (running !== undefined && before?.enabled) setStopped(app, wasStopped);
    if (inputs) takeBack(app, specOf(app));
    // Also when giving it back failed: until the switch, the system can still have it from before it was taken away.
    if (taken.length > 0 || hasMore(app, left)) await cutOff(app, left).catch((error: unknown) => console.log(`${app} may still run: ${error}`));
    else if (!settingOnly) await setRuntime(app, before);
    if (inputs) await startAgain(app, before);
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
  // Not after the downloads: stopping an app, or taking a folder away, should not wait for another one's.
  for (const { app, wanted, taken } of changes) {
    if (taken.length > 0) await cutOff(app, accessOf(wanted));
    // It gets back what was taken away, and its Docker has to start for the download.
    else fs.rmSync(join(TAKEN, app), { force: true });
  }
  for (const { app, wanted, settingOnly } of changes) if (!settingOnly && !shouldRun(app, wanted)) await setRuntime(app, wanted);

  const after = changes.reduce((state, { app, wanted }) => withEntry(state, app, wanted), stateAt("HEAD"));
  const missing = await failuresOf(changes, async (change) => {
    const { app, wanted, settingOnly, taken } = change;
    return makeOnDrives(change, after) ?? (shouldRun(app, wanted) && !settingOnly && taken.length === 0 ? getImages(app, specOf(app)) : null);
  });
  const ready = changes.filter(({ app }) => !missing.has(app));
  // Only an interrupted attempt has anything to undo here.
  await undo(changes, missing);
  if (ready.length === 0 && git("rev-parse", "HEAD") === job.commit) return missing;

  // From here on: an app that waited for its image may have failed during the download.
  const since = now();
  for (const { app, wanted, message, settingOnly, taken, inputs } of ready) {
    if (inputs) enter(app, specOf(app), inputs);
    commit(app, wanted, message);
    // After the switch, which takes the folder out.
    if (!settingOnly && taken.length === 0) await setRuntime(app, wanted);
  }
  // One that didn't work before may need what it gets now, and more time than this.
  const working = await Promise.all(ready.map(async ({ app, network }) => network && (await isUp(specOf(app)))));
  const isSameSystem = changes.every(({ inputsOnly }) => inputsOnly);
  const home = changes.some(({ app, before, wanted }) => Object.hasOwn(CONF.apps, app) && specOf(app).vm && !before?.enabled !== !wanted.enabled) ? await homeNow() : null;
  // For the start of the bridge, when there is no network to see that by.
  if (home && home.card !== HOME_BRIDGE) fs.writeFileSync("/var/lib/erf/bridge", fs.readFileSync(`/sys/class/net/${home.card}/address`), { flush: true });
  if (!isSameSystem) await switchTo(await build(), !job.hasStarted);
  const lost = home && (await wait(() => homeProblem(home), 60));
  if (lost) throw new Failed("with this change the box lost its place on the home network", lost);
  // Not sooner: it can need what it may reach from now on to start with what someone entered.
  for (const { app, before, inputs } of ready) if (inputs) await startAgain(app, before);
  const unhealthy = await failuresOf(ready, async (change) =>
    change.wanted.address
      ? addressFailure(change.wanted.address)
      : change.wanted.homeDns
      ? homeDnsFailure()
      : change.wanted.drive
      ? driveFailure(change.app)
      : change.settingOnly && !working[ready.indexOf(change)]
      ? null
      : // With another shared folder it can be refused.
        ((shouldRun(change.app, change.wanted) && refusal(specOf(change.app, runningConf()))) || appFailure(change.app, specOf(change.app), change.wanted, since)),
  );
  if (unhealthy.size > 0) {
    await undo(changes, unhealthy);
    if (!isSameSystem) await switchTo(await build(), !job.hasStarted);
    // What exited because it could not reach something does not always come back by itself.
    for (const { app, before, network } of ready) if (network && unhealthy.has(app)) await startAgain(app, before);
  }
  return new Map([...missing, ...unhealthy]);
}

/** Back to the system from before the job. Throws, leaving INFLIGHT, when that fails: the service tries again. */
async function rollBack(changes: Change[], job: Job, cause: Failed): Promise<Map<string, Failed>> {
  const failures = new Map(changes.map(({ app }) => [app, cause]));
  await undo(changes, failures)
    .then(() => switchBack(job))
    .then(async () => {
      // That system can have it too, from before it was taken away.
      for (const change of changes) if (change.taken.length > 0 || hasMore(change.app, leftOf(change))) await cutOff(change.app, leftOf(change));
    })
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

const subjectOf = ({ version, lines, files, app }: Pick<Wanted, "version" | "lines" | "files" | "app">) =>
  files ? `box: app ${app}` : lines ? `box: versions of apps${app ? `: ${app} ${version}` : ""}` : `box: erf ${version}`;
/** The folders of apps that were pushed since then, also when that was undone. */
const pushedSince = (commit: string) => unique(git("log", "--format=%s", `${commit}..HEAD`).split("\n").flatMap((subject) => /^box: app ([a-z0-9]+)$/.exec(subject)?.[1] ?? [])).map((app) => `apps/${app}`);
/** Not just whether there is a new commit: the admin can make one as well. */
const isCommitted = ({ commit }: Job, wanted: Wanted) =>
  git("log", "--format=%s", `${commit}..HEAD`).split("\n").includes(subjectOf(wanted));

const subjectAt = (commit: string) => git("log", "-1", "--format=%s", commit);

const changedIn = (commit: string) => git("show", "-m", "--first-parent", "--format=", "--name-only", commit).split("\n").filter(Boolean);
/** See writeDown and giveUids: what runs then is not made of the newest commit. */
const isOnlyNoted = (commit: string) => subjectAt(commit) === UIDS_GIVEN || changedIn(commit).every(isImages);
const isImages = (file: string) => /^apps\/[a-z0-9]+\/images\.json$/.test(file);

/** An update, one that was undone, or a change to an app. */
const isOwnCommit = (commit: string) =>
  /^(Revert ")?box: app /.test(subjectAt(commit)) || changedIn(commit).every((file) => file === STATE || file === APPS_LOCK || isImages(file) || (file === LOCK && /^(Revert ")?box: erf /.test(subjectAt(commit))));

const erfAt = (commit: string): string => {
  const { nodes, root } = JSON.parse(git("show", `${commit}:${LOCK}`));
  return nodes[nodes[root].inputs.erf].locked.narHash;
};
/** A system keeps the sources that it was made of; see flake.nix. */
const sourcesOf = (system: string) => output("nix", "path-info", "--json", ...fs.readFileSync(join(system, "extra-dependencies"), "utf8").split(/\s+/).filter(Boolean));

/** Whether `system` has the same erf as git, and an app that was updated since: its data is of the newer version. */
function isBeforeAppUpdate(system: string) {
  const kept = keptPaths().map((path) => readJson<Kept>(path)).filter(({ hasImages, isPushed }) => hasImages || isPushed);
  const first = kept.find(({ copies }) => oldestOf(copies).length > 0);
  return first !== undefined && sourcesOf(system).includes(erfAt("HEAD")) && git("rev-list", `${first.commit}..HEAD`).split("\n").filter(Boolean).every(isOwnCommit);
}

/**
 * The commit that `system` was made of, and the version that came after it. Null when that is not all that came after it:
 * then someone changed the box itself, and has to decide about that.
 */
async function beforeUpdate(system: string): Promise<{ commit: string; version: string } | null> {
  const sources = sourcesOf(system);
  const latest = erfAt("HEAD");
  if (sources.includes(latest)) return null;
  const commits = git("rev-list", "--first-parent", "HEAD").split("\n");
  // One by one: the first commits of a box have no version at all.
  const end = commits.findIndex((commit) => !isOwnCommit(commit) || sources.includes(erfAt(commit)));
  if (end < 0 || !sources.includes(erfAt(commits[end]!))) return null;
  const update = commits.slice(0, end).find((after) => subjectAt(after).startsWith(subjectOf({ version: "" })) && erfAt(after) === latest);
  if (!update) return null;
  // What runs can be of before the box wrote something down. Mostly it is, and a build takes long: so that one first.
  const others = commits.slice(end);
  const possible = others.slice(0, others.findIndex((commit) => !isOnlyNoted(commit)) + 1).toReversed();
  // Someone can have changed the box itself before the update, and the box went back over that too.
  for (const commit of possible) if ((await build(commit).catch(asFailed)) === system) return { commit, version: subjectAt(update).slice(subjectOf({ version: "" }).length) };
  return null;
}

/** Whether the version in git used up its tries and the box started an older system. */
function hasGoneBack() {
  const [wanted, ...running] = [join(PROFILES, "system"), CURRENT, BOOTED].map((path) => fs.realpathSync(path)) as [string, string, string];
  return !running.includes(wanted) && isUsedUp(wanted);
}

/**
 * When the version in git used up its tries and the box started an older system: the job that makes that one the box's
 * own again. It takes the place of `job`, whose requests it makes after that.
 */
async function goingBack(job: Job | null): Promise<Job | null> {
  if (job?.wentBack || !hasGoneBack()) return null;
  const [wanted, system] = [join(PROFILES, "system"), CURRENT].map((path) => fs.realpathSync(path)) as [string, string];
  // Told once for each start.
  const told = `update-${bootId()}`;
  if (fs.existsSync(join(STATUS, `${told}.json`))) return null;

  const failed = fs.existsSync(FAILED_START) ? readJson<{ system: string; reason: string }>(FAILED_START) : null;
  const reason = failed?.system === wanted ? `${NOT_STARTED}: ${failed.reason}` : NOT_STARTED;
  console.log(`${reason} (${wanted}), so it went back to ${system}`);
  const before = await beforeUpdate(system);
  if (!before && !job && isBeforeAppUpdate(system)) {
    // This erf starts, as it just did, and git has the versions that go with the data of the apps.
    await switchTo(wanted, false);
    stopCounting([wanted], /\+/);
    fs.rmSync(FAILED_START, { force: true });
    await release();
    process.exit();
  }
  if (!before) {
    // Else it says so itself, when it is undone.
    if (!job?.update || !isOfErf(job.update)) {
      const version = readJson<{ version?: string | null }>(join(wanted, "etc/erf/apply.json")).version ?? undefined;
      setStatus({ id: told, state: "reverted", version, reason });
      fs.rmSync(FAILED_START, { force: true });
    }
    return null;
  }

  const { commit: base, version } = before;
  const { requests = [] } = job ?? {};
  const update = job?.update && isOfErf(job.update) ? job.update : undefined;
  if (job?.update?.app) tellUpdate(job.update, { state: isCommitted(job, job.update) ? "reverted" : "failed", reason });
  const isSame = update?.version === version;
  if (job) await recover();
  if (update && !isSame) {
    const why = job!.undoing?.reason ?? "the box didn't start with the version that it had";
    setStatus({ id: update.id, version: update.version, state: isCommitted(job!, update) ? "reverted" : "failed", reason: why });
  }
  // They are made again, and what is in git has to be how it was before them.
  if (job && !update) for (const { app } of requests) commit(app, entryOf(stateAt(job.commit), app), `${app}: undone, to be tried again on the version from before`);
  const next: Job = {
    ...newJob(requests),
    commit: base,
    system,
    hasStarted: true,
    update: { id: isSame ? update.id : told, version, source: "", by: isSame ? update.by : "box", healthy: update?.healthy ?? [] },
    copies: oldestOf([...keptSince(base).flatMap(({ copies }) => copies), ...(job?.copies ?? [])]),
    undoing: { reason, log: "", isStuck: false },
    wentBack: true,
  };
  write(INFLIGHT, next);
  return next;
}

/** The version of what runs, with what people changed in apps since. If that doesn't work: what runs, and nothing else. */
async function catchUp({ commit, system, attempt }: Job) {
  // Nor does what was taken away come back with an older system.
  const { apps, folders, drives } = stateAt("HEAD");
  const lostSome = Object.keys(CONF.apps).filter((app) => hasMore(app, accessOf(apps[app])));
  for (const app of lostSome) await cutOff(app, accessOf(apps[app]));
  const withChanges = async () => {
    if (attempt > ATTEMPTS) throw new Failed(TROUBLE, `interrupted ${ATTEMPTS} times`);
    await switchTo(await build(), false);
  };
  const failure = await withChanges().then(() => null, asFailed);
  if (!failure) return;
  console.log(`not with what changed in apps since: ${failure.message}\n${failure.log}`);
  // First: when this fails as well, for instance without the data disk, the changes are not why.
  await switchTo(system, false);
  const then = stateAt(commit);
  const { folders: _, drives: __, ...rest } = then;
  const kept = Object.entries(then.apps).map(([app, entry]) => [app, entry.enabled ? withFolders(entry, foldersInBoth(accessOf(entry), accessOf(apps[app]))) : entry]);
  // Of the shared folders there are now: one without its line is lost to people, with all files in it.
  const next = { ...rest, ...(folders && { folders }), ...(drives && { drives }), apps: Object.fromEntries(kept) };
  // Also the images, or git would have something else than what runs, below a commit that is about more than images.
  const images = git("diff", "--no-renames", "--name-only", commit, "HEAD").split("\n").filter(isImages);
  if (images.length > 0) git("restore", "-q", "-s", commit, "-SW", "--", ...images);
  write(join(REPO, STATE), next);
  const files = [STATE, ...images];
  if (git("status", "--porcelain", "--", ...files) !== "") git("commit", "-q", "-m", `${CHANGES_DROPPED}\n\n${failure.message}`, "--", ...files);
  if (isDeepStrictEqual(next, then)) return;
  // What runs still has it, so those apps would stay off. When this doesn't work they do.
  const problem = await build().then((made) => switchTo(made, false)).then(() => null, asFailed);
  if (problem) console.log(`apps from which a folder was taken away stay off: ${problem.message}\n${problem.log}`);
}

/** Those that `conf` has, without what it refuses and so leaves off: a security update must not wait for them. */
const accepted = (apps: string[], conf: Conf) => apps.filter((app) => Object.hasOwn(conf.apps, app) && !refusal(specOf(app, conf)));

async function checkAll(apps: string[], failureOf: (app: string) => Promise<Failed | null>, whichOne = (app: string) => `${app}: `) {
  const failures = await Promise.all(apps.map((app) => failureOf(app).catch(asFailed)));
  const index = failures.findIndex(Boolean);
  if (index >= 0) throw new Failed(`${whichOne(apps[index]!)}${failures[index]!.message}`, failures[index]!.log);
}

/** What it runs, and how: settings can make an app change its data too. */
const partsOf = (app: App) => (refusal(app) ? null : fs.readFileSync(join(app.compose, "compose.json"), "utf8"));
/** None of one that is refused. */
const partNames = (app: App) => Object.keys(JSON.parse(partsOf(app) ?? "{}").services ?? {});
const idOf = (app: App) => createHash("sha256").update(String(partsOf(app))).digest("hex");
const copiesOf = ({ id }: Update) => join(COPIES, id);
const keptPaths = () => (fs.existsSync(COPIES) ? jsonFiles(COPIES) : []);

/** Of the updates since `commit`, oldest first. */
function keptSince(commit: string) {
  const commits = [commit, ...git("rev-list", `${commit}..HEAD`).split("\n")];
  return keptPaths()
    .map((path) => ({ path, ...readJson<Kept>(path) }))
    .filter((kept) => commits.includes(kept.commit));
}

/**
 * What each app had before the first of the updates that the box went back over. When that copy is gone, for instance
 * after a restore, one of a later update is no good: its data is of a version between the two.
 */
const oldestOf = (copies: Copy[]) =>
  copies
    .filter(({ app, copy, madeBy }) => Object.hasOwn(CONF.apps, app) && madeBy === idOf(specOf(app)) && fs.existsSync(copy))
    .filter(({ app }, index, all) => all.findIndex((other) => other.app === app) === index);

async function dropCopies(dir: string) {
  for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) await drop(join(dir, name));
  fs.rmSync(dir, { recursive: true, force: true });
}

/** Whether a copy of its data goes with images that nothing else uses. */
const hasOldImages = (app: string) => keptPaths().some((path) => { const { hasImages, copies } = readJson<Kept>(path); return hasImages && copies.some((copy) => copy.app === app); });
const pruneApp = async (app: string, spec: App) => (hasOldImages(app) ? undefined : prune(spec));
/** Its copies go after it, in tidyCopies. */
async function dropKept(path: string, isBusy: boolean) {
  const { hasImages, copies } = readJson<Kept>(path);
  fs.rmSync(path);
  // Not during an update, which can have new ones that nothing uses yet. They go with the next change to the app.
  if (hasImages && !isBusy) for (const { app } of copies) if (Object.hasOwn(CONF.apps, app)) await pruneApp(app, specOf(app));
}

/** Never those of `job`. Without a file beside them, copies are of an update that was undone or cut off. */
async function tidyCopies(job?: Job) {
  const inUse = [...(job?.copies ?? []).map(({ copy }) => dirname(copy)), ...(job?.update ? [copiesOf(job.update)] : [])];
  const isFree = (dir: string) => !inUse.includes(dir);
  const dropLoose = async () => {
    const dirs = fs.existsSync(COPIES) ? fs.readdirSync(COPIES, { withFileTypes: true }).filter((entry) => entry.isDirectory()) : [];
    const loose = dirs.map(({ name }) => join(COPIES, name)).filter((dir) => isFree(dir) && !fs.existsSync(`${dir}.json`));
    for (const dir of loose) await dropCopies(dir);
  };
  const isOld = (path: string) => isClockSet() && Number(/(\d+)\.json$/.exec(path)?.[1]) < now() - KEEP_REPLACED_DAYS * 86_400;
  const isFull = () => {
    const { bavail, bsize } = fs.statfsSync(COPIES);
    return bavail * bsize < MIN_FREE;
  };
  const kept = keptPaths().filter((path) => isFree(path.replace(/\.json$/, "")));
  for (const path of kept.filter(isOld)) await dropKept(path, job !== undefined);
  await dropLoose();
  for (const path of kept.filter((path) => !isOld(path))) {
    if (!isFull()) return;
    console.log(`the data disk is almost full: without the copies of ${basename(path, ".json")}, undoing that update leaves the data of apps as it is`);
    await dropKept(path, job !== undefined);
    await dropLoose();
    // Or the second waits half a minute before anything is freed.
    await run("btrfs", "filesystem", "sync", COPIES);
    await run("btrfs", "subvolume", "sync", COPIES);
  }
}
const tryTidyCopies = (job?: Job) => tidyCopies(job).catch((error: unknown) => console.log(`old copies of apps' data are still there: ${error}`));

/**
 * Right after the start, before any app: when the box went back, the old version of an app must not touch what the new one
 * made of its data. Whether that has to make way is for goingBack to find out, which takes longer.
 */
function hold() {
  const job = fs.existsSync(INFLIGHT) ? latest() : null;
  if (!hasGoneBack() || (job?.wentBack && job.isDataBack)) return;
  const kept = keptPaths().flatMap((path) => readJson<Kept>(path).copies);
  fs.mkdirSync(HELD, { recursive: true });
  for (const { app } of oldestOf([...kept, ...(job?.copies ?? [])])) fs.writeFileSync(join(HELD, app), "");
}

async function release() {
  if (!fs.existsSync(HELD)) return;
  fs.rmSync(HELD, { recursive: true });
  await run("systemctl", "start", "--no-block", "multi-user.target");
}

async function snapshot(from: string, to: string, ...options: string[]) {
  const { ok, log } = await run("btrfs", "subvolume", "snapshot", ...options, from, to);
  if (!ok) throw stepFailed(TROUBLE, log);
}

/**
 * A new version of an app can change its data in a way that the old one can't read. Also of apps that are stopped, as
 * they may be started before the box goes back. Only once: after this the new versions may have run.
 */
async function copyData(job: Job, wanted: Update, next: Conf) {
  if (job.copies) return;
  await tryTidyCopies(job);
  await dropCopies(copiesOf(wanted));
  // Not those that the new version refuses: they don't run there.
  const isOther = (app: string) => accepted([app], next).length > 0 && partsOf(specOf(app)) !== partsOf(specOf(app, next));
  // Of one app any file can be another one, also what makes its settings.
  const changing = isOfErf(wanted) ? Object.keys(CONF.apps).filter(isOther) : wanted.healthy;
  const apps = changing.filter((app) => fs.existsSync(specOf(app).dataDir));
  if (apps.length === 0) return;
  const copies = apps.map((app): Copy => ({ app, data: specOf(app).dataDir, copy: join(copiesOf(wanted), app), time: now(), madeBy: idOf(specOf(app)) }));
  fs.mkdirSync(copiesOf(wanted), { recursive: true, mode: 0o700 });
  await checkAll(apps, async (app) => {
    await halt(specOf(app));
    await snapshot(specOf(app).dataDir, join(copiesOf(wanted), app), "-r");
    return null;
  });
  write(INFLIGHT, { ...job, copies });
}

/** The copy stays, so this can always be done again. What the app has now is kept for a week, see dropOldWork in backup.ts. */
async function putBack({ app, data, copy, time }: Copy) {
  // Or it makes new containers at its next try.
  await run("systemctl", "stop", serviceOf(specOf(app)));
  await forget(specOf(app));
  const next = `${copy}.next`;
  await drop(next);
  await snapshot(copy, next);
  const replaced = join(WORK, "replaced", `${app}-${now()}`);
  fs.mkdirSync(dirname(replaced), { recursive: true });
  move([...(fs.existsSync(data) ? [[data, replaced] satisfies Move] : []), [next, data]]);
  // An app that failed because its limit was reached could not write in the old version either.
  if (fs.existsSync(replaced)) await leaveLimit(replaced, specOf(app).uid);
  console.log(`${app} has its data of ${new Date(time * 1000).toISOString()} again. What it had until now is in ${replaced} for ${KEEP_REPLACED_DAYS} days`);
}

/** False when nothing changes with it. */
function commitApps(wanted: Wanted) {
  const { app, lines, files } = wanted;
  const path = files ? `apps/${app}` : APPS_LOCK;
  if (files) {
    fs.mkdirSync(join(REPO, path), { recursive: true });
    for (const name of OWN_FILES) {
      fs.rmSync(join(REPO, path, name), { recursive: true, force: true });
      fs.writeFileSync(join(REPO, path, name), files[name]!, { flush: true });
    }
  } else write(join(REPO, path), Object.fromEntries(Object.entries({ ...lockAt("HEAD"), ...lines }).toSorted(([a], [b]) => (a < b ? -1 : 1))));
  git("add", "--", path);
  if (git("status", "--porcelain", "--", path) === "") return false;
  git("commit", "-q", "-m", subjectOf(wanted), "--", path);
  return true;
}

/** Why the version of the box that is ready can't have this app as someone wants it, if so. */
function whyNot(app: string, { apps, broken }: Conf) {
  if (broken[app]) return new Failed(broken[app]);
  return Object.hasOwn(apps, app) ? refusal(apps[app]!) : new Failed(TROUBLE, `there is no ${app} in the new system`);
}

/** All or nothing: a version of the platform has one version of every app. */
async function update(job: Job, wanted: Update) {
  const { version, source, healthy, app } = wanted;
  if (job.attempt > ATTEMPTS) throw new Failed(TROUBLE, `interrupted ${ATTEMPTS} times`);
  // Nix doesn't write it in one go, and git doesn't sync the others, so a power cut can leave half of it.
  git("checkout", "-q", "HEAD", "--", ...filesAt("HEAD", [LOCK, APPS_LOCK, ...(wanted.files ? [`apps/${app}`] : [])]));
  if (!isOfErf(wanted)) {
    if (!isCommitted(job, wanted) && !commitApps(wanted)) return;
    if (wanted.files) giveUids();
  } else if (!isCommitted(job, wanted)) {
    const { ok, log } = await run("systemd-run", ...LIMITED, "/bin/sh", "-c", LOCK_SOURCE, source, REPO);
    if (!ok) throw stepFailed(DOWNLOAD_FAILURES.find(([sign]) => sign.test(log))?.[1](version) ?? `couldn't download version ${version}`, log);
    if (git("status", "--porcelain", "--", LOCK) === "") return;
    git("commit", "-q", "-m", subjectOf(wanted), "--", LOCK);
  }
  const system = await build();
  const next = readJson<Conf>(join(system, "etc/erf/apply.json"));
  const problem = app === undefined ? null : whyNot(app, next);
  if (problem) throw problem;
  const apps = app === undefined ? accepted(healthy, next) : healthy;
  const whichOne = app === undefined ? undefined : () => "";
  await checkAll(apps, (app) => getImages(app, specOf(app, next)), whichOne);
  await copyData(job, wanted, next);
  const since = now();
  await switchTo(system, isOfErf(wanted) || !job.hasStarted);
  await checkAll(apps, (app) => appFailure(app, specOf(app, next), ACTIONS.install, since), whichOne);
}

const bootId = () => fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();

/** Whether the box started with another kernel, or drivers for it, than the running system has. */
const needsRestart = () =>
  ["kernel", "initrd", "kernel-modules"].some((part) => {
    const [booted, current] = [BOOTED, CURRENT].map((system) => fs.realpathSync(join(system, part)));
    return booted !== current;
  });

/** The job goes on in afterRestart, or with undoing it. */
async function restart(job: Job) {
  // Requests are in memory, so from here on nobody can make another one.
  await run("systemctl", "stop", "erf-dashboard.service");
  try {
    // Not an interruption, so the attempts start again.
    for (const path of appUpdates()) {
      const id = basename(path, ".json");
      try {
        const { app, update } = parseRequest(readSpooled(path).text, (id) => Object.hasOwn(CONF.apps, id));
        if (REQUEST_ID.test(id)) setStatus({ id, app, patch: { update }, state: "failed", reason: "the box had to restart first; try again" });
      } catch (error) {
        // Nothing that the dashboard leaves there may keep a new kernel out.
        console.log(`ignoring ${id}: ${error}`);
      }
    }
    const next = { ...job, attempt: 0, restarting: { system: fs.realpathSync(CURRENT), boot: bootId() } };
    if (!(await claim((requests) => ({ ...next, requests: [...job.requests, ...requests] })))) write(INFLIGHT, next);
    const { ok, log } = await run("systemctl", "reboot");
    if (!ok) throw new Error(`the box does not restart: ${log}`);
  } catch (error) {
    // Tried again by systemd, with pauses. Meanwhile people need the dashboard.
    await run("systemctl", "start", "--no-block", "erf-dashboard.service");
    throw error;
  }
}

async function afterRestart({ attempt }: Job, system: string, healthy: string[]) {
  if (attempt > ATTEMPTS) throw new Failed(TROUBLE, `interrupted ${ATTEMPTS} times`);
  // It used up its tries, or someone chose another one in the start menu.
  if (fs.realpathSync(BOOTED) !== system) throw new Failed(NOT_STARTED);
  const problem = await wait(platformProblem, PLATFORM_TIMEOUT);
  if (problem) throw new Failed(problem);
  const apps = accepted(healthy, CONF);
  // They all start at once, without the order that Compose keeps, so on a slow box some need a few tries of their own.
  await wait(async () => ((await Promise.all(apps.map((app) => isStopped(app) || isUp(specOf(app))))).every(Boolean) ? null : "starting"), APP_TIMEOUT);
  const since = now();
  await checkAll(apps, (app) => appFailure(app, specOf(app), ACTIONS.install, since));
}

/** Shows with the app. Returns whether there was something to tell. */
const tellRefusal = (app: string, spec: App) => tellReason(app, refusal(spec)?.message ?? lostFolder(app) ?? undefined, ACTIONS.start);

function tellReason(app: string, reason: string | undefined, patch: AppPatch) {
  const id = `refused-${app}`;
  const file = join(STATUS, `${id}.json`);
  const isTold = fs.existsSync(file) && readJson<ApplyStatus>(file).reason === reason;
  if (reason && !isTold) setStatus({ id, state: "failed", app, patch, reason });
  if (!reason) fs.rmSync(file, { force: true });
  return reason !== undefined;
}

async function undoUpdate(job: Job, wanted: Update, { message }: Failed) {
  const { healthy } = wanted;
  // Their next try would come in between, and Compose does not like being interrupted.
  const running = healthy.filter((app) => Object.hasOwn(CONF.apps, app));
  const failing = running.map((app) => serviceOf(specOf(app))).filter((unit) => unitState(unit) !== "active");
  if (failing.length > 0) await run("systemctl", "stop", ...failing);
  // Also when it went back: apps can have got another version since, and their data of before comes back as well.
  const paths = [LOCK, APPS_LOCK, ...pushedSince(job.commit)];
  const files = unique([job.commit, "HEAD"].flatMap((commit) => filesAt(commit, paths)));
  // After a power cut git has it already, but not the files or the index: git doesn't sync those.
  git("reset", "-q", "HEAD", "--", ...files);
  // An app that came since is no reason to undo what else people changed, and has no data of before.
  const since = job.wentBack ? Object.entries(lockAt("HEAD")).filter(([app]) => !Object.hasOwn(CONF.apps, app)) : [];
  git("restore", "-q", "-s", job.commit, "-SW", "--", ...files);
  if (since.length > 0) {
    write(join(REPO, APPS_LOCK), { ...lockAt(job.commit), ...Object.fromEntries(since) });
    git("add", "--", APPS_LOCK);
  }
  if (git("status", "--porcelain", "--", ...files) !== "") git("commit", "-q", "-m", `Revert "${subjectOf(wanted)}"\n\n${message}`, "--", ...files);
  // A switch can fail after it set the profile, which is where `erf boxes deploy` goes back to.
  const isBack = [CURRENT, join(PROFILES, "system")].every((path) => fs.realpathSync(path) === job.system);
  // Before the switch, or the old version would start on the new data. After a power cut in between, the new one can have
  // started on the old data.
  if (!job.isDataBack || !(isBack || job.wentBack)) {
    await tryTidyCopies(job);
    for (const copy of job.copies ?? []) await putBack(copy);
  }
  // Before the rest, which can fail and be tried again while people use the apps: what they enter then has to stay.
  if (job.copies) write(INFLIGHT, { ...latest(), isDataBack: true });
  fs.rmSync(HELD, { recursive: true, force: true });
  if (job.wentBack) {
    // The version from before runs already, and a switch that fails doesn't start what putBack stopped.
    await run("systemctl", "start", "--no-block", "multi-user.target");
    return catchUp(job);
  }
  if (!isBack || (await platformProblem())) await switchBack(job);
  // Without a switch, nothing else starts what copyData or putBack stopped.
  await run("systemctl", "start", "--no-block", "multi-user.target");
  // After a restart CONF is that of the version that is being undone.
  const conf = runningConf();
  // The images can be gone too, see forget in realm.ts.
  const check = async (app: string, spec: App) => (await getImages(app, spec)) ?? appFailure(app, spec, ACTIONS.install, now());
  const failures = await Promise.all(healthy.filter((app) => !isStopped(app)).map((app) => check(app, specOf(app, conf)).catch(asFailed)));
  for (const failure of failures) if (failure) console.log(`after undoing the update: ${failure.message}`);
}

type Outcome = Pick<ApplyStatus, "state" | "reason" | "log" | "code" | "dataFrom">;
/** With the app when it is of one, and only in the journal when nobody asked for it. */
function tellUpdate(wanted: Update, outcome: Outcome) {
  const { id, version, app, lines, files, by = null, from = "" } = wanted;
  const { state, reason = "", log } = outcome;
  const failure = state !== "applied" && { failure: { reason, reverted: state === "reverted" } };
  if (lines && app === undefined) {
    if (state !== "applying") console.log(failure ? `not the newer versions of apps: ${reason}\n${log}` : `newer versions of apps that are not installed: ${Object.keys(lines).join(", ")}`);
    return;
  }
  setStatus({ id, ...(app === undefined ? { version } : { app, patch: { update: version }, by: "erf" }), ...outcome });
  if (state === "applying") return;
  const name = app && (appsNow()[app]?.name ?? app);
  if (name === undefined) record({ what: "update", version, by, ...failure });
  else if (files) record({ what: "app-push", app: name, by, ...failure });
  else record({ what: "app-update", app: name, from, version, by, ...failure });
}

async function processUpdate(job: Job, wanted: Update) {
  const { healthy, files } = wanted;
  const isErf = isOfErf(wanted);
  tellUpdate(wanted, { state: "applying" });
  const { undoing, restarting } = job;
  // Started again while the box restarts, or because that failed.
  if (restarting?.boot === bootId()) return restart(job);
  const attempt = async () => {
    if (undoing) throw new Failed(undoing.reason, undoing.log);
    await (restarting ? afterRestart(job, restarting.system, healthy) : update(job, wanted));
  };
  const failure = await attempt().then(() => null, asFailed);
  const hasChanged = isCommitted(job, wanted);
  const why = failure && hasChanged ? (undoing ?? { reason: failure.message, log: failure.log, isStuck: false }) : undefined;
  if (failure && why) {
    // First: once git has the old version again, an interrupted undo looks like an update that worked.
    write(INFLIGHT, { ...latest(), undoing: why });
    await undoUpdate(latest(), wanted, failure).catch((error: unknown) => {
      // Only interruptions count against what changed in apps, see catchUp.
      write(INFLIGHT, { ...latest(), attempt: job.wentBack ? 0 : job.attempt, undoing: { ...why, isStuck: true } });
      throw error;
    });
  }
  // Only once for the same system: when the box starts another one, trying again would go on for ever.
  if (isErf && hasChanged && needsRestart() && restarting?.system !== fs.realpathSync(CURRENT)) return restart({ ...latest(), ...(why && { undoing: why }) });
  if (!failure && isErf) {
    // Not sooner: when this update is undone, the way back is still the system from before the last one.
    if (hasChanged && hasStarted(job.system)) await keepBeforeUpdate(job.system);
    // Not before the restart: undoing the update takes the images of before.
    const conf = runningConf();
    for (const app of accepted(healthy, conf)) await pruneApp(app, specOf(app, conf));
    for (const app of healthy) if (Object.hasOwn(conf.apps, app)) tellRefusal(app, specOf(app, conf));
  }
  if (!failure && files) for (const app of healthy) await pruneApp(app, specOf(app, runningConf()));
  // The download started its Docker.
  if (!isErf) for (const app of healthy) if (isStopped(app)) await leave(specOf(app, runningConf()), false);
  dropTaken();
  const isDropped = job.wentBack && git("log", "--format=%s", `${job.commit}..HEAD`).split("\n").includes(CHANGES_DROPPED);
  const more = isDropped ? ". What was changed in apps after that update is undone too: it didn't work with the version from before" : "";
  if (job.wentBack) fs.rmSync(FAILED_START, { force: true });
  const result = failure && ({ state: hasChanged ? "reverted" : "failed", reason: failure.message + more, log: failure.log } as const);
  const { copies = [] } = latest();
  const dataFrom = Object.fromEntries(copies.map(({ app, time }) => [app, time]));
  tellUpdate(wanted, result ? { ...result, ...(copies.length > 0 && { dataFrom }) } : { state: "applied" });
  if (failure) for (const { path } of keptSince(job.commit)) fs.rmSync(path);
  else if (copies.length > 0) {
    // What someone tries out again and again would fill the disk.
    const older = files ? keptPaths().filter((path) => { const kept = readJson<Kept>(path); return kept.isPushed && kept.copies[0]!.app === wanted.app; }) : [];
    try {
      write(`${copiesOf(wanted)}.json`, { commit: job.commit, copies, ...(files ? { isPushed: true } : !isErf && { hasImages: true }) } satisfies Kept);
      for (const path of older) fs.rmSync(path);
    } catch (error) {
      // Not worth undoing an update that works, which is what trying again ends in.
      console.log(`going back from this update later leaves the data of apps as it is: ${error}`);
    }
  }
  if (job.requests.length > 0) write(INFLIGHT, newJob(job.requests));
  else {
    fs.rmSync(INFLIGHT);
    syncDir(dirname(INFLIGHT));
  }
  // Not sooner: until then the undo can start again, and needs them.
  await tryTidyCopies();
}

/** Null when it is gone, also after a power cut. */
async function deleteSubvolume(path: string): Promise<Failed | null> {
  // Recursive: an app can make subvolumes in it.
  const { ok, log } = fs.existsSync(path) ? await run("btrfs", "subvolume", "delete", "--commit-after", "--recursive", path) : { ok: true, log: "" };
  return ok ? null : new Failed(`its files could not be deleted; the person who set up the box can do that, in ${path}`, log);
}

/** Null when all of it is gone, but its backups. */
async function deleteData(app: string): Promise<Failed | null> {
  const { dataDir, realmDir, secretsFile } = specOf(app);
  if (isBeingRestored(app)) return new Failed(RESTORING_APP);
  await halt(specOf(app));
  const inside = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir).map((name) => join(dir, name)) : []);
  // Or undoing an update would bring it back, without its passwords.
  const copies = inside(COPIES).map((dir) => join(dir, app));
  const replaced = inside(join(WORK, "replaced")).filter((path) => basename(path).replace(/-\d+$/, "") === app);
  for (const path of [dataDir, realmDir, ...copies, ...replaced]) {
    const failure = await deleteSubvolume(path);
    if (failure) return failure;
  }
  forgetRestores(app);
  // Last: without them, data that is still there can't be used.
  if (fs.existsSync(secretsFile)) {
    fs.rmSync(secretsFile);
    syncDir(dirname(secretsFile));
  }
  return null;
}

/** Null when it is gone. */
async function deleteFolder(id: string): Promise<Failed | null> {
  const users = usersOf(id, stateAt("HEAD"));
  if (users.length > 0) return new Failed(`its files stay: ${users.join(", ")} can still use it`);
  return deleteSubvolume(folderPath(id));
}

async function tidy(id: string, app: App, entry: Entry, hasBeenUndone: boolean) {
  if (!entry?.enabled) await (hasBeenUndone ? leave(app, true) : clear(app));
  else if (isStopped(id)) await leave(app, false);
  else if (!hasBeenUndone) await pruneApp(id, app);
}

/** What of a line about shared folders did happen, although the change failed: taking away is not undone. */
function doneOf(line: Told, change: Change): AccessChange[] {
  if (line.what !== "folders" || change.taken.length === 0 || hasMore(change.app, leftOf(change))) return [];
  const { folders } = appsNow()[change.app]!;
  const left = accessChanged({}, leftOf(change), foldersIn(stateAt("HEAD").folders), (folder) => folders[folder] ?? folder);
  // From a whole folder to one inside it is two changes, and the app keeps the second.
  return line.folders!.filter((one) => (one.before === null ? left.some((kept) => isDeepStrictEqual(kept, one)) : one.after !== "change"));
}

async function processJob(claimed: Job) {
  const job = { ...claimed, attempt: claimed.attempt + 1 };
  // Only at the first attempt: after that it can be what someone chose since.
  if (!job.update && claimed.attempt === 0) for (const { app, patch } of job.requests) if (patch.running !== undefined && Object.hasOwn(CONF.apps, app)) setStopped(app, !patch.running);
  write(INFLIGHT, job);
  if (job.attempt > 1) await recover();
  if (job.update) return processUpdate(job, job.update);

  // They can be from before a restart into a version without that app.
  const isKnown = ({ app }: Claimed) => app === OWN_ADDRESS || app === HOME_DNS || app.startsWith(PLACE) || app.startsWith(SHARED_FOLDER) || app.startsWith(DRIVE) || Object.hasOwn(CONF.apps, app);
  for (const { id } of job.requests.filter((request) => !isKnown(request))) setStatus({ id, state: "rejected", reason: "unknown app" });
  const known = job.requests.filter(isKnown);

  const state = stateAt(job.commit);
  const changes = unique(known.map(({ app }) => app)).map((app): Change => {
    const requests = known.filter((request) => request.app === app);
    const patch = requests.map((request) => request.patch).reduce(mergePatch);
    const { running, inputs, variables } = patch;
    const before = entryOf(state, app);
    // One by one: an app that is removed and installed again must not keep its access.
    const wanted = requests.reduce((entry, request) => entryAfter(entry, request.patch), before) ?? {};
    // Also what the running system gives: taking that away may have failed before.
    const taken = [accessNow(app), accessOf(before)].flatMap((had) => takenAway(had, accessOf(wanted)));
    const what = Object.entries(patch).map(([key, value]) => `${key}=${JSON.stringify(value)}`);
    const by = unique(requests.map((request) => request.by));
    return {
      app,
      before,
      wanted,
      // Linux takes at most 128 KB for one argument, and undoing this has to fit too.
      message: `${app}: ${what.join(", ").slice(0, 2000)} (by ${by.join(", ")})`,
      settingOnly: isSetting(patch) && taken.length === 0,
      network: isAboutNetwork(patch),
      running,
      wasStopped: job.stopped?.includes(app) ?? false,
      taken: unique(taken.map((access) => nameIn(access, foldersIn(state.folders)))),
      ...((inputs || variables) && { inputs: askedBy(requests.map(({ id }) => id)) }),
      inputsOnly: Object.keys(patch).every((key) => key === "inputs" || (key === "variables" && isDeepStrictEqual(wanted, before))) && taken.length === 0,
    };
  });

  const { undoing } = job;
  const attempt = undoing ? Promise.reject(new Failed(undoing.reason, undoing.log)) : apply(changes, job);
  const failures = await attempt.catch((error: unknown) => rollBack(changes, job, asFailed(error)));

  for (const { app, before, wanted, settingOnly } of changes) {
    if (settingOnly) continue;
    await tidy(app, specOf(app), failures.has(app) ? before : wanted, failures.has(app)).catch((error: unknown) => {
      // Not worth holding up every other change; clearUnused tries again.
      console.log(`tidying up ${app}: ${asFailed(error).message}`);
    });
  }
  dropTaken();
  // Last: this can't be undone. What is on someone's drive stays there.
  const isOnBox = ({ before }: Change) => !(before?.sharedFolder && "name" in before.sharedFolder && before.sharedFolder.drive);
  const gone = changes.filter((change) => change.app.startsWith(SHARED_FOLDER) && !change.wanted.sharedFolder && isOnBox(change) && !failures.has(change.app));
  const emptied = changes.filter(({ app }) => !failures.has(app) && known.some((request) => request.app === app && request.patch.deleteData));
  const left = await failuresOf([...gone, ...emptied], ({ app }) => (app.startsWith(SHARED_FOLDER) ? deleteFolder(app.slice(SHARED_FOLDER.length)) : deleteData(app)));
  for (const claimed of known) {
    const { patch, line: asked } = claimed;
    // Removing the app worked, whatever came of its data: that is told by itself.
    const isRemoved = patch.enabled === false && patch.deleteData && !failures.has(claimed.app);
    if (isRemoved && asked) record(asked);
    const request: Claimed = isRemoved ? { ...claimed, patch: { deleteData: true }, ...(asked?.what === "remove" && { line: { what: "delete-data", app: asked.app, by: asked.by } }) } : claimed;
    const failure = failures.get(request.app) ?? left.get(request.app);
    const change = changes.find(({ app }) => app === request.app)!;
    if (failure) {
      const taken = isRemoved ? [] : change.taken;
      const isSame = !change.inputs && isDeepStrictEqual(change.wanted, change.before) && change.running !== change.wasStopped;
      const state = isSame || taken.length > 0 || left.has(request.app) ? "failed" : "reverted";
      setStatus({ ...request, state, reason: failure.message, log: failure.log, ...(taken.length > 0 && { taken }) });
      const { line } = request;
      if (!line) continue;
      const reason = taken.length > 0 ? `${failure.message}. ${staysStopped(taken)}` : failure.message;
      const done = doneOf(line, change);
      if (line.what !== "folders" || done.length === 0) {
        record({ ...line, failure: { reason, reverted: state === "reverted" } });
        continue;
      }
      record({ ...line, folders: done });
      const rest = line.folders!.filter((one) => !done.includes(one));
      if (rest.length > 0) record({ ...line, folders: rest, failure: { reason, reverted: true } });
      record({ what: "stop", app: line.app, by: "box" });
    } else {
      setStatus({ ...request, state: "applied" });
      if (request.line) record(request.line);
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
    // One that runs anyway, for instance because a stop was cut off: the dashboard doesn't show that.
    if (apps[app]?.enabled && isStopped(app)) await setRuntime(app, apps[app]);
    // An engine that does not start shows as an app that is down; here it must not stop the other apps.
    if (!shouldRun(app, apps[app]) || isBeingRestored(app) || tellRefusal(app, spec)) continue;
    if ((await missingImages(spec).catch(() => [])).length === 0) {
      await tryWriteDown(app, spec);
      // Its drive can have come back during something that it had to wait for: see driveIsHere.
      if (readDrives().apps[app] && unitState(spec.target) === "inactive") await setRuntime(app, apps[app]);
      continue;
    }
    // Not `applying`, which would lock the app's controls for good if the power went out now.
    const status = { id: `download-${app}`, state: "failed", app, patch: ACTIONS.start } as const;
    setStatus({ ...status, reason: "it has to be downloaded again, which is happening now" });
    const failure = await getImages(app, spec).catch(asFailed);
    if (!failure) fs.rmSync(join(STATUS, `${status.id}.json`), { force: true });
    // Which ends its download.
    if (isStopped(app)) continue;
    if (failure) setStatus({ ...status, reason: failure.message, log: failure.log });
    // It may be waiting for its next try.
    else await run("systemctl", "restart", "--no-block", serviceOf(spec));
  }
}

/** Also of apps that are not installed, or that the box doesn't have as long as they have no uid. */
function tellBroken() {
  const { apps } = readJson<State>("/etc/erf/apps.json");
  // Not a folder with a name that is too long for one of a status.
  for (const [app, reason] of Object.entries(CONF.broken)) if (app.length < 200) tellReason(app, reason, apps[app]?.enabled ? ACTIONS.start : ACTIONS.install);
  // The others are told while looking for their images.
  const told = jsonFiles(STATUS).flatMap((path) => /^refused-(.*)\.json$/.exec(basename(path))?.[1] ?? []);
  for (const app of told) if (!Object.hasOwn(CONF.broken, app) && !apps[app]?.enabled) tellReason(app, undefined, {});
}

/** Images of apps that were removed another way than here, or whose install failed and was not tried again for a day. */
async function clearUnused() {
  const { apps } = readJson<State>("/etc/erf/apps.json");
  for (const [app, spec] of Object.entries(CONF.apps)) {
    const used = fs.statSync(spec.realmDir, { throwIfNoEntry: false })?.mtimeMs;
    if (!apps[app]?.enabled && used !== undefined && Date.now() - used > 86_400_000) await clear(spec);
  }
}

/** For the dashboard: which apps have a newer version, and what that asks for more than the one that they have. */
async function tellNewer() {
  const found = readIfThere<AppsFound>(APPS_FOUND);
  if (!found) return;
  const { apps } = stateAt("HEAD");
  const lock = lockAt("HEAD");
  const lines = Object.entries(CONF.apps).flatMap(([app, { pins }]) => (apps[app]?.enabled && !pins && lock[app] ? [[app, lock[app]] as const] : []));
  const of = JSON.stringify([found.checked, lines]);
  const known = readIfThere<AppUpdates>(APP_UPDATES);
  if (known?.of === of && !(known.again && now() > known.again)) return;
  const newer = lines.flatMap(([app, line]) => newerThan(found.apps, app, line) ?? []);
  const { repos, isAway } = await fetched(newer);
  if (isAsked()) return;
  const manifestOf = (dir: string) => fs.readFileSync(join(dir, "app.toml"), "utf8");
  const updates = newer.flatMap(({ app, version, date }) =>
    repos[app] ? [[app, { from: lock[app]!.version, version, date, asks: newAsks(manifestOf(specOf(app).source!), manifestOf(join(repos[app], "apps", app))) }] as const] : [],
  );
  write(APP_UPDATES, { of, ...(isAway && { again: now() + 3600 }), apps: Object.fromEntries(updates) } satisfies AppUpdates);
}

/** What someone chose for an app while it was being changed counts from now on. */
async function settle() {
  const { apps } = readJson<State>("/etc/erf/apps.json");
  for (const app of Object.keys(CONF.apps)) if (apps[app]?.enabled && !isBeingRestored(app)) await setRuntime(app, apps[app]);
}

function isBeingChanged(app: string) {
  try {
    const { update, requests } = latest();
    if ((update && (isOfErf(update) || update.app === app)) || requests.some((request) => request.app === app && !isSetting(request.patch))) return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return isBeingRestored(app);
}

/** For the dashboard, see erf-run in modules/apply.nix. Beside whatever else is going on, so it builds and downloads nothing. */
async function startOrStop(action: string, asked: string) {
  const [app, by] = withBy(asked);
  const apps = appsNow();
  if (!Object.hasOwn(CONF.apps, app) || !apps[app]?.enabled) throw new Error("no such app here");
  const patch = action === "start" ? ACTIONS.start : ACTIONS.stop;
  const waits = patch.running ? whyWaiting(app, false) : null;
  // Before looking what else is going on: whatever that is reads this when it is done.
  if (!waits) setStopped(app, !patch.running);
  console.log(`${app}: running=${patch.running} (by erf)`);
  const isChanging = isBeingChanged(app);
  if (!isChanging) dropTaken();
  const isCutOff = !isChanging && fs.existsSync(join(TAKEN, app));
  const reason = waits ? `the app ${waits}` : patch.running ? (refusal(specOf(app))?.message ?? lostFolder(app) ?? (isCutOff ? "the box could not finish taking a shared folder away from it; take it away once more" : undefined)) : undefined;
  if (!isChanging) {
    if (!waits) await setRuntime(app, { enabled: true });
    try {
      setStatus({ id: `run-${app}`, app, patch, by: "erf", ...(reason ? { state: "failed", reason } : { state: "applied" }) });
    } catch (error) {
      // On a full disk, or when two people do this at once.
      console.log(`${app}: not written down: ${error}`);
    }
    // Its image can be gone.
    if (patch.running && !waits) await run("systemctl", "start", "--no-block", "erf-apply.service");
  }
  record({ what: patch.running ? "start" : "stop", app: apps[app].name, by, ...(reason && { failure: { reason, reverted: false } }) });
  // The socket: what goes to stdout is in the journal.
  fs.writeSync(0, "done");
}

/** Starts what waited for it; see modules/drives.nix. Of what is being changed now, erf-apply does that when it is done. */
async function driveIsHere(id: string) {
  const { apps } = readDrives();
  const back = Object.keys(apps).filter((app) => apps[app]!.includes(id) && !isStopped(app) && !isBeingChanged(app));
  await Promise.all(back.map(async (app) => void (tellRefusal(app, specOf(app)) || (await setRuntime(app, { enabled: true })))));
  // Their images can be gone, or from before an update.
  await run("systemctl", "start", "--no-block", "erf-apply.service");
}

function tellInputs(app: string) {
  if (!Object.hasOwn(CONF.apps, app)) throw new Error("no such app here");
  // The socket: what goes to stdout is in the journal.
  fs.writeSync(0, JSON.stringify(enteredIn(specOf(app))));
}

function tellAccount(app: string) {
  if (!Object.hasOwn(CONF.apps, app)) throw new Error("no such app here");
  // As above.
  fs.writeSync(0, JSON.stringify(accountIn(specOf(app))));
}

const isRestoring = async () => !(await run("flock", "-n", "/run/erf-restore.lock", "true")).ok;

if (process.argv[3] === "hold") {
  hold();
  try {
    keepTaken();
  } catch (error) {
    // Apps matter more than this: it only says something once the box started an older system.
    console.log(`not known whether apps have shared folders that were taken away: ${error}`);
  }
  process.exit();
}
if (process.argv[3] === "start" || process.argv[3] === "stop") {
  await startOrStop(process.argv[3], process.argv[4] ?? "");
  process.exit();
}
if (process.argv[3] === "drive-here") {
  await driveIsHere(process.argv[4] ?? "");
  process.exit();
}
if (process.argv[3] === "inputs") {
  tellInputs(process.argv[4] ?? "");
  process.exit();
}
if (process.argv[3] === "account") {
  tellAccount(process.argv[4] ?? "");
  process.exit();
}
if (process.argv[3] === "note") {
  recordNoted(process.argv[4] ?? "");
  process.exit();
}
// Left behind by a crash, one lets the Docker of a stopped app start: see startEngine in realm.ts.
for (const name of fs.readdirSync("/run/erf")) if (name.startsWith("engine-")) fs.rmSync(join("/run/erf", name));
for (;;) {
  // The update first: app changes come from the dashboard, and one that was broken into could keep them coming.
  const inflight = fs.existsSync(INFLIGHT) ? readJson<Job>(INFLIGHT) : null;
  if (!inflight) forgetAsked();
  const back = await goingBack(inflight).catch(async (error: unknown) => {
    await release();
    throw error;
  });
  if (!(back ?? inflight)?.wentBack) await release();
  if (!back && !inflight && !(await isRestoring())) giveUids();
  const job = back ?? inflight ?? ((await isRestoring()) ? null : await claimUpdate()) ?? (await claim()) ?? ((await isRestoring()) ? null : ((await claimAppUpdate()) ?? (await claimVersions())));
  // They wait for a restore, but other changes to apps don't: the restore ends with one.
  if (!job && (fs.existsSync(UPDATE) || appUpdates().length > 0)) {
    await sleep(5000);
    continue;
  }
  if (!job) break;
  await processJob(job);
  if (!fs.existsSync(INFLIGHT)) await settle();
  // CONF is of the previous version. erf-apply.path starts the new one if there is more to do. Not after going back:
  // then it is of this one, whose images the update removed.
  if (job.update && !job.wentBack) process.exit();
}
tellBroken();
await downloadMissing();
await clearUnused();
await tellNewer().catch((error: unknown) => console.log(`not known which apps have a newer version: ${error}`));
await tryTidyCopies();
