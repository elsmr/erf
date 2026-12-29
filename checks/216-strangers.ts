// bun checks/216-strangers.ts   Guessing passwords of an app that is open to everyone: packages/server/strangers.ts.
import assert from "node:assert/strict";
import { answerStranger, placeOf, strangerNotices } from "@erf/server/strangers.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const asks = (address: string, now: number, what = "try", authorization = "") =>
  answerStranger(new Request(`http://x/${what}`, { headers: { "x-forwarded-for": address, authorization } }), "echo", now).status;
const times = (count: number, ask: (i: number) => number) => Array.from({ length: count }, (_, i) => ask(i)).filter((status) => status === 200).length;

assert.equal(placeOf("203.0.113.9"), "203.0.113.9");
for (const one of ["2001:db8::1", "2001:0db8:0:0:ffff::2", "2001:DB8:0:0:1:2:3:4"]) assert.equal(placeOf(one), "2001:db8:0:0::/64", one);
assert.notEqual(placeOf("2001:db8:0:1::1"), placeOf("2001:db8::1"));

assert.equal(times(30, () => asks("192.0.2.1", 0)), 10, "ten in a minute");
assert.equal(times(100, (i) => asks("192.0.2.2", i * 30_000)), 50, "fifty in an hour");
assert.equal(asks("192.0.2.2", 61 * MINUTE), 200, "and then again");
assert.equal(times(30, (i) => asks(`2001:db8:5:5::${i.toString(16)}`, 0)), 10, "one line, however many addresses it takes");

assert.equal(times(5000, (i) => asks(`10.${i >> 8}.${i & 255}.1`, 2 * HOUR)), 5000);
assert.equal(asks("192.0.2.3", 2 * HOUR), 200, "someone else signs in during that");
assert.deepEqual(strangerNotices(2 * HOUR).map(({ kind }) => kind), ["guessing"]);
assert.deepEqual(strangerNotices(4 * HOUR), []);

assert.equal(asks("192.0.2.4", 5 * HOUR, "trap"), 404);
assert.equal(times(10, () => asks("192.0.2.4", 5 * HOUR)), 2, "fewer for who asks for what only bots want");

assert.equal(times(500, () => asks("192.0.2.5", 6 * HOUR, "basic", "Basic YTpi")), 500, "the same password with every request");
assert.equal(times(30, (i) => asks("192.0.2.5", 6 * HOUR, "basic", `Basic ${i}`)), 9, "others count");
console.log("PASS");
