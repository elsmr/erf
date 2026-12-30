// bun checks/34-history.ts   What the graphs are made of: packages/server/history.ts and the counting in packages/server/metrics.ts.
import assert from "node:assert/strict";
import { reachChanged } from "@erf/common/changes.ts";
import { emptyHistory, listsOf, metricsOf, numbersNow, type Numbers, pack, record, unpack } from "@erf/server/history.ts";
import { kindsIn, numbersOf, pathOfSlice } from "@erf/server/metrics.ts";
import { type Exposure, publicName, withoutPublic } from "@erf/contract/request.ts";

const numbers = (cpu: number | null): Numbers => ({ cpu, memory: 1000, received: null, sent: 5, read: 0, written: 0 });
const T = 1_800_000_000;
const run = (history = emptyHistory(), from = T, steps = 1, cpu: (i: number) => number | null = () => 0.5, id = "a") => {
  for (let i = 1; i <= steps; i++) record(history, from + i * 10 + 0.05, new Map([[id, numbers(cpu(i))]]));
  return history;
};
const known = (list: (number | null)[]) => list.filter((value) => value !== null);

const hour = metricsOf(run(emptyHistory(), T, 3, (i) => i / 10), "a", "hour");
assert.deepEqual([hour.step, hour.cpu.length, hour.cpu.slice(-4)], [10, 360, [null, 0.1, 0.2, 0.3]]);
assert.equal(hour.from + 359 * 10, T + 20, "the last step is the one that just ended");
assert.deepEqual([known(hour.received), hour.sent.at(-1), hour.memory.at(-1)], [[], 5, 1000]);

const full = run(emptyHistory(), T, 8 * 8640, () => 0.25);
for (const range of ["hour", "day", "week"] as const) assert(metricsOf(full, "a", range).cpu.every((value) => value === 0.25), `${range} is full, without old values`);
assert.equal(full.subjects.get("a")!.byteLength, 984 * 6 * 4, "it doesn't grow");
assert.deepEqual(known(metricsOf(full, "nobody", "day").cpu), []);
assert.deepEqual(listsOf(full, "a", "day", ["sent"]), { sent: metricsOf(full, "a", "day").sent }, "only what was asked for");
assert.deepEqual(numbersNow(full, "a", "day", ["cpu", "received"]), { cpu: 0.25, received: null });
assert.deepEqual(["", "each=sent,cpu", "each=nope"].map((query) => kindsIn(new URLSearchParams(query))), [[], ["cpu", "sent"], undefined]);

const wave = run(emptyHistory(), T, 60, (i) => (i <= 30 ? 0.2 : 0.4));
assert.deepEqual(known(metricsOf(wave, "a", "day").cpu), [0.2, 0.4], "a step of the day is the average of its thirty");
assert.deepEqual(known(metricsOf(wave, "a", "week").cpu), [0.3]);

const off = run(run(emptyHistory(), T, 30), T + 1300, 30);
assert.equal(metricsOf(off, "a", "hour").cpu.slice(-160).filter((value) => value === null).length, 100, "off is a hole");
run(off, T + 10 * 86400, 1);
assert.equal(known(metricsOf(off, "a", "week").cpu).length, 1, "off for longer than a week leaves nothing old");

const behind = run(run(emptyHistory(), T, 30), T - 5000, 60);
assert.equal(known(metricsOf(behind, "a", "hour").cpu).length, 30, "a clock that is behind for a moment changes nothing");
run(behind, T - 5000 + 600, 5);
assert.equal(known(metricsOf(behind, "a", "hour").cpu).length, 5, "after ten minutes it is the clock that counts");

const gone = run(emptyHistory(), T, 5);
run(gone, T + 8 * 86400, 1, () => 0.1, "b");
assert.deepEqual([...gone.subjects.keys()], ["b"], "a removed app goes when its week is over");

const again = unpack(JSON.parse(JSON.stringify(pack(wave))));
assert.deepEqual(metricsOf(again, "a", "day"), metricsOf(wave, "a", "day"), "the same after a restart");
run(again, T + 600, 1, () => 0.6);
assert.equal(metricsOf(again, "a", "hour").cpu.at(-1), 0.6);
assert.throws(() => unpack({ ...pack(wave), length: 5 }));
assert.throws(() => unpack({ ...pack(wave), subjects: { a: "AAAA" } }));

const reading = { cpu: 10, memory: 5, received: 100, sent: 100, read: 0, written: null };
const later = numbersOf(reading, { ...reading, memory: 7, received: 1100, sent: 50 }, 10);
assert.deepEqual([later.cpu, later.memory, later.received, later.sent, later.written], [0, 7, 100, null, null], "a smaller counter started again");
assert.equal(numbersOf(undefined, reading, 10).cpu, null);
assert.equal(pathOfSlice("erf-app-jackett.slice"), "/sys/fs/cgroup/erf.slice/erf-app.slice/erf-app-jackett.slice");
assert.equal(pathOfSlice("user-31000.slice"), "/sys/fs/cgroup/user.slice/user-31000.slice");
console.log("ok");

// What a line says when someone opens an app, and what must not come back with a restore.
const network = (from: Exposure) => ({ ingress: { from }, egress: { internet: { mode: "none" as const, names: [] }, lan: { mode: "none" as const, devices: [] }, apps: [] } });
assert.deepEqual(reachChanged(network("lan"), network("public"), String), { from: "public" });
assert.deepEqual(reachChanged(network("public"), network("public"), String), {});
assert.equal(publicName("immich", { domain: "a.lab.example.com", zone: "example.com" }), "immich-a-lab.example.com");
assert.equal(publicName("immich", { domain: "example.com", zone: "example.com" }), "immich-public.example.com");
assert.deepEqual(withoutPublic({ a: { enabled: true, ingress: { from: "public", name: "a" } }, b: { ingress: { from: "private" } }, c: {} }), { a: { enabled: true }, b: { ingress: { from: "private" } }, c: {} });
