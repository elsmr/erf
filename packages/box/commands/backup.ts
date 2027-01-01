import { hostname } from "node:os";
import { isDeepStrictEqual } from "node:util";
import { sheetText } from "@erf/common/backup-api.ts";
import { type AppBackup, appTroubleOf, type FolderBackup, folderName, isChoice, isRestoring, newName, shownFolders, troubleOf } from "@erf/contract/backups.ts";
import {
  type Backup,
  type BackupDisk,
  type BackupInfo,
  type BackupPlace,
  type BackupWarning,
  type BoxInfo,
  placeOf,
  type RecoverySheet,
  type RestoreInfo,
  type Session,
  settingOf,
} from "@erf/contract/request.ts";
import { boxNameOf, diskName, formatBytes, formatDate, formatWhen, isOlderThan, sentence, t } from "@erf/contract/text.ts";
import { quoted } from "@erf/common/commands.ts";
import { exec } from "@erf/common/lib.ts";
import { ask, type Call, call, type Command, confirm, forAdmin, isSame, untilDone, WrongUse } from "./command.ts";

const look = () => call<BackupInfo>("backups");
/** By its id, as people know it. */
type NameOf = (app: string) => string;
async function appNames(): Promise<NameOf> {
  const { apps } = await call<BoxInfo>("apps");
  return (id) => apps[id]?.name ?? id;
}
const nameOfBox = async () => boxNameOf(await call<Session>("session"));

/** As someone can type it, to choose a backup. */
const at = (seconds: number) => new Date(seconds * 1000).toLocaleString("sv").slice(0, 16);
const sizeOf = (bytes: number | null | undefined) => (typeof bytes === "number" ? formatBytes(bytes) : "");
const table = (rows: string[][]) =>
  rows.map((row) => `  ${row.map((cell, i) => cell.padEnd(Math.max(...rows.map((other) => other[i]!.length)))).join("  ")}`.trimEnd());

/** Longer than the pages say: they don't show how it ends. Also when the dashboard restarts meanwhile. */
async function untilOver(unit: "erf-backup.service" | "erf-restore.service") {
  const show = async () => (await exec("systemctl", ["show", "-p", "ActiveState,Job,Result", unit])).stdout;
  await untilDone(async () => (/^(ActiveState=(de)?activating|Job=[1-9]\d*)$/m.test(await show()) ? undefined : null));
  return { hasWorked: /^Result=success$/m.test(await show()) };
}

// --- what someone means ---

/** What has backups of its own. `isDeleted`: a shared folder that is only in the backups. */
type Thing = { kind: "app" | "folder"; id: string; name: string; isDeleted?: true };

const pathOf = ({ kind, id }: Thing) => `backups/${kind}s/${id}`;
const backupsOf = (info: BackupInfo, { kind, id }: Thing) =>
  (kind === "app" ? info.apps[id] : info.folders[id])?.backups ?? [info.deleted?.[id]?.last].filter((last) => last !== undefined);
const restoreOf = (info: BackupInfo, { kind, id }: Thing) => (kind === "app" ? info.apps[id] : (info.folders[id] ?? info.deleted?.[id]))?.restore;
const usersOf = ({ apps }: BackupInfo, folder: string) => Object.keys(apps).filter((app) => apps[app]!.shared.some(({ id }) => id === folder));

/** An app or a shared folder; "app:" or "folder:" before it says which of the two. Deleted ones only for `restore` and `list`. */
async function find(info: BackupInfo, asked: string, withDeleted = false): Promise<Thing> {
  const nameOf = await appNames();
  const all: Thing[] = [
    ...Object.keys(info.apps).map((id) => ({ kind: "app" as const, id, name: nameOf(id) })),
    ...Object.entries(info.folders).map(([id, { name }]) => ({ kind: "folder" as const, id, name })),
    ...Object.entries((withDeleted && info.deleted) || {}).map(([id, { name }]) => ({ kind: "folder" as const, id, name, isDeleted: true as const })),
  ];
  const [, kind, name = ""] = /^(?:(app|folder):)?(.*)$/.exec(asked)!;
  const found = all.filter((one) => (!kind || one.kind === kind) && [one.id, one.name].some((its) => isSame(its, name)));
  if (!found[0]) throw new Error(`There is no app or shared folder called ${name}. What there is: erf backup`);
  if (found.length === 1) return found[0];
  const ways = found.map((one) => {
    const isOnly = found.filter((other) => other.kind === one.kind).length === 1;
    return `${quoted(`${one.kind}:${isOnly ? one.name : one.id}`)}${one.isDeleted ? " (deleted)" : ""}`;
  });
  throw new Error(`There are ${found.length} called ${name}. Say which: ${ways.join(" or ")}`);
}

