// Which versions of erf and of its apps this box can get, for root: `erf updates`, see erf.ts. Only the lists that GitHub's
// workflows signed say so, and where a version is and what has to be in it. Nobody can bring an address or a hash of their own.
import * as fs from "node:fs";
import { join } from "node:path";
import { isId } from "./app-file.ts";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { exec, INFLIGHT, jsonFiles, readIfThere, readJson, run, STATUS, UPDATE, write } from "./lib.ts";
import { type AppIndex, APPS, APPS_URL, type AppVersion, type Index, INDEX_URL, KINDS, MAX_APPS_BYTES, offered, OldList, openIndex, type Published, Refused, REPO, sha256, type Version } from "./release.ts";
import type { ApplyStatus, AppUpdate, Asked, AvailableUpdate, By, Updates } from "@erf/contract/request.ts";

/** The highest serial so far, just the number. Without it, whoever can hold back a new list could bring back an old one. */
const SEEN = "/var/lib/erf/seen-serial";
const SEEN_APPS = "/var/lib/erf/seen-serial-apps";
const MAX_BYTES = 4 * 1024 * 1024;
const DAY = 86_400_000;
/** They end up on a page, which asks for them every few seconds. */
const MAX_NOTES = 50;
const MAX_NOTE = 500;
/** No fixed rhythm for releases, so this is worth a line and no reason to stop. */
const OLD_DAYS = 45;

/** What box/updates.ts writes down in FOUND. `checked`: Unix seconds, of the last time that worked. */
export type Found = Pick<Updates, "checked" | "problem"> & { available: AvailableUpdate | null };

export class WrongClock extends Error {
  constructor() {
    super(`this box's clock is wrong: it says ${new Date().toUTCString()}. Versions can only be checked when it is right`);
  }
}

/** Only what makes no sense at all is `Refused`; the rest passes by itself. */
function unreachable(error: unknown): never {
  if (error instanceof Refused) throw error;
  const { code } = error as { code?: string };
  if (code === "CERT_NOT_YET_VALID" || code === "CERT_HAS_EXPIRED") throw new WrongClock();
  throw new Error("can't reach GitHub to see which versions there are. Is the internet working? Otherwise try again later", { cause: error });
}

async function read(body: AsyncIterable<Uint8Array>, limit: number) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.length;
    if (size > limit) throw new Refused("the list of versions is far too long to be one");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString();
}

const notThere = (status: number) => new Error(`GitHub doesn't have the list of versions right now (${status}); try again later`);
/** Null when it isn't there. */
async function fetchList(url: string, limit = MAX_BYTES) {
  // Not compressed: a few bytes can become a lot. The time limit is for all of it.
  const init = { redirect: "manual", decompress: false, headers: { "Accept-Encoding": "identity" }, signal: AbortSignal.timeout(30_000) } as const;
  const response = await fetch(url, init).catch(unreachable);
  if (response.status >= 300 && response.status < 400) throw new Refused("the list of versions is not where it should be: GitHub points somewhere else");
  if (response.status === 404) return null;
  if (!response.ok) throw notThere(response.status);
  const time = Date.parse(response.headers.get("Date") ?? "");
  // Sigstore's keys would seem too old or too new, and cosign can't tell that from having no internet.
  if (Math.abs(time - Date.now()) > DAY) throw new WrongClock();
  return read(response.body!, limit).catch(unreachable);
}

const highestSeen = (file = SEEN) => (fs.existsSync(file) ? readJson<number>(file) : 0);
/** Read again: checking takes seconds, and another look can have seen a newer one meanwhile. */
const remember = (file: string, serial: number) => write(file, Math.max(serial, highestSeen(file)));

export async function findVersions(): Promise<Index> {
  const text = await fetchList(INDEX_URL);
  if (text === null) throw notThere(404);
  const index = openIndex(text, highestSeen());
  // Versions are never taken out of the list. Without this, a box that never saw one would say that there is nothing newer.
  const current = currentVersion();
  if (current !== null && !index.erf.versions.some(({ version }) => version === current))
    throw new OldList(`this list of versions is an old one: it doesn't have ${current}, which this box runs`);
  remember(SEEN, index.serial);
  return index;
}

export const isOld = ({ signed }: Index) => Date.now() - Date.parse(signed) > OLD_DAYS * DAY;

/** Of what runs, which is not always what git has. Null for a system that is not made from a release. */
export const currentVersion = () => readJson<{ version?: string | null }>("/run/current-system/etc/erf/apply.json").version ?? null;

export const isNewer = (version: string, current: string | null) => current === null || Bun.semver.order(version, current) > 0;

