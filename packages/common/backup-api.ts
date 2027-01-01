// What the dashboard knows about backups. It only reads what packages/box/backup.ts, which runs as root, left behind.

import * as fs from "node:fs";
import { randomUUID } from "node:crypto";
import { connect } from "node:net";
import { uptime } from "node:os";
import { join } from "node:path";
import { answerOver, CODE_SOCKET, exec, isStopped, jsonFiles, readJson, RESTORE_SOCKET } from "./lib.ts";
import {
  accessIn,
  type AppRequest,
  type Backup,
  type BackupDisk,
  type BackupErrorCode,
  type BackupInfo,
  type BackupPolicy,
  type BackupState,
  type BackupTrouble,
  type BackupWarning,
  type BoxInfo,
  type By,
  foldersIn,
  idIn,
  type Notice,
  PLACE_NAME,
  type PlaceSetting,
  isPlaceSetting,
  PlaceRefused,
  placeOf,
  type RecoverySheet,
  type RestoreInfo,
  settingOf,
  SHARED_FOLDER,
} from "@erf/contract/request.ts";

/** Readable by the dashboard, so nothing secret goes in. */
export const STATE = "/var/lib/erf/backup";
export const WAITING = `${STATE}/waiting.json`;
export const SHEET_SHOWN = `${STATE}/sheet-shown.json`;

/** How the last restore went, in <app>.json or <folder:id>.json. */
export const RESTORES = `${STATE}/restores`;
/** What a restore replaced. */
export const KEEP_REPLACED_DAYS = 7;
/** `kept`: what it replaced, as <app>-<Unix seconds>. */
export type Restore = Omit<RestoreInfo, "keptUntil"> & { kept: string | null };
export function readRestore(key: string): Restore | null {
  const file = `${RESTORES}/${key}.json`;
  return fs.existsSync(file) ? readJson<Restore>(file) : null;
}

export const SETUP = `${STATE}/setup.json`;
/** For requests that have a sign-in with them. */
export const SETUP_REQUESTS = "/run/erf/backup-setup";
/** Bytes. The longest private keys people have take 3400. */
export const SETUP_LIMIT = 16_384;
const SIGN_IN_LIMIT = 12_000;
/** `trustNewHost`: the server got replaced, so it may identify itself differently than before. */
export type SetupRequest = { name: string; setting: PlaceSetting | null; secret?: string; trustNewHost?: boolean; /** What the dashboard says. */ by?: unknown };

/** For root, which can't rely on the checks in `savePlaceRequest`. */
export function parseSetup(text: string): SetupRequest {
  const { name, setting, secret, trustNewHost, by } = (JSON.parse(text) ?? {}) as Record<string, unknown>;
  const isValid =
    typeof name === "string" &&
    PLACE_NAME.test(name) &&
    (setting === null || isPlaceSetting(setting)) &&
    (secret === undefined || typeof secret === "string") &&
    (trustNewHost === undefined || (trustNewHost === true && secret !== undefined));
  if (!isValid) throw new Error("not a request to set up a backup place");
  return { name, setting, secret, trustNewHost, by };
}

export type Place = {
  repository: string;
  kind: "ssh" | "s3" | "disk";
  /** In the dashboard, instead of host.nix. */
  chosen: boolean;
  hasPreset: boolean;
  disk: string | null;
  secretFile: string | null;
  mount: string | null;
  device: string | null;
};
export type App = {
  name: string;
  /** Null for an own app that doesn't say. */
  version: string | null;
  /** Missing for one without a page, as `path`. */
  port?: number;
  path?: string;
  /** Seconds. */
  startTimeout: number;
  target: string;
  slice: string;
  uid: number;
  dataDir: string;
  /** Passwords that the box made for it. */
  secretsFile: string;
  shouldRun: boolean;
  folders: Record<string, { name: string | null; policy: BackupPolicy; on: boolean }>;
  /** Its folders that a shared one takes the place of, as in state.json. */
  shared: Record<string, unknown>;
};
/** A shared folder. */
export type Folder = { name: string; kind: string | null; limit: string; policy: BackupPolicy; on: boolean };
/** `uploadLimit`: KiB per second. */
export type Conf = { hostName: string; dataDir: string; uploadLimit: number | null; places: Record<string, Place>; apps: Record<string, App>; folders: Record<string, Folder> };