/** As `backup add-place` takes it, apart from a disk. */
function whereIs(place: BackupPlace | null) {
  if (place?.kind === "ssh") return `${place.user}@${place.host}:${place.port}/${place.path}`;
  return place?.kind === "s3" ? `${place.endpoint}/${place.bucket}` : place ? diskName(place) : "set in host.nix";
}

function findPlace({ places }: BackupInfo, asked: string) {
  const namesOf = (name: string, place: BackupPlace | null) => [
    name,
    whereIs(place),
    ...(place?.kind === "ssh" ? [place.host, `${place.user}@${place.host}`] : place?.kind === "s3" ? [place.bucket] : [place?.label, place?.model]),
  ];
  const exact = Object.hasOwn(places, asked) ? [asked] : [];
  const found = Object.entries(places).flatMap(([name, { place }]) => (namesOf(name, place).some((one) => one && isSame(one, asked)) ? [name] : []));
  const [name, ...others] = exact.length > 0 ? exact : found;
  if (others.length > 0) throw new Error(`There are ${found.length} places like that. Say which: ${found.join(" or ")}`);
  return name;
}
function knownPlace(info: BackupInfo, asked: string) {
  const name = findPlace(info, asked);
  if (name === undefined) throw new Error(`There is no backup place called ${asked}. The ones there are: erf backup places`);
  return name;
}

// --- how it is ---

const SIGN_IN_AGAIN = ["sign-in-missing", "sign-in-refused", "sign-in-elsewhere", "other-host"];

const aboutPlaces = ({ places }: BackupInfo) =>
  Object.entries(places).flatMap(([name, { warning }]) =>
    warning ? [`${name}: ${forAdmin(t(troubleOf(warning)))}${SIGN_IN_AGAIN.includes(warning.code) ? ` To sign in again: erf backup add-place ${name}` : ""}`] : [],
  );

/** What needs someone, apart from choices. */
function problemsOf(info: BackupInfo, box: string, nameOf: NameOf) {
  const failing = aboutPlaces(info);
  // That there is no new backup says nothing more while a place fails.
  const isNews = (warning: BackupWarning | null): warning is BackupWarning =>
    warning !== null && !isChoice(warning) && !(failing.length > 0 && (warning.code === "old" || warning.code === "never"));
  const getBack = (name: string) => ` To get it back: erf backup restore ${quoted(name)}`;
  return [
    ...failing,
    ...(isNews(info.config.warning) ? [`${t("backup.config", { box })}: ${forAdmin(t(troubleOf(info.config.warning)))}`] : []),
    ...Object.entries(info.apps).flatMap(([id, app]) => {
      const trouble = isNews(app.warning) && appTroubleOf(app);
      return trouble ? [`${nameOf(id)}: ${t(trouble)}${app.waiting ? getBack(nameOf(id)) : ""}`] : [];
    }),
    ...Object.values(info.folders).flatMap(({ name, warning, waiting }) => {
      if (!isNews(warning)) return [];
      return [`${name}: ${waiting ? `${t("folderWaits.short")}.${getBack(name)}; to go on without: erf backup start-empty ${quoted(name)}` : forAdmin(t(troubleOf(warning, "folder")))}`];
    }),
  ];
}

/** Of the app itself: not what a shared one took the place of, nor what the app makes again by itself. */
const ownFolders = ({ folders, shared }: AppBackup) =>
  Object.entries(folders)
    .filter(([path, { policy, on }]) => (policy !== "none" || on) && !shared.some(({ folder }) => folder === path))
    .map(([path, folder]) => ({ ...folder, path, name: folderName(path, folder) }));
const named = (folders: { name: string; size: number | null }[]) => folders.map(({ name, size }) => (size === null ? name : `${name} (${formatBytes(size)})`)).join(", ");

function restoreNote(name: string, restore?: RestoreInfo) {
  if (!restore) return "";
  const { state, share, warning, time, keptUntil } = restore;
  if (isRestoring(restore)) return `being restored, ${Math.floor(share * 100)}%`;
  const failed = state === "failed" && !isOlderThan(time, 7 * 24) ? `restoring it failed ${formatWhen(time)}: ${warning?.text}` : "";
  const kept = keptUntil === null ? "" : `what it had before the restore is kept until ${formatDate(keptUntil)}: erf backup put-back ${quoted(name)}`;
  return [failed, kept].filter(Boolean).join("; ");
}

/** `none`: when there is no backup. */
const lineOf = (name: string, [last]: Backup[], notes: string[], none = t("backup.never")) =>
  [name, last ? formatWhen(last.time) : none, sizeOf(last?.size), notes.filter(Boolean).join("; ")];

