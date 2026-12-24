// What apps talk to. The box writes it to a journal of its own, erf-names, which the dashboard may read: the names that
// apps look up, by their resolvers, and what was refused, by erf-refused; see modules/egress.nix. That journal can be full
// before 30 days are over, so how often is counted here, per day.

import { Database } from "bun:sqlite";
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { checkCursor, readJournal } from "./journal.ts";
import { type Connection, type ConnectionPage, type Destination, SOME_PLACES, type Traffic } from "./request.ts";

const DAY = 86_400;
const KEPT_DAYS = 30;
/** Per app and day: an app chooses the names it looks up, and must not fill the disk with them. */
const MAX_PLACES = 1000;
const SHOWN = 500;
const PAGE = 50;
// Of a look-up: the question, and at least one answer.
const LINES = PAGE * 8;
const SAVE_EVERY = 15 * 60_000;
const RETRY = 60_000;

type Place = Pick<Destination, "to" | "id">;
type Seen = Omit<Connection, "name"> & { app: string };
/** The other app on this box that answers on a port. */
type AppAt = (port: number) => string | undefined;

// Not `reply`: that comes after `forwarded`, a line for every address. A name can have anything in it, also spaces.
const ANSWERS = "forwarded|cached|config";
const QUESTION = /^dnsmasq\[\d+\]: (\d+) \S+ query\[[^\]]+\] (.+) from \S+$/;
const ANSWER = new RegExp(`^dnsmasq\\[\\d+\\]: (\\d+) \\S+ (${ANSWERS}) .+ (?:is|to) (\\S+)$`);
/** Programs ask for more than one kind of address of a name at once. */
const TOGETHER = 2;
const REFUSED = /^([a-z0-9-]+) IN=.* OUT=(\S*) .*\bDST=(\S+) /;

const isAtHome = (address: string) => /^(10\.|127\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|f[cde])/i.test(address);
/** To whoever listens. */
const isToAll = (address: string) => /^(22[4-9]|23\d)\.|^255\.255\.255\.255$|^ff/i.test(address);
const isNameAtHome = (name: string) => !name.includes(".") || /\.(lan|local|internal|home\.arpa)$/i.test(name);

function placeOf(interfaceName: string, address: string, port: number | null, appAt: AppAt): Place {
  if (isToAll(address)) return { to: "lan", id: SOME_PLACES.discovery };
  if (interfaceName === "lo") {
    const other = port === null ? undefined : appAt(port);
    return other === undefined ? { to: "lan", id: SOME_PLACES.box } : { to: "app", id: other };
  }
  return { to: isAtHome(address) ? "lan" : "internet", id: address };
}

function placeOfName(name: string): Place {
  // Who has this address?
  const address = name.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)\.in-addr\.arpa$/)?.slice(1).toReversed().join(".");
  if (address) return { to: isAtHome(address) ? "lan" : "internet", id: address };
  return { to: isNameAtHome(name) ? "lan" : "internet", id: name };
}

/** Takes lines in their order. A look-up is known once there is an answer: that says whether the name was allowed. */
export function reader(appAt: AppAt) {
  const asked = new Map<string, { key: string; time: number; name: string }>();
  const recent = new Map<string, number>();
  return (json: string): Seen[] => {
    const { MESSAGE: text, _SYSTEMD_UNIT: unit = "", __CURSOR: key, __REALTIME_TIMESTAMP } = JSON.parse(json) as Record<string, string>;
    if (typeof text !== "string" || key === undefined) return [];
    const time = Number(__REALTIME_TIMESTAMP) / 1e6;
    if (unit === "erf-refused.service") {
      const [, app, interfaceName = "", address] = text.match(REFUSED) ?? [];
      if (app === undefined || address === undefined) return [];
      const found = text.match(/ DPT=(\d+)/);
      const port = found ? Number(found[1]) : null;
      return [{ key, time, app, kind: "connection", ...placeOf(interfaceName, address, port, appAt), address, port, isAllowed: false }];
    }
    const app = unit.match(/^erf-names-(.+)\.service$/)?.[1];
    if (app === undefined) return [];
    const [, number, name] = text.match(QUESTION) ?? [];
    if (name !== undefined) {
      // Without an answer there would be no end to it.
      if (asked.size > 1000) asked.clear();
      asked.set(`${app}/${number}`, { key, time, name: name.toLowerCase() });
      return [];
    }
    const [, to, source, value] = text.match(ANSWER) ?? [];
    const question = asked.get(`${app}/${to}`);
    if (!question) return [];
    asked.delete(`${app}/${to}`);
    // Said by the box itself, not by a server elsewhere.
    const isAllowed = !(source === "config" && value === "NXDOMAIN");
    const same = `${app}/${isAllowed}/${question.name}`;
    const isRepeated = Math.abs(question.time - (recent.get(same) ?? 0)) < TOGETHER;
    if (isRepeated) return [];
    if (recent.size > 1000) recent.clear();
    recent.set(same, question.time);
    const place = placeOfName(question.name);
    return [{ key: question.key, time: question.time, app, kind: "lookup", ...place, address: null, port: null, isAllowed }];
  };
}