/**
 * What people are offered: the stable version, with all that changed since `current`. Nothing for a system without a
 * number, as nobody can tell whether that is older.
 */
export function newest(erf: Published, current: string | null): AvailableUpdate | null {
  const target = offered(erf, "stable");
  if (!target || current === null || !isNewer(target.version, current)) return null;
  const between = erf.versions.filter(({ version }) => isNewer(version, current) && !isNewer(version, target.version));
  return {
    version: target.version,
    // A later version can bring a kind that this one has no words for.
    kind: KINDS.find((kind) => between.some((one) => one.kind === kind)) ?? "fixes",
    notes: [...new Set(between.flatMap(({ notes }) => notes))].slice(0, MAX_NOTES).map((note) => note.slice(0, MAX_NOTE)),
    restart: between.some(({ restart }) => restart),
  };
}

export function pick({ versions }: Published, wanted: string, current: string | null): Version {
  const found = versions.find(({ version }) => version === wanted);
  if (!found) throw new Refused(`there is no version ${wanted}`);
  if (found.withdrawn) throw new Refused(`version ${wanted} was withdrawn`);
  if (wanted === current) throw new Refused(`this box already runs version ${wanted}`);
  if (!isNewer(wanted, current)) throw new Refused(`version ${wanted} is older than ${current}, which this box runs`);
  if (found.url !== `${REPO}/releases/download/v${wanted}/erf.tar.gz`) throw new Refused(`version ${wanted} is not where erf's versions are`);
  return found;
}

/** Whether a job is about a version of the box itself, and not about apps. */
export const isOfErf = (going?: { app?: string; lines?: object } | null) => going?.app === undefined && going?.lines === undefined;
/** Then it goes to a version that can be newer than another one that is asked for. What only changes apps goes before that. */
export function isUpdating() {
  const { update } = readIfThere<{ update?: Parameters<typeof isOfErf>[0] }>(INFLIGHT) ?? {};
  return fs.existsSync(UPDATE) || (update !== undefined && isOfErf(update));
}
/** Someone's own code waits there, which an update of erf must not take the place of. */
export const isPushWaiting = () => !isOfErf(readIfThere<{ app?: string }>(UPDATE));

/** Hands it to erf-apply, which checks the hash. Answers a way to wait for how that went. */
export function install(index: Index, wanted: string, by: By): () => Promise<ApplyStatus | undefined> {
  if (isUpdating()) throw new Error("this box is being updated right now; try again when that is done");
  const { version, url, narHash } = pick(index.erf, wanted, currentVersion());
  const since = Math.floor(Date.now() / 1000);
  write(UPDATE, { version, url, narHash, by });
  return async () => {
    while (fs.existsSync(UPDATE) || fs.existsSync(INFLIGHT)) await sleep(1000);
    const results = jsonFiles(STATUS).map((path) => readJson<ApplyStatus>(path));
    return results.findLast((status) => status.version === version && status.time >= since);
  };
}

// --- apps ---

/** What the box writes in apps.lock for an app: which version it has, and where Nix gets it. See lib/apps.nix. */
export type AppLine = Pick<AppVersion, "version" | "commit" | "narHash">;
export type AppsLock = Record<string, AppLine>;
/** `checked`: Unix seconds. `apps`: newest first, as in the list. */
export type AppsFound = { checked: number; apps: AppVersion[] };

/** The list says which bytes, so only what ends up in a path, a commit or Nix has to look right. */
const isUsable = ({ app, version, commit, narHash, files }: AppVersion) =>
  // Any other name stops every build.
  typeof app === "string" && isId(app) &&
  [
    [/^[0-9A-Za-z][0-9A-Za-z._+-]{0,99}$/, version],
    [/^[0-9a-f]{40}$/, commit],
    [/^sha256-[\w+/]{43}=$/, narHash],
  ].every(([pattern, text]) => typeof text === "string" && (pattern as RegExp).test(text)) && typeof files === "object";

/** Null as long as nobody published one, which is nothing to worry about. */
export async function findApps(): Promise<AppVersion[] | null> {
  const text = await fetchList(APPS_URL, MAX_APPS_BYTES);
  if (text === null && fs.existsSync(SEEN_APPS)) throw notThere(404);
  if (text === null) return null;
  const { serial, apps } = openIndex<AppIndex>(text, highestSeen(SEEN_APPS), APPS);
  remember(SEEN_APPS, serial);
  return apps.filter(isUsable);
}

