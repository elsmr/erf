// bun checks/19-help-days.ts   How much help from outside there can be, by mayStartAt in server/help.ts.
import assert from "node:assert/strict";
import { mayStartAt } from "../server/help.ts";

const [DAY, NOW] = [86_400, 1_800_000_000];
const use = (daysAgo: number, days = 1) => ({ start: NOW - daysAgo * DAY, seconds: days * DAY });
const waits = (...uses: ReturnType<typeof use>[]) => (mayStartAt(uses, NOW) - NOW) / DAY;

assert.equal(waits(), 0);
assert.equal(waits(use(2), use(1)), 0);
assert.equal(waits(use(3), use(2), use(1)), 4);
assert.equal(waits(use(8), use(2), use(1)), 0);
assert.equal(waits(use(5, 0.8), use(4, 0.8), use(3, 0.8)), 2);
// Made while the clock was wrong.
assert.equal(waits(use(-400), use(-300), use(-200)), 0);

// Whoever starts it whenever that is possible.
const always = Array.from({ length: 60 * 24 }).reduce<ReturnType<typeof use>[]>((uses, _, hour) => {
  const now = NOW + hour * 3600;
  const isOn = uses.some(({ start, seconds }) => now < start + seconds);
  return isOn || mayStartAt(uses, now) > now ? uses : [...uses, { start: now, seconds: DAY }];
}, []);
const mostInAWeek = Math.max(...always.map(({ start }) => always.filter((one) => one.start >= start && one.start < start + 7 * DAY).length));
assert.equal(mostInAWeek, 3);
console.log("ok");
