// What apps talk to: reading the lines of a real box, and counting them. Run with bun.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openCounts, reader, startNetworkLog } from "../server/network-log.ts";
import { SOME_PLACES } from "../server/request.ts";

const start = 1_798_100_000;
const count = { lines: 0 };
const line = (unit: string, MESSAGE: string, time = start) =>
  JSON.stringify({ MESSAGE, _SYSTEMD_UNIT: `${unit}.service`, __CURSOR: `i=${++count.lines}`, __REALTIME_TIMESTAMP: String(time * 1e6) });
const names = (app: string, text: string, time?: number) => line(`erf-names-${app}`, `dnsmasq[14812]: ${text}`, time);
const refused = (text: string) => line("erf-refused", `${text} MARK=0x0`);

const read = reader((port) => (port === 9117 ? "jackett" : undefined));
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
  names("a", "using nameserver 10.0.2.3#53"),
  refused("a IN= OUT=enp0s5 MAC= SRC=10.0.2.15 DST=192.168.1.1 LEN=60 PROTO=TCP SPT=60146 DPT=80 SEQ=2 SYN"),
  refused("a IN= OUT=enp0s5 MAC= SRC=10.0.2.15 DST=203.0.113.7 LEN=60 PROTO=ICMP TYPE=8"),
  refused("a IN= OUT=lo MAC= SRC=127.0.0.1 DST=127.0.0.1 LEN=60 PROTO=TCP SPT=1 DPT=9117 SYN"),
  refused("a IN= OUT=lo MAC= SRC=10.0.2.15 DST=10.0.2.15 LEN=60 PROTO=TCP SPT=1 DPT=22 SYN"),
  refused("a IN= OUT=enp0s5 MAC= SRC=10.0.2.15 DST=239.255.255.250 LEN=60 PROTO=UDP SPT=1 DPT=1900 LEN=8"),
  line("erf-refused", "registering plugin `BASE'"),
].flatMap(read);
assert.deepEqual(
  seen.map(({ app, kind, to, id, port, isAllowed }) => [app, kind, to, id, port, isAllowed]),
  [
    ["b", "lookup", "internet", "tracker.example", null, false],
    // Both kinds of address at once: one look-up.
    ["a", "lookup", "internet", "example.org", null, true],
    ["a", "lookup", "lan", "printer.lan", null, false],
    ["a", "lookup", "internet", "nowhere.example", null, true],
    ["a", "lookup", "internet", "secret one.example", null, true],
    ["a", "lookup", "lan", "192.168.1.7", null, false],
    ["a", "connection", "lan", "192.168.1.1", 80, false],
    ["a", "connection", "internet", "203.0.113.7", null, false],
    ["a", "connection", "app", "jackett", 9117, false],
    ["a", "connection", "lan", SOME_PLACES.box, 22, false],
    ["a", "connection", "lan", SOME_PLACES.discovery, 1900, false],
  ],
);
assert.equal(seen[1]!.key, "i=2", "found again by its question");

const dir = mkdtempSync(join(tmpdir(), "erf-34-"));
try {
  const file = join(dir, "network.sqlite");
  const now = Date.now() / 1000;
  const visit = (id: string, time = now, isAllowed = true) => ({ key: "", time, app: "a", kind: "lookup" as const, to: "internet" as const, id, address: null, port: null, isAllowed });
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
  const all = new (await import("bun:sqlite")).Database(file).query<{ n: number }, []>("SELECT count(*) AS n FROM place").get()!.n;
  assert(all <= 1003, `${all} places for one app and day`);
  assert.equal(second.of("a").find(({ id }) => id === SOME_PLACES.others)?.times, 3000 - 997);

  writeFileSync(file, "no database at all".repeat(1000));
  const names = { appAt: () => undefined, nameOf: ({ id }: { id: string }) => id };
  assert.deepEqual(startNetworkLog(dir, names).destinations("a"), [], "a damaged file is no reason not to start");
  assert.deepEqual(startNetworkLog(join(dir, "not-there"), names).destinations("a"), [], "nor is a disk that is full");
} finally {
  rmSync(dir, { recursive: true });
}
console.log("ok");
process.exit();