/** How often, per day, app and place. */
export function openCounts(file: string) {
  const db = new Database(file, { create: true, strict: true });
  db.run("PRAGMA busy_timeout = 2000");
  db.run(`CREATE TABLE IF NOT EXISTS place (
    day INTEGER NOT NULL, app TEXT NOT NULL, "to" TEXT NOT NULL, id TEXT NOT NULL, isAllowed INTEGER NOT NULL,
    times INTEGER NOT NULL, last REAL NOT NULL, PRIMARY KEY (day, app, "to", id, isAllowed)) WITHOUT ROWID`);
  db.run("CREATE TABLE IF NOT EXISTS position (one INTEGER PRIMARY KEY CHECK (one = 1), cursor TEXT NOT NULL)");
  type Row = { day: number; app: string; to: Destination["to"]; id: string; isAllowed: number; times: number; last: number };
  const waiting = new Map<string, Row>();
  const position: { cursor?: string } = { cursor: db.query<{ cursor: string }, []>("SELECT cursor FROM position").get()?.cursor };
  const keyOf = ({ to, id, isAllowed }: Pick<Row, "to" | "id" | "isAllowed">) => `${to}/${id}/${isAllowed}`;

  /** Of the newest day of each app. */
  const places = new Map<string, { day: number; keys: Set<string> }>();
  const placesOf = (app: string, day: number) => {
    const known = places.get(app);
    if (known?.day === day) return known.keys;
    const rows = db.query<Row, [number, string]>('SELECT "to", id, isAllowed FROM place WHERE day = ? AND app = ?').all(day, app);
    const keys = new Set(rows.map(keyOf));
    places.set(app, { day, keys });
    return keys;
  };

  const add = ({ app, to, id, isAllowed, time }: Seen) => {
    const day = Math.floor(time / DAY);
    const wanted = { to, id, isAllowed: Number(isAllowed) };
    const keys = placesOf(app, day);
    const place = keys.has(keyOf(wanted)) || keys.size < MAX_PLACES ? wanted : { ...wanted, id: SOME_PLACES.others };
    keys.add(keyOf(place));
    const key = `${day}/${app}/${keyOf(place)}`;
    const before = waiting.get(key);
    waiting.set(key, { day, app, ...place, times: (before?.times ?? 0) + 1, last: Math.max(before?.last ?? 0, time) });
  };

  const save = db.transaction(() => {
    const insert = db.query(`INSERT INTO place VALUES ($day, $app, $to, $id, $isAllowed, $times, $last)
      ON CONFLICT DO UPDATE SET times = times + excluded.times, last = max(last, excluded.last)`);
    for (const row of waiting.values()) insert.run(row);
    db.query("DELETE FROM place WHERE day <= ?").run(Math.floor(Date.now() / 1000 / DAY) - KEPT_DAYS);
    if (position.cursor) db.query("INSERT INTO position VALUES (1, ?) ON CONFLICT DO UPDATE SET cursor = excluded.cursor").run(position.cursor);
  });
  return {
    add,
    /** Of the last line that was looked at. */
    position,
    save: () => {
      if (waiting.size === 0) return;
      save();
      waiting.clear();
    },
    of: (app: string) =>
      db
        .query<Omit<Row, "day" | "app">, [string, number]>(
          `SELECT "to", id, isAllowed, sum(times) AS times, max(last) AS last FROM place WHERE app = ?
           GROUP BY "to", id, isAllowed ORDER BY max(last) DESC LIMIT ?`,
        )
        .all(app, SHOWN)
        .map((row) => ({ ...row, isAllowed: row.isAllowed === 1 })),
  };
}

