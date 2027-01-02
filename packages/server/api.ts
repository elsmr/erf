// The dashboard's web server: the built UI, app icons and the API. Runs as `erf`, which can do few things to the box:
// queue a request for erf-apply, start, stop and try-restart an app, start a backup, and turn access from outside on and
// off. Only people who signed in may use the API (see people.ts), and other websites open in their browsers may not (see
// `isAllowedHost` and `isFromDashboard`). Root gets in through a socket.

import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { dirname, extname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  type Answer,
  askForCode,
  askRestore,
  backupInfo,
  chooseFolderBackup,
  hasBackups,
  appsWaiting,
  whyWaiting,
  backupsAtAGlance,
  backUpNow,
  chooseBackup,
  isClockSet,
  listDisks,
  readConf,
  removePlaceRequest,
  savePlaceRequest,
} from "@erf/common/backup-api.ts";
import { cantMount, ejected, isHere, plugged, readDrives, roomOn, troubleOf, troubleText, uuidsIn } from "@erf/common/drives.ts";
import { PUSHED } from "@erf/common/app-file.ts";
import { historyOf, note } from "@erf/common/changes.ts";
import { logOf } from "./journal.ts";
import { answerOver, APP_UPDATES, askOver, drivesAwaited, exec, failingIn, FOUND, INFLIGHT, INSTALL_ASKED, isStopped, isStoppedByHand, jsonFiles, LOOK_ASKED, ownFolders, readIfThere, readJson, REQUESTS, RUN_SOCKET, STATUS, timeZoneIn, UPDATE, wait, WIFI_SOCKET, works, write } from "@erf/common/lib.ts";
import { isFromBox, Refused, textOf } from "@erf/common/codes.ts";
import { answerConsent, continueToApp, disconnect, listConnections } from "./connections.ts";
import { openLive } from "./live.ts";
import { capacityOf, healthOfBox, kindsIn, numbersOf, type Reading, readSlice, runs, startMetrics } from "./metrics.ts";
import { startNetworkLog } from "./network-log.ts";
import {
  addPasskey,
  addPerson,
  boxName,
  byOf,
  type Caller,
  addSshKey,
  callerOf,
  changeAppOrder,
  changeOwnName,
  changePassword,
  changePerson,
  claimCode,
  askPasskey,
  confirm,
  appCookieFor,
  appOrderOf,
  firstCode,
  confirmWithPasskey,
  dropPasskey,
  hasPasskeys,
  installerOf,
  invite,
  isConfirmed,
  isSignedIn,
  listDevices,
  listPeople,
  listSshKeys,
  lookAtCode,
  mayDo,
  meOf,
  nameOf,
  listPasskeys,
  parseName,
  refuseIfEnded,
  removeAll,
  removeDevice,
  removeSshKey,
  renameBox,
  renamePasskey,
  renameDevice,
  sessionOf,
  type SignedIn,
  signIn,
  signInWithPasskey,
  startPasskey,
  signOut,
  sshNotices,
  useCode,
  withdrawInvite,
} from "./people.ts";
import { addRemoteDevice, askRemote, changeAddress, dropRemoteDevices, remoteInfo, remoteNotices, turnOnWireguard } from "./remote.ts";
import { answerDoor, type Door, openDoor } from "./door.ts";
import { addressInfo, addressNotices, askAddress } from "./address.ts";
import { homeDnsInfo, homeDnsNotices } from "./home-dns.ts";
import { answerStranger, strangerNotices } from "./strangers.ts";
import { changeTile, dropTiles, MAX_TILE_BODY, pictureAt, tileOf } from "./tiles.ts";
import { answerApps, isForApps, isForServers } from "./oauth.ts";
import { provider } from "./oauth-config.ts";
import {
  accessAfter,
  accessIn,
  accessProblem,
  type Action,
  ACTIONS,
  type AppAccount,
  type AppDetail,
  type AppDevices,
  type AppInfo,
  type AppInput,
  type AppNetwork,
  type AppNetworkInfo,
  type AppPort,
  type AppPatch,
  type AppRequest,
  type AppSharing,
  type AppVariable,
  type ApplyStatus,
  type Blocked,
  type BoxInfo,
  type Busy,
  type By,
  DOMAIN,
  type Drive,
  DRIVE,
  type FolderKind,
  foldersIn,
  type HistoryLine,
  idIn,
  ingressProblem,
  isAway,
  isUse,
  isObject,
  warningFor,
  type OwnVariable,
  readVariable,
  type Variable,
  variablesAfter,
  variablesProblem,
  inputProblem,
  type InputSpec,
  type InputValues,
  isAboutNetwork,
  isOneOfMany,
  isSetting,
  nameIn,
  NO_LIMIT,
  overlapping,
  type AddressPage,
  NO_ADDRESS,
  type NetworkChange,
  networkAfter,
  type Notice,
  type NoticeMemory,
  noticesOf,
  parseRequest,
  type Permission,
  RANGES,
  type Reasons,
  recall,
  remember,
  HOME_DNS,
  SHARED_FOLDER,
  type SharedFolder,
  type SharedFolderSetting,
  type Session,
  SOME_PLACES,
  staysStopped,
  type Traffic,
  type TrafficPage,
  type Updates,
  withoutValues,
  opennessOf,
  openTo,
} from "@erf/contract/request.ts";
import { describe, find, givenIn, isInMachine, overlap, type Plugged, pluggedIn } from "@erf/common/devices.ts";
import { type AppUpdates, currentVersion, type Found, isNewer, isOfErf } from "@erf/common/versions.ts";

type App = Pick<AppInfo, "name" | "description" | "icon" | "isOwn" | "needsHttps" | "port" | "path" | "url" | "hasDoor" | "enabled" | "running"> & {
  target: string;
  slice: string;
  /** Missing for one that is `refused`. */
  uid?: number;
  /** Why the box doesn't have this own app as long as it has no uid, or its folder has a wrong name. */
  refused?: string;
  /** All, by name, its page as well. Missing on a box that has not switched to this version yet. */
  ports?: Record<string, { port: number; protocol: "tcp" | "udp"; type: "web" | "api" | "dns" | null; name: string | null }>;
  /** Where other apps find it. Missing on a box that has not switched to this version yet. */
  address?: string;
  dataDir: string;
  /** The folder with what modules/realms.nix made of its compose.yml. */
  compose: string;
  /** What each folder is called, by path. */
  folders: Record<string, string | null>;
  /** Missing on a box that has not switched to this version yet. */
  links?: AppDetail["links"];
  /** Missing then too. As in app.toml: "2G". */
  needs?: { memory?: string; disk?: string };
  /** Missing then too. */
  signIn?: { callbacks: string[]; signOut: string | null; door?: boolean; header?: string | null } | null;
  signsIn?: boolean;
  sharesLinks?: boolean;
  canOpenWhole?: boolean;
  hasAccount?: boolean;
  /** Missing then too. False when it only asks for a password. */
  accountHasName?: boolean;
  /** Missing then too. */
  inputs?: Record<string, InputSpec>;
  /** What people chose, as in state.json, so perhaps written by hand. Missing for a virtual machine. */
  variables?: unknown;
  version?: string | null;
  /** What app.toml says about sharing its folders. */
  hints?: Record<string, { kind: FolderKind; share: "useful" | "risky" | null; writes: boolean; /** Missing then too. */ many?: boolean }>;
  /** What it can do in shared folders, as in state.json. */
  access?: unknown;
  /** What people gave it, as in state.json. Missing when it can't have any. */
  devices?: unknown;
  network: AppNetwork;
  hasMdns?: true;
  /** The same as its app.toml has it. */
  standard: AppNetwork;
  /** Missing on a box that has not switched to this version yet. */
  reasons?: Reasons;
};
/** `dataDir`: missing in checks on a Mac. */
type Box = { version: number; hostName: string; names: string[]; /** With HTTPS. */ address?: string | null; dataDir?: string; homeDns?: { ip: string | null; app: string | null } | null; /** Of host.nix. */ timeZone?: string | null; sharedFolders?: unknown; apps: Record<string, App> };

const [PORT, SITE] = [Number(process.argv[2]), process.argv[3]!];
/** Another one restarts this server. */
const ADDRESS = process.env.ERF_OWN_ADDRESS;
const DISK_USAGE = "/run/erf/disk.csv";
const FOLDER_SIZES = "/run/erf/folders";
const FOLDERS_INSIDE = "/run/erf/inside";
const OWN_FOLDERS = "/run/erf/own";
const MAX_QUEUED = 20;
// Less than this on / and changes start to fail.
const MIN_FREE = 2 ** 30;

// Read on every request: switching to a new system replaces it, and must not have to restart this server.
function readBox(): Box {
  const box = readJson<Box>("/etc/erf/apps.json");
  return { ...box, apps: Object.fromEntries(Object.entries(box.apps).map(([id, app]) => [id, { ...app, running: !isStopped(id) }])) };
}

// --- observed state ---

/** `time`: never goes back, unlike `taken`. `asked`: done when every app has answered or taken too long. */
type Sample = { taken: number; time: number; readings: Map<string, Reading>; asked: Promise<unknown> };

// Milliseconds. An app gets 5 seconds, as from erf-apply; the list of apps does not wait that long.
const PATIENCE = 300;
const RECENT = 10_000;

/** What each app last said, and when it was asked that. */
const health = new Map<string, { asked: number; isUp: boolean; failing: string[] }>();
/** Whether people can use it, though not all of its parts may work. */
async function ask(id: string, app: App) {
  const asked = Date.now();
  const failing = failingIn(id) ?? [];
  // Without a page a broken part is all there is to tell.
  const isUp = (app.port === undefined && failing.length > 0) || (await works(app));
  // The answer to an older question can come later.
  if (asked >= (health.get(id)?.asked ?? 0)) health.set(id, { asked, isUp, failing: isUp ? failing : [] });
  return isUp;
}

/** Null when it can't be told yet. `changed`: when erf-apply was last done with the app. */
function healthOf(id: string, changed: number) {
  const last = health.get(id);
  if (!last) return null;
  const counts = last.isUp ? Date.now() - last.asked < RECENT : last.asked >= changed;
  return counts ? { isUp: last.isUp && last.failing.length === 0, failing: last.failing } : null;
}

function takeSample(): Sample {
  const apps = Object.entries(readBox().apps).filter(([, app]) => app.enabled);
  const [taken, time, readings] = [Date.now(), performance.now(), new Map(apps.map(([id, app]) => [id, readSlice(app.slice)]))];
  return { taken, time, readings, asked: Promise.all(apps.map(([id, app]) => app.running && ask(id, app))) };
}

// The newest two samples: CPU use is the difference between them. Shared by all clients, however often they ask.
const samples: Sample[] = [];

async function observe(patience: number) {
  const last = samples.at(-1);
  // Or an app would show up as down right after erf-apply found it healthy.
  if (!last || Date.now() - last.taken > 2000 || fs.statSync(STATUS).mtimeMs > last.taken) {
    samples.push(takeSample());
    samples.splice(0, samples.length - 2);
  }
  const observed = [...samples];
  await Promise.race([observed.at(-1)!.asked, sleep(patience)]);
  return observed;
}

/** Written every minute by erf-disk-usage: reading quotas takes root. */
function diskUsage() {
  if (!fs.existsSync(DISK_USAGE)) return new Map<string, number>();
  const rows = fs.readFileSync(DISK_USAGE, "utf8").split("\n").map((line) => line.split(","));
  return new Map(rows.map(([whose, bytes]) => [whose!, Number(bytes)]));
}

/** Of all shared folders, as "<id>/<folder in it>". Written with DISK_USAGE. */
const foldersInside = () => (fs.existsSync(FOLDERS_INSIDE) ? fs.readFileSync(FOLDERS_INSIDE, "utf8").split("\0").filter(isUse) : []);

/** What an app has itself in `folder`, which takes any number of shared ones. Written with DISK_USAGE; the app chose the names. */
function ownIn(id: string, folder: string): string[] {
  const start = `${id}/${folder}/`;
  return fs.existsSync(OWN_FOLDERS) ? fs.readFileSync(OWN_FOLDERS, "utf8").split("\0").flatMap((one) => (one.startsWith(start) ? [one.slice(start.length)] : [])).sort() : [];
}

/** But its page. One number for tcp and udp is one address. */
const portsOf = ({ ports = {} }: App, isShown = (_: string) => true): AppPort[] =>
  Object.entries(ports)
    .filter(([id, { type }]) => type !== "web" && type !== "dns" && isShown(id))
    .toSorted(([, a], [, b]) => Number(b.type === "api") - Number(a.type === "api"))
    .filter(([, { port }], n, all) => all.findIndex(([, other]) => other.port === port) === n)
    .map(([id, { name, port, type }]) => ({ name: name ?? id, port, ...(type === "api" && { type }) }));
/** Its page is at port 80 there. */
const forApps = (id: string, app: App) => {
  const ports = portsOf(app).filter(({ type }) => type === "api" || app.port === undefined);
  return [...(app.port === undefined ? [] : [`http://${id}`]), ...ports.map(({ port, type }) => `${type === "api" ? "http://" : ""}${id}:${port}`)];
};