function appLine(name: string, app: AppBackup) {
  const own = ownFolders(app);
  const left = own.filter(({ on }) => !on);
  const choice = left.length === 0 ? "" : left.length === own.length ? t("backup.off") : t("backup.without", { folders: named(left) });
  return lineOf(name, app.backups, [choice, restoreNote(name, app.restore)]);
}
const folderLine = ({ name, backups, on, restore }: FolderBackup) =>
  lineOf(name, backups, [t(on ? "backup.folder.on" : "backup.folder.off"), restoreNote(name, restore)], on ? undefined : "-");

const placeLines = ({ places }: BackupInfo) =>
  table(
    Object.entries(places).map(([name, { place, used, checked }]) => [
      name,
      whereIs(place),
      used === null ? "" : t("backup.used", { size: formatBytes(used) }),
      checked === null ? "" : t("backup.checked", { date: formatDate(checked) }),
    ]),
  );

function aboutSetup({ state, name, time, warning }: NonNullable<BackupInfo["setup"]>) {
  if (state === "checking" || state === "saving") return [`A change of the place ${name} is still going on.`];
  return state === "failed" && !isOlderThan(time, 24) ? [`${t("backup.lastSetup", { when: formatWhen(time) })} ${name}: ${warning && forAdmin(t(troubleOf(warning)))}`] : [];
}

const SET_UP = "To set up backups: erf backup add-place <where>";

function describe(info: BackupInfo, box: string, nameOf: NameOf) {
  const { places, running, next, apps, folders, deleted = {}, config, sheetShown, setup } = info;
  const lastSetup = setup ? aboutSetup(setup) : [];
  if (Object.keys(places).length === 0) return [`${t("backup.none")}. ${t("backup.none.text", { box })}`, ...lastSetup, SET_UP].join("\n");
  const all = [...Object.values(apps), ...Object.values(folders)];
  const warnings = [...Object.values(places), config, ...all].flatMap(({ warning }) => (warning && !isChoice(warning) ? [warning] : []));
  const isFirst = warnings.length > 0 && warnings.every(({ code }) => code === "never") && all.every(({ backups }) => backups.length === 0);
  const problems = isFirst ? [] : problemsOf(info, box, nameOf);
  const title = isFirst ? "backup.first" : problems.length === 0 ? "backup.fine" : "backup.trouble";
  const todo = [...problems, ...lastSetup, ...(sheetShown === null ? [`${t("sheet.missing")}. ${t("sheet.missing.text", { box })} To see it: erf backup code`] : [])];
  const when = running ? `${t("backup.running")}.` : next === null ? "" : t("backup.next", { when: formatWhen(next) });
  return [
    `${t(title)}. ${when}`.trim(),
    ...todo.map((one) => `  ! ${one}`),
    `\n${t("backup.what")}:`,
    ...table([
      ...Object.entries(apps).map(([id, app]) => appLine(nameOf(id), app)),
      ...Object.values(folders).map(folderLine),
      ...Object.values(deleted).map(({ name, last, restore }) => lineOf(name, [last], [`shared folder, deleted; to get it back: erf backup restore ${quoted(name)}`, restoreNote(name, restore)])),
      lineOf(t("backup.config", { box }), config.backups, [t("backup.config.text")]),
    ]),
    `\n${t("backup.places")}:`,
    ...placeLines(info),
  ].join("\n");
}

async function status() {
  const [info, box, nameOf] = await Promise.all([look(), nameOfBox(), appNames()]);
  return { text: describe(info, box, nameOf), json: info };
}

async function now({ say }: Call) {
  await call("backups", {});
  say("Backing up. It goes on when you leave; erf backup shows how it went.");
  const { hasWorked } = await untilOver("erf-backup.service");
  const info = await look();
  const problems = [...(hasWorked ? [] : ["It stopped halfway: journalctl -u erf-backup says why."]), ...problemsOf(info, await nameOfBox(), await appNames())];
  if (problems.length > 0) throw new Error([`${t("backup.trouble")}.`, ...problems.map((problem) => `  ! ${problem}`)].join("\n"));
  return { text: `${t("backup.fine")}.`, json: info };
}