/** It is only a count: the dashboard has to start without it as well, above all when the disk is full. */
function openAnyhow(file: string) {
  try {
    return openCounts(file);
  } catch (error) {
    console.error("starting to count again what apps talk to:", error);
  }
  try {
    for (const one of [file, `${file}-journal`]) rmSync(one, { force: true });
    return openCounts(file);
  } catch {
    return openCounts(":memory:");
  }
}

const JOURNAL = ["--namespace=erf-names", "--quiet", "--no-pager", "--output=json", "--output-fields=MESSAGE,_SYSTEMD_UNIT"];
/** Leaves out what resolvers say about themselves. */
const linesOf = (app: string) => `--grep=^dnsmasq\\[\\d+\\]: \\d+ \\S+ (query\\[|(${ANSWERS}) )|^${app} IN=`;

/** `nameOf`: of an app, or of the box itself. */
export type Names = { appAt: AppAt; nameOf: (place: Place) => string };

/** `dir`: where to keep the counts. */
export function startNetworkLog(dir: string, { appAt, nameOf }: Names) {
  const counts = openAnyhow(join(dir, "network.sqlite"));
  const save = () => {
    try {
      counts.save();
    } catch (error) {
      console.error("counting what apps talk to:", error);
    }
  };
  const listen = () => {
    const { cursor } = counts.position;
    const from = cursor ? [`--after-cursor=${cursor}`] : ["--lines=all"];
    const child = spawn("journalctl", [...JOURNAL, linesOf("[a-z0-9-]+"), ...from, "--follow"], { stdio: ["ignore", "pipe", "inherit"] });
    const read = reader(appAt);
    createInterface({ input: child.stdout }).on("line", (line) => {
      try {
        for (const seen of read(line)) counts.add(seen);
        counts.position.cursor = (JSON.parse(line) as { __CURSOR: string }).__CURSOR;
      } catch (error) {
        console.error("a line about what apps talk to:", error);
      }
    });
    const again = Promise.withResolvers<void>();
    child.on("error", () => again.resolve()).on("exit", () => again.resolve());
    void again.promise.then(() => setTimeout(listen, RETRY));
  };
  listen();
  setInterval(save, SAVE_EVERY);

  const destinations = (app: string): Traffic[] => {
    save();
    return counts.of(app).map((one) => ({ ...one, name: nameOf(one) }));
  };
  const connections = async (app: string, before: string | null, signal?: AbortSignal): Promise<ConnectionPage> => {
    if (before) checkCursor(before);
    const units = [`_SYSTEMD_UNIT=erf-names-${app}.service`, "_SYSTEMD_UNIT=erf-refused.service"];
    const read = async (from: string | null, tries: number): Promise<ConnectionPage> => {
      const args = [...JOURNAL, linesOf(app), "--reverse", `--lines=${LINES}`, ...(from ? [`--cursor=${from}`] : []), ...units];
      const { lines, isCut } = await readJournal(args, signal);
      const seen = lines.toReversed().flatMap(reader(appAt)).filter(({ key }) => key !== before).toReversed();
      const isMore = lines.length >= LINES || isCut;
      const oldest = lines.at(-1);
      // One answer can be longer than a page: whoever it asked decides that.
      if (seen.length === 0 && isMore && oldest && tries > 1) return read((JSON.parse(oldest) as { __CURSOR: string }).__CURSOR, tries - 1);
      const page = seen.slice(0, PAGE).map(({ app: _, ...one }) => ({ ...one, name: nameOf(one) }));
      return { connections: page, hasOlder: page.length > 0 && (seen.length > PAGE || isMore) };
    };
    return read(before, 10);
  };
  return { destinations, connections, save };
}