/** Written every hour by erf-folder-sizes. */
function foldersOf({ uid, folders, hints }: App): AppDetail["folders"] {
  if (!fs.existsSync(FOLDER_SIZES)) return undefined;
  const measured = fs.readFileSync(FOLDER_SIZES, "utf8").split("\n").flatMap((line) => {
    const [, owner, size, path] = line.match(/^(\d+) (\d+) (.+)$/) ?? [];
    return path !== undefined && Number(owner) === uid ? [{ path, name: folders[path] ?? null, kind: hints?.[path]?.kind ?? null, size: Number(size) }] : [];
  });
  const all = diskUsage().get(String(uid));
  if (measured.length === 0 || all === undefined) return undefined;
  const rest = measured.reduce((left, { size }) => left - size, all);
  return [...measured, { path: ".", name: null, kind: null, size: Math.max(0, rest) }];
}

function isFull() {
  const { bavail, bsize } = fs.statfsSync("/");
  return bavail * bsize < MIN_FREE;
}

/** What erf-apply is working on. */
type Inflight = { undoing?: { isStuck: boolean }; update?: Going; stopped?: string[] };
/** To another version. With `app` or `lines` it is about apps. */
type Going = { version: string; app?: string; lines?: object };
const REPO = "/etc/nixos";
const unsaved: { files?: string[] } = {};
/** As `erf boxes deploy` looks at it. A new file that git doesn't know, Nix doesn't see either. */
async function unsavedNotices(): Promise<Notice[]> {
  // During a change erf-apply writes there itself, each time just before a commit. After a start in the middle of one, it is done with that.
  const isBusy = () => unsaved.files !== undefined && fs.existsSync(INFLIGHT);
  if (!isBusy()) {
    // It is root's, which git refuses otherwise.
    const git = exec("git", ["-c", `safe.directory=${REPO}`, "-C", REPO, "diff", "--name-only", "-z", "HEAD"]);
    const files = await git.then(({ stdout }) => stdout.split("\0").filter(Boolean), () => []);
    if (!isBusy()) unsaved.files = files;
  }
  const { files = [] } = unsaved;
  return files.length > 0 ? [{ kind: "unsaved", id: "unsaved", level: "info", since: null, canDismiss: true, files }] : [];
}
const isStuck = () => readIfThere<Inflight>(INFLIGHT)?.undoing?.isStuck ?? false;

// --- updates ---

const RELEASED = /^\d{1,9}\.\d{1,9}\.\d{1,9}$/;

/** Null in checks on a Mac, where there is no system. */
function versionNow() {
  try {
    return { version: currentVersion() };
  } catch {
    return null;
  }
}

function updatesInfo(all: ApplyStatus[], current: string | null, apps: Box["apps"]): Updates {
  // In the order in which a request moves on, so that it is never in none of them.
  const isAsked = fs.existsSync(INSTALL_ASKED);
  const next = readIfThere<Going>(UPDATE);
  const waiting = isOfErf(next) ? next : null;
  const { update, undoing } = readIfThere<Inflight>(INFLIGHT) ?? {};
  const running = isOfErf(update) ? update : undefined;
  const { checked, problem, available } = readIfThere<Found>(FOUND) ?? { checked: null, problem: null, available: null };
  // Root can write another name by hand, which has no order.
  const last = all.findLast(({ version, state }) => version !== undefined && RELEASED.test(version) && state !== "applying");
  // erf-apply starts with the app's id when it is about one.
  const reason = (last?.reason ?? "unknown reason").replace(/^([\w-]+)(?=: )/, (id) => (Object.hasOwn(apps, id) ? apps[id]!.name : id));
  // By `erf boxes deploy` a box can get past a version that did not work.
  const isPast = last !== undefined && current !== null && !isNewer(last.version!, current);
  return {
    checked,
    problem,
    isLooking: fs.existsSync(LOOK_ASKED),
    // What was found before the last update.
    available: available && current !== null && isNewer(available.version, current) ? available : null,
    installing: running || waiting ? { version: (running ?? waiting)!.version, isUndoing: running !== undefined && undoing !== undefined } : isAsked ? { version: null } : null,
    last: last ? { version: last.version!, time: last.time, failure: last.state === "applied" || isPast ? null : { reason, reverted: last.state === "reverted", dataFrom: last.dataFrom } } : null,
  };
}

/** Root looks, and decides what the newest is; see updates.ts. */
function askRoot(path: string, text = "") {
  const tmp = join(REQUESTS, `.${randomUUID()}.tmp`);
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, path);
  return json({}, 202);
}
const askInstall = ({ version }: Record<string, unknown>, by: By) =>
  typeof version === "string" && RELEASED.test(version)
    ? askRoot(INSTALL_ASKED, `${version} ${JSON.stringify(by)}`)
    : json({ error: "say which version you saw" }, 400);

// --- time zone ---

const isTimeZoneFixed = () => typeof readBox().timeZone === "string";

async function changeTimeZone({ timeZone, isFirst }: Record<string, unknown>, caller: Caller) {
  if (isTimeZoneFixed()) return json({ error: "host.nix says which time zone it is; change it there" }, 409);
  const now = timeZoneIn("/");
  // Who helps from elsewhere is not at home.
  if (isFirst && (now !== null || listPeople(caller).some(({ isMe, isSupport }) => isMe && isSupport))) return json({});
  const all = (await exec("timedatectl", ["list-timezones"])).stdout.trim().split("\n");
  const wanted = all.find((one) => one.toLowerCase() === textOf(timeZone).toLowerCase());
  if (!wanted) return json({ error: "there is no such time zone; they are called after a city, such as Europe/Vienna" }, 400);
  if (wanted === now) return json({});
  await exec("timedatectl", ["--no-ask-password", "set-timezone", wanted]);
  note(byOf(caller), { what: "time-zone", timeZone: wanted, ...(isFirst ? { isFirst: true } : {}) });
  return json({});
}

/** What is done without erf-apply. */
const working = new Map<string, { action: "restart" | "start" | "stop" }>();

function pending(apps: Box["apps"]) {
  return jsonFiles(REQUESTS).flatMap((path) => {
    try {
      const request = parseRequest(fs.readFileSync(path, "utf8"), (id) => Object.hasOwn(apps, id));
      return [[request.app, withoutValues(request)] as const];
    } catch {
      // Claimed by erf-apply in the meantime.
      return [];
    }
  });
}

function statuses() {
  return jsonFiles(STATUS).flatMap((path) => {
    try {
      return [readJson<ApplyStatus>(path)];
    } catch {
      return [];
    }
  });
}

const actionOf = (patch: AppPatch): Action | "inputs" | "variables" | "folders" | "delete-data" | "update" => {
  if (patch.update !== undefined) return "update";
  if (patch.enabled !== undefined) return patch.enabled ? "install" : "remove";
  if (patch.deleteData) return "delete-data";
  if (patch.running === undefined) return patch.folders ? "folders" : patch.variables && !patch.inputs ? "variables" : "inputs";
  return patch.running ? "start" : "stop";
};

function doing(patch: AppPatch): Busy["action"] {
  const action = actionOf(patch);
  return action === "inputs" || action === "variables" || action === "folders" ? "restart" : action;
}

function busy(id: string, queued: AppPatch | undefined, last: ApplyStatus | undefined): AppInfo["busy"] {
  if (last?.state === "applying") {
    const { update, undoing } = readIfThere<Inflight>(INFLIGHT) ?? {};
    return { action: doing(last.patch ?? {}), queued: false, ...(undoing && update?.app === id && { isUndoing: true as const }) };
  }
  if (queued) return { action: doing(queued), queued: true };
  const { action } = working.get(id) ?? {};
  return action ? { action, queued: false } : null;
}

/** A start or stop that someone chose during an update: it counts once that is done, see isBeingChanged in apply.ts. */
function chosenInUpdate(id: string): AppPatch | undefined {
  const { update, stopped } = readIfThere<Inflight>(INFLIGHT) ?? {};
  const isOff = isStoppedByHand(id);
  if (!update || !(isOfErf(update) || update.app === id) || !stopped || stopped.includes(id) === isOff) return undefined;
  return isOff ? ACTIONS.stop : ACTIONS.start;
}

const failure = (last: ApplyStatus | undefined, mayKnow: boolean): AppInfo["failure"] =>
  last?.state === "reverted" || last?.state === "failed"
    ? {
        action: isSetting(last.patch ?? {}) ? "network" : actionOf(last.patch ?? {}),
        reason: `${last.reason ?? "unknown reason"}${last.taken ? `. ${staysStopped(mayKnow ? last.taken : null)}` : ""}`,
        reverted: last.state === "reverted",
        time: last.time,
        ...(last.code && { code: last.code }),
        ...(last.app && last.dataFrom?.[last.app] !== undefined && { dataFrom: last.dataFrom[last.app] }),
      }
    : null;

// Since when there is each notice, and which ones someone put away. In the cache: it is no loss if they show once more.
const NOTICES = join(process.env.CACHE_DIRECTORY!, "notices.json");

function readNoticeMemory(): NoticeMemory {
  try {
    return readJson<NoticeMemory>(NOTICES);
  } catch (error) {
    if (fs.existsSync(NOTICES)) console.warn("starting without the notices of before:", error);
    return {};
  }
}
const noticed = { memory: readNoticeMemory() };

function keepNotices(memory: NoticeMemory) {
  if (JSON.stringify(memory) === JSON.stringify(noticed.memory)) return;
  noticed.memory = memory;
  try {
    write(NOTICES, memory);
  } catch (error) {
    // On a full disk people still have to hear that it is full.
    console.error("keeping the notices:", error);
  }
}

/** `isSure`: whether each app works is known. Else one that was down would count as down since now, a moment later. */
function noticesNow(notices: Notice[], isSure: boolean) {
  const now = isClockSet() ? Math.floor(Date.now() / 1000) : null;
  keepNotices({ ...(!isSure && noticed.memory), ...remember(noticed.memory, notices, now) });
  return recall(noticed.memory, notices);
}

function putAway(id: string) {
  const notice = Object.hasOwn(noticed.memory, id) ? noticed.memory[id] : undefined;
  if (!notice) return json({ error: "not found" }, 404);
  keepNotices({ ...noticed.memory, [id]: { ...notice, isAway: true } });
  return json({});
}

/** What people can update an app to; once that is done, root finds out later. */
function newerOf(id: string, { enabled, version }: App, known = readIfThere<AppUpdates>(APP_UPDATES)) {
  const found = enabled && known !== null && Object.hasOwn(known.apps, id) ? known.apps[id]! : null;
  if (!found || found.from !== version) return null;
  const { from: _, ...update } = found;
  return update;
}