async function list(_: Call, asked: string) {
  const info = await look();
  const thing = await find(info, asked, true);
  const { kind, id, name, isDeleted } = thing;
  const backups = backupsOf(info, thing);
  const app = kind === "app" ? info.apps[id]! : undefined;
  const isOn = info.folders[id]?.on;
  const about = [
    ...(app ? [`${t("backup.what")}:`, ...table(ownFolders(app).filter(({ path }) => shownFolders(app.folders).some(([shown]) => shown === path)).map((one) => [one.name, sizeOf(one.size), one.on ? "" : "not backed up"]))] : []),
    ...(app?.shared ?? []).map((one) => `  ${one.name ?? one.folder} is in the shared folder ${info.folders[one.id]?.name ?? one.id}, which has its own backups`),
    ...(kind === "folder" ? [isDeleted ? "This shared folder is deleted. Only its newest backup is shown here." : `${t(isOn ? "backup.folder.on" : "backup.folder.off")}.`] : []),
  ];
  const lines = table(backups.map((one) => [at(one.time), sizeOf(one.size), one.place]));
  const how = backups[0] ? ["Newest first:", ...lines, `\nTo restore one: erf backup restore ${quoted(asked)} --at "${at(backups[0].time)}"`] : [t("trouble.never")];
  return { text: [`Backups of ${name}`, ...about, "", ...how].join("\n"), json: app ?? info.folders[id] ?? info.deleted?.[id] };
}

// --- restoring ---

/** The newest that fits. `wanted`: a day, a time of today, both, or the id that is in the JSON. */
const pick = (backups: Backup[], wanted?: string, from?: string) =>
  backups.find(({ place, id, time }) => (from === undefined || place === from) && (wanted === undefined || [id, at(time), at(time).slice(0, 10)].includes(wanted) || at(time) === `${at(Date.now() / 1000).slice(0, 10)} ${wanted}`));

/** Of the apps that start again with it: why not, and which of them wait for something else. */
async function startsOf(apps: string[], since: number) {
  const box = (await call<BoxInfo>("apps")).apps;
  const there = apps.flatMap((id) => (box[id] ? [{ id, ...box[id] }] : []));
  const failures = there.flatMap(({ name, failure }) => (failure && failure.time >= since ? [`${name} does not start: ${failure.reason}`] : []));
  return { failures, waiting: there.filter(({ waitsFor = [] }) => waitsFor.length > 0).map(({ name }) => name) };
}

/** `stops`: the apps that start again after it. */
async function followRestore(thing: Thing, stops: string[], more = "") {
  const since = Date.now() / 1000 - 1;
  await untilOver("erf-restore.service");
  const info = await look();
  const { state, warning = null, keptUntil = null } = restoreOf(info, thing) ?? {};
  if (state !== "done") {
    // Not the shorter words of the page: these say what to do about it.
    throw new Error(`${warning?.code === "not-undone" ? `${t("restore.broken")}.` : t("restore.failed")} ${warning ? sentence(warning.text) : "journalctl -u erf-restore says why."}${more}`);
  }
  const { failures } = await startsOf(stops, since);
  if (failures.length > 0) throw new Error(`${thing.name} is restored, but ${failures.join("; ")}`);
  const kept = keptUntil === null ? "" : ` What it had before that is kept until ${formatDate(keptUntil)}: erf backup put-back ${quoted(thing.name)}`;
  return { kept, json: thing.kind === "app" ? info.apps[thing.id] : info.folders[thing.id] };
}

const stopsFor = (info: BackupInfo, { kind, id }: Thing) => (kind === "app" ? [id] : usersOf(info, id));

const GOES_ON = "It goes on when you leave; erf backup shows how far it is.";

async function restore(given: Call, asked: string) {
  const { at: when } = given.values;
  const info = await look();
  const thing = await find(info, asked, true);
  const { kind, name, isDeleted } = thing;
  const from = given.values.from === undefined ? undefined : knownPlace(info, given.values.from);
  const backups = backupsOf(info, thing);
  const chosen = pick(backups, when, from);
  if (!chosen) throw new Error(`There is no such backup of ${name}. The ones there are: erf backup list ${quoted(asked)}`);
  const [stops, nameOf] = [stopsFor(info, thing), await appNames()];
  const why = [
    `${name} gets back what it had ${formatWhen(chosen.time)}, from ${chosen.place}.`,
    t(isDeleted ? "deleted.restore.text" : "restore.kept"),
    ...(stops.length > 0 ? [t("restore.stops", { apps: stops.map(nameOf).join(", ") })] : []),
    ...(kind === "app" ? [t("restore.accounts")] : []),
  ];
  await confirm(given, why.join(" ").replace(/\.$/, ""));
  await call(`${pathOf(thing)}/restore`, { place: chosen.place, backup: chosen.id });
  given.say(`${t("restore.going", { when: formatWhen(chosen.time) })}, from ${chosen.place}. ${GOES_ON}`);
  const others = [...new Set(backups.map(({ place }) => place))].filter((place) => place !== chosen.place);
  const { kept, json } = await followRestore(thing, stops, others.length > 0 ? `\nTo try one from another place, add: --from ${others.join(" or ")}` : "");
  return { text: `${t("restore.done", { when: formatWhen(chosen.time) })}.${kept}`, json };
}

