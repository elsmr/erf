// bun checks/34-live.ts   What a page gets sent as it happens: packages/server/live.ts, with a made-up journalctl. No line twice, none
// missing, also after a connection that broke; and nothing goes on when nobody looks. Needs `pnpm install`.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathFor, restOf, stackOf, sumOf, withPoint } from "@erf/dashboard/src/lib/metrics.ts";
import { emptyHistory, pack, record } from "@erf/server/history.ts";
import { type Metering, startMetrics } from "@erf/server/metrics.ts";
import type { LiveEvents, LogLine, Metrics } from "@erf/contract/request.ts";

const dir = fs.mkdtempSync(join(tmpdir(), "erf-34-"));
process.on("exit", () => fs.rmSync(dir, { recursive: true }));
const journal = join(dir, "journal");
fs.writeFileSync(journal, "");
// Line n has the cursor n. Follows, or gives a page: the newest ones, or those after a cursor.
fs.writeFileSync(
  join(dir, "journalctl"),
  `#!/bin/bash
for one; do case $one in --follow) follow=1;; --after-cursor=*) after=\${one#*=};; --grep=slow) exec sleep 30;; esac; done
[ -z "$follow" ] || [ ! -e ${dir}/late ] || sleep 3
[ -z "$follow" ] || [ ! -e ${dir}/half ] || { rm ${dir}/half; tail -n 1 ${journal}; sleep 0.5; printf '{"__CURS'; exit 1; }
[ -z "$follow" ] || exec tail -n 1 -f ${journal}
if [ -n "$after" ]; then tail -n +$((after + 1)) ${journal} | head -n 200; else tail -n 202 ${journal} | awk '{ all[NR] = $0 } END { for (i = NR; i > 0; i--) print all[i] }'; fi
`,
  { mode: 0o755 },
);
process.env.PATH = `${dir}:${process.env.PATH}`;
process.env.STATE_DIRECTORY = dir;
const { openLive } = await import("@erf/server/live.ts");

const written = { count: 0 };
const write = (count: number, text = "line") => {
  const lines = Array.from({ length: count }, (_, i) => written.count + i + 1).map((n) =>
    JSON.stringify({ __CURSOR: String(n), __REALTIME_TIMESTAMP: "1000000", CONTAINER_NAME: n % 2 ? "a-web-1" : "a-db-1", MESSAGE: `${text} ${n}` }),
  );
  written.count += count;
  fs.appendFileSync(journal, `${lines.join("\n")}\n`);
};
const listeners = new Set<() => void>();
const metering = {
  of: () => ({ step: 10 }) as Metrics,
  newest: () => ({ time: 5 }),
  listen: (listener: () => void) => (listeners.add(listener), () => listeners.delete(listener)),
} as unknown as Metering;

type Heard = { [E in keyof LiveEvents]: { event: E; data: LiveEvents[E]; id?: string } }[keyof LiveEvents];
function listen(query: string) {
  const stop = new AbortController();
  const request = new Request("http://box/api/live", { signal: stop.signal });
  const response = openLive({ caller: "root", query: new URLSearchParams(query), request, metering, sliceOf: (app) => (app === "a" ? "a.slice" : undefined) });
  const heard: Heard[] = [];
  const done = (async () => {
    let text = "";
    for await (const part of response.body!.pipeThrough(new TextDecoderStream() as never) as unknown as AsyncIterable<string>) {
      text += part;
      const blocks = text.split("\n\n");
      text = blocks.pop()!;
      for (const block of blocks) {
        const fields = Object.fromEntries(block.split("\n").map((line) => [line.slice(0, line.indexOf(":")), line.slice(line.indexOf(":") + 2)]));
        if (fields.event) heard.push({ event: fields.event, data: JSON.parse(fields.data!), id: fields.id } as Heard);
      }
    }
  })().catch(() => {});
  const logs = () => heard.flatMap((one) => (one.event === "log" ? [one] : []));
  return { heard, done, stop: () => stop.abort(), logs, ids: () => logs().flatMap(({ data }) => data.lines.map(({ id }: LogLine) => Number(id))) };
}
const until = async (what: string, isTrue: () => boolean) => {
  for (let i = 0; i < 100 && !isTrue(); i++) await Bun.sleep(50);
  assert(isTrue(), what);
};
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const following = () => Bun.spawnSync(["pgrep", "-f", `tail -n 1 -f ${journal}`]).stdout.toString().split("\n").filter(Boolean).length;

write(300);
const first = listen("app=a&log=1&range=hour");
// While it starts, which is when a line gets lost or comes twice.
for (let i = 0; i < 20; i++) {
  write(5);
  await Bun.sleep(30);
}
await until("all lines", () => first.ids().at(-1) === 400);
assert(first.logs()[0]!.data.isStart && first.logs()[0]!.data.hasOlder);
assert.deepEqual(first.ids(), range(first.ids()[0]!, 400), "no line twice, none missing");
assert.equal(first.heard[0]!.event, "metrics");
for (const listener of listeners) listener();
await until("a point", () => first.heard.some(({ event }) => event === "point"));

const [web, found] = [listen("app=a&log=1&part=web"), listen("app=a&log=1&search=NEEDLE")];
await until("both have a page", () => web.logs().length > 0 && found.logs().length > 0);
write(4, "needle");
write(4);
await until("a new line of web", () => web.ids().at(-1) === 407);
assert(web.logs().slice(1).every(({ data }) => data.lines.every(({ part }) => part === "web")));
await until("what was searched for", () => found.ids().at(-1) === 404);
assert.equal(following(), 1, "one journalctl, however many look");