/** As the box last saw it: a disk that is not plugged in has no name. */
export type DiskName = Pick<BackupDisk, "label" | "model">;
/** What a job left in STATE/<job>.json. */
export type Report = {
  time: number;
  /** `backups`: by app, `folder:<id>`, or `config`; newest first. The other two know apps and shared folders in the same way. */
  places: Record<
    string,
    { repository: string; problem: BackupWarning | null; log?: string; backups: Record<string, Backup[]>; used: number | null; diskName?: DiskName }
  >;
  /** App -> why it could not be backed up anywhere, or what is odd about its backups. */
  apps: Record<string, BackupWarning>;
  /** App -> folder -> bytes. */
  sizes: Record<string, Record<string, number>>;
  /** `folder:<id>` -> what it was called in its last backup, also of deleted ones. */
  names?: Record<string, string>;
};
export type Job = "config" | "data" | "check";

// Read every time: switching to a new system replaces it.
export function readConf(): Conf {
  const conf = readJson<Conf>("/etc/erf/backup.json");
  const apps = Object.entries(conf.apps).map(([id, app]) => [id, { ...app, shouldRun: app.shouldRun && !isStopped(id) }]);
  return { ...conf, apps: Object.fromEntries(apps) };
}

export function readReport(job: Job, conf: Conf): Report | null {
  if (!fs.existsSync(`${STATE}/${job}.json`)) return null;
  const report = readJson<Report>(`${STATE}/${job}.json`);
  // What was at another place under this name says nothing about the one there is now.
  const same = Object.entries(report.places).filter(([name, { repository }]) => conf.places[name]?.repository === repository);
  return { ...report, places: Object.fromEntries(same) };
}

/** In WAITING, before the id of an app that has its own data, and starts once its shared folders have their files. */
export const STARTS_AFTER = "start:";
export const waitingList = () => (fs.existsSync(WAITING) ? readJson<string[]>(WAITING) : []);
/**
 * Restored without their data. Starting one, which is allowed, means it starts empty. Also has `folder:<id>` of shared
 * folders; modules/folders.nix adds one that is gone from the disk while there are backups of it.
 */
export const waitingApps = (conf: Conf): string[] => waitingList().filter((entry) => !conf.apps[entry.replace(STARTS_AFTER, "")]?.shouldRun);

const usesOf = ({ shared }: App) =>
  Object.entries(foldersIn(shared)).flatMap(([folder, value]) => {
    const access = accessIn(value);
    return access ? [{ folder, id: idIn(access), inside: access.use.slice(idIn(access).length + 1) || null }] : [];
  });
export const usersOf = ({ apps }: Conf, id: string) => Object.entries(apps).filter(([, app]) => usesOf(app).some((use) => use.id === id));
/** Shared folders of the app that wait for their files. Until then it does not start: with an empty one it could forget what it knows. */
export const awaited = (app: App, waiting = waitingList()) => [...new Set(usesOf(app).map(({ id }) => id))].filter((id) => waiting.includes(`${SHARED_FOLDER}${id}`));
/** App -> the shared folders that it waits for. */
export const appsWaiting = (conf = readConf(), waiting = waitingList()): Record<string, string[]> =>
  Object.fromEntries(Object.entries(conf.apps).flatMap(([id, app]) => (awaited(app, waiting).length > 0 ? [[id, awaited(app, waiting)]] : [])));
