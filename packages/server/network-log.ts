// What apps talk to. The box writes it to a journal of its own, erf-names, which the dashboard may read: the names that
// apps look up, by their resolvers, and what was refused, by erf-refused; see modules/egress.nix. That journal can be full
// before 30 days are over, so how often is counted here, per day.

import { Database } from "bun:sqlite";
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { isIP } from "node:net";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { plain, readJournal } from "./journal.ts";
import { type Connection, type ConnectionPage, type Destination, SOME_PLACES, type Traffic, type TrafficLine } from "@erf/contract/request.ts";

const DAY = 86_400;
const KEPT_DAYS = 30;
/** Per app and day: an app chooses the names it looks up, and must not fill the disk with them. */
const MAX_PLACES = 1000;
const SHOWN = 500;
const PAGE = 50;
// Of a look-up: the question, and at least one answer.
const LINES = PAGE * 8;
/** In ms, for one page: a search can find nothing in 30 days of names that apps made up. */
const MAX_LOOKING = 100;
const SAVE_EVERY = 15 * 60_000;
const RETRY = 60_000;

type Place = Pick<Destination, "to" | "id">;
type Seen = Connection & Place & { app: string; isAllowed: boolean };
/** By id, with where they are for each other; see modules/egress.nix. */
type Apps = () => Record<string, { port?: number; address?: string }>;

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

