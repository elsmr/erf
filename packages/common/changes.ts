// History: who changed what, one line of JSON for each change. Only root writes it, so whoever breaks into the dashboard can
// add lines but not take any away. What was done root knows; who asked for it is only what the dashboard says.

import * as fs from "node:fs";
import { join } from "node:path";
import { isClockSet } from "./backup-api.ts";
import { answerOver, RUN_SOCKET } from "./lib.ts";
import { type AccessChange, accessIn, type AppNetwork, type By, type Change, type Destination, type HistoryLine, type HistoryPage, nameIn, opennessOf, openTo } from "@erf/contract/request.ts";

/** A file for each month, as 2026-12.jsonl: what is too old goes without writing the rest again. */
export const HISTORY = "/var/lib/erf/history";
const YEAR = 365 * 86_400;
const LIMIT = 20 * 2 ** 20;
const PAGE = 100;

const fileOf = (time: number) => `${new Date(time * 1000).toISOString().slice(0, 7)}.jsonl`;
/** Oldest first. */
const files = () => (fs.existsSync(HISTORY) ? fs.readdirSync(HISTORY).filter((name) => name.endsWith(".jsonl")).toSorted() : []);
const sizeOf = (name: string) => fs.statSync(join(HISTORY, name), { throwIfNoEntry: false })?.size ?? 0;

function dropOld(now: number) {
  // A clock that is years ahead would take all of it.
  const first = isClockSet() ? fileOf(now - YEAR) : "";
  const all = files();
  const isOver = (index: number) => all.slice(index).reduce((sum, name) => sum + sizeOf(name), 0) > LIMIT;
  for (const name of all.slice(0, -1).filter((name, index) => name < first || isOver(index))) fs.rmSync(join(HISTORY, name), { force: true });
}

/** As root. Never a reason for a change to fail, also not when the disk is full. */
export function record(line: Change & Omit<HistoryLine, "time">) {
  try {
    const time = Date.now() / 1000;
    const file = fs.openSync(join(HISTORY, fileOf(time)), "a");
    try {
      // The new line first: after a power cut there can be half of one before it.
      fs.writeSync(file, `\n${JSON.stringify({ time, ...line })}`);
      fs.fsyncSync(file);
    } finally {
      fs.closeSync(file);
    }
    dropOld(time);
  } catch (error) {
    console.error(`not in the history: ${error}`);
  }
}

// --- from the dashboard ---

/** For what it does itself. Nobody waits for it. */
export function note(by: By, change: Noted) {
  answerOver(RUN_SOCKET, `note ${JSON.stringify({ ...change, by })}`).catch((error: unknown) => console.error("not in the history:", error));
}

const NOTED = ["restart", "sign-in", "claim", "person-add", "person-invite", "person-withdraw", "person-change", "person-remove", "passkey-add", "passkey-remove", "time-zone"] as const;
type Noted = Extract<Change, { what: (typeof NOTED)[number] }>;

/** The other end of `note`. All else root writes down when it does it, so the dashboard can't make that up. */
export function recordNoted(text: string) {
  const { by, ...change } = JSON.parse(text) as Noted & { by: unknown };
  if (!NOTED.includes(change.what)) throw new Error("not for the dashboard to say");
  // Or it could push out all that was there, by adding more.
  if (sizeOf(fileOf(Date.now() / 1000)) > LIMIT / 4) throw new Error("too much in the history this month");
  record({ ...change, by: claimedBy(by) });
}

export function claimedBy(said: unknown): By {
  if (said === "root") return said;
  const { id, name } = (said ?? {}) as Record<string, unknown>;
  return typeof id === "string" && typeof name === "string" && id.length <= 64 && name.length <= 100 ? { id, name } : null;
}

/** "jellyfin {…}": what someone asked for, and who it was. Throws when something else comes after it. */
export function withBy(text: string): [what: string, by: By] {
  const [, what = "", said = ""] = /^(\S*) ?(.*)$/s.exec(text) ?? [];
  return [what, said ? claimedBy(JSON.parse(said)) : null];
}

// --- what an app can reach ---

