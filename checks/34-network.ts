// What apps talk to: reading the lines of a real box, and counting them. Run with bun.
import { Database } from "bun:sqlite";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openCounts, reader, startNetworkLog } from "@erf/server/network-log.ts";
import { isOpenTo, SOME_PLACES, withPlace } from "@erf/contract/request.ts";

const start = 1_798_100_000;
const count = { lines: 0 };
const line = (unit: string, MESSAGE: string, time = start) =>
  JSON.stringify({ MESSAGE, _SYSTEMD_UNIT: `${unit}.service`, __CURSOR: `i=${++count.lines}`, __REALTIME_TIMESTAMP: String(time * 1e6) });
const names = (app: string, text: string, time?: number) => line(`erf-names-${app}`, `dnsmasq[14812]: ${text}`, time);
const refused = (text: string) => line("erf-refused", `${text} MARK=0x0`);

const read = reader(() => ({ jackett: { port: 9117, address: "198.18.31.181" } }));
const seen = [
  names("a", "1 10.0.2.15/49693 query[AAAA] example.org from 10.0.2.15"),
  names("a", "2 10.0.2.15/46492 query[A] Example.org from 10.0.2.15"),
  names("b", "2 10.0.2.15/46492 query[A] tracker.example from 10.0.2.15"),
  names("b", "2 10.0.2.15/46492 config tracker.example is NXDOMAIN"),
  names("a", "2 10.0.2.15/46492 forwarded example.org to 10.0.2.3"),
  names("a", "2 10.0.2.15/46492 reply example.org is 172.66.157.237"),
  names("a", "1 10.0.2.15/49693 config example.org is NODATA-IPv6"),
  names("a", "3 10.0.2.15/1 query[A] printer.lan from 10.0.2.15"),
  names("a", "3 10.0.2.15/1 config printer.lan is NXDOMAIN"),
  names("a", "4 10.0.2.15/1 query[A] nowhere.example from 10.0.2.15"),
  names("a", "4 10.0.2.15/1 cached nowhere.example is NXDOMAIN"),
  names("a", "5 10.0.2.15/1 query[TXT] secret one.example from 10.0.2.15"),
  names("a", "5 10.0.2.15/1 forwarded secret one.example to 10.0.2.3"),
  names("a", "6 10.0.2.15/1 query[PTR] 7.1.168.192.in-addr.arpa from 10.0.2.15"),
  names("a", "6 10.0.2.15/1 config 7.1.168.192.in-addr.arpa is NXDOMAIN"),
  names("a", "7 10.0.2.15/1 query[AAAA] jackett from 10.0.2.15"),
  names("a", "7 10.0.2.15/1 config jackett is NODATA-IPv6"),
  names("b", "8 10.0.2.15/1 query[A] jackett from 10.0.2.15"),
  names("b", "8 10.0.2.15/1 config jackett is NXDOMAIN"),
  names("a", "using nameserver 10.0.2.3#53"),
  refused("a IN= OUT=enp0s5 MAC= SRC=10.0.2.15 DST=192.168.1.1 LEN=60 PROTO=TCP SPT=60146 DPT=80 SEQ=2 SYN"),
  refused("a IN= OUT=enp0s5 MAC= SRC=10.0.2.15 DST=203.0.113.7 LEN=60 PROTO=ICMP TYPE=8"),
  refused("a IN= OUT=lo MAC= SRC=127.0.0.1 DST=127.0.0.1 LEN=60 PROTO=TCP SPT=1 DPT=9117 SYN"),
  refused("a IN= OUT=lo MAC= SRC=127.0.0.1 DST=198.18.31.181 LEN=60 PROTO=TCP SPT=1 DPT=81 SYN"),
  refused("a IN= OUT=lo MAC= SRC=10.0.2.15 DST=10.0.2.15 LEN=60 PROTO=TCP SPT=1 DPT=22 SYN"),
  refused("a IN= OUT=enp0s5 MAC= SRC=10.0.2.15 DST=239.255.255.250 LEN=60 PROTO=UDP SPT=1 DPT=1900 LEN=8"),
  refused("vm IN=lan OUT= MAC= SRC=10.0.2.16 DST=10.0.2.15 LEN=60 PROTO=TCP SPT=1 DPT=9117 SYN"),
  refused("vm IN=lan OUT= MAC= SRC=10.0.2.16 DST=10.0.2.15 LEN=60 PROTO=TCP SPT=1 DPT=22 SYN"),
  refused("vm IN=lan OUT=lan MAC= SRC=10.0.2.16 DST=203.0.113.7 LEN=60 PROTO=TCP SPT=1 DPT=443 SYN"),
  line("erf-refused", "registering plugin `BASE'"),
].flatMap(read);
assert.deepEqual(
  seen.map(({ app, to, id, port, isAllowed }) => [app, to, id, port, isAllowed]),
  [
    ["b", "internet", "tracker.example", null, false],
    // Both kinds of address at once: one look-up.
    ["a", "internet", "example.org", null, true],
    ["a", "lan", "printer.lan", null, false],
    ["a", "internet", "nowhere.example", null, true],
    ["a", "internet", "secret one.example", null, true],
    ["a", "lan", "192.168.1.7", null, false],
    ["a", "app", "jackett", null, true],
    ["b", "app", "jackett", null, false],
    ["a", "lan", "192.168.1.1", 80, false],
    ["a", "internet", "203.0.113.7", null, false],
    ["a", "app", "jackett", 9117, false],
    ["a", "app", "jackett", 81, false],
    ["a", "lan", SOME_PLACES.box, 22, false],
    ["a", "lan", SOME_PLACES.discovery, 1900, false],
    ["vm", "app", "jackett", 9117, false],
    ["vm", "lan", SOME_PLACES.box, 22, false],
    ["vm", "internet", "203.0.113.7", 443, false],
  ],
);