async function putBack({ say }: Call, asked: string) {
  const info = await look();
  const thing = await find(info, asked);
  if ((restoreOf(info, thing)?.keptUntil ?? null) === null) throw new Error(`Nothing is kept of ${thing.name} from before a restore. Its backups: erf backup list ${quoted(asked)}`);
  await call(`${pathOf(thing)}/put-back`, {});
  say(`${t("restore.puttingBack")}. ${GOES_ON}`);
  const { kept, json } = await followRestore(thing, stopsFor(info, thing));
  return { text: `${t("restore.isBack")}.${kept}`, json };
}

async function startEmpty(given: Call, asked: string) {
  const info = await look();
  const thing = await find(info, asked);
  const { id, name } = thing;
  if (thing.kind === "app" || !info.folders[id]?.waiting) throw new Error(`${name} is not a shared folder that waits for its files. Those that do: erf backup`);
  await confirm(given, `${name} goes on empty, and the apps that use it start with that. ${t("folderWaits.empty.text").replace(/\.$/, "")}`);
  const since = Date.now() / 1000 - 1;
  await call(`${pathOf(thing)}/start-empty`, {});
  await untilOver("erf-restore.service");
  const now = (await look()).folders[id];
  if (now?.waiting) throw new Error(`${name} still waits for its files: journalctl -u erf-restore says why.`);
  const { failures, waiting } = await startsOf(usersOf(info, id), since);
  if (failures.length > 0) throw new Error(`${name} is empty now, but ${failures.join("; ")}`);
  const except = waiting.length > 0 ? `, except what still waits for another one: ${waiting.join(", ")}` : "";
  return { text: `${name} is empty now, and the apps that use it go on${except}.`, json: now };
}

// --- what is backed up ---

async function choose(given: Call, wanted: "on" | "off", asked: string) {
  const { only: folder } = given.values;
  const info = await look();
  const thing = await find(info, asked);
  const { kind, id, name } = thing;
  const on = wanted === "on";
  if (kind === "folder" && folder !== undefined) throw new WrongUse(`${name} is a shared folder, which goes into the backups as a whole`);
  const own = kind === "folder" ? [{ ...info.folders[id]!, path: "." }] : ownFolders(info.apps[id]!);
  // Also what the app makes again by itself, when someone asks for it by name.
  const all = kind === "folder" ? own : Object.entries(info.apps[id]!.folders).map(([path, one]) => ({ ...one, path, name: folderName(path, one) }));
  const asOf = all.filter(({ path, name }) => [path, name].some((its) => folder !== undefined && isSame(its, folder)));
  if (folder !== undefined && asOf.length === 0) throw new Error(`${name} has no folder ${folder}. What it has: ${own.map(({ name }) => quoted(name)).join(", ")}`);
  const shared = kind === "app" && info.apps[id]!.shared.find((one) => asOf.some(({ path }) => path === one.folder));
  if (shared) {
    const its = info.folders[shared.id]?.name ?? shared.id;
    throw new Error(`${folder} of ${name} is in the shared folder ${its}${shared.inside ? `, in ${shared.inside}` : ""}. To change that: erf backup ${wanted} ${quoted(`folder:${its}`)}`);
  }
  // Films and the like can fill a backup place, so only when someone says so.
  const meant = folder !== undefined ? asOf : own.filter(({ policy }) => !on || kind === "folder" || policy === "required");
  const changing = meant.filter((one) => one.on !== on);
  const risky = changing.filter(({ policy }) => policy === "required");
  if (!on && risky.length > 0) {
    const what = kind === "folder" ? name : `${named(risky)} of ${name}`;
    await confirm(given, `This stops backing up ${what}. ${t("noBackup.text", { box: await nameOfBox() }).replace(/\.$/, "")}`);
  }
  for (const { path } of changing) await call(`${pathOf(thing)}/${wanted}`, { folder: path, understood: true });
  const stateOf = ({ apps, folders }: BackupInfo) => (kind === "app" ? apps[id] : folders[id])!;
  const isOn = (now: BackupInfo, path: string) => (kind === "app" ? now.apps[id]!.folders[path]?.on : now.folders[id]?.on);
  await untilDone(async () => {
    const now = await look();
    if (stateOf(now).busy) return undefined;
    return changing.every(({ path }) => isOn(now, path) === on) ? null : "The box did not do it: journalctl -u erf-apply says why.";
  });
  const after = await look();
  const json = stateOf(after);
  const what = folder === undefined ? name : `${folder} of ${name}`;
  if (!on) return { text: `${what} is not backed up any more. ${t("folderWaits.empty.text")}`, json };
  const left = folder === undefined && kind === "app" ? ownFolders(after.apps[id]!).filter((one) => !one.on) : [];
  const isNothing = left.length > 0 && left.length === ownFolders(after.apps[id]!).length;
  const also = left.map((one) => `\nNot in there: ${named([one])}. To back that up too: erf backup on ${quoted(name)} --only ${quoted(one.name)}`);
  const noPlace = Object.keys(after.places).length === 0 ? `\n${t("trouble.no-place")} ${SET_UP}` : "";
  return { text: `${isNothing ? `Nothing of ${name} is backed up yet.` : `${what} goes into every backup from now on.`}${also.join("")}${noPlace}`, json };
}

