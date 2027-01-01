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
import { ask, type Call, call, type Command, confirm, untilDone, WrongUse } from "./command.ts";

const look = () => call<BackupInfo>("backups");
const nameOfBox = async () => boxNameOf(await call<Session>("session"));

/** As someone can type it, to choose a backup. */
const at = (seconds: number) => new Date(seconds * 1000).toLocaleString("sv").slice(0, 16);
const sizeOf = (bytes: number | null | undefined) => (typeof bytes === "number" ? formatBytes(bytes) : "");
const quoted = (name: string) => (/^[\w.:@/-]+$/.test(name) ? name : `"${name}"`);
const table = (rows: string[][]) =>
  rows.map((row) => `  ${row.map((cell, i) => cell.padEnd(Math.max(...rows.map((other) => other[i]!.length)))).join("  ")}`.trimEnd());

// --- what someone means ---

/** What has backups of its own. `isDeleted`: a shared folder that is only in the backups. */
type Thing = { kind: "app" | "folder"; id: string; name: string; isDeleted?: true };

const pathOf = ({ kind, id }: Thing) => `backups/${kind}s/${id}`;
const backupsOf = (info: BackupInfo, { kind, id }: Thing) =>
  (kind === "app" ? info.apps[id] : info.folders[id])?.backups ?? [info.deleted?.[id]?.last].filter((last) => last !== undefined);
const restoreOf = (info: BackupInfo, { kind, id }: Thing) => (kind === "app" ? info.apps[id] : (info.folders[id] ?? info.deleted?.[id]))?.restore;
const usersOf = ({ apps }: BackupInfo, folder: string) => Object.keys(apps).filter((app) => apps[app]!.shared.some(({ id }) => id === folder));

/** An app or a shared folder; "app:" or "folder:" before it says which of the two. */
async function find(info: BackupInfo, asked: string): Promise<Thing> {
  const { apps } = await call<BoxInfo>("apps");
  const all: (Thing & { title?: string })[] = [
    ...Object.keys(info.apps).map((id) => ({ kind: "app" as const, id, name: id, title: apps[id]?.name })),
    ...Object.entries(info.folders).map(([id, { name }]) => ({ kind: "folder" as const, id, name })),
    ...Object.entries(info.deleted ?? {}).map(([id, { name }]) => ({ kind: "folder" as const, id, name, isDeleted: true as const })),
  ];
  const [, kind, name = ""] = /^(?:(app|folder):)?(.*)$/.exec(asked)!;
  const found = all.filter((one) => (!kind || one.kind === kind) && [one.id, one.name, one.title].some((its) => its?.toLowerCase() === name.toLowerCase()));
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
  const found = Object.entries(places).flatMap(([name, { place }]) => (namesOf(name, place).some((one) => one?.toLowerCase() === asked.toLowerCase()) ? [name] : []));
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
    warning ? [`${name}: ${t(troubleOf(warning))}${SIGN_IN_AGAIN.includes(warning.code) ? ` To sign in again: erf backup add-place ${name}` : ""}`] : [],
  );

/** What needs someone, apart from choices. */
function problemsOf(info: BackupInfo, box: string) {
  const failing = aboutPlaces(info);
  // That there is no new backup says nothing more while a place fails.
  const isNews = (warning: BackupWarning | null): warning is BackupWarning =>
    warning !== null && !isChoice(warning) && !(failing.length > 0 && (warning.code === "old" || warning.code === "never"));
  const getBack = (name: string) => ` To get it back: erf backup restore ${quoted(name)}`;
  return [
    ...failing,
    ...(isNews(info.config.warning) ? [`${t("backup.config", { box })}: ${t(troubleOf(info.config.warning))}`] : []),
    ...Object.entries(info.apps).flatMap(([id, app]) => {
      const trouble = isNews(app.warning) && appTroubleOf(app);
      return trouble ? [`${id}: ${t(trouble)}${app.waiting ? getBack(id) : ""}`] : [];
    }),
    ...Object.values(info.folders).flatMap(({ name, warning, waiting }) => {
      if (!isNews(warning)) return [];
      return [`${name}: ${waiting ? `${t("folderWaits.short")}.${getBack(name)}; to go on without: erf backup start-empty ${quoted(name)}` : t(troubleOf(warning, "folder"))}`];
    }),
  ];
}

/** Of the app itself: not what a shared one took the place of, nor what the app makes again by itself. */
const ownFolders = ({ folders, shared }: AppBackup) =>
  shownFolders(folders)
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