/** For the user. `mayKnow`: what shared folders are called. */
export function whyWaiting(app: string, mayKnow: boolean, conf = readConf()): string | null {
  const ids = Object.hasOwn(conf.apps, app) ? awaited(conf.apps[app]!) : [];
  if (ids.length === 0) return null;
  const names = mayKnow ? ids.map((id) => `"${conf.folders[id]?.name ?? id}"`).join(" and ") : "a shared folder";
  return `waits until the files of ${names} are back from the backups`;
}
/** Of a shared folder, with something in them. */
export const hasBackups = (id: string) => backupsOf(readReport("data", readConf()), `${SHARED_FOLDER}${id}`).some(({ size }) => size > 0);

const STALE = 48 * 3600;
const warn = (code: BackupTrouble, text: string): BackupWarning => ({ code, text });
const NO_PLACE = warn("no-place", "not backed up: there is no backup place yet");

const backupsOf = (report: Report | null, key: string) =>
  Object.values(report?.places ?? {})
    .flatMap(({ backups }) => backups[key] ?? [])
    .toSorted((a, b) => b.time - a.time);

export const readReports = (conf = readConf()) => ({ data: readReport("data", conf), config: readReport("config", conf) });
/** The config job looks for those of what waits; see backUpConfig. */
export function listedBackups(key: string, { data, config }: ReturnType<typeof readReports>) {
  const saved = backupsOf(data, key);
  return saved.length > 0 ? saved : backupsOf(config, key);
}

function restoreOf(key: string): { restore?: RestoreInfo } {
  const restore = readRestore(key);
  if (!restore) return {};
  const { kept, ...info } = restore;
  const keptUntil = kept === null ? null : Number(kept.split("-").at(-1)) + KEEP_REPLACED_DAYS * 86_400;
  return { restore: { ...info, keptUntil: keptUntil !== null && keptUntil > Date.now() / 1000 ? keptUntil : null } };
}

function stale(backups: Backup[]) {
  // One made while the clock was wrong would hide for years that there are no new ones.
  const newest = backups.find(({ time }) => time < Date.now() / 1000 + 86_400);
  if (!newest) return warn("never", "not backed up yet");
  const age = Date.now() / 1000 - newest.time;
  return age > STALE ? warn("old", `last backed up ${Math.floor(age / 86_400)} days ago`) : null;
}

function appWarning(app: Pick<App, "folders">, backups: Backup[], problem: BackupWarning | undefined, hasPlace: boolean) {
  const folders = Object.values(app.folders);
  if (folders.every(({ on }) => !on)) return warn("off", "not backed up: it is switched off");
  if (!hasPlace) return NO_PLACE;
  if (problem) return problem;
  const isPartlyOff = folders.some(({ policy, on }) => policy === "required" && !on);
  return stale(backups) ?? (isPartlyOff ? warn("partly-off", "partly not backed up: it is switched off") : null);
}

async function units() {
  const names = ["erf-backup.service", "erf-backup.timer", "erf-backup-setup.service"];
  const properties = "ActiveState,Job,NextElapseUSecRealtime,InactiveExitTimestampMonotonic";
  const { stdout } = await exec("systemctl", ["show", "--timestamp=unix", "-p", properties, ...names]);
  const [service = "", timer = "", setup = ""] = stdout.split("\n\n");
  const next = Number(timer.match(/^NextElapseUSecRealtime=@(\d+)/m)?.[1]);
  // With a job, it is about to: the box's settings go first.
  const isRunning = (unit: string) => /^(ActiveState=activating|Job=[1-9]\d*)$/m.test(unit);
  const started = /^ActiveState=activating$/m.test(service) ? Number(service.match(/^InactiveExitTimestampMonotonic=(\d+)/m)?.[1]) / 1e6 : uptime();
  const runningFor = isRunning(service) ? uptime() - started : null;
  return { running: runningFor !== null, runningFor, next: next || null, isSettingUp: isRunning(setup) };
}

