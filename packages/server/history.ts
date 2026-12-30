// Numbers over time, in a fixed amount of memory: for each subject (the box, an app) and each range a ring of the newest
// steps. NaN: nothing was measured then. No clock and no files here, so checks/34-history.ts can try everything.

import { type Metrics, METRICS_KINDS as KINDS, type MetricsKind, type MetricsRange, type Point } from "@erf/contract/request.ts";

/** null: it can't be told. */
export type Numbers = Record<MetricsKind, number | null>;

/** Seconds per step. Each is a whole number of the one before, as it is the average of those. */
const RINGS = {
  hour: { step: 10, count: 360, start: 0 },
  day: { step: 300, count: 288, start: 360 },
  week: { step: 1800, count: 336, start: 648 },
} as const satisfies Record<MetricsRange, { step: number; count: number; start: number }>;
const LENGTH = RINGS.week.start + RINGS.week.count;
export const STEP = RINGS.hour.step;
// So long the clock may be behind before it counts as right and what is newer as wrong.
const MAX_BEHIND = 60;

/** `newest`: the step of `hour` that was written last, as a number of steps since 1970; 0 without any. */
export type History = { newest: number; behind: number; subjects: Map<string, Float32Array> };

export const emptyHistory = (): History => ({ newest: 0, behind: 0, subjects: new Map() });

const stepIn = (range: MetricsRange, newest: number) => Math.floor((newest * STEP) / RINGS[range].step);
const placeOf = (range: MetricsRange, kind: number, step: number) => {
  const { start, count } = RINGS[range];
  return kind * LENGTH + start + (step % count);
};

function average(values: Float32Array, range: MetricsRange, kind: number, first: number, length: number) {
  const known = Array.from({ length }, (_, i) => values[placeOf(range, kind, first + i)]!).filter((value) => !Number.isNaN(value));
  return known.length === 0 ? NaN : known.reduce((sum, value) => sum + value, 0) / known.length;
}

/** Empties what lies between two steps, whichever way the clock went. */
function clear({ subjects }: History, from: number, to: number) {
  for (const range of Object.keys(RINGS) as MetricsRange[]) {
    const [low, high] = [stepIn(range, Math.min(from, to)), stepIn(range, Math.max(from, to))];
    const length = Math.min(high - low, RINGS[range].count);
    for (const values of subjects.values()) {
      for (const kind of KINDS.keys()) for (let i = 0; i < length; i++) values[placeOf(range, kind, high - i)] = NaN;
    }
  }
}

/** Writes the numbers of the step that ended at `time` (Unix seconds). Changes `history`. */
export function record(history: History, time: number, numbers: Map<string, Numbers>) {
  const step = Math.floor(time / STEP) - 1;
  if (step < history.newest && history.behind < MAX_BEHIND) {
    history.behind++;
    return;
  }
  history.behind = 0;
  clear(history, history.newest, step);
  history.newest = step;
  for (const [subject, one] of numbers) {
    const values = history.subjects.get(subject) ?? new Float32Array(LENGTH * KINDS.length).fill(NaN);
    history.subjects.set(subject, values);
    for (const [kind, name] of KINDS.entries()) {
      values[placeOf("hour", kind, step)] = one[name] ?? NaN;
      for (const [range, finer] of [["day", "hour"], ["week", "day"]] as const) {
        const ratio = RINGS[range].step / RINGS[finer].step;
        const now = stepIn(range, step);
        const length = stepIn(finer, step) - now * ratio + 1;
        values[placeOf(range, kind, now)] = average(values, finer, kind, now * ratio, length);
      }
    }
  }
  for (const [subject, values] of history.subjects) if (values.every(Number.isNaN)) history.subjects.delete(subject);
}

const rounded = (value: number) => (Number.isNaN(value) ? null : value < 10 ? Number(value.toPrecision(3)) : Math.round(value));

const firstOf = ({ newest }: History, range: MetricsRange) => stepIn(range, newest) - RINGS[range].count + 1;

/** All holes for a subject that nothing is known about. */
export function listsOf<K extends MetricsKind>(history: History, subject: string, range: MetricsRange, kinds: readonly K[]) {
  const first = firstOf(history, range);
  const values = history.subjects.get(subject);
  const list = (kind: K) =>
    Array.from({ length: RINGS[range].count }, (_, i) => (values && first + i >= 0 ? rounded(values[placeOf(range, KINDS.indexOf(kind), first + i)]!) : null));
  return Object.fromEntries(kinds.map((kind) => [kind, list(kind)])) as Record<K, (number | null)[]>;
}

export function metricsOf(history: History, subject: string, range: MetricsRange): Metrics {
  const { step } = RINGS[range];
  return { from: firstOf(history, range) * step, step, ...listsOf(history, subject, range, KINDS) };
}

/** Of the newest step. */
export function numbersNow<K extends MetricsKind>(history: History, subject: string, range: MetricsRange, kinds: readonly K[]) {
  const step = stepIn(range, history.newest);
  const values = history.subjects.get(subject);
  return Object.fromEntries(kinds.map((kind) => [kind, values ? rounded(values[placeOf(range, KINDS.indexOf(kind), step)]!) : null])) as Record<K, number | null>;
}

export const pointOf = (history: History, subject: string, range: MetricsRange): Point => ({
  time: stepIn(range, history.newest) * RINGS[range].step,
  ...numbersNow(history, subject, range, KINDS),
});

export const pack = ({ newest, subjects }: History) => ({
  length: LENGTH,
  newest,
  subjects: Object.fromEntries([...subjects].map(([subject, values]) => [subject, Buffer.from(values.buffer).toString("base64")])),
});

/** Throws on anything that `pack` of this version did not make. */
export function unpack(packed: ReturnType<typeof pack>): History {
  if (packed.length !== LENGTH || !Number.isSafeInteger(packed.newest)) throw new Error("not a history of this version");
  const subjects = Object.entries(packed.subjects).map(([subject, text]) => {
    const values = new Float32Array(Uint8Array.from(Buffer.from(text, "base64")).buffer);
    if (values.length !== LENGTH * KINDS.length) throw new Error("not a history of this version");
    return [subject, values] as const;
  });
  return { newest: packed.newest, behind: 0, subjects: new Map(subjects) };
}
