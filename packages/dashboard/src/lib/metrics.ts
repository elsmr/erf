import type { Metrics, MetricsKind, Point } from "@erf/contract/request.ts"

/** null: nothing was measured then. */
export type Values = (number | null)[]

/** The list moves along with time: what is newer than its end pushes out the oldest. */
export function withPoint(metrics: Metrics, { time, apps: ofApps, ...point }: Point): Metrics {
  const { from, step, apps, ...lists } = metrics
  const count = lists.cpu.length
  const ahead = Math.round((time - from) / step) - (count - 1)
  // Of before: a point that was on its way when all of it was sent.
  if (ahead < 0) return metrics
  const holes = Array.from({ length: Math.min(Math.max(ahead - 1, 0), count) }, () => null)
  const before = Array.from({ length: count }, () => null)
  const add = (list: Values = before, value: number | null = null) =>
    ahead === 0 ? [...list.slice(0, -1), value] : [...list, ...holes, value].slice(-count)
  const addAll = <K extends string>(lists: Partial<Record<K, Values>>, numbers: Partial<Record<K, number | null>>) =>
    Object.fromEntries([...new Set([...Object.keys(lists), ...Object.keys(numbers)] as K[])].map((kind) => [kind, add(lists[kind], numbers[kind])])) as Record<K, Values>
  return {
    from: from + ahead * step,
    step,
    ...addAll(lists, point),
    // One can be new, or gone.
    ...(apps && { apps: Object.fromEntries([...new Set([...Object.keys(apps), ...Object.keys(ofApps ?? {})])].map((id) => [id, addAll(apps[id] ?? {}, ofApps?.[id] ?? {})])) }),
  }
}

const isKnown = (value: number | null) => value !== null
export const lastOf = (values: Values) => values.findLast(isKnown) ?? null

const numberAt = (values: Values, i: number) => values[i] ?? 0
/** A hole only where none of them has a number. */
export const sumOf = (lists: Values[]): Values =>
  Array.from({ length: lists[0]?.length ?? 0 }, (_, i) => (lists.some((list) => list[i] != null) ? lists.reduce((sum, list) => sum + numberAt(list, i), 0) : null))
/** What is not in any of the parts. They are measured one after another, so together they can be a little over the whole. */
export const restOf = (whole: Values, parts: Values[]): Values =>
  whole.map((value, i) => (value === null ? null : Math.max(0, value - parts.reduce((sum, list) => sum + numberAt(list, i), 0))))
/** On top of each other, the first at the bottom: from where to where each goes. */
export const stackOf = (lists: Values[]) =>
  lists.reduce<{ base: number[]; tops: Values }[]>((stack, list) => {
    const below = stack.at(-1)
    const base = list.map((_, i) => below?.tops[i] ?? below?.base[i] ?? 0)
    return [...stack, { base, tops: list.map((value, i) => (value === null ? null : base[i]! + value)) }]
  }, [])
/** To find the ones that matter: over all of the time, or only now. */
export const sizeOf = (values: Values = []) => Math.max(values.at(-1) ?? 0, values.reduce<number>((sum, value) => sum + (value ?? 0), 0) / Math.max(values.length, 1))

/** The top of a graph: a round number above the highest value, so that it does not move with every new one. */
export function ceilingFor(highest: number, unit: "share" | "bytes") {
  if (unit === "share") return [0.1, 0.25, 0.5, 1].find((top) => top >= highest) ?? 1
  const base = 1024 ** Math.max(1, Math.floor(Math.log(Math.max(highest, 1)) / Math.log(1024)))
  return base * ([1, 2, 5, 10, 20, 50, 100, 200, 500, 1024].find((top) => base * top >= highest) ?? 1024)
}

/** An SVG path in a box of 1 by 1, with a hole where nothing was measured. `isArea`: closed along the bottom, or along `base`. */
export function pathFor(values: Values, top: number, isArea: boolean, base?: number[]) {
  const x = (i: number) => (values.length < 2 ? 0 : i / (values.length - 1)).toFixed(4)
  const y = (value: number) => (1 - Math.min(value / top, 1)).toFixed(4)
  const runs = values.reduce<number[][]>((all, value, i) => {
    if (value === null) return all
    const last = all.at(-1)
    return last && last.at(-1) === i - 1 ? [...all.slice(0, -1), [...last, i]] : [...all, [i]]
  }, [])
  return runs
    .map((run) => {
      const line = run.map((i, n) => `${n === 0 ? "M" : "L"}${x(i)} ${y(values[i]!)}`).join("")
      if (base) return `${line}${run.toReversed().map((i) => `L${x(i)} ${y(base[i]!)}`).join("")}Z`
      return isArea ? `${line}L${x(run.at(-1)!)} 1L${x(run[0]!)} 1Z` : line
    })
    .join("")
}

export const GRAPH_TITLES = {
  cpu: "use.processor",
  memory: "use.memory",
  received: "chart.network",
  sent: "chart.network",
  read: "chart.disk",
  written: "chart.disk",
} as const satisfies Record<MetricsKind, string>