function lastSetup(isSettingUp: boolean): BackupInfo["setup"] {
  // A second one waits for the first.
  const [queued] = jsonFiles(SETUP_REQUESTS).flatMap((path) => {
    try {
      return [readJson<SetupRequest>(path)];
    } catch {
      // Picked up in the meantime.
      return [];
    }
  });
  if (queued) return { name: queued.name, time: Math.floor(Date.now() / 1000), state: "checking", fingerprint: null, warning: null };
  const setup = fs.existsSync(SETUP) ? readJson<NonNullable<BackupInfo["setup"]>>(SETUP) : null;
  const isCutOff = setup && !isSettingUp && (setup.state === "checking" || setup.state === "saving");
  return isCutOff ? { ...setup, state: "failed", warning: warn("unknown", "the box stopped halfway; try again") } : setup;
}

/** `isManager`: may also see where the backups are. `knowsFolders`: the shared folders. */
export async function backupInfo(isBusy: (id: string) => boolean, isManager = true, knowsFolders = true): Promise<BackupInfo> {
  const conf = readConf();
  const [config, data, check] = [readReport("config", conf), readReport("data", conf), readReport("check", conf)];
  const waiting = waitingApps(conf);
  const hasPlace = Object.keys(conf.places).length > 0;
  const lastJobs = [config, data].filter((report) => report !== null).toSorted((a, b) => b.time - a.time);

  const places = Object.entries(conf.places).map(([name, { kind, chosen, disk, repository }]) => {
    const checked = check?.places[name];
    const last = lastJobs.map((report) => report.places[name]).find((result) => result !== undefined);
    const info = {
      kind,
      place: disk ? { kind: "disk" as const, disk, ...config?.places[name]?.diskName } : placeOf({ repository }),
      preset: !chosen,
      warning: checked?.problem ?? last?.problem ?? null,
      checked: check && checked && !checked.problem ? check.time : null,
      used: data?.places[name]?.used ?? null,
    };
    return [name, info] as const;
  });

  const apps = Object.entries(conf.apps)
    .filter(([id, app]) => app.shouldRun || waiting.includes(id) || fs.existsSync(app.dataDir))
    .map(([id, app]) => {
      const backups = listedBackups(id, { data, config });
      const isWaiting = waiting.includes(id);
      const why = app.shouldRun ? null : whyWaiting(id, knowsFolders, conf);
      const info: BackupState = {
        backups,
        warning: isWaiting
          ? warn("waiting", "waiting for its data to be restored")
          : why
            ? warn("waiting", why)
            : appWarning(app, backups, data?.apps[id] ?? check?.apps[id], hasPlace),
      };
      const folders = Object.fromEntries(
        Object.entries(app.folders).map(([path, folder]) => [path, { ...folder, size: data?.sizes[id]?.[path] ?? null }]),
      );
      const shared = knowsFolders ? usesOf(app).map((use) => ({ ...use, name: app.folders[use.folder]?.name ?? null })) : [];
      return [id, { ...info, ...restoreOf(id), folders, shared, waiting: isWaiting, busy: isBusy(id) }] as const;
    });
  const folders = Object.entries(knowsFolders ? conf.folders : {}).map(([id, folder]) => {
    const key = `${SHARED_FOLDER}${id}`;
    const backups = listedBackups(key, { data, config });
    const isWaiting = waiting.includes(key);
    const { name, policy, on } = folder;
    // Films are not backed up unless someone wants that. And one that no app has used has nothing in it.
    const isFine = !on ? policy !== "required" : backups.length === 0 && usersOf(conf, id).length === 0 && !data?.sizes[key]?.["."];
    const warning = isWaiting
      ? warn("waiting", "waiting for its files to be restored")
      : isFine
        ? null
        : appWarning({ folders: { ".": folder } }, backups, data?.apps[key] ?? check?.apps[key], hasPlace);
    return [id, { backups, warning, ...restoreOf(key), name, policy, on, size: data?.sizes[key]?.["."] ?? null, waiting: isWaiting, busy: isBusy(key) }] as const;
  });

  const deleted = Object.entries((knowsFolders && data?.names) || {}).flatMap(([key, name]) => {
    const id = key.slice(SHARED_FOLDER.length);
    const last = backupsOf(data, key).find(({ size }) => size > 0);
    return last && !Object.hasOwn(conf.folders, id) ? [[id, { name, last, ...restoreOf(key) }] as const] : [];
  });

  const backups = backupsOf(config, "config");
  const { isSettingUp, running, next } = await units();
  return {
    canShowCode: true,
    running,
    next,
    setup: isManager ? lastSetup(isSettingUp) : null,
    sheetShown: fs.existsSync(SHEET_SHOWN) ? readJson<number>(SHEET_SHOWN) : null,
    places: isManager ? Object.fromEntries(places) : {},
    config: { backups, warning: hasPlace ? stale(backups) : NO_PLACE },
    apps: Object.fromEntries(apps),
    folders: Object.fromEntries(folders),
    deleted: Object.fromEntries(deleted),
  };
}

