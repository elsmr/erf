import type { Metrics, Point } from "../../../server/request.ts"

/** The list moves along with time: what is newer than its end pushes out the oldest. */
export function withPoint(metrics: Metrics, { time, ...point }: Point): Metrics {
  const { from, step, ...lists } = metrics
  const count = lists.cpu.length
  const ahead = Math.round((time - from) / step) - (count - 1)
  // Of before: a point that was on its way when all of it was sent.
  if (ahead < 0) return metrics
  const holes = Array.from({ length: Math.min(Math.max(ahead - 1, 0), count) }, () => null)
  const add = (list: (number | null)[], value: number | null) =>
    ahead === 0 ? [...list.slice(0, -1), value] : [...list, ...holes, value].slice(-count)
  const kinds = Object.keys(lists) as (keyof typeof lists)[]
  return { from: from + ahead * step, step, ...(Object.fromEntries(kinds.map((kind) => [kind, add(lists[kind], point[kind])])) as typeof lists) }
}

const isKnown = (value: number | null) => value !== null
export const lastOf = (values: (number | null)[]) => values.findLast(isKnown) ?? null

/** The top of a graph: a round number above the highest value, so that it does not move with every new one. */
export function ceilingFor(highest: number, unit: "share" | "bytes") {
  if (unit === "share") return [0.1, 0.25, 0.5, 1].find((top) => top >= highest) ?? 1
  const base = 1024 ** Math.max(1, Math.floor(Math.log(Math.max(highest, 1)) / Math.log(1024)))
  return base * ([1, 2, 5, 10, 20, 50, 100, 200, 500, 1024].find((top) => base * top >= highest) ?? 1024)
}

/** An SVG path in a box of 1 by 1, with a hole where nothing was measured. `isArea`: closed along the bottom. */
export function pathFor(values: (number | null)[], top: number, isArea: boolean) {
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
      return isArea ? `${line}L${x(run.at(-1)!)} 1L${x(run[0]!)} 1Z` : line
    })
    .join("")
}