/** `files`: what the box runs it from. */
type OnBox = { isInstalled: boolean; hasData: boolean; files: Record<string, string> };
/** The versions that apps.lock should have and doesn't: nobody is asked, so of an installed app only the one that it is already. */
export function versionsToTake(list: AppVersion[], lock: AppsLock, look: (app: string) => OnBox | null): AppVersion[] {
  return [...Map.groupBy(list, ({ app }) => app)].flatMap(([app, versions]) => {
    const line = lock[app];
    const now = look(app);
    if (now?.isInstalled && line) return [];
    const has = versions.findIndex(({ version, files }) => (line ? version === line.version : now !== null && isDeepStrictEqual(files, now.files)));
    const newest = versions.findIndex(({ withdrawn }) => !withdrawn);
    // Its data can be of a newer one, that this erf doesn't know or that isn't published yet.
    if (now?.hasData && has < 0) return [];
    // What was stored by a newer one, that was withdrawn since, an older one may not be able to read.
    const isDown = now?.hasData && has >= 0 && has < newest;
    const wanted = versions[now?.isInstalled || isDown ? has : newest];
    return wanted && !isDeepStrictEqual(appLine(wanted), line) ? [wanted] : [];
  });
}
export const appLine = ({ version, commit, narHash }: AppLine): AppLine => ({ version, commit, narHash });

/** What an app can be updated to, or null. Which one is newer only the order of the list says. */
export function newerThan(list: AppVersion[], app: string, line: AppLine | undefined): AppVersion | null {
  const versions = list.filter((one) => one.app === app);
  const has = versions.findIndex(({ version }) => version === line?.version);
  const newest = versions.findIndex(({ withdrawn }) => !withdrawn);
  return newest >= 0 && newest < has ? versions[newest]! : null;
}

/** `of`: what it was made from, to know when that is something else. `from`: the version that has to run for it. */
export type AppUpdates = { of: string; /** When to try once more, as GitHub couldn't be reached. */ again?: number; apps: Record<string, AppUpdate & { from: string }> };

type Manifest = {
  ports?: Record<string, { port: number; protocol?: "tcp" | "udp"; type?: string; name?: string }>;
  ingress?: { from?: string; ports?: Record<string, string> };
  egress?: {
    internet?: { mode?: string; names?: string[]; reason?: string };
    lan?: { mode?: string; devices?: { id: string; name?: string }[]; reason?: string };
    apps?: Record<string, { reason?: string }>;
  };
  devices?: Record<string, { reason?: string }>;
  hostNetwork?: { reason?: string };
  mdns?: { query?: boolean; respond?: boolean; reason?: string };
  signIn?: { door?: boolean; header?: string; open?: string[] };
  public?: { paths?: string[]; except?: string[] };
  folders?: Record<string, { name?: string; share?: string; writes?: boolean; reason?: string }>;
};
/** With the defaults of lib/app-file.nix. More rights in compose.yml than Docker gives by itself no app gets, see compose.ts. */
function asksIn(toml: string): Asked[] {
  const { ports = {}, ingress = {}, egress = {}, devices = {}, hostNetwork, mdns = {}, folders = {}, public: strangers = {} } = Bun.TOML.parse(toml) as Manifest;
  const { internet = {}, lan = {}, apps = {} } = egress;
  const why = (one?: { reason?: string }) => ({ reason: one?.reason ?? null });
  const isOpen = (name: string) => (ingress.ports?.[name] ?? ingress.from) !== "apps";
  return [
    ...(internet.mode === "open" ? [null] : internet.mode === "listed" ? (internet.names ?? []) : []).map((name) => ({ what: "internet" as const, name, ...why(internet) })),
    ...(lan.mode === "all" ? [null] : lan.mode === "listed" ? (lan.devices ?? []) : []).map((one) => ({ what: "lan" as const, name: one && (one.name || one.id), id: one && one.id, ...why(lan) })),
    ...Object.entries(apps).map(([app, one]) => ({ what: "app" as const, app, ...why(one) })),
    ...Object.entries(ports).flatMap(([id, { port, protocol = "tcp", type, name = null }]) =>
      isOpen(id) ? (type === "dns" ? (["tcp", "udp"] as const) : [protocol]).map((one) => ({ what: "port" as const, port, protocol: one, name, reason: null })) : [],
    ),
    ...Object.entries(devices).map(([device, one]) => ({ what: "device" as const, device, ...why(one) })),
    ...(hostNetwork ? [{ what: "box-network" as const, ...why(hostNetwork) }] : []),
    ...(["query", "respond"] as const).flatMap((can) => (mdns[can] ? [{ what: "mdns" as const, can, ...why(mdns) }] : [])),
    ...Object.entries(folders).flatMap(([path, one]) => (one.share === "useful" ? [{ what: "folder" as const, folder: one.name ?? path, can: one.writes === false ? ("read" as const) : ("change" as const), ...why(one) }] : [])),
    ...(strangers.paths ?? []).map((path) => ({ what: "strangers" as const, path, reason: null })),
  ];
}
const isBelow = (path: string, one: string) => path === one || (one.endsWith("/") && path.startsWith(one));