// --- places ---

const PLACES = `<where> is one of:
  user@host[:port][/folder]    a Storage Box or another server with SSH; asks for the password
  https://<address>/<bucket>   S3 storage: Backblaze, Wasabi, Cloudflare and others; asks for the key
  usb, or the name of a disk   a USB disk that is plugged in, and formatted already; what is on it stays on it
  the name of a place there is, to sign in again with a new password

Instead of a password, a private key can come from a file. For S3, type <key ID>:<secret key>.`;

const disksNow = () => call<BackupDisk[]>("backups/disks");
/** Plugged in, and not a place yet. */
const freeDisks = async ({ places }: BackupInfo) =>
  (await disksNow()).filter(({ disk }) => !Object.values(places).some(({ place }) => place?.kind === "disk" && place.disk === disk));
const isCalled = (one: BackupDisk, asked: string) => ["usb", one.label, one.model, one.disk, diskName(one)].some((its) => its && isSame(its, asked));
const diskLines = (disks: BackupDisk[]) => table(disks.map((one) => [diskName(one), formatBytes(one.size), one.disk]));

async function places() {
  const info = await look();
  const free = await freeDisks(info);
  const all = Object.values(info.places);
  const text = [
    ...aboutPlaces(info).map((problem) => `  ! ${problem}`),
    ...(all.length > 0 ? placeLines(info) : [`${t("trouble.no-place")} ${SET_UP}`]),
    ...(all.length === 1 && all[0]!.kind === "disk" ? [t("backup.onlyHome")] : []),
    ...(free.length > 0 ? ["\nUSB disks that could be one:", ...diskLines(free), "To use one: erf backup add-place <its name>"] : []),
  ];
  return { text: text.join("\n"), json: { places: info.places, setup: info.setup, freeDisks: free } };
}

async function findDisk(info: BackupInfo, asked: string) {
  const disks = await freeDisks(info);
  if (disks.length === 0) throw new Error(t("setup.noDisk"));
  const found = disks.filter((one) => isCalled(one, asked));
  if (found.length === 1) return found[0]!;
  throw new Error([found.length === 0 ? `There is no USB disk called ${asked}. Plugged in:` : "Say which disk, by its name or what is behind it:", ...diskLines(disks)].join("\n"));
}

/** What someone typed as the place, as the dashboard sends it. */
async function readPlace(info: BackupInfo, where: string) {
  const [, user, host, port, path] = /^(?:sftp:\/\/|ssh:\/\/)?([^@/:]+)@([^@/:]+)(?::(\d+))?(?:\/(.*))?$/.exec(where) ?? [];
  if (user && host) return { kind: "ssh", host, user, ...(port && { port: Number(port) }), ...(path && { path }) };
  const [, endpoint, bucket] = /^(?:s3:)?(https?:\/\/[^/]+)\/([^/]+)\/?$/.exec(where) ?? [];
  if (endpoint && bucket) return { kind: "s3", endpoint, bucket };
  // Not what it was: there can be a password in it.
  if (/[@/]/.test(where)) throw new WrongUse(`That is not an address the box can use.\n\n${PLACES}`);
  return { kind: "disk", disk: (await findDisk(info, where)).disk };
}

const isSamePlace = (a: BackupPlace | null, b: BackupPlace | null) => (a?.kind === "disk" && b?.kind === "disk" ? a.disk === b.disk : a !== null && isDeepStrictEqual(a, b));