// --- for Home ---

const DAY = 86_400;
/** After a start, the backup that was missed begins within an hour. */
const CATCHING_UP = 2 * 3600;

type Known = { conf: Conf; config: Report | null; data: Report | null; waiting: string[]; isSheetShown: boolean };
/** `now`: Unix seconds. `uptime` and `runningFor`, of a backup that is being made: seconds. */
export type Situation = { now: number; uptime: number; isClockSet: boolean; runningFor: number | null };

/** What to tell people about their backups. Nothing yet when the box did not have a chance to make one. */
export function aboutBackups({ conf, config, data, waiting, isSheetShown }: Known, { now, uptime, isClockSet, runningFor }: Situation) {
  const shared = Object.entries(conf.folders).map(([id, folder]) => [`${SHARED_FOLDER}${id}`, { folders: { ".": folder } }] as const);
  const apps = [...Object.entries(conf.apps), ...shared].flatMap(([id, { folders }]: readonly [string, Pick<App, "folders">]) => {
    const on = Object.keys(folders).filter((folder) => folders[folder]!.on);
    const [backups, sizes] = [backupsOf(data, id), data?.sizes[id]];
    // Sizes are from the last night, so an app that is new or empty has none.
    const hasData = sizes ? on.some((folder) => (sizes[folder] ?? 0) > 0) : backups.length > 0;
    return on.length > 0 && hasData && !waiting.includes(id) ? [{ backups, report: data, problem: data?.apps[id] }] : [];
  });
  if (Object.keys(conf.places).length === 0) {
    const none: Notice = { kind: "backup-none", id: "backup-none", level: "warn", since: null, canDismiss: true };
    return { notices: apps.length > 0 ? [none] : [], lastBackup: null };
  }

  const all = [{ backups: backupsOf(config, "config"), report: config, problem: undefined }, ...apps].map(({ backups, report, problem }) => {
    // One made while the clock was wrong says nothing; until the clock is set, it is not known which ones those are.
    const newest = isClockSet ? backups.find(({ time }) => time < now + DAY) : backups[0];
    // Without a problem, the first one is still being made, or comes tonight.
    const wentWrong = problem !== undefined || Object.values(report?.places ?? {}).some((place) => place.problem !== null);
    const hadChance = uptime > CATCHING_UP || (report !== null && now - report.time < STALE);
    const age = newest ? (isClockSet ? now - newest.time : Math.min(now - newest.time, uptime)) : null;
    return { last: newest?.time ?? null, age, isLate: age === null ? wentWrong : hadChance && age > STALE };
  });
  const dates = all.flatMap(({ last }) => last ?? []);
  const lastBackup = dates.length === all.length ? Math.min(...dates) : null;

  // The first backup makes the code.
  const hasCode = [config, data].some((report) => Object.values(report?.places ?? {}).some(({ backups }) => Object.values(backups).flat().length > 0));
  const unseen: Notice = { kind: "backup-code-unseen", id: "backup-code-unseen", level: "warn", since: null, canDismiss: false };
  const aboutCode = hasCode && !isSheetShown ? [unseen] : [];

  const late = all.filter(({ isLate }) => isLate);
  if (late.length === 0 || (runningFor !== null && runningFor < STALE)) return { notices: aboutCode, lastBackup };
  const since = late.flatMap(({ last }) => last ?? []);
  const isLong = late.some(({ age }) => age !== null && age > 7 * DAY);
  const notice: Notice = {
    kind: "backup-late",
    id: "backup-late",
    level: isLong ? "bad" : "warn",
    since: since.length > 0 ? Math.min(...since) : null,
    canDismiss: false,
  };
  return { notices: [...aboutCode, notice], lastBackup };
}