function placeOf(interfaceName: string, address: string, port: number | null, apps: Apps): Place {
  if (isToAll(address)) return { to: "lan", id: SOME_PLACES.discovery };
  // To the box itself: over no card, or from a virtual machine, whose packets come in.
  if (interfaceName === "lo" || interfaceName === "") {
    const all = Object.entries(apps());
    // On a port that it doesn't have, the address says which.
    const other = all.find(([, app]) => app.address === address) ?? all.find(([, app]) => app.port === port);
    return other === undefined ? { to: "lan", id: SOME_PLACES.box } : { to: "app", id: other[0] };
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
export function reader(apps: Apps) {
  const asked = new Map<string, { time: number; name: string }>();
  const recent = new Map<string, number>();
  return (json: string): Seen[] => {
    const { MESSAGE: text, _SYSTEMD_UNIT: unit = "", __REALTIME_TIMESTAMP } = JSON.parse(json) as Record<string, string>;
    if (typeof text !== "string") return [];
    const time = Number(__REALTIME_TIMESTAMP) / 1e6;
    if (unit === "erf-refused.service") {
      const [, app, interfaceName = "", address] = text.match(REFUSED) ?? [];
      if (app === undefined || address === undefined) return [];
      const found = text.match(/ DPT=(\d+)/);
      const port = found ? Number(found[1]) : null;
      return [{ time, app, ...placeOf(interfaceName, address, port, apps), port, isAllowed: false }];
    }
    const app = unit.match(/^erf-names-(.+)\.service$/)?.[1];
    if (app === undefined) return [];
    const [, number, name] = text.match(QUESTION) ?? [];
    if (name !== undefined) {
      // Without an answer there would be no end to it.
      if (asked.size > 1000) asked.clear();
      asked.set(`${app}/${number}`, { time, name: name.toLowerCase() });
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
    const isApp = source === "config" && !question.name.includes(".") && Object.hasOwn(apps(), question.name);
    const place: Place = isApp ? { to: "app", id: question.name } : placeOfName(question.name);
    return [{ time: question.time, app, ...place, port: null, isAllowed }];
  };
}

/** `app`: null for all. `search`: in small letters. `before`: a time. */
export type Asked = { app: string | null; isRefused: boolean; search: string; before: number };

/** How often, per day, app and place. */
export function openCounts(file: string) {
  const db = new Database(file, { create: true, strict: true });
  db.run("PRAGMA busy_timeout = 2000");
  db.run(`CREATE TABLE IF NOT EXISTS place (
    day INTEGER NOT NULL, app TEXT NOT NULL, "to" TEXT NOT NULL, id TEXT NOT NULL, isAllowed INTEGER NOT NULL,
    times INTEGER NOT NULL, last REAL NOT NULL, PRIMARY KEY (day, app, "to", id, isAllowed)) WITHOUT ROWID`);
  const hasPort = db.query("SELECT 1 FROM pragma_table_info('place') WHERE name = 'port'").get() !== null;
  if (!hasPort) db.run("ALTER TABLE place ADD COLUMN port INTEGER");
  db.run("CREATE TABLE IF NOT EXISTS position (one INTEGER PRIMARY KEY CHECK (one = 1), cursor TEXT NOT NULL)");
  type Row = { day: number; app: string; to: Destination["to"]; id: string; isAllowed: number; times: number; last: number; port: number | null };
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

  const add = ({ app, to, id, isAllowed, time, port }: Seen) => {
    const day = Math.floor(time / DAY);
    const wanted = { to, id, isAllowed: Number(isAllowed) };
    const keys = placesOf(app, day);
    const place = keys.has(keyOf(wanted)) || keys.size < MAX_PLACES ? wanted : { ...wanted, id: SOME_PLACES.others };
    keys.add(keyOf(place));
    const key = `${day}/${app}/${keyOf(place)}`;
    const before = waiting.get(key);
    waiting.set(key, { day, app, ...place, times: (before?.times ?? 0) + 1, last: Math.max(before?.last ?? 0, time), port: port ?? before?.port ?? null });
  };

  const save = db.transaction(() => {
    const insert = db.query(`INSERT INTO place VALUES ($day, $app, $to, $id, $isAllowed, $times, $last, $port)
      ON CONFLICT DO UPDATE SET times = times + excluded.times, last = max(last, excluded.last), port = coalesce(excluded.port, port)`);
    for (const row of waiting.values()) insert.run(row);
    db.query("DELETE FROM place WHERE day <= ?").run(Math.floor(Date.now() / 1000 / DAY) - KEPT_DAYS);
    if (position.cursor) db.query("INSERT INTO position VALUES (1, ?) ON CONFLICT DO UPDATE SET cursor = excluded.cursor").run(position.cursor);
  });
  const dayUntil = db.query<{ day: number | null }, [number]>("SELECT max(day) AS day FROM place WHERE day <= ?");
  /** Day by day, so that it never sorts more than one. */
  const page = ({ app, isRefused, search, before }: Asked): { lines: Omit<TrafficLine, "name">[]; older: number | null } => {
    const end = performance.now() + MAX_LOOKING;
    const linesOn = db.query<Row, Record<string, string | number>>(
      `SELECT * FROM place WHERE day = $day AND last < $before ${app === null ? "" : "AND app = $app"} ${isRefused ? "AND isAllowed = 0" : ""}
       ${search ? `AND (instr(id, $search) ${app === null ? "OR instr(app, $search)" : ""})` : ""} ORDER BY last DESC LIMIT $limit`,
    );
    const from = (before: number, found: Row[]): { rows: Row[]; older: number | null } => {
      const day = dayUntil.get(Math.ceil(before / DAY) - 1)?.day ?? null;
      if (day === null) return { rows: found, older: null };
      const rows = [...found, ...linesOn.all({ day, before, limit: PAGE + 1 - found.length, ...(app !== null && { app }), ...(search && { search }) })];
      if (rows.length > PAGE) return { rows: rows.slice(0, PAGE), older: rows[PAGE - 1]!.last };
      return performance.now() > end ? { rows, older: day * DAY } : from(day * DAY, rows);
    };
    const { rows, older } = from(before, []);
    return { lines: rows.map((row) => ({ ...row, isAllowed: row.isAllowed === 1 })), older };
  };
  return {
    add,
    page,
    /** Of the last line that was looked at. */
    position,
    save: () => {
      if (waiting.size === 0) return;
      save();
      waiting.clear();
    },
    of: (app: string) =>
      db
        .query<Omit<Row, "day" | "app" | "port">, [string, number]>(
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
const LOOKED_UP_OR_REFUSED = `--grep=^dnsmasq\\[\\d+\\]: \\d+ \\S+ (query\\[|(${ANSWERS}) )|^[a-z0-9-]+ IN=`;

/** Only those about one place, or a few more. */
function linesAbout(app: string, { to, id }: Place) {
  const isSome = id.startsWith("*");
  const asked = plain(isIP(id) === 4 ? `${id.split(".").toReversed().join(".")}.in-addr.arpa` : id);
  return [
    ...(isSome ? [] : [`^dnsmasq\\[\\d+\\]: \\d+ \\S+ (query\\[[^\\]]+\\]|${ANSWERS}) ${asked} `]),
    ...(isSome || to === "app" || isIP(id) ? [`^${app} IN=${isIP(id) ? `.* DST=${plain(id)} ` : ""}`] : []),
  ].join("|");
}

/** `nameOf`: of an app, or of the box itself. */
export type Names = { apps: Apps; nameOf: (place: Place) => string };

/** `dir`: where to keep the counts. */
export function startNetworkLog(dir: string, { apps, nameOf }: Names) {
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
    const child = spawn("journalctl", [...JOURNAL, LOOKED_UP_OR_REFUSED, ...from, "--follow"], { stdio: ["ignore", "pipe", "inherit"] });
    const read = reader(apps);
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
  const page = (asked: Asked) => {
    save();
    const { lines, older } = counts.page(asked);
    return { lines: lines.map((line) => ({ ...line, name: nameOf(line) })), older };
  };
  /** The times of one line of `page`. */
  const connections = async (line: Pick<TrafficLine, "app" | "to" | "id" | "isAllowed" | "day">, before: number, signal?: AbortSignal): Promise<ConnectionPage> => {
    const { app, to, id, isAllowed, day } = line;
    const start = day * DAY;
    const units = [`_SYSTEMD_UNIT=erf-names-${app}.service`, "_SYSTEMD_UNIT=erf-refused.service"];
    const read = async (until: number, tries: number): Promise<ConnectionPage> => {
      const period = [`--since=@${start}`, `--until=@${until.toFixed(6)}`];
      const args = [...JOURNAL, `--grep=${linesAbout(app, line)}`, "--case-sensitive=no", "--reverse", `--lines=${LINES}`, ...period, ...units];
      const { lines, isCut } = await readJournal(args, signal);
      const seen = lines
        .toReversed()
        .flatMap(reader(apps))
        .filter((one) => one.to === to && one.id === id && one.isAllowed === isAllowed && one.time >= start && one.time < before)
        .toReversed();
      const isMore = lines.length >= LINES || isCut;
      const oldest = lines.at(-1);
      // One answer can be longer than a page: whoever it asked decides that.
      if (seen.length === 0 && isMore && oldest && tries > 1) {
        return read(Number((JSON.parse(oldest) as { __REALTIME_TIMESTAMP: string }).__REALTIME_TIMESTAMP) / 1e6 - 1e-6, tries - 1);
      }
      return { connections: seen.slice(0, PAGE).map(({ time, port }) => ({ time, port })), hasOlder: seen.length > PAGE || (seen.length > 0 && isMore) };
    };
    // The answer to its last question can come a little later.
    return read(Math.min(before, start + DAY) + 1, 10);
  };
  return { destinations, page, connections, save };
}