/** Whether what it could do already is all of this too. */
function covers(had: Asked, one: Asked): boolean {
  switch (one.what) {
    case "internet":
      return had.what === "internet" && (had.name === null || had.name === one.name || (one.name?.endsWith(`.${had.name}`) ?? false));
    case "lan":
      return had.what === "lan" && (had.id === null || had.id === one.id);
    case "app":
      return had.what === "app" && had.app === one.app;
    case "port":
      return had.what === "port" && had.port === one.port && had.protocol === one.protocol;
    case "device":
      return had.what === "device" && had.device === one.device;
    case "box-network":
      return had.what === "box-network";
    case "mdns":
      return had.what === "mdns" && (had.can === "respond" || had.can === one.can);
    case "folder":
      return had.what === "folder" && had.folder === one.folder && (had.can === "change" || had.can === one.can);
    case "no-sign-in":
      return false;
    case "strangers":
      return had.what === "strangers" && isBelow(one.path, had.path);
  }
}
/** What a newer version asks for and the one before did not, each by its app.toml. */
export function newAsks(before: string, after: string): Asked[] {
  const had = asksIn(before);
  const closedIn = (toml: string) => (Bun.TOML.parse(toml) as Manifest).public?.except ?? [];
  // As hasDoor in modules/apps.nix. The paths that are open in it, or null without one.
  const doorIn = (toml: string) => {
    const { door, header, open = [] } = (Bun.TOML.parse(toml) as Manifest).signIn ?? {};
    return door && header === undefined ? open : null;
  };
  const [door, next] = [doorIn(before), doorIn(after)];
  const past = door === null ? [] : next === null ? [null] : next.filter((path) => !door.some((one) => isBelow(path, one)));
  const opened = closedIn(before).filter((path) => !closedIn(after).some((one) => isBelow(path, one)));
  return [...asksIn(after).filter((one) => !had.some((other) => covers(other, one))), ...opened.map((path) => ({ what: "strangers" as const, path, reason: null })), ...past.map((path) => ({ what: "no-sign-in" as const, path, reason: null }))];
}

/** The hash of each, as in the list. Empty when it can't be read. */
export function filesIn(dir: string): Record<string, string> {
  try {
    return Object.fromEntries(fs.readdirSync(dir).map((name) => [name, sha256(join(dir, name))]));
  } catch {
    return {};
  }
}

/**
 * For systemd-run. Nix unpacks a file before it compares the hash, and holds or caches all of it meanwhile. With the cache in
 * memory, one limit is for both, and nothing stays behind. A version of erf needs about 130 MB.
 */
export const limited = (unit: string, minutes: number, boundTo?: string) => [
  ...`--unit=${unit} --collect --wait --pipe --service-type=exec -E HOME -E PATH`.split(" "),
  ...(boundTo ? [`--property=BindsTo=${boundTo}`] : []),
  "--property=MemoryMax=512M",
  "--property=MemorySwapMax=0",
  `--property=RuntimeMaxSec=${minutes}min`,
  // Not smaller than the memory: a full one looks like a full disk.
  "--property=TemporaryFileSystem=/root/.cache:size=100%",
];

/**
 * Puts erf's repo, as it was at that commit, in the Nix store: what is not there when a box is built stops all of it. `gone`:
 * GitHub doesn't have it any more, or something else in its place. `away`: GitHub can't be reached.
 */
export async function fetchRepo({ commit, narHash }: Pick<AppLine, "commit" | "narHash">, limits: string[]): Promise<{ path: string } | { problem: "gone" | "away" }> {
  const { stdout } = await exec("nix-store", ["--print-fixed-path", "--recursive", "sha256", narHash, "source"]);
  const path = stdout.trim();
  if ((await exec("nix", ["path-info", path]).catch(() => null)) !== null) return { path };
  const url = new URL(`${REPO}/archive/${commit}.tar.gz`);
  url.searchParams.set("narHash", narHash);
  const { ok, log } = await run("systemd-run", ...limits, "/bin/sh", "-c", 'exec nix flake prefetch "$0"', url.href);
  if (ok) return { path };
  return { problem: /hash mismatch|HTTP error 4(04|10)|result: oom-kill/i.test(log) ? "gone" : "away" };
}
