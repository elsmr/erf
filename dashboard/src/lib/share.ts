import type { AppInfo, BoxInfo } from "../../../server/request.ts"
import { t } from "./text.ts"

export type Part = { name: string; size: number; fill: string }
export type Whole = { parts: Part[]; free: number; total: number }
type What = "disk" | "memory"

const sum = (values: (number | null)[]) => values.reduce<number>((total, value) => total + (value ?? 0), 0)
const sizeOf = (app: AppInfo, what: What) => app[what] ?? 0

/** null: the box doesn't say how much there is. */
function wholeOf({ capacity }: BoxInfo, what: What) {
  if (!capacity) return null
  if (what === "disk") return { total: capacity.disk, free: capacity.diskFree }
  return capacity.memoryFree === undefined ? null : { total: capacity.memory, free: capacity.memoryFree }
}

const SERIES = ["bg-series-1", "bg-series-2", "bg-series-3", "bg-series-4"]

/** The apps that take the largest share of either. Each keeps its colour, so the two bars can be read together. */
function namedApps(box: BoxInfo) {
  const wholes = { disk: wholeOf(box, "disk"), memory: wholeOf(box, "memory") }
  const share = (app: AppInfo, what: What) => sizeOf(app, what) / (wholes[what]?.total ?? Infinity)
  const largest = (app: AppInfo) => Math.max(share(app, "disk"), share(app, "memory"))
  const ids = Object.keys(box.apps).toSorted((a, b) => largest(box.apps[b]!) - largest(box.apps[a]!))
  return new Map(ids.slice(0, SERIES.length).map((id, i) => [id, SERIES[i]!]))
}

/** The biggest apps, the other ones, the box itself, and what is free. */
export function shareOfBox(box: BoxInfo, boxName: string, what: What): Whole | null {
  const whole = wholeOf(box, what)
  if (!whole) return null
  const fills = namedApps(box)
  const all = Object.entries(box.apps).toSorted(([, a], [, b]) => sizeOf(b, what) - sizeOf(a, what))
  const others = sum(all.map(([id, app]) => (fills.has(id) ? 0 : sizeOf(app, what))))
  const itself = whole.total - whole.free - sum(all.map(([, app]) => sizeOf(app, what)))
  return {
    ...whole,
    parts: [
      ...all.flatMap(([id, app]) => {
        const fill = fills.get(id)
        return fill ? [{ name: app.name, size: sizeOf(app, what), fill }] : []
      }),
      { name: t("share.others"), size: others, fill: "bg-muted-foreground" },
      { name: t("space.itself", { box: boxName }), size: itself, fill: "bg-input" },
    ].filter(({ size }) => size > 0),
  }
}

/** One app next to all others together. */
export function shareOfApp(id: string, box: BoxInfo, boxName: string, what: What): Whole | null {
  const whole = wholeOf(box, what)
  const app = box.apps[id]
  if (!whole || !app) return null
  const others = sum(Object.entries(box.apps).map(([other, info]) => (other === id ? 0 : sizeOf(info, what))))
  const itself = whole.total - whole.free - others - sizeOf(app, what)
  return {
    ...whole,
    parts: [
      { name: app.name, size: sizeOf(app, what), fill: "bg-series-1" },
      { name: t("share.others"), size: others, fill: "bg-muted-foreground" },
      { name: t("space.itself", { box: boxName }), size: itself, fill: "bg-input" },
    ].filter(({ size }, i) => i === 0 || size > 0),
  }
}