first.stop();
await first.done;
write(50);
const again = listen("app=a&log=1&after=408");
await until("what it missed", () => again.ids().at(-1) === 458);
assert.deepEqual([again.logs()[0]!.data.isStart, again.ids()], [false, range(409, 458)]);
const quiet = listen("app=a&log=1&after=458");
await Bun.sleep(900);
assert.deepEqual(quiet.ids(), [], "nothing new, so not the last one again");
write(500);
const late = listen("app=a&log=1&after=458");
await until("a new start", () => late.logs().length > 0);
assert(late.logs()[0]!.data.isStart, "too far behind: starts again");

const more = listen("app=a&log=1");
await web.done;
assert.equal(web.heard.at(-1)!.event, "elsewhere", "the oldest of a device ends");
for (const one of [found, again, quiet, late, more]) one.stop();
await until("nobody looks, so nothing runs", () => following() === 0 && listeners.size === 0);
assert.throws(() => listen("app=b&log=1"), /unknown app/);

const slow = Array.from({ length: 4 }, () => listen("app=a&log=1&search=slow"));
await Bun.sleep(500);
for (const one of slow) one.stop();
await Bun.sleep(200);
const next = listen("app=a&log=1");
await until("searches that nobody waits for make room", () => next.logs().length > 0);
next.stop();
await until("nothing follows", () => following() === 0);

fs.writeFileSync(join(dir, "half"), "");
const broken = listen("app=a&log=1");
await broken.done;
assert(broken.ids().length > 0, "half a line ends the connection, not the server");

fs.writeFileSync(join(dir, "late"), "");
const early = listen("app=a&log=1");
await until("a page, though following has not started", () => early.logs().length > 0);
write(3);
await early.done;
const goneOn = listen(`app=a&log=1&after=${early.ids().at(-1)}`);
fs.rmSync(join(dir, "late"));
await until("what was written meanwhile", () => goneOn.ids().at(-1) === written.count);
assert.equal(goneOn.ids().length, 3);
goneOn.stop();
assert.throws(() => listen("range=year"), /unknown range/);
assert.throws(() => listen("range=hour&each=cpu,nothing"), /unknown numbers/);

const history = emptyHistory();
const some = { cpu: 0.5, memory: 7, received: null, sent: 1, read: 1, written: 1 };
record(history, Date.now() / 1000, new Map([["box:", some], ["a", some], ["b", some]]));
fs.writeFileSync(join(dir, "metrics.json"), JSON.stringify(pack(history)));
const kept = startMetrics(dir, () => new Map());
assert.deepEqual(kept.newest(null, "week", ["cpu", "received"]).apps, { a: { cpu: 0.5, received: null }, b: { cpu: 0.5, received: null } }, "of each app what was asked for, and not the box");
assert.deepEqual(Object.entries(kept.of(null, "week", ["memory"]).apps!).map(([id, lists]) => [id, Object.keys(lists), lists.memory!.at(-1)]), [["a", ["memory"], 7], ["b", ["memory"], 7]]);
assert(!("apps" in kept.of(null, "week")) && !("apps" in kept.of("a", "week", ["cpu"])), "only when someone asks, and only of the box");

const list = [1, 2, 3];
const metrics: Metrics = { from: 100, step: 10, cpu: list, memory: list, received: list, sent: list, read: list, written: list };
const point = (time: number) => ({ time, cpu: 9, memory: 9, received: 9, sent: 9, read: 9, written: 9 });
assert.deepEqual([withPoint(metrics, point(120)).cpu, withPoint(metrics, point(120)).from], [[1, 2, 9], 100], "better numbers for the newest");
assert.deepEqual([withPoint(metrics, point(130)).cpu, withPoint(metrics, point(130)).from], [[2, 3, 9], 110]);
assert.deepEqual(withPoint(metrics, point(140)).cpu, [3, null, 9], "a hole for what is missing");
assert.deepEqual(withPoint(metrics, point(10_000)).cpu, [null, null, 9]);
assert.equal(withPoint(metrics, point(110)), metrics);

const byApp = withPoint({ ...metrics, apps: { a: { cpu: [1, 1, 1] }, gone: { cpu: [1, 1, 1] } } }, { ...point(130), apps: { a: { cpu: 5 }, fresh: { cpu: 2 } } });
assert.deepEqual(byApp.apps, { a: { cpu: [1, 1, 5] }, gone: { cpu: [1, 1, null] }, fresh: { cpu: [null, null, 2] } }, "each app moves along, also a new one and one that is gone");
const [whole, a, b] = [[10, 10, null], [4, null, null], [7, 1, null]];
assert.deepEqual([sumOf([a, b]), restOf(whole, [a, b])], [[11, 1, null], [0, 9, null]], "never less than nothing, and a hole when the box was off");
assert.deepEqual(stackOf([a, b]), [{ base: [0, 0, 0], tops: [4, null, null] }, { base: [4, 0, 0], tops: [11, 1, null] }], "an app that was off has a hole, and the next lies on what is there");
assert.equal(pathFor([2, 2], 4, true, [1, 1]), "M0.0000 0.5000L1.0000 0.5000L1.0000 0.7500L0.0000 0.7500Z");
console.log("ok");
process.exit();
