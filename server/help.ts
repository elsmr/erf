// Help from outside, see modules/help.nix. As root, before and after it is on: `help.ts begin <seconds>` decides whether it
// may start, whoever asked for it, and `help.ts end` writes down how long it was on. The dashboard only reads.
import * as fs from "node:fs";
import { uptime } from "node:os";
import { record, withBy } from "./changes.ts";
import { askOver, readJson, write } from "./lib.ts";
import type { BoxInfo, By, HelpInfo } from "./request.ts";

const USES = "/var/lib/erf/help.json";
/** Only there while it is on. */
const CURRENT = "/run/erf/help.json";
const DAY = 86_400;
/** So that starting and stopping it again and again comes to an end too. */
const SHORTEST = 600;

/** `start`: Unix seconds. `seconds`: how long it was on; all it may take, until that is known. */
export type Use = { start: number; seconds: number };
/** `started`: seconds since the box started, as the clock can change. The box doesn't sleep while help is on. */
type Current = { started: number; seconds: number };

function readIfThere<T>(path: string): T | null {
  try {
    return readJson<T>(path);
  } catch {
    return null;
  }
}

/** Also none from a clock that was far ahead. */
const recent = (uses: Use[], now: number) => uses.filter(({ start }) => Math.abs(now - start) < 7 * DAY);

/** After a power cut nothing wrote down how long it was on: until the box started again, at most. */
export const cutShort = (uses: Use[], bootedAt: number) =>
  uses.map((use) => (use.start < bootedAt ? { ...use, seconds: Math.min(use.seconds, Math.max(SHORTEST, bootedAt - use.start)) } : use));

/**
 * From when it may start: not after more than two days of the last seven, so three at most. Or whoever broke into the
 * dashboard could keep it on for good. Nothing on the box can stop someone who is in over SSH: they are root.
 */
export function mayStartAt(uses: Use[], now: number) {
  const last = recent(uses, now).toSorted((a, b) => a.start - b.start);
  const isEnough = (count: number) => last.slice(count).reduce((sum, { seconds }) => sum + seconds, 0) <= 2 * DAY;
  const tooMany = [...last.keys(), last.length].find(isEnough)!;
  return tooMany === 0 ? now : last[tooMany - 1]!.start + 7 * DAY;
}

const now = () => Math.floor(Date.now() / 1000);
const usesUntilNow = () => cutShort(readIfThere<Use[]>(USES) ?? [], now() - Math.floor(uptime()));

class TooMuch extends Error {}

function begin(seconds: number) {
  const uses = usesUntilNow();
  const from = mayStartAt(uses, now());
  if (from > now()) throw new TooMuch(`it was on for more than 2 of the last 7 days; it can start again from ${new Date(from * 1000).toString()}`);
  write(USES, [...recent(uses, now()), { start: now(), seconds: Math.max(SHORTEST, seconds) }]);
  write(CURRENT, { started: uptime(), seconds } satisfies Current);
}

function end() {
  const current = readIfThere<Current>(CURRENT);
  if (!current) return;
  fs.rmSync(CURRENT);
  const uses = readIfThere<Use[]>(USES) ?? [];
  const seconds = Math.max(SHORTEST, Math.ceil(uptime() - current.started));
  write(USES, uses.with(-1, { ...uses.at(-1)!, seconds }));
  // Its own clock stops it 10 seconds before the end.
  if (uptime() - current.started > current.seconds - 15) record({ what: "help-ended", by: "box" });
}

/** After it was switched on or off for the dashboard. */
function tell(asked: string) {
  const [what, by] = withBy(asked);
  if (what === "stop") record({ what: "help-off", by });
  // It may not have been allowed to.
  else if (fs.existsSync(CURRENT)) record({ what: "help-on", by });
}

// --- for the dashboard ---

export function helpNow(): NonNullable<BoxInfo["help"]> | null {
  const current = readIfThere<Current>(CURRENT);
  if (!current) return null;
  const since = Math.round(Date.now() / 1000 - uptime() + current.started);
  return { since, until: since + current.seconds, isConnected: fs.existsSync("/run/erf-help-connected/yes") };
}

export function helpInfo(): HelpInfo {
  const from = mayStartAt(usesUntilNow(), now());
  return {
    // Only its name can be seen: what is in there is for its own user.
    isPrepared: fs.existsSync("/var/lib/erf-help"),
    again: from > now() ? from : null,
    keys: readIfThere<string[]>("/etc/erf/help-keys.json") ?? [],
  };
}

/** Also resolves when it may not start yet, as after `mayStartAt`. */
export async function switchHelp(asked: "start" | "stop", by: By) {
  await askOver("/run/erf-help-ask.sock", `${asked} ${JSON.stringify(by)}`);
}

// Not import.meta.main: this is also in the dashboard's one file.
try {
  if (process.argv[2] === "begin") begin(Number(process.argv[3]));
  if (process.argv[2] === "end") end();
  if (process.argv[2] === "tell") tell(process.argv[3] ?? "");
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  // For ExecCondition: 1 is "no", 255 is a failure, which whoever asked gets to hear.
  process.exit(error instanceof TooMuch ? 1 : 255);
}