async function askSignIn(kind: "ssh" | "s3", where: string, isKnown: boolean) {
  const what = kind === "ssh" ? `Password for ${where}` : `Key ID and secret key for ${where}, with a : between them`;
  const secret = (await ask(`${what} (not shown while you type${isKnown ? "; just Enter to try the one it has" : ""}): `, true)).trim();
  if (!secret && !isKnown) throw new WrongUse("The sign-in is missing. Type it, or give it through a pipe or from a file");
  if (secret && kind === "s3" && !/^[^:]+:./.test(secret)) throw new Error("For S3 the sign-in is <key ID>:<secret key>");
  return secret || undefined;
}

/** Until the box has tried and saved it. Of one at a time it says how it went: another name means that this one is over. */
const followSetup = (name: string) =>
  untilDone(async () => {
    const { setup } = await look();
    if (setup?.name !== name || setup.state === "done") return null;
    if (setup.state !== "failed") return undefined;
    const other = setup.warning?.code === "other-host" ? [...(setup.fingerprint ? [`${t("setup.fingerprint")} ${setup.fingerprint}`] : []), "If it is the right one: the same command, with --trust-new-server"] : [];
    return [`Nothing changed. ${setup.warning && forAdmin(t(troubleOf(setup.warning)))}`, ...other].join("\n");
  });

async function addPlace({ flags, say }: Call, where: string) {
  const info = await look();
  const found = findPlace(info, where);
  // A new disk can be called as one that is a place already, or just usb.
  const isOther = found !== undefined && info.places[found]!.kind === "disk" && (await freeDisks(info)).some((disk) => isCalled(disk, where));
  const named = isOther ? undefined : found;
  const place = named === undefined ? await readPlace(info, where) : undefined;
  const wanted = place && placeOf(settingOf(place, hostname()));
  const known = named ?? Object.keys(info.places).find((name) => wanted && isSamePlace(info.places[name]!.place, wanted));
  const current = known === undefined ? undefined : info.places[known]!;
  const kind = current?.kind ?? wanted!.kind;
  const name = known ?? newName(kind, Object.keys(info.places));
  const shown = current ? whereIs(current.place) : kind === "disk" ? where : whereIs(wanted!);
  const secret = kind === "disk" ? undefined : await askSignIn(kind, shown, current !== undefined);
  await call(`backups/places/${name}/save`, { ...(!current && { place }), ...(secret !== undefined && { secret }), ...(flags["trust-new-server"] && { trustNewHost: true }) });
  say(kind === "disk" ? "Looking at the disk, and saving it. That takes about a minute." : "Checking the sign-in, and saving it. That takes about a minute.");
  await followSetup(name);
  const [after, box] = await Promise.all([look(), nameOfBox()]);
  if (!after.places[name]) throw new Error(`${shown} is not a place now. Someone may have changed it meanwhile: erf backup places`);
  const aboutCode = after.sheetShown === null ? `\n${t("sheet.missing.text", { box })} Once the first one is made, write that code down: erf backup code` : "";
  return { text: `${box} backs up to ${shown} now, and calls it ${name}. A backup has begun; erf backup shows how it goes.${aboutCode}`, json: { name, ...after.places[name] } };
}

async function removePlace(given: Call, asked: string) {
  const info = await look();
  const name = knownPlace(info, asked);
  const where = `${name} (${whereIs(info.places[name]!.place)})`;
  const isLast = Object.keys(info.places).length === 1;
  await confirm(given, `This stops backing up to ${where}. ${t(isLast ? "removePlace.last" : "removePlace.text").replace(/\.$/, "")}`);
  await call(`backups/places/${name}/remove`, { understood: true });
  await followSetup(name);
  if ((await look()).places[name]) throw new Error(`${where} is still a place. Someone may have changed it meanwhile: erf backup places`);
  return { text: `Nothing is backed up to ${where} any more. ${t("removePlace.text")}`, json: { name, removed: true } };
}

// --- the recovery code ---

const showSheet = (sheet: RecoverySheet) => ({ text: sheetText(hostname(), sheet), json: sheet });

async function replaceCode(given: Call) {
  await confirm(given, t("replaceCode.text").replace(/\.$/, ""), await nameOfBox());
  given.say("Making a new recovery code. That can take a few minutes; stay until you see it.");
  return showSheet(await call<RecoverySheet>("backup-code/replace", {}));
}

const WHAT = "<app or folder>";
const BOTH = "A folder is a shared one here. If an app and a shared folder have the same name, put app: or folder: before it. A name with a space in it goes between quotes.";
const YES = { yes: "don't ask" };