/** By systemd-timesyncd, since the box started. */
export const isClockSet = () => fs.existsSync("/run/systemd/timesync/synchronized");

export async function backupsAtAGlance(): Promise<Required<Pick<BoxInfo, "notices" | "lastBackup">>> {
  const conf = readConf();
  // The report still knows apps whose data was deleted.
  const apps = Object.fromEntries(Object.entries(conf.apps).filter(([, { dataDir }]) => fs.existsSync(dataDir)));
  const known = {
    conf: { ...conf, apps },
    config: readReport("config", conf),
    data: readReport("data", conf),
    waiting: waitingApps(conf),
    isSheetShown: fs.existsSync(SHEET_SHOWN),
  };
  const about = (runningFor: number | null) =>
    aboutBackups(known, { now: Date.now() / 1000, uptime: uptime(), isClockSet: isClockSet(), runningFor });
  const found = about(null);
  // Asking systemd takes a process, every few seconds.
  return found.notices.some(({ kind }) => kind === "backup-late") ? about((await units()).runningFor) : found;
}

export type Answer = { status: number; body: unknown };
const refuse = (status: number, error: string, code?: BackupErrorCode): Answer => ({ status, body: { error, code } });

/** `POST /api/backups` with an empty body: make one now. */
export async function backUpNow(): Promise<Answer> {
  if (Object.keys(readConf().places).length === 0) return refuse(409, "there is no backup place yet", "no-place");
  await exec("systemctl", ["--no-ask-password", "--no-block", "start", "erf-backup.service"]);
  return { status: 202, body: {} };
}

/** `POST /api/backups/<apps|folders>/<id>/restore` with `{ place, backup }`, or `/put-back`. How it goes is `restore` in `GET /api/backups`. */
export async function askRestore(wish: string[], by: By): Promise<Answer> {
  if (!wish.every((word) => /^[\w:-]+$/.test(word))) return refuse(404, "that is not there any more", "restore-gone");
  const { error, code } = JSON.parse(await answerOver(RESTORE_SOCKET, [...wish, JSON.stringify(by)].join(" "))) as { error?: string; code?: BackupErrorCode };
  return error ? refuse(409, error, code) : { status: 202, body: {} };
}

// --- the recovery code, which only root can read ---

export type CodeRequest = "show" | "replace";
/** From `erf-backup answer`. `sheet`: null after replacing it. */
export type CodeAnswer = { sheet: RecoverySheet | null } | { refused: { error: string; code: BackupErrorCode | BackupTrouble } };

export async function askForCode(request: CodeRequest, by: By): Promise<CodeAnswer> {
  const socket = connect(CODE_SOCKET);
  try {
    socket.write(`${request} ${JSON.stringify(by)}\n`);
    const chunks: Buffer[] = [];
    for await (const chunk of socket) chunks.push(chunk as Buffer);
    return JSON.parse(Buffer.concat(chunks).toString()) as CodeAnswer;
  } catch (error) {
    // Not the error itself: what does not parse may have the code in it.
    console.error(`no answer about the recovery code (${error instanceof Error ? error.name : "unknown"})`);
    return { refused: { error: "the box did not answer", code: "unknown" } };
  } finally {
    socket.destroy();
  }
}