async function boxInfo(caller: Caller, patience = PATIENCE): Promise<BoxInfo> {
  // Missing in checks on a Mac.
  const hasBackup = fs.existsSync("/etc/erf/backup.json");
  const backups = hasBackup ? await backupsAtAGlance() : { notices: [], lastBackup: null };
  const waits = hasBackup ? appsWaiting() : {};
  const observed = await observe(patience);
  const now = observed.at(-1)!;
  const before = observed.length > 1 ? observed[0] : undefined;
  const { version, hostName, dataDir, homeDns, apps } = readBox();
  const disk = diskUsage();
  const known = readIfThere<AppUpdates>(APP_UPDATES);
  const mayKnow = mayDo(caller, "folders.manage");
  // In this order: a request moves from the queue to a status, so it is never in neither.
  const queued = new Map(pending(apps).filter(([, patch]) => !isSetting(patch)));
  const all = statuses();
  dropTiles(all);
  const last = new Map(all.filter(({ patch }) => !isSetting(patch ?? {})).map((status) => [status.app, status]));
  // Beside that: one of these doesn't make the app busy, and that it worked says nothing about the app.
  const lastNetwork = new Map(all.filter(({ patch }) => isSetting(patch ?? {}) && isAboutNetwork(patch ?? {})).map((status) => [status.app, status]));
  const changed = (id: string) => {
    const change = all.findLast(({ app, patch, version }) => version !== undefined || (app === id && !isSetting(patch ?? {})));
    // Without the part of a millisecond, which the time of a question doesn't have: one right after the change would count as before it.
    return Math.floor((change && fs.statSync(join(STATUS, `${change.id}.json`), { throwIfNoEntry: false })?.mtimeMs) ?? 0);
  };

  const using = (id: string, app: App) => {
    const reading = now.readings.get(id);
    if (!app.enabled || !app.running || !reading) return { cpu: null, memory: null };
    // An old sample says nothing about now.
    const seconds = before ? (now.time - before.time) / 1000 : Infinity;
    const { cpu, memory } = numbersOf(seconds > 60 ? undefined : before?.readings.get(id), reading, seconds);
    return { cpu, memory };
  };

  const { drives } = readDrives();
  const away = (id: string) => drivesAwaited(id).map((one) => ({ id: one, name: drives[one]?.name ?? one }));
  const bytesOf = (size: string) => parseInt(size) * 1024 ** ("KMGT".indexOf(size.at(-1)!) + 1);
  const hasData = ({ dataDir }: App) => fs.existsSync(dataDir);
  const info = ([id, app]: [string, App]): [string, AppInfo] => {
    const health = app.enabled && app.running ? healthOf(id, changed(id)) : null;
    const { ingress } = networkNow(id, apps);
    const ports = portsOf(app, (port) => openTo(ingress, port) !== "apps");
    const newer = newerOf(id, app, known)?.version;
    return [id, {
      ...(newer && { newer }),
      name: app.name,
      description: app.description,
      icon: app.icon,
      ...tileOf(id),
      needs: app.needs && Object.fromEntries(Object.entries(app.needs).map(([what, size]) => [what, bytesOf(size)])),
      needsHttps: app.needsHttps,
      isOwn: app.isOwn,
      // Installed without data of before, it does from then on: as in packages/box/apply.ts.
      ...(app.signIn && (app.signsIn || (!app.enabled && !hasData(app))) && { signIn: true as const }),
      ...(app.enabled && app.hasAccount && mayDo(caller, "apps.install") && { account: { hasName: app.accountHasName ?? true } }),
      port: app.port,
      path: app.path,
      ...(ports.length > 0 && { ports }),
      url: app.url,
      ...(app.hasDoor && { hasDoor: true as const }),
      // Only these say which devices they were given.
      ...(app.devices !== undefined && { isMachine: true as const }),
      exposure: opennessOf(ingress),
      ...(isAway(ingress) && { isAway: true as const }),
      enabled: app.enabled,
      running: app.running,
      ...(app.enabled && !app.running && waits[id] && { waitsFor: mayKnow ? waits[id] : [] }),
      ...(app.enabled && !isStoppedByHand(id) && away(id).length > 0 && { waitsForDrives: mayKnow ? away(id) : [] }),
      healthy: health && health.isUp,
      ...(health && health.failing.length > 0 && { failing: mayDo(caller, "apps.logs") ? health.failing : [] }),
      ...using(id, app),
      disk: hasData(app) ? (disk.get(String(app.uid)) ?? null) : null,
      ...(!app.enabled && hasData(app) && mayDo(caller, "apps.remove") && { canDeleteData: true }),
      busy: busy(id, queued.get(id) ?? chosenInUpdate(id), last.get(id)),
      failure: failure(last.get(id), mayKnow) ?? ((lastNetwork.get(id)?.time ?? 0) >= (last.get(id)?.time ?? 0) ? failure(lastNetwork.get(id), mayKnow) : null),
    }];
  };
  const running = versionNow();
  const updates = running && updatesInfo(all, running.version, apps);
  const seen = { full: isFull(), stuck: isStuck(), apps: Object.fromEntries(Object.entries(apps).map(info)), ...(updates && { updates }) };
  const isSure = Object.values(seen.apps).every(({ enabled, running, healthy }) => !enabled || !running || healthy !== null);
  return {
    version,
    hostName,
    look: { name: boxName() },
    timeZone: { name: timeZoneIn("/"), isFixed: isTimeZoneFixed() },
    capacity: capacityOf(dataDir),
    health: healthOfBox(),
    notices: noticesNow(noticesOf(seen, [...backups.notices, ...remoteNotices(), ...sshNotices(), ...addressNotices(), ...(await homeDnsNotices(homeDns)), ...strangerNotices(), ...(await unsavedNotices())]), isSure),
    lastBackup: backups.lastBackup,
    ...(caller !== "root" && { me: meOf(caller), appOrder: appOrderOf(caller) }),
    ...(provider()?.tools && { canConnect: true }),
    ...(running?.version && {
      platform: { version: running.version, updated: all.findLast(({ version, state }) => version === running.version && state === "applied")?.time ?? null },
    }),
    ...seen,
    // The notices are made with it for everyone, or they would be new ones each time that a Member looks.
    ...(!mayDo(caller, "settings.manage") && { apps: Object.fromEntries(Object.entries(seen.apps).map(([id, { newer: _, ...app }]) => [id, app])) }),
  };
}
// Also when nobody looks, or something would be there only since someone did.
// With time for every app to answer, as nobody waits for it.
setInterval(() => void boxInfo("root", 6000).catch((error: unknown) => console.error("looking for notices:", error)), 60_000);

const metrics = startMetrics(
  process.env.CACHE_DIRECTORY!,
  () => new Map(Object.entries(readBox().apps).flatMap(([id, app]) => (app.enabled && app.running ? [[id, app.slice]] : []))),
);
const networkLog = startNetworkLog(process.env.CACHE_DIRECTORY!, {
  apps: () => readBox().apps,
  nameOf: ({ to, id }) => {
    const { apps, hostName } = readBox();
    if (id === SOME_PLACES.box) return boxName() ?? hostName;
    if (id === SOME_PLACES.discovery || id === SOME_PLACES.others) return "";
    return to === "app" && Object.hasOwn(apps, id) ? apps[id]!.name : id;
  },
});
// systemd asks like this; what was measured since the last time would be lost.
process.on("SIGTERM", () => {
  metrics.save();
  networkLog.save();
  process.exit(0);
});

function metricsFor(id: string | null, query: URLSearchParams) {
  if (id !== null && !Object.hasOwn(readBox().apps, id)) return json({ error: "unknown app" }, 404);
  const range = RANGES.find((one) => one === (query.get("range") ?? "day"));
  const kinds = kindsIn(query);
  if (!kinds) return json({ error: "unknown numbers" }, 400);
  return range ? metrics.of(id, range, kinds) : json({ error: "unknown range" }, 400);
}

const isKnown = (id: string) => Object.hasOwn(readBox().apps, id);

/** Only names and images: the rest of compose.json can hold passwords. None for an app that is refused. */
const partsOf = ({ name: app, compose }: App) => {
  const about = readIfThere<PartsMade>(join(compose, "parts.json")) ?? {};
  return Object.entries(readIfThere<{ services: Record<string, { image: string }> }>(join(compose, "compose.json"))?.services ?? {}).map(
    ([name, { image }]) => ({ name, image: image.startsWith(PUSHED) ? app : image, ...(about[name]?.startsOnly && { startsOnly: true as const }) }),
  );
};

/** As compose.ts makes it: of each part, what its file says. */
type PartsMade = Record<string, { startsOnly?: true; own: Record<string, OwnVariable> }>;

const chosenIn = (variables: unknown) =>
  Object.fromEntries(Object.entries(isObject(variables) ? variables : {}).filter((entry): entry is [string, Variable] => readVariable(entry[0]) !== null && (typeof entry[1] === "string" || isObject(entry[1]))));
/** As chosen, also while that is still being applied. */
const variablesNow = (id: string, { variables }: App, apps: Box["apps"]) => changesOf(id, apps).reduce((now, patch) => variablesAfter(now, patch.variables), chosenIn(variables));

/** Also of a part that is gone, for who wants to take it away. */
function variablesOf(id: string, app: App, apps: Box["apps"]): AppVariable[] {
  const made = readIfThere<PartsMade>(join(app.compose, "parts.json")) ?? {};
  const own = Object.fromEntries(Object.entries(made).flatMap(([part, { own }]) => Object.entries(own).map(([name, value]) => [`${part}/${name}`, value])));
  const now = variablesNow(id, app, apps);
  return Object.keys({ ...now, ...own }).map((key) => ({ ...readVariable(key)!, ...(now[key] !== undefined && { value: now[key] }), ...(own[key] !== undefined && { own: own[key] }) }));
}

/** What compose.ts did to the file of its maker. */
const notesOf = ({ compose }: App) => readIfThere<{ leftOut: string[]; changed: string[] }>(join(compose, "notes.json"));

/** Without what is no website or device, which nobody could allow. */
function lately(id: string): Pick<AppNetworkInfo, "blocked" | "used"> {
  const places = networkLog.destinations(id);
  const isSite = ({ to, id: place }: Traffic) => to === "internet" && DOMAIN.test(place);
  return {
    blocked: places.flatMap(({ to, id: place, name, times, last, isAllowed }): Blocked[] =>
      !isAllowed && ((to === "internet" && DOMAIN.test(place)) || (to === "lan" && isIP(place) !== 0)) ? [{ to, id: place, name, times, last }] : [],
    ),
    used: places.filter((place) => place.isAllowed && isSite(place)).map((place) => place.id),
  };
}

/** Of one app, or null for all. */
function trafficOf(app: string | null, { caller, query }: Call): TrafficPage | Response {
  const before = Number(query.get("before") ?? Number.MAX_SAFE_INTEGER);
  if (!(before >= 0 && before <= Number.MAX_SAFE_INTEGER)) return json({ error: "before is a time" }, 400);
  const search = (query.get("search") ?? "").trim().toLowerCase().slice(0, 200);
  const page = networkLog.page({ app, isRefused: query.has("refused"), search, before });
  const { apps } = readBox();
  const shown = app === null ? [...new Set(page.lines.map((line) => line.app))] : [app];
  const mayChange = shown.filter((id) => mayDo(caller, "apps.network") && Object.hasOwn(apps, id) && apps[id]!.enabled);
  return { ...page, egress: Object.fromEntries(mayChange.map((id) => [id, networkNow(id, apps).egress])) };
}

function connectionsOf(app: string, query: URLSearchParams, signal: AbortSignal) {
  const [to, id, day] = [query.get("to"), query.get("id"), Number(query.get("day"))];
  const before = Number(query.get("before") ?? Number.MAX_SAFE_INTEGER);
  const isRight = (to === "internet" || to === "lan" || to === "app") && id && id.length <= 300 && Number.isInteger(day) && day > 0 && day < 1e5 && before >= 0;
  if (!isRight) return json({ error: "say which line" }, 400);
  return networkLog.connections({ app, to, id, day, isAllowed: query.get("isAllowed") === "true" }, before, signal);
}

/** Devices don't need a name in state.json. */
const named = ({ ingress, egress, mdns }: AppNetwork): AppNetwork => ({
  ingress,
  mdns,
  egress: { ...egress, lan: { mode: egress.lan.mode, devices: egress.lan.devices.map(({ id, name }) => ({ id, name: name || id })) } },
});

/** As chosen, also while that is still being applied. */
const networkNow = (id: string, apps: Box["apps"]) => {
  const { network, standard } = apps[id]!;
  return named(changesOf(id, apps).filter(isAboutNetwork).reduce((now, patch) => networkAfter(now, named(standard), patch), network));
};

/** What someone entered for an app, which only root can read; of a secret only that it is there. */
const enteredFor = async (id: string, { inputs = {} }: App): Promise<Record<string, string | true>> =>
  Object.keys(inputs).length === 0 ? {} : JSON.parse(await answerOver(RUN_SOCKET, `inputs ${id}`));

/** The first account that the box made in it, if it did. With the password: only for who gave their own. */
const accountOf = async (id: string, { enabled, hasAccount }: App): Promise<AppAccount | null> =>
  enabled && hasAccount ? JSON.parse(await answerOver(RUN_SOCKET, `account ${id}`)) : null;

function doorOf(id: string): Door | null {
  const { apps } = readBox();
  const app = Object.hasOwn(apps, id) ? apps[id]! : undefined;
  return app?.enabled && app.hasDoor && app.url ? { id, name: app.name, url: app.url, hasAccount: app.hasAccount } : null;
}

async function showAccount(id: string, caller: Caller): Promise<Response> {
  const app = readBox().apps[id];
  if (!isKnown(id) || !app) return json({ error: "unknown app" }, 404);
  const account = await accountOf(id, app);
  if (!account) return json({ error: "the box made no account in this app" }, 404);
  console.log(`${nameOf(caller)} was shown the first password of ${id}`);
  return json(account);
}

async function inputsOf(id: string, app: App): Promise<AppInput[]> {
  const entered = await enteredFor(id, app);
  return Object.entries(app.inputs ?? {}).map(([one, spec]) => {
    const value = entered[one];
    return { id: one, ...spec, isSet: value !== undefined, ...(typeof value === "string" && { value }) };
  });
}

/** What was asked and is not done yet. The queue first: a request moves from there to a status. */
function changesOf(id: string, apps = readBox().apps): AppPatch[] {
  const queued = pending(apps).filter(([one]) => one === id).map(([, patch]) => patch);
  const applying = statuses().flatMap(({ app, state, patch }) => (app === id && state === "applying" && patch ? [patch] : []));
  return [...applying, ...queued];
}

/** As chosen, also while that is still being applied. */
const accessOf = (id: string, apps: Box["apps"]) =>
  changesOf(id, apps).reduce(accessAfter, { enabled: apps[id]!.enabled, folders: foldersIn(apps[id]!.access) });

function sharingOf(id: string, app: App, apps: Box["apps"]): AppSharing {
  const { folders } = accessOf(id, apps);
  const many = manyIn(app);
  // One that was taken away again can still be in the first.
  const own = (ownFolders(app) ?? []).filter((path) => !isOneOfMany(path, many));
  const paths = [...new Set([...own, ...many, ...Object.keys(folders)])].toSorted();
  return {
    isChanging: changesOf(id, apps).some((patch) => patch.folders !== undefined),
    folders: paths.map((path) => {
      const { share = null, writes = true } = app.hints?.[path] ?? app.hints?.[isOneOfMany(path, many) ? dirname(path) : ""] ?? {};
      return { path, name: app.folders[path] ?? null, now: accessIn(folders[path]), share, writes, ...(many.includes(path) && { many: true as const, taken: ownIn(id, path) }) };
    }),
  };
}
const manyIn = ({ hints = {} }: App) => Object.keys(hints).filter((path) => hints[path]!.many);

const publicLink = ({ ingress: { from, name } }: AppNetwork) => (from === "public" && name ? `https://${name}` : null);