const egress = { internet: { mode: "listed" as const, names: ["example.org", "x.example"] }, lan: { mode: "none" as const, devices: [{ id: "192.168.1.9", name: "TV" }] }, apps: [] };
const site = (id: string) => ({ to: "internet" as const, id });
assert.deepEqual(["www.example.org", "notexample.org", "203.0.113.7", "a b.example", SOME_PLACES.others].map((id) => isOpenTo(egress, site(id))), [true, false, null, null, null]);
assert.deepEqual(withPlace(egress, site("y.example"), true), { internet: { mode: "listed", names: ["example.org", "x.example", "y.example"] } });
assert.deepEqual(withPlace(egress, site("www.example.org"), false), { internet: { mode: "listed", names: ["x.example"] } }, "with the one that covers it");
const closed = { ...egress, internet: { ...egress.internet, mode: "none" as const } };
assert.deepEqual(withPlace(closed, site("y.example"), true), { internet: { mode: "listed", names: ["y.example"] } }, "what was closed stays closed");
assert.deepEqual(withPlace(egress, { to: "lan", id: "192.168.1.1" }, true), { lan: { mode: "listed", devices: [{ id: "192.168.1.1", name: "192.168.1.1" }] } }, "at home too");

const dir = mkdtempSync(join(tmpdir(), "erf-34-"));
try {
  const file = join(dir, "network.sqlite");
  const now = Date.now() / 1000;
  const visit = (id: string, time = now, isAllowed = true) => ({ time, app: "a", to: "internet" as const, id, port: null, isAllowed });
  const first = openCounts(file);
  for (const one of [visit("old.example", now - 31 * 86_400), visit("x.example", now - 5 * 86_400), visit("x.example", now - 60), visit("x.example", now, false), visit("y.example", now - 90)]) first.add(one);
  first.position.cursor = "i=9";
  first.save();
  first.save();
  const second = openCounts(file);
  assert.equal(second.position.cursor, "i=9", "goes on where it was");
  second.add(visit("x.example", now - 10));
  second.save();
  assert.deepEqual(second.of("a").map(({ id, isAllowed, times }) => [id, isAllowed, times]), [["x.example", false, 1], ["x.example", true, 3], ["y.example", true, 1]]);
  assert.deepEqual(second.of("b"), []);
  for (let i = 0; i < 3000; i++) second.add(visit(`${i}.example`));
  second.save();
  const places = new Database(file).query<{ n: number }, []>("SELECT count(*) AS n FROM place").get()!.n;
  assert(places <= 1003, `${places} places for one app and day`);
  assert.equal(second.of("a").find(({ id }) => id === SOME_PLACES.others)?.times, 3000 - 997);

  // Without the port, as it was first.
  const older = join(dir, "older.sqlite");
  const old = new Database(older);
  old.run('CREATE TABLE place (day INTEGER NOT NULL, app TEXT NOT NULL, "to" TEXT NOT NULL, id TEXT NOT NULL, isAllowed INTEGER NOT NULL, times INTEGER NOT NULL, last REAL NOT NULL, PRIMARY KEY (day, app, "to", id, isAllowed)) WITHOUT ROWID');
  old.close();
  const log = openCounts(older);
  const noon = (Math.floor(now / 86_400) - 3) * 86_400 + 43_200;
  for (let i = 0; i < 120; i++) log.add(visit(`${i}.example`, noon - i * 3600, i % 3 > 0));
  for (const port of [80, 81]) log.add({ ...visit("203.0.113.7", noon + port, false), app: "b", port });
  log.save();
  type Asked = Parameters<typeof log.page>[0];
  const all = { app: null, isRefused: false, search: "", before: Number.MAX_SAFE_INTEGER };
  const pages = (asked: Asked): ReturnType<typeof log.page>["lines"][] => {
    const { lines, older } = log.page(asked);
    return [lines, ...(older === null ? [] : pages({ ...asked, before: older }))];
  };
  assert.deepEqual(pages(all).map((lines) => lines.length), [50, 50, 21]);
  assert.deepEqual(pages(all).flat().slice(1).map(({ id }) => id), Array.from({ length: 120 }, (_, i) => `${i}.example`), "each once, the newest first");
  const [newest] = log.page(all).lines;
  assert.deepEqual([newest!.app, newest!.times, newest!.port, newest!.isAllowed], ["b", 2, 81, false]);
  assert.equal(pages({ ...all, app: "a" }).flat().length, 120);
  assert.equal(pages({ ...all, app: "a", isRefused: true }).flat().length, 40);
  assert.deepEqual(pages({ ...all, app: "a", search: "11" }).flat().map(({ id }) => id), ["11.example", ...Array.from({ length: 10 }, (_, i) => `11${i}.example`)]);
  assert.deepEqual(pages({ ...all, search: "%" }).flat(), [], "a text, no pattern");

  // As full as apps can make it: 20 of them, 30 days, 1000 names a day.
  const full = new Database(older);
  full.run(`INSERT INTO place WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 999)
    SELECT d.i + ?, 'app' || a.i, 'internet', 'name' || n.i || '.example', 1, 1, (d.i + ?) * 86400.0 + n.i * 20 + a.i, NULL FROM n, n AS a, n AS d WHERE a.i < 20 AND d.i < 30`, [Math.floor(noon / 86_400) - 27, Math.floor(noon / 86_400) - 27]);
  full.close();
  for (const asked of [all, { ...all, app: "app3" }, { ...all, search: "nowhere" }, { ...all, app: "app3", search: "nowhere" }]) {
    const started = performance.now();
    log.page(asked);
    const took = performance.now() - started;
    assert(took < 300, `${took} ms for one page`);
  }

  writeFileSync(file, "no database at all".repeat(1000));
  const names = { apps: () => ({}), nameOf: ({ id }: { id: string }) => id };
  assert.deepEqual(startNetworkLog(dir, names).destinations("a"), [], "a damaged file is no reason not to start");
  assert.deepEqual(startNetworkLog(join(dir, "not-there"), names).destinations("a"), [], "nor is a disk that is full");
} finally {
  rmSync(dir, { recursive: true });
}
console.log("ok");
process.exit();