const ALL = "*";
function placesIn({ egress: { internet, lan, apps } }: AppNetwork, nameOf: (app: string) => string): Destination[] {
  const everything = (to: "internet" | "lan"): Destination => ({ to, id: ALL, name: "" });
  return [
    ...(internet.mode === "open" ? [everything("internet")] : []),
    ...(internet.mode === "listed" ? internet.names.map((name) => ({ to: "internet", id: name, name }) as const) : []),
    ...(lan.mode === "all" ? [everything("lan")] : []),
    ...(lan.mode === "listed" ? lan.devices.map(({ id, name }) => ({ to: "lan", id, name: name || id }) as const) : []),
    ...apps.map((id) => ({ to: "app", id, name: nameOf(id) }) as const),
  ];
}

/** `portName`: what a port of the app is for, by its name in app.toml. */
export function reachChanged(before: AppNetwork, after: AppNetwork, nameOf: (app: string) => string, portName = (port: string) => port) {
  const [had, has] = [placesIn(before, nameOf), placesIn(after, nameOf)];
  const isIn = (places: Destination[], { to, id }: Destination, ids = [id]) => places.some((other) => other.to === to && ids.includes(other.id));
  const more = has.filter((place) => !isIn(had, place));
  const less = had.filter((place) => !isIn(has, place, [place.id, ALL]));
  const [was, from] = [opennessOf(before.ingress), opennessOf(after.ingress)];
  const ports = [...new Set([before, after].flatMap(({ ingress }) => Object.keys(ingress.ports ?? {})))].flatMap((port) => {
    const now = openTo(after.ingress, port);
    return now === openTo(before.ingress, port) ? [] : [{ name: portName(port), from: now }];
  });
  const mdns = Object.fromEntries((["query", "respond"] as const).flatMap((can) => (after.mdns[can] === before.mdns[can] ? [] : [[can, after.mdns[can]]])));
  return { ...(more.length > 0 && { more }), ...(less.length > 0 && { less }), ...(from !== was && { from }), ...(ports.length > 0 && { ports }), ...(Object.keys(mdns).length > 0 && { mdns }) };
}

/** What an app can do in shared folders. `shared`: the folders, for their names; `nameOf`: of the app's own. */
export function accessChanged(before: Record<string, unknown>, after: Record<string, unknown>, shared: Record<string, unknown>, nameOf: (folder: string) => string): AccessChange[] {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].flatMap((name): AccessChange[] => {
    const [had, has] = [accessIn(before[name]), accessIn(after[name])];
    const of = nameOf(name);
    if (had && has && had.use === has.use) return had.can === has.can ? [] : [{ folder: nameIn(had, shared), of, before: had.can, after: has.can }];
    return [
      ...(had ? [{ folder: nameIn(had, shared), of, before: had.can, after: null }] : []),
      ...(has ? [{ folder: nameIn(has, shared), of, before: null, after: has.can }] : []),
    ];
  });
}

// --- reading it ---

function linesIn(name: string): HistoryLine[] {
  return fs
    .readFileSync(join(HISTORY, name), "utf8")
    .split("\n")
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as HistoryLine];
      } catch {
        return [];
      }
    });
}

/** Newest first, from before `before`. */
export function historyOf(isShown: (line: HistoryLine) => boolean, before = Infinity): HistoryPage {
  const first = Date.now() / 1000 - YEAR;
  const found: HistoryLine[] = [];
  for (const name of files().toReversed()) {
    const lines = linesIn(name).filter((line) => line.time < before && line.time > first && isShown(line));
    // Of the same millisecond, the last one written is the newest.
    found.push(...lines.toReversed().toSorted((a, b) => b.time - a.time));
    if (found.length > PAGE) break;
  }
  // With all of its last millisecond, as the next page begins before that.
  const shown = found.filter(({ time }, i) => i < PAGE || time === found[PAGE - 1]!.time);
  return { lines: shown, hasOlder: found.length > shown.length };
}

/** Of the box that this one replaces, from its backup in `dir`. */
export function addHistory(dir: string) {
  for (const name of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    const [saved, file] = [fs.readFileSync(join(dir, name), "utf8"), join(HISTORY, name)];
    // When restoring is tried again.
    if (!fs.existsSync(file) || !fs.readFileSync(file, "utf8").includes(saved)) fs.appendFileSync(file, saved);
  }
}