/** What the ports are called that people see apart. */
function differing(id: string, { ports = {}, standard }: App, apps: Box["apps"]): Pick<AppNetworkInfo, "ports"> {
  const names = Object.keys({ ...standard.ingress.ports, ...networkNow(id, apps).ingress.ports }).filter((name) => ports[name] && ports[name].type !== "web");
  return names.length > 0 ? { ports: Object.fromEntries(names.map((name) => [name, ports[name]!.name ?? name])) } : {};
}

function exposuresOf({ enabled, sharesLinks, canOpenWhole, hasAccount, signsIn, folders, devices }: App): Pick<AppNetworkInfo, "exposures" | "opens" | "publicNeeds" | "isUnclaimed" | "hasVideo"> {
  const address = addressInfo();
  const opens = enabled ? [...(sharesLinks ? ["public" as const] : []), ...(canOpenWhole ? ["whole" as const] : [])] : [];
  const needs = opens.length === 0 ? "links" : address.state !== "on" ? "address" : address.hasTunnel ? null : "tunnel";
  return {
    exposures: [...(devices === undefined ? ["apps" as const] : []), "lan", ...(["on", "wireguard"].includes(remoteInfo().state) ? ["private" as const] : []), ...(needs ? [] : opens)],
    opens,
    ...(!hasAccount && !signsIn && { isUnclaimed: true as const }),
    ...(["films", "series"].some((folder) => Object.hasOwn(folders, folder)) && { hasVideo: true as const }),
    ...(needs && { publicNeeds: needs }),
  };
}

const givenTo = (id: string, apps: Box["apps"]) => changesOf(id, apps).findLast(({ devices }) => devices)?.devices ?? givenIn(apps[id]!.devices);

/** What the list of USB devices says about one, which comes with the system; see hwdb(7). */
const inUsbList = new Map<string, Promise<{ maker: string; product: string }>>();
function listed(id: string) {
  const known = inUsbList.get(id);
  if (known) return known;
  const [vendor, product] = id.toUpperCase().split(":");
  const found = exec("systemd-hwdb", ["query", `usb:v${vendor}p${product}`]).then(
    ({ stdout }) => {
      const valueOf = (name: string) => new RegExp(`^ID_${name}_FROM_DATABASE=(.*)$`, "m").exec(stdout)?.[1] ?? "";
      return { maker: valueOf("VENDOR"), product: valueOf("MODEL") };
    },
    () => ({ maker: "", product: "" }),
  );
  inUsbList.set(id, found);
  return found;
}

const SORTS: Record<string, AppDevices["free"][number]["sort"]> = { "01": "sound", "02": "serial", "03": "input", "07": "printer", "0a": "serial", "0e": "camera", e0: "bluetooth" };
async function about(id: string, one?: Plugged) {
  const list = await listed(id);
  const maker = one?.maker || list.maker;
  const says = one?.product || list.product || (maker ? `USB device from ${maker}` : "USB device");
  const sort = one?.classes.map((number) => SORTS[number] ?? null).find(Boolean) ?? (/uart|serial/i.test(`${says} ${list.product}`) ? ("serial" as const) : null);
  return { says, maker: maker || null, sort };
}

async function devicesOf(id: string, caller: Caller): Promise<AppDevices | Response> {
  const { apps } = readBox();
  if (!isKnown(id) || apps[id]!.devices === undefined) return json({ error: "the app can't be given devices" }, 404);
  const all = pluggedIn();
  const stateOf = (found: Plugged[]) => (found.length === 0 ? "away" : found.length > 1 ? "twins" : apps[id]!.running && isInMachine(found[0]!) ? "in-use" : "waiting");
  const given = givenTo(id, apps).map((device) => ({ device, found: find(device, all) }));
  const mine = given.flatMap(({ found }) => (found.length === 1 ? found : []));
  const userOf = (one: Plugged) => Object.entries(apps).find(([other, { enabled }]) => other !== id && enabled && givenTo(other, apps).some((device) => find(device, all).includes(one)))?.[1].name;
  return {
    ...(mayDo(caller, "apps.network") && { canChange: true as const }),
    isChanging: changesOf(id, apps).some((patch) => patch.devices !== undefined),
    given: await Promise.all(given.map(async ({ device, found }) => ({ ...device, ...(await about(device.id, found[0])), state: stateOf(found) }))),
    free: await Promise.all(
      all.filter((one) => !mine.includes(one)).map(async (one) => {
        const [what, usedBy] = [await about(one.id, one), userOf(one)];
        return { ...describe(one, all), ...what, name: what.says, ...(usedBy && { usedBy }) };
      }),
    ),
  };
}

function changeDevices(id: string, { devices }: Record<string, unknown>, by: By): Response {
  const { apps } = readBox();
  if (!isKnown(id) || apps[id]!.devices === undefined) return json({ error: "the app can't be given devices" }, 404);
  if (!apps[id]!.enabled) return json({ error: "the app is not installed" }, 409);
  const { devices: wanted = [] } = parsed(id, { devices });
  const other = Object.entries(apps).find(([one, { enabled }]) => one !== id && enabled && givenTo(one, apps).some((device) => wanted.some((mine) => overlap(mine, device))));
  if (other) return json({ error: `${other[1].name} has that already` }, 409);
  return queued(id, { devices: wanted }, by);
}

async function detailOf(id: string, caller: Caller): Promise<AppDetail | Response> {
  const { apps } = readBox();
  if (!Object.hasOwn(apps, id)) return json({ error: "unknown app" }, 404);
  const app = apps[id]!;
  const [inputs, account] = await Promise.all([inputsOf(id, app), accountOf(id, app)]);
  const update = mayDo(caller, "settings.manage") && newerOf(id, app);
  const isForApps = app.enabled && (networkNow(id, apps).ingress.from === "apps" || Object.entries(apps).some(([other, { enabled }]) => enabled && networkNow(other, apps).egress.apps.includes(id)));
  return {
    ...(inputs.length > 0 && { inputs }),
    ...(app.variables !== undefined && { variables: variablesOf(id, app, apps) }),
    ...(account && { account: { name: account.name } }),
    ...(mayDo(caller, "folders.manage") && { sharing: sharingOf(id, app, apps) }),
    ...(app.devices !== undefined && { canHaveDevices: true as const }),
    ...(app.version && { version: app.version }),
    ...(update && { update }),
    dataDir: app.dataDir,
    uid: app.uid,
    parts: partsOf(app),
    ...notesOf(app),
    folders: foldersOf(app),
    links: app.links,
    reasons: app.reasons,
    network: {
      now: networkNow(id, apps),
      standard: named(app.standard),
      ...(mayDo(caller, "apps.network") && { canChange: true }),
      isChanging: changesOf(id, apps).some(isAboutNetwork),
      hints: [],
      ...(mayDo(caller, "apps.logs") ? lately(id) : { blocked: [] }),
      ...exposuresOf(app),
      ...differing(id, app, apps),
      ...(app.hasMdns && { hasMdns: true }),
      link: publicLink(networkNow(id, apps)),
      ...(isForApps && { forApps: forApps(id, app) }),
    },
  };
}

// --- changes ---

/** Empty when systemd doesn't say. */
const unitState = (unit: string) => exec("systemctl", ["show", "-P", "ActiveState", unit]).then(({ stdout }) => stdout.trim(), () => "");

/** Done once systemd knows. Until it is off, or up and answers, the app shows as busy, unless that takes too long. */
async function work(id: string, app: App, action: "restart" | "start" | "stop", by: By) {
  const mine = { action };
  const isMine = () => working.get(id) === mine;
  const end = () => void (isMine() && working.delete(id));
  const until = (isDone: () => Promise<boolean>, seconds: number) => wait(async () => (!isMine() || (await isDone()) ? null : "not yet"), seconds);
  const service = app.target.replace(/target$/, "service");
  working.set(id, mine);
  try {
    if (action === "restart") {
      // Before that there is nothing to restart for systemd, so it would do nothing.
      await until(async () => (await unitState(app.target)) === "active", 60);
      if (isMine()) await exec("systemctl", ["--no-ask-password", "try-restart", app.target]);
    } else await askOver(RUN_SOCKET, `${action} ${id} ${JSON.stringify(by)}`);
  } catch (error) {
    end();
    throw error;
  }
  if (action === "stop") return void until(async () => !runs(app.slice), 120).finally(end);
  // One that still stops from before can answer as well; its service begins once that is over.
  void until(async () => ["activating", "active"].includes(await unitState(service)) && (await ask(id, app)), 60).finally(end);
}