export const BACKUP: Command[] = [
  { name: "backup", does: "show whether everything is backed up, when last, and where to", examples: ["erf backup"], routes: ["GET backups"], run: status },
  { name: "backup now", does: "make a backup now, and wait until it is done", examples: ["erf backup now"], routes: ["POST backups"], run: now },
  {
    name: "backup list",
    args: [WHAT],
    does: "show the backups of an app or shared folder, and what is in them",
    more: BOTH,
    examples: ["erf backup list photos", 'erf backup list "Our films"'],
    routes: ["GET backups"],
    run: list,
  },
  {
    name: "backup restore",
    args: [WHAT],
    options: { "at <day or time>": "the last one of that day, or the one of that time; without it, the newest", "from <place>": "only one that is in that backup place", ...YES },
    does: "bring an app or shared folder back to a backup, by default the newest; what is there now is kept for a week",
    more: `The times are in erf backup list; only a time is one of today. A shared folder that was deleted comes back too. ${BOTH}`,
    examples: ["erf backup restore photos", "erf backup restore photos --at 2027-01-31", 'erf backup restore photos --at "2027-01-31 03:12" --from offsite --yes'],
    asks: "yes, without --yes",
    routes: ["POST backups/apps/:id/restore", "POST backups/folders/:id/restore"],
    run: restore,
  },
  {
    name: "backup put-back",
    args: [WHAT],
    does: "undo the last restore of an app or shared folder, within a week",
    more: BOTH,
    examples: ["erf backup put-back photos"],
    routes: ["POST backups/apps/:id/put-back", "POST backups/folders/:id/put-back"],
    run: putBack,
  },
  {
    name: "backup start-empty",
    args: ["<shared folder>"],
    options: YES,
    does: "go on without the files that a shared folder waits for; its backups stay",
    examples: ['erf backup start-empty "Our films"'],
    asks: "yes, without --yes",
    routes: ["POST backups/folders/:id/start-empty"],
    run: startEmpty,
  },
  {
    name: "backup on",
    args: [WHAT],
    options: { "only <folder>": "only this folder of the app" },
    does: "back up an app or shared folder every night; what is big and can be found again, such as films, stays out",
    more: `To back up films and the like of an app as well, name that folder with --only; erf backup list shows its folders. ${BOTH}`,
    examples: ["erf backup on photos", "erf backup on jellyfin --only Films"],
    routes: ["POST backups/apps/:id/on", "POST backups/folders/:id/on"],
    run: (call, asked: string) => choose(call, "on", asked),
  },
  {
    name: "backup off",
    args: [WHAT],
    options: { "only <folder>": "only this folder of the app", ...YES },
    does: "stop backing up an app or shared folder, or only one folder of an app; the backups there are stay",
    more: `erf backup list shows the folders of an app. ${BOTH}`,
    examples: ["erf backup off photos", "erf backup off photos --only Thumbnails --yes"],
    asks: "yes if it can't be made again, without --yes",
    routes: ["POST backups/apps/:id/off", "POST backups/folders/:id/off"],
    run: (call, asked: string) => choose(call, "off", asked),
  },
  {
    name: "backup places",
    does: "show where the backups are, and the USB disks that could be a place",
    examples: ["erf backup places"],
    routes: ["GET backups", "GET backups/disks"],
    run: places,
  },
  {
    name: "backup add-place",
    args: ["<where>"],
    options: { "trust-new-server": "the server was replaced, so it may identify itself differently" },
    does: "back up to another server, S3 storage or a USB disk, or give a place its new password",
    more: PLACES,
    examples: [
      "erf backup add-place u123456-sub1@u123456.your-storagebox.de",
      "erf backup add-place u123456-sub1@u123456.your-storagebox.de < private-key",
      "erf backup add-place https://s3.eu-central-003.backblazeb2.com/our-backups < key.txt",
      "erf backup add-place usb",
    ],
    asks: "the password or key; also from a pipe",
    routes: ["POST backups/places/:id/save"],
    run: addPlace,
  },
  {
    name: "backup remove-place",
    args: ["<place>"],
    options: YES,
    does: "stop backing up to a place; the backups that are there stay",
    examples: ["erf backup remove-place offsite"],
    asks: "yes, without --yes",
    routes: ["POST backups/places/:id/remove"],
    run: removePlace,
  },
  {
    name: "backup code",
    does: "show the recovery code, on a sheet to print: only that opens the backups when the box is gone",
    more: "Keep it somewhere safe outside your home: whoever has it can read the backups.",
    examples: ["erf backup code"],
    routes: ["POST backup-code/show"],
    run: async () => showSheet(await call<RecoverySheet>("backup-code/show", {})),
  },
  {
    name: "backup replace-code",
    options: YES,
    does: "make a new recovery code and show it; the old one stops working",
    examples: ["erf backup replace-code"],
    asks: "the name of the box, without --yes",
    isFinal: true,
    routes: ["POST backup-code/replace"],
    run: replaceCode,
  },
];