/** To print. */
export function sheetText(hostname: string, { code, places }: RecoverySheet) {
  return `Recovery sheet for ${hostname}, ${new Date().toISOString().slice(0, 10)}

Recovery code:   ${code}

The backups of ${hostname} can only be opened with this code. If the box breaks and this code is lost, everything on it
is gone: nobody can make a new one. Keep this paper somewhere safe outside the house, or with someone you trust. Whoever
has it can read the backups. If the code is replaced later, only the newer sheet works.

The code is not enough: you also have to sign in where the backups are, or have the disk they are on. Write down here
where that password, key or disk is kept:

  ____________________________________________________________

If the box is broken or gone:
1. Get a new machine, and ask whoever helps you with the box to set it up as ${hostname}.
2. Give them this recovery code.
3. Apps come back first, then what was in them, one by one.

For whoever helps: the backups are restic repositories, and the code with its dashes is the password. Signing in to the
place itself is separate from it.
${places.map((place) => `  ${place}`).join("\n")}`;
}

/** `POST /api/backups/apps/<id>/<on|off>` with `{ folder, understood? }`. */
export function chooseBackup(
  id: string,
  action: "on" | "off",
  body: Record<string, unknown>,
  queue: (app: string, patch: Omit<AppRequest, "app">) => void,
): Answer {
  const { apps } = readConf();
  const app = Object.hasOwn(apps, id) ? apps[id]! : null;
  const folder = String(body.folder);
  if (!app || !Object.hasOwn(app.folders, folder)) return refuse(404, "unknown app or folder");
  if (action === "off" && app.folders[folder]!.policy === "required" && body.understood !== true) {
    const what = folder === "." ? `What ${app.name} stores` : `${app.folders[folder]!.name ?? folder} in ${app.name}`;
    return {
      status: 409,
      body: {
        warning: `${what} will only be on this box from then on. If the box breaks or gets stolen, it is gone for good`,
      },
    };
  }
  queue(id, { backup: { [folder]: action === "on" } });
  return { status: 202, body: {} };
}

/** `POST /api/backups/folders/<id>/<on|off>` with `{ understood? }`: of a shared folder. */
export function chooseFolderBackup(
  id: string,
  action: "on" | "off",
  { understood }: Record<string, unknown>,
  queue: (app: string, patch: Omit<AppRequest, "app">) => void,
): Answer {
  const { folders } = readConf();
  if (!Object.hasOwn(folders, id)) return refuse(404, "that shared folder is not there");
  const { name, policy } = folders[id]!;
  if (action === "off" && policy === "required" && understood !== true) {
    return { status: 409, body: { warning: `What is in ${name} will only be on this box from then on. If the box breaks or gets stolen, it is gone for good` } };
  }
  queue(`${SHARED_FOLDER}${id}`, { sharedFolder: { backup: action === "on" } });
  return { status: 202, body: {} };
}

/**
 * `POST /api/backups/places/<name>/save` with `{ place?, secret?, trustNewHost? }`: adds or changes one, once
 * signing in works. Without `place` only its sign-in changes. How that goes is `setup` in `GET /api/backups`.
 */