function appLine([id, app]: [string, AppBackup]) {
  const own = ownFolders(app);
  const left = own.filter(({ on }) => !on);
  const choice = left.length === 0 ? "" : left.length === own.length ? t("backup.off") : t("backup.without", { folders: named(left) });
  return lineOf(id, app.backups, [choice, restoreNote(id, app.restore)]);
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

const SET_UP = "To set up backups: erf backup add-place <where>";

function describe(info: BackupInfo, box: string) {
  const { places, running, next, apps, folders, deleted = {}, config, sheetShown, setup } = info;
  const lastSetup =
    setup?.state === "failed" && !isOlderThan(setup.time, 24) ? [`${t("backup.lastSetup", { when: formatWhen(setup.time) })} ${setup.name}: ${setup.warning && t(troubleOf(setup.warning))}`] : [];
  if (Object.keys(places).length === 0) return [`${t("backup.none")}. ${t("backup.none.text", { box })}`, ...lastSetup, SET_UP].join("\n");
  const problems = problemsOf(info, box);
  const todo = [...problems, ...lastSetup, ...(sheetShown === null ? [`${t("sheet.missing")}. ${t("sheet.missing.text", { box })} To see it: erf backup code`] : [])];
  const when = running ? `${t("backup.running")}.` : next === null ? "" : t("backup.next", { when: formatWhen(next) });
  return [
    `${t(problems.length === 0 ? "backup.fine" : "backup.trouble")}. ${when}`.trim(),
    ...todo.map((one) => `  ! ${one}`),
    `\n${t("backup.what")}:`,
    ...table([
      ...Object.entries(apps).map(appLine),
      ...Object.values(folders).map(folderLine),
      ...Object.values(deleted).map(({ name, last, restore }) => lineOf(name, [last], [`shared folder, deleted; to get it back: erf backup restore ${quoted(name)}`, restoreNote(name, restore)])),
      lineOf(t("backup.config", { box }), config.backups, [t("backup.config.text")]),
    ]),
    `\n${t("backup.places")}:`,
    ...placeLines(info),
  ].join("\n");
}

async function status() {
  const [info, box] = await Promise.all([look(), nameOfBox()]);
  return { text: describe(info, box), json: info };
}

async function now({ say }: Call) {
  await call("backups", {});
  say("Backing up. It goes on when you leave; erf backup shows how it went.");
  await untilDone(async () => ((await look()).running ? undefined : null));
  const info = await look();
  const problems = problemsOf(info, await nameOfBox());
  if (problems.length > 0) throw new Error([`${t("backup.trouble")}.`, ...problems.map((problem) => `  ! ${problem}`)].join("\n"));
  return { text: `${t("backup.fine")}.`, json: info };
}

async function list(_: Call, asked: string) {
  const info = await look();
  const thing = await find(info, asked);
  const { kind, id, name, isDeleted } = thing;
  const backups = backupsOf(info, thing);
  const app = kind === "app" ? info.apps[id]! : undefined;
  const isOn = info.folders[id]?.on;
  const about = [
    ...(app ? [`${t("backup.what")}:`, ...table(ownFolders(app).map((one) => [one.name, sizeOf(one.size), one.on ? "" : "not backed up"]))] : []),
    ...(app?.shared ?? []).map((one) => `  ${one.name ?? one.folder} is in the shared folder ${info.folders[one.id]?.name ?? one.id}, which has its own backups`),
    ...(kind === "folder" ? [isDeleted ? "This shared folder is deleted. Only its newest backup is shown here." : `${t(isOn ? "backup.folder.on" : "backup.folder.off")}.`] : []),
  ];
  const lines = table(backups.map((one) => [at(one.time), sizeOf(one.size), one.place]));
  const how = backups[0] ? ["Newest first:", ...lines, `\nTo restore one: erf backup restore ${quoted(asked)} "${at(backups[0].time)}"`] : [t("trouble.never")];
  return { text: [`Backups of ${name}`, ...about, "", ...how].join("\n"), json: app ?? info.folders[id] ?? info.deleted?.[id] };
}

// --- restoring ---

/** The newest that fits. `wanted`: a day, a time, or the id that is in the JSON. */
const pick = (backups: Backup[], wanted?: string, from?: string) =>
  backups.find(({ place, id, time }) => (from === undefined || place === from) && (wanted === undefined || [id, at(time), at(time).slice(0, 10)].includes(wanted)));

/** Until it is over, whoever began it. */
async function followRestore(thing: Thing, more = "") {
  await untilDone(async () => {
    const restore = restoreOf(await look(), thing);
    if (!restore || isRestoring(restore)) return undefined;
    if (restore.state === "done") return null;
    // Not the shorter words of the page: these say what to do about it.
    return `${restore.warning?.code === "not-undone" ? `${t("restore.broken")}.` : t("restore.failed")} ${restore.warning && sentence(restore.warning.text)}${more}`;
  });
  const info = await look();
  const keptUntil = restoreOf(info, thing)?.keptUntil ?? null;
  const kept = keptUntil === null ? "" : ` What it had before that is kept until ${formatDate(keptUntil)}: erf backup put-back ${quoted(thing.name)}`;
  return { kept, json: thing.kind === "app" ? info.apps[thing.id] : info.folders[thing.id] };
}

const GOES_ON = "It goes on when you leave; erf backup shows how far it is.";

async function restore(given: Call, asked: string, when?: string) {
  const info = await look();
  const thing = await find(info, asked);
  const { kind, id, name, isDeleted } = thing;
  const from = given.values.from === undefined ? undefined : knownPlace(info, given.values.from);
  const backups = backupsOf(info, thing);
  const chosen = pick(backups, when, from);
  if (!chosen) throw new Error(`There is no such backup of ${name}. The ones there are: erf backup list ${quoted(asked)}`);
  const stops = kind === "app" ? [id] : usersOf(info, id);
  const why = [
    `${name} gets back what it had ${formatWhen(chosen.time)}, from ${chosen.place}.`,
    t(isDeleted ? "deleted.restore.text" : "restore.kept"),
    ...(stops.length > 0 ? [t("restore.stops", { apps: stops.join(", ") })] : []),
    ...(kind === "app" ? [t("restore.accounts")] : []),
  ];
  await confirm(given, why.join(" ").replace(/\.$/, ""));
  await call(`${pathOf(thing)}/restore`, { place: chosen.place, backup: chosen.id });
  given.say(`${t("restore.going", { when: formatWhen(chosen.time) })}, from ${chosen.place}. ${GOES_ON}`);
  const others = [...new Set(backups.map(({ place }) => place))].filter((place) => place !== chosen.place);
  const { kept, json } = await followRestore(thing, others.length > 0 ? `\nTo try one from another place, add: --from ${others.join(" or ")}` : "");
  return { text: `${t("restore.done", { when: formatWhen(chosen.time) })}.${kept}`, json };
}

async function putBack({ say }: Call, asked: string) {
  const info = await look();
  const thing = await find(info, asked);
  if ((restoreOf(info, thing)?.keptUntil ?? null) === null) throw new Error(`Nothing is kept of ${thing.name} from before a restore. Its backups: erf backup list ${quoted(asked)}`);
  await call(`${pathOf(thing)}/put-back`, {});
  say(`${t("restore.puttingBack")}. ${GOES_ON}`);
  const { kept, json } = await followRestore(thing);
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
  const end = Date.now() + 300_000;
  await untilDone(async () => {
    if ((await look()).folders[id]?.waiting) return Date.now() > end ? "It still waits for its files: journalctl -u erf-restore says why." : undefined;
    const { apps } = await call<BoxInfo>("apps");
    const users = usersOf(info, id).flatMap((app) => (apps[app] ? [{ app, ...apps[app] }] : []));
    if (users.some(({ busy }) => busy)) return undefined;
    const failures = users.flatMap(({ app, failure }) => (failure && failure.time >= since ? [`${app} does not start: ${failure.reason}`] : []));
    return failures.length > 0 ? `${name} is empty now, but ${failures.join("; ")}` : null;
  });
  return { text: `${name} is empty now, and the apps that use it go on.`, json: (await look()).folders[id] };
}

// --- what is backed up ---

export async function choose(given: Call, wanted: "on" | "off", asked: string, folder?: string) {
  const info = await look();
  const thing = await find(info, asked);
  const { kind, id, name, isDeleted } = thing;
  const on = wanted === "on";
  if (isDeleted) throw new Error(`${name} is deleted. To get it back: erf backup restore ${quoted(asked)}`);
  if (kind === "folder" && folder !== undefined) throw new WrongUse(`${name} is a shared folder, which goes into the backups as a whole`);
  const own = kind === "folder" ? [{ ...info.folders[id]!, path: "." }] : ownFolders(info.apps[id]!);
  // Also what the app makes again by itself, when someone asks for it by name.
  const all = kind === "folder" ? own : Object.entries(info.apps[id]!.folders).map(([path, one]) => ({ ...one, path, name: folderName(path, one) }));
  const asOf = all.filter(({ path, name }) => [path, name].some((its) => its.toLowerCase() === folder?.toLowerCase()));
  if (folder !== undefined && asOf.length === 0) throw new Error(`${name} has no folder ${folder}. What it has: ${own.map(({ name }) => quoted(name)).join(", ")}`);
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
  const also = left.map((one) => `\nNot in there: ${named([one])}. To back that up too: erf backup on ${id} ${quoted(one.name)}`);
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
const diskLines = (disks: BackupDisk[]) => table(disks.map((one) => [diskName(one), formatBytes(one.size), one.disk]));

async function places() {
  const [info, disks] = await Promise.all([look(), disksNow()]);
  const all = Object.values(info.places);
  const used = all.flatMap(({ place }) => (place?.kind === "disk" ? [place.disk] : []));
  const free = disks.filter(({ disk }) => !used.includes(disk));
  const text = [
    ...aboutPlaces(info).map((problem) => `  ! ${problem}`),
    ...(all.length > 0 ? placeLines(info) : [`${t("trouble.no-place")} ${SET_UP}`]),
    ...(all.length === 1 && all[0]!.kind === "disk" ? [t("backup.onlyHome")] : []),
    ...(free.length > 0 ? ["\nUSB disks that could be one:", ...diskLines(free), "To use one: erf backup add-place <its name>"] : []),
  ];
  return { text: text.join("\n"), json: { places: info.places, setup: info.setup, disks } };
}

async function findDisk(asked: string) {
  const disks = await disksNow();
  if (disks.length === 0) throw new Error(t("setup.noDisk"));
  const named = disks.filter((one) => [one.label, one.model, one.disk, diskName(one)].some((its) => its?.toLowerCase() === asked.toLowerCase()));
  const found = named.length === 0 && asked.toLowerCase() === "usb" ? disks : named;
  if (found.length === 1) return found[0]!.disk;
  throw new Error([found.length === 0 ? `There is no USB disk called ${asked}. Plugged in:` : "Say which disk, by its name or what is behind it:", ...diskLines(disks)].join("\n"));
}

/** What someone typed as the place, as the dashboard sends it. */
async function readPlace(where: string) {
  const [, user, host, port, path] = /^(?:sftp:\/\/|ssh:\/\/)?([^@/:]+)@([^@/:]+)(?::(\d+))?(?:\/(.*))?$/.exec(where) ?? [];
  if (user && host) return { kind: "ssh", host, user, ...(port && { port: Number(port) }), ...(path && { path }) };
  const [, endpoint, bucket] = /^(?:s3:)?(https?:\/\/[^/]+)\/([^/]+)\/?$/.exec(where) ?? [];
  if (endpoint && bucket) return { kind: "s3", endpoint, bucket };
  // Not what it was: there can be a password in it.
  if (/[@/]/.test(where)) throw new WrongUse(`That is not an address the box can use.\n\n${PLACES}`);
  return { kind: "disk", disk: await findDisk(where) };
}

const isSame = (a: BackupPlace | null, b: BackupPlace | null) => (a?.kind === "disk" && b?.kind === "disk" ? a.disk === b.disk : a !== null && isDeepStrictEqual(a, b));

async function askSignIn(kind: "ssh" | "s3", where: string, isKnown: boolean) {
  const what = kind === "ssh" ? `Password for ${where}` : `Key ID and secret key for ${where}, with a : between them`;
  const secret = (await ask(`${what} (not shown while you type${isKnown ? "; just Enter to try the one it has" : ""}): `, true)).trim();
  if (!secret && !isKnown) throw new WrongUse("The sign-in is missing. Type it, or give it through a pipe or from a file");
  if (secret && kind === "s3" && !/^[^:]+:./.test(secret)) throw new Error("For S3 the sign-in is <key ID>:<secret key>");
  return secret || undefined;
}

/** Until the box has tried and saved it. */
const followSetup = (name: string) =>
  untilDone(async () => {
    const { setup } = await look();
    if (setup?.name !== name || setup.state === "checking" || setup.state === "saving") return undefined;
    if (setup.state === "done") return null;
    const other = setup.warning?.code === "other-host" ? [...(setup.fingerprint ? [`${t("setup.fingerprint")} ${setup.fingerprint}`] : []), "If it is the right one: the same command, with --trust-new-server"] : [];
    return [`Nothing changed. ${setup.warning && t(troubleOf(setup.warning))}`, ...other].join("\n");
  });

async function addPlace({ flags, say }: Call, where: string) {
  const info = await look();
  const named = findPlace(info, where);
  const place = named === undefined ? await readPlace(where) : undefined;
  const wanted = place && placeOf(settingOf(place, hostname()));
  const known = named ?? Object.keys(info.places).find((name) => wanted && isSame(info.places[name]!.place, wanted));
  const current = known === undefined ? undefined : info.places[known]!;
  const kind = current?.kind ?? wanted!.kind;
  const name = known ?? newName(kind, Object.keys(info.places));
  const shown = current ? whereIs(current.place) : kind === "disk" ? where : whereIs(wanted!);
  const secret = kind === "disk" ? undefined : await askSignIn(kind, shown, current !== undefined);
  await call(`backups/places/${name}/save`, { ...(!current && { place }), ...(secret !== undefined && { secret }), ...(flags["trust-new-server"] && { trustNewHost: true }) });
  say(kind === "disk" ? "Looking at the disk, and saving it. That takes about a minute." : "Checking the sign-in, and saving it. That takes about a minute.");
  await followSetup(name);
  const [after, box] = await Promise.all([look(), nameOfBox()]);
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
  { name: "backup", does: "whether everything is backed up, when last, and where to", examples: ["erf backup"], routes: ["GET backups"], run: status },
  { name: "backup now", does: "make a backup now, and wait until it is done", examples: ["erf backup now"], routes: ["POST backups"], run: now },
  {
    name: "backup list",
    args: [WHAT],
    does: "the backups there are of one, and what is in them",
    more: BOTH,
    examples: ["erf backup list photos", 'erf backup list "Our films"'],
    routes: ["GET backups"],
    run: list,
  },
  {
    name: "backup restore",
    args: [WHAT, "[day or time]"],
    options: { "from <place>": "only one that is in that backup place", ...YES },
    does: "bring back what was in it, by default from the newest backup; what is there now is kept for a week",
    more: `The times are in erf backup list; with only a day, it is the last one of that day. A shared folder that was deleted comes back too. ${BOTH}`,
    examples: ["erf backup restore photos", "erf backup restore photos 2027-01-31", 'erf backup restore photos "2027-01-31 03:12" --from offsite --yes'],
    asks: "a yes, without --yes",
    routes: ["POST backups/apps/:id/restore", "POST backups/folders/:id/restore"],
    run: restore,
  },
  {
    name: "backup put-back",
    args: [WHAT],
    does: "undo the last restore: it gets what it had before that, which is kept for a week",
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
    asks: "a yes, without --yes",
    routes: ["POST backups/folders/:id/start-empty"],
    run: startEmpty,
  },
  {
    name: "backup on",
    args: [WHAT, "[folder of the app]"],
    does: "back it up every night; of an app, everything but films and the like, or only the folder you name",
    more: `erf backup list shows the folders of an app. ${BOTH}`,
    examples: ["erf backup on photos", "erf backup on jellyfin Films"],
    routes: ["POST backups/apps/:id/on", "POST backups/folders/:id/on"],
    run: (call, asked: string, folder?: string) => choose(call, "on", asked, folder),
  },
  {
    name: "backup off",
    args: [WHAT, "[folder of the app]"],
    options: YES,
    does: "stop backing it up, or only one folder of an app; the backups there are stay",
    more: `erf backup list shows the folders of an app. ${BOTH}`,
    examples: ["erf backup off photos", "erf backup off photos Thumbnails --yes"],
    asks: "a yes if it can't be made again, without --yes",
    routes: ["POST backups/apps/:id/off", "POST backups/folders/:id/off"],
    run: (call, asked: string, folder?: string) => choose(call, "off", asked, folder),
  },
  {
    name: "backup places",
    does: "where the backups are, and the USB disks that could be a place",
    examples: ["erf backup places"],
    routes: ["GET backups", "GET backups/disks"],
    run: places,
  },
  {
    name: "backup add-place",
    args: ["<where>"],
    options: { "trust-new-server": "the server was replaced, so it may identify itself differently" },
    does: "back up to another server, S3 storage or a USB disk; also a new password for a place",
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
    asks: "a yes, without --yes",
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