function queue(app: string, patch: Omit<AppRequest, "app">, by: By) {
  const id = randomUUID();
  const tmp = join(REQUESTS, `.${id}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify({ app, ...patch, by }), { mode: 0o600 });
  fs.renameSync(tmp, join(REQUESTS, `${id}.json`));
}

/** Kept as chosen, also when the catalog says the same now: a later version of that must not open what someone closed. */
function networkPatch(id: string, chosen: unknown): NetworkChange {
  const { ingress, egress, mdns } = (chosen ?? {}) as Record<string, unknown>;
  if (ingress === undefined && egress === undefined && mdns === undefined) return {};
  try {
    const { app: _, ...patch } = parseRequest(JSON.stringify({ app: id, ingress, egress, mdns }), isKnown);
    const { ports, devices } = readBox().apps[id]!;
    const problem = patch.ingress && ingressProblem(patch.ingress, { ports, isMachine: devices !== undefined });
    if (problem) throw new Error(problem);
    return patch;
  } catch (error) {
    throw new Refused(400, (error as Error).message);
  }
}

function isOpening(id: string, { ingress }: { ingress?: { from?: unknown; whole?: unknown } | null }) {
  const now = networkNow(id, readBox().apps).ingress;
  return ingress?.from === "public" && (now.from !== "public" || (ingress.whole !== undefined && !now.whole));
}

/** Who asks for a change. */
type Asker = Pick<Call, "caller" | "request">;

/** With the password: an app gets to see the cookie, and could open itself to everyone with it. */
async function checkOpening(id: string, patch: NetworkChange, { caller, request }: Asker) {
  if (!isOpening(id, patch)) return;
  if (!mayDo(caller, "apps.public")) throw new Refused(403, "Only an Admin can open an app to everyone");
  refuseUnconfirmed(caller, request);
  const { problem, about } = await askAddress({ action: "open", app: id, by: byOf(caller) });
  if (problem) throw new Refused(409, problem === "name-in-use" ? `${about} is in use already at Cloudflare. Remove its record there` : "Cloudflare doesn’t answer, or no longer knows the key. Look under Address");
}

/** All that changes who can open an app comes here, also an install. */
async function changeNetwork(id: string, chosen: unknown, by: By, asker: Asker, more: Omit<AppRequest, "app"> = {}): Promise<Response> {
  if (!isKnown(id)) return json({ error: "unknown app" }, 404);
  const patch = networkPatch(id, chosen);
  await checkOpening(id, patch, asker);
  const wanted = { ...more, ...patch };
  if (Object.keys(wanted).length === 0) return json({ error: "say what to change" }, 400);
  if (jsonFiles(REQUESTS).length >= MAX_QUEUED) return json({ error: "too many changes are waiting" }, 503);
  queue(id, wanted, by);
  return json({}, 202);
}

/** Root checks the same again. Here, so that whoever asked hears it at once. */
async function checkInputs(id: string, app: App, asked: unknown, isInstall: boolean, confirm = () => {}): Promise<InputValues> {
  const entered = await enteredFor(id, app);
  const values = () => {
    try {
      return parseRequest(JSON.stringify({ app: id, inputs: asked }), isKnown).inputs!;
    } catch (error) {
      throw new Refused(400, (error as Error).message);
    }
  };
  const inputs = values();
  const problem = inputProblem(app.inputs ?? {}, inputs, (name) => !isInstall || Object.hasOwn(entered, name));
  if (problem) throw new Refused(400, problem);
  if (Object.keys(inputs).some((name) => Object.hasOwn(entered, name))) confirm();
  return inputs;
}

function changeLook(id: string, body: Record<string, unknown>): Response {
  if (!isKnown(id)) return json({ error: "unknown app" }, 404);
  if (!readBox().apps[id]!.enabled) return json({ error: "the app is not installed" }, 409);
  changeTile(id, body, isFull);
  return json({});
}

async function changeInputs(id: string, body: Record<string, unknown>, by: By): Promise<Response> {
  const app = readBox().apps[id];
  if (!isKnown(id) || !app) return json({ error: "unknown app" }, 404);
  if (!app.enabled) return json({ error: "the app is not installed" }, 409);
  const inputs = await checkInputs(id, app, body, false);
  if (Object.keys(inputs).length === 0) return json({ error: "say what to change" }, 400);
  if (jsonFiles(REQUESTS).length >= MAX_QUEUED) return json({ error: "too many changes are waiting" }, 503);
  queue(id, { inputs }, by);
  return json({}, 202);
}

function changeVariables(id: string, { variables: asked, confirmed }: Record<string, unknown>, by: By): Response {
  const { apps } = readBox();
  const app = apps[id];
  if (!isKnown(id) || !app) return json({ error: "unknown app" }, 404);
  if (app.variables === undefined) return json({ error: "the app is a virtual machine, which has no variables" }, 404);
  const { variables = {} } = parsed(id, { variables: asked });
  if (Object.keys(variables).length === 0) return json({ error: "say what to change" }, 400);
  const problem = variablesProblem(partsOf(app).map(({ name }) => name), variables, variablesNow(id, app, apps));
  if (problem) return json({ error: problem }, 400);
  const ofBox = variablesOf(id, app, apps).filter(({ part, name, own }) => warningFor(own, variables[`${part}/${name}`] ?? null) && Object.hasOwn(variables, `${part}/${name}`));
  if (ofBox.length > 0 && confirmed !== true) {
    return json({ error: `the box fills in ${ofBox.map(({ name }) => name).join(", ")} itself. With something else the app may not work, or not be able to read what it saved before. Send confirmed: true to go on`, code: "of-box" }, 409);
  }
  return queued(id, { variables }, by);
}

async function change(id: string, action: Action | "restart", by: By, asker: Asker, body: Record<string, unknown> = {}): Promise<Response> {
  const confirm = () => refuseUnconfirmed(asker.caller, asker.request);
  const { apps, address } = readBox();
  if (!Object.hasOwn(apps, id)) return json({ error: "unknown app" }, 404);
  const app = apps[id]!;
  if (action === "restart") {
    if (!app.enabled || !app.running) return json({ error: "the app is not running" }, 409);
    if (!working.has(id)) {
      void work(id, app, action, by).catch((error: unknown) => console.error(`restarting ${id}:`, error));
      note(by, { what: "restart", app: app.name });
    }
    return json({}, 202);
  }
  if (action === "start" || action === "stop") {
    if (!app.enabled) return json({ error: "the app is not installed" }, 409);
    await work(id, app, action, by);
    return json({}, 202);
  }
  if (action === "install" && app.needsHttps && !address) return json({ error: NO_ADDRESS }, 409);
  if (action === "install" && isDeletingData(id, apps)) return json({ error: DELETING }, 409);
  const deleteData = action === "remove" && body.deleteData === true && { deleteData: true as const };
  if (deleteData) confirm();
  const inputs = action === "install" ? await checkInputs(id, app, body.inputs ?? {}, true, confirm) : {};
  const folders = action === "install" && body.folders !== undefined && { folders: checkFolders(id, body.folders, true, confirm) };
  return changeNetwork(id, body.network, by, asker, { ...ACTIONS[action], ...(Object.keys(inputs).length > 0 && { inputs }), ...folders, ...deleteData });
}

const DELETING = "its data is being deleted; try again after that";
const isDeletingData = (id: string, apps: Box["apps"]) => changesOf(id, apps).some((patch) => patch.deleteData);

function updateApp(id: string, { version }: Record<string, unknown>, by: By): Response {
  const app = isKnown(id) ? readBox().apps[id]! : null;
  if (!app) return json({ error: "unknown app" }, 404);
  if (!app.enabled) return json({ error: "the app is not installed" }, 409);
  if (typeof version !== "string") return json({ error: "say which version you saw" }, 400);
  const { update } = parsed(id, { update: version });
  return queued(id, { update }, by);
}

function deleteData(id: string, by: By): Response {
  const { apps } = readBox();
  if (!isKnown(id)) return json({ error: "unknown app" }, 404);
  if (isDeletingData(id, apps)) return json({ error: DELETING }, 409);
  if (accessOf(id, apps).enabled) return json({ error: "first remove the app" }, 409);
  if (!fs.existsSync(apps[id]!.dataDir)) return json({ error: "the app has no data here" }, 409);
  return queued(id, { deleteData: true }, by);
}

// --- shared folders ---

/** For how long one shows that could not be made. */
const FAILED_FOR = 3600;
/** What is on the disk is measured every minute. */
const MEASURED_IN = 120;
/** The box forgets the name of one that is being removed before its files are gone. */
const folderNames = new Map<string, string>();

function listFolders(): SharedFolder[] {
  const { apps, sharedFolders } = readBox();
  const about = (app = "") => (app.startsWith(SHARED_FOLDER) ? app.slice(SHARED_FOLDER.length) : undefined);
  const queued = pending(apps).map(([app, patch]) => ({ app, patch, state: "applying" as const, reason: undefined, time: 0 }));
  const last = new Map([...statuses(), ...queued].flatMap((one) => (about(one.app) ? [[about(one.app)!, one] as const] : [])));
  const there = foldersIn(sharedFolders);
  const { drives } = readDrives();
  const disk = diskUsage();
  const measured = [...disk.keys()].flatMap((whose) => (whose.startsWith("folders/") ? [whose.slice("folders/".length)] : []));
  const goneOf = (id: string): SharedFolder["gone"] => {
    if (Object.hasOwn(there, id)) return undefined;
    const { state, patch } = last.get(id) ?? {};
    if (state === "applying") return undefined;
    return patch?.sharedFolder && "name" in patch.sharedFolder ? "not-made" : "files-left";
  };
  const isShown = (id: string) => {
    const { state, time = 0 } = last.get(id) ?? {};
    if (state === "applying" || state === "applied") return state === "applying";
    const ago = Date.now() / 1000 - time;
    // Someone can have deleted the files by hand since.
    return goneOf(id) === "not-made" ? ago < FAILED_FOR : measured.includes(id) || ago < MEASURED_IN;
  };
  const usesOf = (accessTo: (app: string) => Record<string, unknown>) =>
    Object.keys(apps).flatMap((app) =>
      Object.entries(accessTo(app)).flatMap(([folder, value]) => {
        const access = accessIn(value);
        const inside = access?.use.slice(idIn(access).length + 1) || null;
        return access ? [{ id: idIn(access), use: { app, folder, folderName: apps[app]!.folders[folder] ?? null, inside, can: access.can } }] : [];
      }),
    );
  const uses = usesOf((app) => accessOf(app, apps).folders);
  // The system that runs still gives these, whatever was chosen since.
  const now = usesOf((app) => foldersIn(apps[app]!.access));
  const onDisk = foldersInside();
  const others = [...new Set([...last.keys(), ...measured])].filter((id) => !Object.hasOwn(there, id) && isShown(id));
  return [...Object.keys(there), ...others].map((id) => {
    const { state, patch, reason = "unknown reason" } = last.get(id) ?? {};
    const { name, kind, limit, drive, path } = foldersIn(there[id] ?? patch?.sharedFolder) as Partial<SharedFolderSetting>;
    if (name) folderNames.set(id, String(name));
    const appsIn = (all: typeof uses) => all.filter((one) => one.id === id).map(({ use }) => use.app);
    const leaving = [...new Set(appsIn(now))].filter((app) => !appsIn(uses).includes(app));
    const gone = goneOf(id);
    const mine = uses.filter((one) => one.id === id).map(({ use }) => use);
    const listed = onDisk.flatMap((use) => (use.startsWith(`${id}/`) ? [use.slice(id.length + 1)] : [])).sort();
    const inside = [...new Set([...mine.flatMap((use) => use.inside ?? []), ...listed])];
    return {
      id,
      name: folderNames.get(id) ?? id,
      kind: kind ?? null,
      limit: String(limit ?? "90%"),
      used: disk.get(`folders/${id}`) ?? null,
      uses: mine,
      ...(inside.length > 0 && { inside }),
      busy: state !== "applying" ? null : !patch?.sharedFolder ? "remove" : "name" in patch.sharedFolder ? "add" : null,
      failure: state === "failed" || state === "reverted" ? reason : gone ? "its files are still there" : null,
      ...(leaving.length > 0 && { leaving }),
      ...(gone && { gone }),
      ...(drive !== undefined && { on: { drive, name: drives[drive]?.name ?? drive, path: path ?? null, isHere: isHere(drive) } }),
    };
  });
}

/** Root checks the same again. Here, so that whoever asked hears it at once. */
function parsed(app: string, patch: Record<string, unknown>) {
  try {
    return parseRequest(JSON.stringify({ app, ...patch }), isKnown);
  } catch (error) {
    throw new Refused(400, (error as Error).message);
  }
}

function checkFolders(id: string, asked: unknown, isInstall: boolean, confirm = () => {}) {
  const { apps, sharedFolders } = readBox();
  const now = accessOf(id, apps);
  if (!isInstall && !now.enabled) throw new Refused(409, "the app is not installed");
  const folders = parsed(id, { folders: asked }).folders!;
  const shared = Object.fromEntries(listFolders().filter(({ id, busy }) => busy === "add" || (busy === null && Object.hasOwn(foldersIn(sharedFolders), id))).map((folder) => [folder.id, folder]));
  const problem = accessProblem(folders, now.folders, ownFolders(apps[id]!), shared, manyIn(apps[id]!));
  if (problem) throw new Refused(400, problem);
  // Root makes the folder on it, or sees that it is not there.
  const away = Object.entries(folders).flatMap(([name, access]) => (access && accessIn(now.folders[name])?.use !== access.use ? (shared[idIn(access)]!.on ?? []) : [])).find(({ isHere }) => !isHere);
  if (away) throw new Refused(409, `first plug in the drive "${away.name}"`);
  // Also what it seems to have: when the box could not finish taking that away, giving it back is giving.
  if (Object.values(folders).some((access) => access !== null)) confirm();
  return folders;
}

function queued(app: string, patch: Omit<AppRequest, "app">, by: By, answer: unknown = {}) {
  if (jsonFiles(REQUESTS).length >= MAX_QUEUED) return json({ error: "too many changes are waiting" }, 503);
  queue(app, patch, by);
  return json(answer, 202);
}

function changeAccess(id: string, body: Record<string, unknown>, by: By, confirm: () => void): Response {
  if (!isKnown(id)) return json({ error: "unknown app" }, 404);
  const folders = checkFolders(id, body, false, confirm);
  return Object.keys(folders).length === 0 ? json({ error: "say what to change" }, 400) : queued(id, { folders }, by);
}

function addFolder({ name, kind, drive, path, limit = drive === undefined ? "90%" : NO_LIMIT }: Record<string, unknown>, by: By): Response {
  const id = randomUUID().slice(0, 8);
  const { sharedFolder } = parsed(`${SHARED_FOLDER}${id}`, { sharedFolder: { name, kind, limit, drive, path } });
  if (sharedFolder && "name" in sharedFolder && sharedFolder.drive !== undefined) {
    const { apps, sharedFolders } = readBox();
    // With what waits: both can be added in one go.
    const asked = changesOf(`${DRIVE}${sharedFolder.drive}`, apps).at(-1);
    if (!(asked ? asked.drive : Object.hasOwn(readDrives().drives, sharedFolder.drive))) return json({ error: "that drive is not there" }, 404);
    const other = overlapping(sharedFolder, foldersIn(sharedFolders));
    if (other) return json({ error: `"${nameIn({ use: other, can: "read" }, foldersIn(sharedFolders))}" has files there already` }, 409);
  }
  return queued(`${SHARED_FOLDER}${id}`, { sharedFolder }, by, { id });
}

function removeFolder(id: string, { understood }: Record<string, unknown>, by: By, confirm: () => void): Response {
  const { apps } = readBox();
  const folder = listFolders().find((one) => one.id === id && one.busy !== "add");
  if (!folder || folder.gone === "not-made") return json({ error: "that shared folder is not there" }, 404);
  const users = [...new Set(folder.uses.map(({ app }) => apps[app]!.name))];
  if (users.length > 0) return json({ error: `first take it away from ${users.join(", ")}` }, 409);
  if (folder.on) return queued(`${SHARED_FOLDER}${id}`, { sharedFolder: null }, by);
  if (understood !== true) return json({ warning: `All files in ${folder.name} go with it, for good. ${hasBackups(id) ? "Only what is in the backups by now stays" : "No backup has them"}` }, 409);
  confirm();
  return queued(`${SHARED_FOLDER}${id}`, { sharedFolder: null }, by);
}

// --- drives ---

async function listDrives(): Promise<Drive[]> {
  const { apps } = readBox();
  const { drives } = readDrives();
  const all = (await plugged()).filter(({ isOwn }) => !isOwn);
  const out = ejected(all);
  const [room, onDisk, folders] = [roomOn(), foldersInside(), listFolders()];
  const places = Object.entries(readConf().places).flatMap(([name, { disk }]) => (disk ? [{ name, disk }] : []));
  const queued = pending(apps).map(([app, patch]) => ({ app, patch, state: "applying" as const, reason: undefined, time: 0 }));
  const last = new Map([...statuses(), ...queued].flatMap((one) => (one.app?.startsWith(DRIVE) ? [[one.app.slice(DRIVE.length), one] as const] : [])));
  const isRecent = ({ state, time = 0 }: { state: ApplyStatus["state"]; time?: number }) => state === "applying" || (state !== "applied" && Date.now() / 1000 - time < FAILED_FOR);
  // Also those that could not be added, for who asked: the last try of each.
  const tries = [...last].flatMap(([id, one]) => (!uuidsIn({ drives }).includes(one.patch?.drive?.uuid ?? "") && one.patch?.drive && isRecent(one) ? [[id, one.patch.drive] as const] : []));
  const tried = tries.filter(([, { uuid }], n) => tries.findLastIndex(([, other]) => other.uuid === uuid) === n);
  const besides = (uuid: string | null) => {
    if (uuid === null) return {};
    const [mine, gone] = [all.find((one) => one.uuid === uuid), out.find((one) => one.uuid === uuid)];
    const same = mine ? all.filter(({ parent, isEfi }) => parent === mine.parent && !isEfi) : gone ? out.filter(({ hostId }) => hostId === gone.hostId) : [];
    const others = same.flatMap((one) => (one.uuid && one.uuid !== uuid ? [one.uuid] : []));
    return others.length > 0 && { with: others };
  };
  const added = [...Object.entries(drives), ...tried].map(([id, { name, uuid }]): Drive => {
    const found = all.find((one) => one.uuid === uuid) ?? out.find((one) => one.uuid === uuid);
    const { state, patch, reason = "unknown reason" } = last.get(id) ?? {};
    const isThere = all.some((one) => one.uuid === uuid);
    const inside = onDisk.flatMap((use) => (use.startsWith(`${id}/`) ? [use.slice(id.length + 1)] : [])).sort();
    return {
      id,
      name,
      uuid,
      ...aboutDrive(found),
      ...besides(uuid),
      state: isThere ? (!Object.hasOwn(drives, id) ? "plugged" : isHere(id) ? "here" : cantMount(id) ? "failed" : "starting") : found ? "ejected" : "away",
      ...(room[id] && { free: room[id].free, ...(room[id].isReadOnly && { isReadOnly: true as const }) }),
      ...(isHere(id) && inside.length > 0 && { inside }),
      folders: folders.flatMap(({ id: folder, name, on, gone }) => (on?.drive === id && !gone ? [{ id: folder, name, path: on.path }] : [])),
      busy: state !== "applying" ? null : patch?.drive ? "add" : "remove",
      failure: state === "failed" || state === "reverted" ? reason : null,
    };
  });
  const isAdded = ({ uuid }: { uuid: string | null }) => added.some((one) => uuid !== null && one.uuid === uuid);
  const others = [...all.map((one) => ({ ...one, state: "plugged" as const })), ...out.map((one) => ({ ...one, state: "ejected" as const }))].filter((one) => !isAdded(one));
  return [
    ...added,
    ...others.map((one): Drive => {
      const trouble = "isUsb" in one ? troubleOf(one, all, places.map(({ disk }) => disk)) : null;
      const place = places.find(({ disk }) => disk === one.uuid)?.name;
      return { uuid: one.uuid, ...aboutDrive(one), ...besides(one.uuid), state: one.state, ...(trouble && { trouble }), ...(place && { place }), folders: [], busy: null, failure: null };
    }),
  ];
}
const aboutDrive = (one?: Pick<Drive, "label" | "model" | "size" | "format">) => ({ label: one?.label ?? null, model: one?.model ?? null, size: one?.size ?? null, format: one?.format ?? null });

async function addDrive({ uuid, name }: Record<string, unknown>, by: By): Promise<Response> {
  const id = randomUUID().slice(0, 8);
  const { drive } = parsed(`${DRIVE}${id}`, { drive: { name, uuid } });
  const all = await listDrives();
  const found = all.find((one) => one.uuid === drive!.uuid);
  if (!found || found.state === "ejected") return json({ error: "that drive is not plugged in" }, 404);
  if (found.id !== undefined && (found.state !== "plugged" || found.busy)) return json({ error: "that drive was added already" }, 409);
  if (found.trouble) return json({ error: troubleText(found.trouble, found.format) }, 409);
  return queued(`${DRIVE}${id}`, { drive }, by, { id });
}

async function removeDrive(id: string, by: By): Promise<Response> {
  const found = (await listDrives()).find((one) => one.id === id && one.busy !== "add");
  if (!found) return json({ error: "that drive is not there" }, 404);
  if (found.folders.length > 0) return json({ error: `first remove the shared folders on it: ${found.folders.map(({ name }) => name).join(", ")}` }, 409);
  return queued(`${DRIVE}${id}`, { drive: null }, by);
}

/** Root says when it is done: for ejecting, that the drive can be unplugged. */
async function switchDrive(what: "eject" | "back", uuid: string, { keepOpen }: Call): Promise<Response> {
  keepOpen();
  if (!/^[A-Za-z0-9-]{4,40}$/.test(uuid)) return json({ error: "that is not a drive" }, 404);
  const answer = (await answerOver(RUN_SOCKET, `${what} ${uuid}`)).trim();
  return answer === "done" ? json({}) : json({ error: answer || "the box did not do that" }, 409);
}

// --- backups ---

function backups(caller: Caller) {
  const changing = new Set([
    ...pending(readBox().apps).map(([app]) => app),
    ...statuses().flatMap(({ app, state }) => (app && state === "applying" ? [app] : [])),
  ]);
  return backupInfo((app) => changing.has(app), mayDo(caller, "backups.manage"), mayDo(caller, "folders.manage"));
}

/** `choose`: for a folder of an app, or for a shared one. */
const chooseFolder = (choose: typeof chooseBackup, id: string, action: "on" | "off", { body, caller }: Call): Response =>
  jsonFiles(REQUESTS).length >= MAX_QUEUED
    ? json({ error: "too many changes are waiting" }, 503)
    : answered(choose(id, action, body, (app, patch) => queue(app, patch, byOf(caller))));

/** The password: whoever has the cookie could have an app go back to when someone else still had an account in it. */
const restoring = (kind: "apps" | "folders", what: "restore" | "put-back" | "start-empty") => ({
  needs: "backups.manage" as const,
  asksPassword: true as const,
  run: async ({ id, body, caller }: Call) => {
    const wish = [what, `${kind === "folders" ? SHARED_FOLDER : ""}${id}`, ...(what === "restore" ? [String(body.place), String(body.backup)] : [])];
    return answered(await askRestore(wish, byOf(caller)));
  },
});

async function showCode({ caller, request, keepOpen }: Call, isNew: boolean) {
  keepOpen();
  if (isNew) {
    const replaced = await askForCode("replace", byOf(caller));
    if ("refused" in replaced) return json(replaced.refused, 409);
    console.log(`${nameOf(caller)} replaced the recovery code`);
    // Nobody is there to write it down, so it must not count as shown.
    if (request.signal.aborted) return json({});
  }
  // Replacing takes a while.
  refuseIfEnded(caller, "backups.code");
  const shown = await askForCode("show", byOf(caller));
  if ("refused" in shown) return json(shown.refused, 409);
  console.log(`${nameOf(caller)} was shown the recovery code`);
  return json(shown.sheet);
}

// --- access from outside ---

async function switchRemote(asked: "connect" | "off" | "wireguard", caller: Caller) {
  await (asked === "wireguard" ? turnOnWireguard(byOf(caller)) : askRemote(asked, byOf(caller)));
  console.log(`${nameOf(caller)} asked for access from outside: ${asked}`);
  return json({});
}

const dropDevices = () => dropRemoteDevices(listPeople("root")).catch((error: unknown) => console.error("removing devices from outside:", error));
void dropDevices();
setInterval(dropDevices, 15_000);

async function changePersonHere(id: string, body: Record<string, unknown> | null, caller: Caller) {
  await changePerson(id, body, caller);
  await dropDevices();
}

// --- its own address ---

function addressPage(): AddressPage {
  const wantsDoor = ({ signIn }: App) => signIn?.door === true && !signIn.header;
  const knowsIt = (app: App) => app.signsIn || wantsDoor(app) || fs.readFileSync(join(app.compose, "compose.json"), "utf8").includes("APP_URL");
  const { address, apps } = readBox();
  const installed = Object.values(apps).filter(({ enabled }) => enabled);
  const running = installed.filter(({ running, compose }) => running && fs.existsSync(join(compose, "compose.json")));
  const names = (apps: App[]) => apps.map(({ name }) => name);
  return { ...addressInfo(), restarts: names(running.filter(knowsIt)), closes: names(running.filter(wantsDoor)), breaks: address ? names(installed.filter(({ needsHttps }) => needsHttps)) : [] };
}

async function switchAddress(action: "on" | "again" | "off" | "tunnel", { domain, key, goOn }: Record<string, unknown>, caller: Caller) {
  const asked = { action, domain: textOf(domain).trim().toLowerCase(), key: textOf(key).trim(), goOn: goOn === true };
  const answer = await askAddress({ ...asked, by: byOf(caller) });
  console.log(`${nameOf(caller)} asked for the address ${asked.domain}: ${action}`);
  return json(answer);
}

// --- http ---

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } });

const TYPES: Record<string, string> = {
  ".css": "text/css",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};
// Inline styles: menus and dialogs add a <style> that locks scrolling.
// With its own address, to see whether this browser gets there. blob: for a picture that someone chooses here.
const PAGE_CSP =
  `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob:; font-src 'self'; connect-src 'self'${ADDRESS ? ` https://${ADDRESS}` : ""}; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
// Icons come with the apps. Opened on its own, an SVG is a document that could run scripts as the dashboard.
const ICON_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
// Another picture has another address.
const PICTURE_HEADERS = { "content-type": "image/png", "content-security-policy": ICON_CSP, "x-content-type-options": "nosniff", "cache-control": "private, max-age=31536000, immutable" };

// Small, so all in memory; a request can then never name a path outside of it.
const site = new Map(
  fs
    .readdirSync(SITE, { recursive: true, encoding: "utf8" })
    .filter((name) => fs.statSync(join(SITE, name)).isFile())
    .map((name) => {
      const headers = {
        "content-type": TYPES[extname(name)] ?? "application/octet-stream",
        "content-security-policy": name.startsWith("apps/") ? ICON_CSP : PAGE_CSP,
        "x-content-type-options": "nosniff",
        "cache-control": name.startsWith("assets/") ? "public, max-age=31536000, immutable" : "no-cache",
      };
      return [name === "index.html" ? "/" : `/${name}`, { body: fs.readFileSync(join(SITE, name)), headers }];
    }),
);

function isRemoteName(hostname: string) {
  const remote = remoteInfo();
  return remote.state === "on" && remote.address.toLowerCase() === hostname;
}

/** Against DNS rebinding: a foreign site can point its own name at this box, but not the box's name or its address. */
const isAllowedHost = (hostname: string) =>
  hostname === "localhost" || isRemoteName(hostname) || readBox().names.includes(hostname) || isIP(hostname.replace(/^\[|\]$/g, "")) !== 0;

/** For people who got here by a name we can't trust, like the one their router made up. */
function otherName() {
  const { hostName, names } = readBox();
  const addresses = Object.values(networkInterfaces())
    .flatMap((addresses) => addresses ?? [])
    .filter(({ family, internal }) => family === "IPv4" && !internal)
    .map(({ address }) => address);
  // No redirect: a device that can't find .local names would end up on an error, without the address.
  const links = [names[1], ...addresses].map((name) => `<p><a href="http://${name}/">http://${name}/</a></p>`);
  return new Response(
    `<!doctype html><meta name="viewport" content="width=device-width"><title>${hostName}</title>
<p>Open ${hostName} here; if the first link doesn't work, use the next:</p>${links.join("")}`,
    { status: 403, headers: { "content-type": TYPES[".html"]!, "cache-control": "no-store" } },
  );
}

/** Against CSRF: browsers don't let other sites send these headers without asking us first, and we never agree. */
const isFromDashboard = (request: Request, url: URL) =>
  request.headers.get("origin") === url.origin &&
  request.headers.get("x-erf") === "1" &&
  request.headers.get("content-type") === "application/json";

/** The same for what is only read. Browsers leave out `Origin` when a page asks its own server. */
const isAsked = (request: Request, url: URL) =>
  request.method === "GET" && request.headers.get("x-erf") === "1" && [null, url.origin].includes(request.headers.get("origin"));

/** `keepOpen`: for an answer that goes on, also when there is nothing to say for a while. */
type Client = { keepOpen: () => void } & ({ isAdmin: true } | { isAdmin: false; address: string });

const withCookies = (response: Response, cookies: string[]) => {
  for (const cookie of cookies) response.headers.append("set-cookie", cookie);
  return response;
};

const refusal = ({ message, status, code, seconds }: Refused) => json({ error: message, code, seconds }, status);

// --- DNS for the home ---

function homeDnsPage() {
  const { homeDns, apps } = readBox();
  const able = Object.entries(apps).flatMap(([id, { enabled, name, ports = {} }]) => (enabled && Object.values(ports).some(({ type }) => type === "dns") ? [{ id, name }] : []));
  return homeDnsInfo(homeDns, able, changesOf(HOME_DNS), statuses().findLast(({ app }) => app === HOME_DNS));
}

/** `app`: null for the box itself. */
async function turnOnHomeDns(app: unknown, by: By) {
  const { ip, apps } = await homeDnsPage();
  if (ip === null) return json({ error: "the box is on no network" }, 409);
  if (app !== null && !apps.some(({ id }) => id === app)) return json({ error: "that app can't answer lookups for the home" }, 409);
  return queued(HOME_DNS, { homeDns: { ip, ...(app !== null && { app: String(app) }) } }, by);
}

type Call = { caller: Caller; id: string; query: URLSearchParams; body: Record<string, unknown>; request: Request; keepOpen: () => void };
/** Its own service does that, as root: see wifi-service.ts. */
async function wifi(path: string, body?: Record<string, unknown>) {
  const init = { unix: WIFI_SOCKET, ...(body ? { method: "POST", body: JSON.stringify(body) } : {}) };
  const response = await fetch(`http://localhost/${path}`, init as RequestInit).catch(() => null);
  return response ? json(await response.json(), response.status) : json({ error: "the Wi-Fi does not answer", code: "wifi-no-answer" }, 503);
}

/**
 * `asksPassword`: for what would let whoever has a copy of the cookie stay; "now" also when they typed it minutes ago;
 * "typed" also when they used a passkey instead.
 * `isWork`: for what goes on for a while. An app on another port can't read an answer, but the cookie comes along, so its
 * page could start them again and again.
 */
type Route = { needs: Permission; asksPassword?: true | "now" | "typed"; isWork?: true; run: (call: Call) => unknown };

const answered = ({ status, body }: Answer) => json(body, status);

/** Anything here answers with JSON: a Response, or what goes in one. */
const ROUTES: Record<string, Route> = {
  "GET apps": { needs: "status.read", run: ({ caller }) => boxInfo(caller) },
  "GET metrics": { needs: "status.read", run: ({ query }) => metricsFor(null, query) },
  "GET apps/:id": { needs: "apps.install", run: ({ id, caller }) => detailOf(id, caller) },
  "GET apps/:id/metrics": { needs: "status.read", run: ({ id, query }) => metricsFor(id, query) },
  "GET live": {
    needs: "status.read",
    isWork: true,
    run: ({ caller, query, request, keepOpen }) => {
      const { apps } = readBox();
      const sliceOf = (app: string) => (Object.hasOwn(apps, app) ? apps[app]!.slice : undefined);
      const response = openLive({ caller, query, request, metering: metrics, sliceOf });
      keepOpen();
      return response;
    },
  },
  "GET apps/:id/log": {
    needs: "apps.logs",
    isWork: true,
    run: ({ id, query, request, keepOpen }) => {
      // A search can take longer than a connection is kept for.
      keepOpen();
      const app = readBox().apps[id];
      return app && isKnown(id) ? logOf(id, app.slice, query, request.signal) : json({ error: "unknown app" }, 404);
    },
  },
  "GET apps/:id/destinations": { needs: "apps.logs", run: ({ id }) => (isKnown(id) ? networkLog.destinations(id) : json({ error: "unknown app" }, 404)) },
  "GET apps/:id/connections": {
    needs: "apps.logs",
    isWork: true,
    run: ({ id, query, request, keepOpen }) => {
      keepOpen();
      return isKnown(id) ? connectionsOf(id, query, request.signal) : json({ error: "unknown app" }, 404);
    },
  },
  "GET apps/:id/traffic": { needs: "apps.logs", isWork: true, run: (call) => (isKnown(call.id) ? trafficOf(call.id, call) : json({ error: "unknown app" }, 404)) },
  "GET traffic": { needs: "apps.logs", isWork: true, run: (call) => trafficOf(null, call) },
  "POST apps/:id/restart": { needs: "apps.restart", run: (call) => change(call.id, "restart", byOf(call.caller), call) },
  "POST apps/:id/start": {
    needs: "apps.run",
    run: (call) => {
      const why = whyWaiting(call.id, mayDo(call.caller, "folders.manage"));
      return why ? json({ error: `the app ${why}` }, 409) : change(call.id, "start", byOf(call.caller), call);
    },
  },
  "POST apps/:id/stop": { needs: "apps.run", run: (call) => change(call.id, "stop", byOf(call.caller), call) },
  // The password: not for a first install. After removing the app, this can replace what was entered before.
  "POST apps/:id/install": {
    needs: "apps.install",
    run: ({ id, body, caller, request }) =>
      (isAboutNetwork(body.network ?? {}) && !mayDo(caller, "apps.network")) || (body.folders !== undefined && !mayDo(caller, "folders.manage"))
        ? json({ error: "You can’t do that here. Ask an Admin" }, 403)
        : change(id, "install", installerOf(caller), { caller, request }, body),
  },
  "POST apps/:id/network": { needs: "apps.network", run: ({ id, body, caller, request }) => changeNetwork(id, body, byOf(caller), { caller, request }) },
  // Whoever has the cookie could sign in to the app with a password of their own from then on, or have it send its keys elsewhere.
  "POST apps/:id/inputs": { needs: "apps.install", asksPassword: true, run: ({ id, body, caller }) => changeInputs(id, body, byOf(caller)) },
  // As inputs. And an app whose sign-in someone turns off with it is open to everyone at home.
  "POST apps/:id/variables": { needs: "apps.install", asksPassword: true, run: ({ id, body, caller }) => changeVariables(id, body, byOf(caller)) },
  // Root decides whether that is the newest.
  "POST apps/:id/update": { needs: "settings.manage", run: ({ id, body, caller }) => updateApp(id, body, byOf(caller)) },
  "POST apps/:id/tile": { needs: "settings.manage", run: ({ id, body }) => changeLook(id, body) },
  // Whoever has the cookie could give an app what the box's people use themselves.
  "GET apps/:id/devices": { needs: "apps.install", run: ({ id, caller }) => devicesOf(id, caller) },
  "POST apps/:id/devices": { needs: "apps.network", asksPassword: true, run: ({ id, body, caller }) => changeDevices(id, body, byOf(caller)) },
  // Whoever has the cookie could sign in to the app with it.
  "POST apps/:id/open": { needs: "status.read", run: ({ id, body, caller }) => openDoor(caller, doorOf(id), body.to) },
  "POST apps/:id/account": { needs: "apps.install", asksPassword: true, run: ({ id, caller }) => showAccount(id, caller) },
  "POST apps/:id/remove": { needs: "apps.remove", run: ({ id, body, caller, request }) => change(id, "remove", byOf(caller), { caller, request }, { deleteData: body.deleteData }) },
  "POST apps/:id/delete-data": { needs: "apps.remove", asksPassword: true, run: ({ id, caller }) => deleteData(id, byOf(caller)) },
  "GET folders": { needs: "folders.manage", run: listFolders },
  "POST folders/add": { needs: "folders.manage", run: ({ body, caller }) => addFolder(body, byOf(caller)) },
  // The password: not to take away. An app gets to see the cookie, and could give itself every folder with it. Or delete one.
  "POST apps/:id/folders": { needs: "folders.manage", run: ({ id, body, caller, request }) => changeAccess(id, body, byOf(caller), () => refuseUnconfirmed(caller, request)) },
  "POST folders/:id/remove": { needs: "folders.manage", run: ({ id, body, caller, request }) => removeFolder(id, body, byOf(caller), () => refuseUnconfirmed(caller, request)) },
  "GET drives": { needs: "folders.manage", run: listDrives },
  "POST drives/add": { needs: "folders.manage", run: ({ body, caller }) => addDrive(body, byOf(caller)) },
  "POST drives/:id/remove": { needs: "folders.manage", run: ({ id, caller }) => removeDrive(id, byOf(caller)) },
  "POST drives/:id/eject": { needs: "folders.manage", run: (call) => switchDrive("eject", call.id, call) },
  "POST drives/:id/back": { needs: "folders.manage", run: (call) => switchDrive("back", call.id, call) },
  "GET backups": { needs: "status.read", run: ({ caller }) => backups(caller) },
  "GET backups/disks": { needs: "backups.manage", run: listDisks },
  "POST backups": { needs: "backups.manage", run: async () => answered(await backUpNow()) },
  "POST backups/apps/:id/on": { needs: "backups.manage", run: (call) => chooseFolder(chooseBackup, call.id, "on", call) },
  "POST backups/apps/:id/off": { needs: "backups.manage", run: (call) => chooseFolder(chooseBackup, call.id, "off", call) },
  "POST backups/folders/:id/on": { needs: "backups.manage", run: (call) => chooseFolder(chooseFolderBackup, call.id, "on", call) },
  "POST backups/folders/:id/off": { needs: "backups.manage", run: (call) => chooseFolder(chooseFolderBackup, call.id, "off", call) },
  "POST backups/apps/:id/restore": restoring("apps", "restore"),
  "POST backups/apps/:id/put-back": restoring("apps", "put-back"),
  "POST backups/folders/:id/restore": restoring("folders", "restore"),
  "POST backups/folders/:id/put-back": restoring("folders", "put-back"),
  "POST backups/folders/:id/start-empty": restoring("folders", "start-empty"),
  // Whoever has the cookie could have every backup sent to a server of their own from then on.
  "POST backups/places/:id/save": {
    needs: "backups.manage",
    asksPassword: true,
    run: ({ id, body, caller }) => answered(savePlaceRequest(id, body, byOf(caller))),
  },
  "POST backups/places/:id/remove": { needs: "backups.manage", run: ({ id, body, caller }) => answered(removePlaceRequest(id, body, byOf(caller))) },
  "POST backup-code/show": { needs: "backups.code", asksPassword: "now", run: (call) => showCode(call, false) },
  "POST backup-code/replace": { needs: "backups.code", asksPassword: "now", run: (call) => showCode(call, true) },
  "POST look": { needs: "settings.manage", run: ({ body }) => renameBox(body.name) },
  "POST time-zone": { needs: "settings.manage", run: ({ body, caller }) => changeTimeZone(body, caller) },
  "POST notices/:id/dismiss": { needs: "settings.manage", run: ({ id }) => putAway(id) },
  "POST updates/look": { needs: "settings.manage", run: () => askRoot(LOOK_ASKED) },
  "POST updates/install": { needs: "settings.manage", run: ({ body, caller }) => askInstall(body, byOf(caller)) },
  "GET remote": { needs: "network.manage", run: remoteInfo },
  "POST remote/connect": { needs: "network.manage", asksPassword: "now", run: ({ caller }) => switchRemote("connect", caller) },
  "POST remote/wireguard": { needs: "network.manage", asksPassword: "now", run: ({ caller }) => switchRemote("wireguard", caller) },
  "POST remote/address": { needs: "network.manage", run: ({ body, caller }) => changeAddress(body.host, byOf(caller)) },
  "POST remote/devices/add": {
    needs: "network.manage",
    asksPassword: true,
    run: ({ body, caller }) => addRemoteDevice(listPeople(caller).find(({ id }) => id === body.person), parseName(body.name), byOf(caller)),
  },
  "POST remote/devices/:id/remove": { needs: "network.manage", run: ({ id, caller }) => askRemote("device-remove", byOf(caller), { id }) },
  "POST remote/off": { needs: "network.manage", run: ({ caller }) => switchRemote("off", caller) },
  "GET address": { needs: "network.manage", run: addressPage },
  "POST address/on": { needs: "network.manage", asksPassword: "now", run: ({ body, caller }) => switchAddress("on", body, caller) },
  "POST address/again": { needs: "network.manage", run: ({ body, caller }) => switchAddress("again", body, caller) },
  "POST address/off": { needs: "network.manage", run: ({ body, caller }) => switchAddress("off", body, caller) },
  "POST address/tunnel": { needs: "network.manage", asksPassword: "now", run: ({ body, caller }) => switchAddress("tunnel", body, caller) },
  "GET home-dns": { needs: "network.manage", run: homeDnsPage },
  "POST home-dns/on": { needs: "network.manage", run: ({ caller }) => (readBox().homeDns ? json({ error: "it is on already" }, 409) : turnOnHomeDns(null, byOf(caller))) },
  // The password: an app gets to see the cookie, and could give itself everyone's lookups with it, or end what another one blocks.
  "POST home-dns/off": { needs: "network.manage", asksPassword: true, run: ({ caller }) => queued(HOME_DNS, { homeDns: null }, byOf(caller)) },
  "POST home-dns/app": { needs: "network.manage", asksPassword: true, run: ({ body, caller }) => turnOnHomeDns(body.app ?? null, byOf(caller)) },
  "GET wifi": { needs: "network.manage", run: () => wifi("info") },
  "POST wifi/add": { needs: "network.manage", run: ({ body }) => wifi("add", body) },
  "POST wifi/forget": { needs: "network.manage", run: ({ body }) => wifi("forget", body) },
  "GET people": { needs: "people.manage", run: ({ caller }) => listPeople(caller) },
  "POST people/add": { needs: "people.manage", asksPassword: true, run: ({ body, caller }) => addPerson(body, caller) },
  "POST people/:id/invite": { needs: "people.manage", asksPassword: true, run: ({ id, caller }) => invite(id, caller) },
  "POST people/:id/invite/withdraw": { needs: "people.manage", run: ({ id, caller }) => withdrawInvite(id, caller) },
  "POST people/:id/change": { needs: "people.manage", asksPassword: true, run: ({ id, body, caller }) => changePersonHere(id, body, caller) },
  "POST people/:id/ssh-key": { needs: "people.manage", asksPassword: "now", run: ({ id, body, caller }) => addSshKey(id, body, caller) },
  "GET ssh-keys": { needs: "people.manage", run: listSshKeys },
  "POST ssh-keys/:id/remove": { needs: "people.manage", asksPassword: true, run: ({ id, caller }) => removeSshKey(id, caller) },
  "POST people/:id/remove": { needs: "people.manage", run: ({ id, caller }) => changePersonHere(id, null, caller) },
  "GET history": {
    needs: "devices.own",
    isWork: true,
    run: ({ caller, query }) => {
      const me = byOf(caller);
      const isMine = ({ by }: HistoryLine) => typeof me === "object" && typeof by === "object" && by?.id === me?.id;
      return historyOf((line) => mayDo(caller, "history.all") || isMine(line), Number(query.get("before")) || undefined);
    },
  },
  "GET connections": { needs: "devices.own", run: ({ caller }) => listConnections(caller) },
  "POST connections/:id/remove": { needs: "devices.own", run: ({ id, caller }) => disconnect(id, caller) },
  "GET passkeys": { needs: "devices.own", run: ({ caller }) => (caller === "root" ? [] : listPasskeys(caller.person.id)) },
  "POST passkeys/start": { needs: "devices.own", asksPassword: "typed", run: ({ caller, request }) => startPasskey(atAddress(caller, request)) },
  "POST passkeys/add": { needs: "devices.own", asksPassword: "typed", run: ({ body, caller, request }) => addPasskey(atAddress(caller, request), body) },
  "POST passkeys/confirm": { needs: "devices.own", run: ({ body, caller, request }) => confirmWithPasskey(atAddress(caller, request), body) },
  "POST passkeys/:id/rename": { needs: "devices.own", run: ({ id, body, caller }) => renamePasskey(id, parseName(body.name), asPerson(caller)) },
  "POST passkeys/:id/remove": { needs: "devices.own", run: ({ id, caller }) => dropPasskey(asPerson(caller).person.id, id, byOf(caller)) },
  "GET devices": { needs: "devices.own", run: ({ caller }) => listDevices(caller) },
  "POST devices/:id/rename": { needs: "devices.own", run: ({ id, body, caller }) => renameDevice(id, parseName(body.name), caller) },
  "POST devices/:id/remove": { needs: "devices.own", run: ({ id, caller }) => removeDevice(id, caller) },
};

function findRoute(method: string, segments: string[]) {
  for (const [key, route] of Object.entries(ROUTES)) {
    const [wanted, path] = key.split(" ") as [string, string];
    const parts = path.split("/");
    const matches = parts.length === segments.length && parts.every((part, i) => (part === ":id" ? segments[i] : part === segments[i]));
    if (wanted === method && matches) return { route, id: segments[parts.indexOf(":id")] ?? "" };
  }
  return undefined;
}

/** For anyone, as this is how they get in. */
const PUBLIC = ["GET /api/session", "POST /api/sign-in", "POST /api/passkeys/ask", "POST /api/passkeys/sign-in", "POST /api/codes/look", "POST /api/codes/use"];

async function api(request: Request, url: URL, client: Client): Promise<Response> {
  if (!client.isAdmin && isFromBox(client.address)) return json({ error: "not allowed" }, 403);
  // Before looking at who is asking: a device could otherwise send its last bytes after it was signed out.
  const sent: unknown = request.method === "POST" ? await request.json().catch(() => null) : null;
  const body = (typeof sent === "object" && sent !== null ? sent : {}) as Record<string, unknown>;

  const method = request.method === "HEAD" ? "GET" : request.method;
  if (method !== "GET" && method !== "POST") return json({ error: "method not allowed" }, 405);
  // Before that as well: a request from elsewhere must not use up the day's new cookie.
  if (method === "POST" && !client.isAdmin && !isFromDashboard(request, url)) return json({ error: "not allowed" }, 403);

  const secure = url.protocol === "https:";
  const { caller, cookies } = client.isAdmin ? { caller: "root" as const, cookies: [] } : callerOf(request, secure);
  const name = `${method} ${url.pathname}`;
  if (!caller && !PUBLIC.includes(name)) return json({ error: "this device is not signed in" }, 401);

  const place = { request, address: client.isAdmin ? "root" : client.address, secure };
  const signedIn = ({ cookies, proof }: SignedIn) => withCookies(json(proof), cookies);
  const answer = async () => {
    switch (name) {
      case "GET /api/session":
        return json({ ...sessionOf(caller, readBox().hostName), ...(ADDRESS && { address: ADDRESS }), ...(hasPasskeys() && { hasPasskeys: true as const }) } satisfies Session);
      case "POST /api/sign-in":
        return signedIn(await signIn(body, place));
      case "POST /api/passkeys/ask":
        return isAtAddress(request) ? json(await askPasskey(caller, place.address)) : json({ error: "not found" }, 404);
      case "POST /api/passkeys/sign-in":
        return isAtAddress(request) ? signedIn(await signInWithPasskey(body, place)) : json({ error: "not found" }, 404);
      case "POST /api/codes/look":
        return json(lookAtCode(body.code, place.address));
      case "POST /api/codes/use":
        return signedIn(await useCode(body, place));
      case "POST /api/password":
        return !caller || caller === "root" ? json({ error: "not found" }, 404) : signedIn(await changePassword(caller, body, place));
      case "POST /api/continue": {
        if (!caller || caller === "root" || !provider()) return json({ error: "not found" }, 404);
        const next = await continueToApp(caller, body.query, request);
        // Today's new ones include it.
        return withCookies(json(next), cookies.length === 0 ? appCookieFor(caller, request, secure) : cookies);
      }
      case "POST /api/consent":
        return !caller || caller === "root" || !provider() ? json({ error: "not found" }, 404) : json(await answerConsent(caller, body, request));
      default:
        return caller ? answerTo(method, request, url, body, caller, secure, client) : json({ error: "not found" }, 404);
    }
  };
  // A refusal has to bring the new cookie along as well.
  const response = await answer().catch((error: unknown) => {
    if (error instanceof Refused) return refusal(error);
    throw error;
  });
  // Someone who signed in or out just now needs that cookie, not a new one for who it was.
  return response.headers.has("set-cookie") ? response : withCookies(response, cookies);
}

/** Seconds. The page repeats its request right after asking. */
const JUST_NOW = 30;

function refuseUnconfirmed(caller: Caller, request: Request, seconds?: number) {
  if (!isConfirmed(caller, request, seconds)) throw new Refused(403, "Type your password first", "password-needed");
}

/** Passkeys are for this name only. */
const isAtAddress = (request: Request) => ADDRESS !== undefined && new URL(request.url).origin === `https://${ADDRESS}`;
function asPerson(caller: Caller) {
  if (caller === "root") throw new Refused(400, "root has no passkeys");
  return caller;
}
function atAddress(caller: Caller, request: Request) {
  if (!isAtAddress(request)) throw new Refused(404, "not found");
  return asPerson(caller);
}

/** Someone who is signed in, or root. */
async function answerTo(
  method: string,
  request: Request,
  url: URL,
  body: Record<string, unknown>,
  caller: Caller,
  secure: boolean,
  client: Client,
): Promise<Response> {
  const name = `${method} ${url.pathname}`;
  if (caller === "root") {
    const hours = Number(body.hours);
    if (name === "POST /api/claim-code" && hours > 0) return json(claimCode(hours));
    if (name === "GET /api/first-code") return json({ code: firstCode() });
    if (name === "POST /api/reset-people") {
      await removeAll();
      return json({});
    }
  } else {
    if (name === "POST /api/sign-out") return withCookies(json({}), (await signOut(caller, secure)).cookies);
    if (name === "POST /api/password/confirm") return json(await confirm(caller, body));
    if (name === "POST /api/me/name") {
      refuseUnconfirmed(caller, request);
      await changeOwnName(caller, body);
      return json({});
    }
    if (name === "POST /api/me/app-order") {
      changeAppOrder(caller, body.order, Object.keys(readBox().apps));
      return json({});
    }
  }

  const found = findRoute(method, url.pathname.split("/").slice(2));
  if (!found) return json({ error: "not found" }, 404);
  if (!mayDo(caller, found.route.needs)) return json({ error: "You can’t do that here. Ask an Admin" }, 403);
  if (found.route.isWork && caller !== "root" && !isAsked(request, url)) return json({ error: "not allowed" }, 403);
  if (found.route.asksPassword === "typed" && !isConfirmed(caller, request, undefined, true)) throw new Refused(403, "Type your password first", "password-typed");
  if (found.route.asksPassword) refuseUnconfirmed(caller, request, found.route.asksPassword === "now" ? JUST_NOW : undefined);
  const refused = method === "POST" && url.pathname.startsWith("/api/apps/") && isKnown(found.id) && readBox().apps[found.id]!.refused;
  if (refused) return json({ error: refused }, 409);
  const result = await found.route.run({ caller, id: found.id, query: url.searchParams, body, request, keepOpen: client.keepOpen });
  return result instanceof Response ? result : json(result ?? {});
}

/** At the box's own address there is only https, so its cookies are never sent where someone can read along. */
const isOwnAddress = (hostname: string) => ADDRESS !== undefined && (hostname === ADDRESS || hostname.endsWith(`.${ADDRESS}`));

const MAX_BODY = 16_384;
const TILE = /^\/api\/apps\/[^/]+\/tile$/;

/** Bun has one limit for all requests, that of a picture. Only someone who is signed in may send one; anything else is small. */
async function withinLimit(request: Request, url: URL, isAdmin: boolean): Promise<Request | null> {
  if (!request.body || (TILE.test(url.pathname) && (isAdmin || isSignedIn(request)))) return request;
  const length = request.headers.get("content-length");
  if (length !== null) return Number(length) <= MAX_BODY ? request : null;
  // Sent in pieces, without saying how much it is.
  const pieces: Uint8Array[] = [];
  for await (const piece of request.body) {
    pieces.push(piece);
    if (pieces.reduce((sum, { length }) => sum + length, 0) > MAX_BODY) return null;
  }
  return new Request(request.url, { method: request.method, headers: request.headers, body: Buffer.concat(pieces), signal: request.signal });
}

async function handle(sent: Request, client: Client): Promise<Response> {
  // Without a log line: anyone could fill the log with them.
  if (!URL.canParse(sent.url)) return json({ error: "bad request" }, 400);
  const url = new URL(sent.url);
  if (url.protocol === "http:" && isOwnAddress(url.hostname)) return Response.redirect(`https://${url.hostname}${url.pathname}${url.search}`, 308);
  const isApi = url.pathname.startsWith("/api/");
  if (!isAllowedHost(url.hostname)) return isApi ? json({ error: "not allowed" }, 403) : otherName();
  const request = await withinLimit(sent, url, client.isAdmin);
  if (!request) return json({ error: "That is too large" }, 413);
  if (isApi) return api(request, url, client);
  if (isForApps(url.pathname)) return client.isAdmin ? json({ error: "not found" }, 404) : answerApps(request, url, client.address);
  if (request.method !== "GET" && request.method !== "HEAD") return json({ error: "method not allowed" }, 405);
  const file = site.get(url.pathname);
  if (file) return new Response(file.body, { headers: file.headers });
  const picture = pictureAt(url.pathname);
  return picture ? new Response(picture, { headers: PICTURE_HEADERS }) : json({ error: "not found" }, 404);
}

const options = {
  development: false,
  maxRequestBodySize: MAX_BODY,
  error(error: Error) {
    console.error(error);
    return json({ error: "internal error" }, 500);
  },
} as const;
/** For those that go through `handle`, which has a limit of its own. */
const forPages = { ...options, maxRequestBodySize: MAX_TILE_BODY } as const;
Bun.serve({ ...forPages, unix: join(process.env.RUNTIME_DIRECTORY!, "admin.sock"), fetch: (request, server) => handle(request, { isAdmin: true, keepOpen: () => server.timeout(request, 0) }) });
Bun.serve({
  ...forPages,
  port: PORT,
  fetch: (request, server) => handle(request, { isAdmin: false, address: server.requestIP(request)?.address ?? "unknown", keepOpen: () => server.timeout(request, 0) }),
});

/** Of a request that came by HTTPS as far as the proxy. */
const overHttps = (request: Request) =>
  new Request(request.url.replace(/^http:/, "https:"), { method: request.method, headers: request.headers, body: request.body, signal: request.signal });
if (ADDRESS) {
  // Only the proxy can get there, so what it says about the visitor is true; see modules/address.nix.
  const path = "/run/erf-https/dashboard.sock";
  fs.rmSync(path, { force: true });
  Bun.serve({
    ...forPages,
    unix: path,
    fetch(request, server) {
      if (!URL.canParse(request.url)) return json({ error: "bad request" }, 400);
      const { hostname } = new URL(request.url);
      const [open] = Object.entries(readBox().apps).find(([, { network: { ingress } }]) => ingress.from === "public" && ingress.name === hostname) ?? [];
      if (open) return answerStranger(request, open);
      // At an app's own name the proxy only comes for the door.
      if (hostname !== ADDRESS && isOwnAddress(hostname)) {
        const door = doorOf(hostname.slice(0, -ADDRESS.length - 1));
        return door ? answerDoor(overHttps(request), door, ADDRESS) : json({ error: "not found" }, 404);
      }
      return handle(overHttps(request), { isAdmin: false, address: request.headers.get("x-forwarded-for") ?? "unknown", keepOpen: () => server.timeout(request, 0) });
    },
  });
  fs.chmodSync(path, 0o666);
}
// The only door that the firewall leaves open for apps, see modules/egress.nix.
const door = provider()?.port;
if (door) {
  Bun.serve({
    ...options,
    hostname: "127.0.0.1",
    port: door,
    fetch(request) {
      const url = URL.canParse(request.url) ? new URL(request.url) : null;
      if (!url || !isAllowedHost(url.hostname) || !isForServers(url.pathname)) return json({ error: "not found" }, 404);
      const asked = url.hostname === ADDRESS ? overHttps(request) : request;
      return answerApps(asked, new URL(asked.url), "127.0.0.1");
    },
  });
}