export function savePlaceRequest(name: string, body: Record<string, unknown>, by: By): Answer {
  const { hostName, places } = readConf();
  if (!PLACE_NAME.test(name)) return refuse(400, "a name has only a-z, 0-9 and -", "place-name-invalid");
  const { place, secret, trustNewHost } = body;
  if (secret !== undefined && (typeof secret !== "string" || !secret.trim())) {
    return refuse(400, "fill in the sign-in", "place-sign-in-empty");
  }
  if (secret?.startsWith("PuTTY-User-Key-File")) {
    return refuse(400, "PuTTY keys don't work here; export it as an OpenSSH key", "place-key-format");
  }
  // Or whoever answers instead of the server would get the password that is kept here.
  if (trustNewHost === true && secret === undefined) return refuse(400, "fill in the sign-in", "place-sign-in-empty");
  if (secret && secret.length > SIGN_IN_LIMIT) return refuse(400, "that sign-in is too long", "place-sign-in-too-long");
  const current = Object.hasOwn(places, name) ? places[name]! : null;
  if (place === undefined && !current) return refuse(404, "there is no such backup place", "place-gone");
  try {
    const setting = place === undefined ? null : settingOf(place, hostName);
    // Or the old password would go to another server.
    const stays = setting === null || (current && "repository" in setting && setting.repository === current.repository);
    if (!stays && !(setting && "disk" in setting) && secret === undefined) {
      return refuse(400, "fill in the sign-in", "place-sign-in-empty");
    }
    return spool({
      name,
      setting,
      ...(secret !== undefined && { secret: `${secret.trim()}\n` }),
      ...(trustNewHost === true && { trustNewHost }),
      by,
    });
  } catch (error) {
    if (error instanceof PlaceRefused) return refuse(400, error.message, error.code);
    throw error;
  }
}

/** `POST /api/backups/places/<name>/remove` with `{ understood? }`. The backups there stay. */
export function removePlaceRequest(name: string, body: Record<string, unknown>, by: By): Answer {
  const { places } = readConf();
  if (!Object.hasOwn(places, name)) return refuse(404, "there is no such backup place", "place-gone");
  if (body.understood !== true) {
    const isLast = Object.keys(places).length === 1;
    const warning = isLast
      ? "Nothing on this box is backed up from then on. What is there now stays there"
      : "Nothing new is saved there from then on. What is there now stays there";
    return { status: 409, body: { warning } };
  }
  return spool({ name, setting: { removed: true }, by });
}

function spool(request: SetupRequest): Answer {
  if (jsonFiles(SETUP_REQUESTS).length > 0) return refuse(503, "another change is waiting", "place-busy");
  const id = randomUUID();
  const tmp = join(SETUP_REQUESTS, `.${id}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(request), { mode: 0o600 });
  fs.renameSync(tmp, join(SETUP_REQUESTS, `${id}.json`));
  return { status: 202, body: {} };
}

type Block = {
  uuid: string | null;
  label: string | null;
  model: string | null;
  size: number;
  tran: string | null;
  fstype: string | null;
  parttype: string | null;
  children?: Block[];
};
const FILESYSTEMS = ["btrfs", "exfat", "ext4", "ntfs", "vfat", "xfs"];
/** Of a small partition that only starts computers; Macs put one on each drive. */
const EFI = ["c12a7328-f81f-11d2-ba4b-00a0c93ec93b", "0xef"];

/** `GET /api/backups/disks`: plugged in, and formatted already. */
export const listDisks = async () => (await disks()).filter(({ isUsb }) => isUsb).map(({ disk, label, model, size }) => ({ disk, label, model, size }));

export async function disks(): Promise<(BackupDisk & { isUsb: boolean })[]> {
  // Without NAME it doesn't say which partitions are on which disk.
  const { stdout } = await exec("lsblk", ["-bJ", "-o", "NAME,UUID,LABEL,MODEL,SIZE,TRAN,FSTYPE,PARTTYPE"]);
  const { blockdevices } = JSON.parse(stdout) as { blockdevices: Block[] };
  return blockdevices.flatMap((disk) =>
    [disk, ...(disk.children ?? [])]
      .filter(({ uuid, fstype, parttype }) => uuid && fstype && FILESYSTEMS.includes(fstype) && !EFI.includes(parttype ?? ""))
      .map(({ uuid, label, size }) => ({
        disk: uuid!,
        label,
        model: disk.model?.trim() || null,
        size,
        isUsb: disk.tran === "usb",
      })),
  );
}
