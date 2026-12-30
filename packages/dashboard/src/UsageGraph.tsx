import { type KeyboardEvent, useEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Tooltip } from "@/components/ui/tooltip"
import { isHere } from "@/lib/app"
import { useFolders } from "@/lib/folders"
import { useLive } from "@/lib/live"
import { ceilingFor, GRAPH_TITLES, pathFor, restOf, sizeOf, stackOf, sumOf, type Values } from "@/lib/metrics"
import { may } from "@/lib/people"
import { goInstead, links } from "@/lib/route"
import { seriesInBars } from "@/lib/share"
import { formatBytes, formatClock, formatPart, formatRate, formatWeekday, formatWhen, t } from "@/lib/text"
import { cn } from "@/lib/utils"
import type { BoxInfo, Metrics, MetricsKind, MetricsRange } from "@erf/contract/request.ts"
import { RangeSwitch } from "./Chart.tsx"
import { AppIcon, AppState, Back, Help, Rows, Segments, Title, Waiting, WaitingRows } from "./parts.tsx"

/** The ways it goes: one at a time, as received and sent on top of each other is no number that anyone knows. */
const WAYS: Record<MetricsKind, readonly MetricsKind[]> = {
  cpu: ["cpu"],
  memory: ["memory"],
  received: ["received", "sent"],
  sent: ["received", "sent"],
  read: ["read", "written"],
  written: ["read", "written"],
}
const formatFor = (kind: MetricsKind) => (kind === "cpu" ? formatPart : kind === "memory" ? formatBytes : formatRate)

const COLORS = ["text-series-1", "text-series-2", "text-series-3", "text-series-4", "text-series-5", "text-series-6", "text-series-7", "text-series-8"]
/** With a colour from the start, as in the storage bar. */
const BIGGEST = 4
// No app has these as its id.
const OTHERS = "other-apps"
const BOX = "box:"

/** `biggest`: the apps with a colour from the start. `inBars`: which one some have in the storage bar. */
type Start = { biggest: string[]; inBars: Record<string, number> }

/** The one it has in the storage bar, or else one that no other app has there, as long as there are any. */
function colorsFor(ids: string[], { biggest, inBars }: Start) {
  const takenBy = (i: number) => Object.keys(inBars).find((id) => inBars[id] === i)
  const rank = (i: number) => (takenBy(i) === undefined ? 0 : biggest.includes(takenBy(i)!) ? 2 : 1)
  const free = [...COLORS.keys()].toSorted((a, b) => rank(a) - rank(b))
  const others = ids.filter((id) => inBars[id] === undefined)
  return Object.fromEntries(ids.map((id) => [id, COLORS[inBars[id] ?? free[others.indexOf(id) % free.length]!]!]))
}

type Layer = { id: string; name: string; color: string; values: Values }
/** `isPlain`: one line, of the first layer. `lit`: the layer that stands out. */
type StackProps = { title: string; kind: MetricsKind; range: MetricsRange; metrics?: Metrics; layers: Layer[]; isPlain: boolean; lit?: string }

const MOST_NAMES = 8
const KEYS: Record<string, (at: number, last: number) => number> = {
  ArrowLeft: (at) => at - 1,
  ArrowRight: (at) => at + 1,
  PageUp: (at, last) => at - Math.round(last / 12),
  PageDown: (at, last) => at + Math.round(last / 12),
  Home: () => 0,
  End: (_, last) => last,
}

/** The first layer is at the bottom. With the keyboard, the arrows go along the time. */
function Stack({ title, kind, range, metrics, layers, isPlain, lit }: StackProps) {
  const [at, setAt] = useState<number>()
  const [isNarrow, setIsNarrow] = useState(false)
  const graph = useRef<HTMLDivElement>(null)
  const { from, step } = metrics ?? { from: 0, step: 1 }
  const whole = metrics?.[kind] ?? []
  const last = whole.length - 1
  const stack = stackOf(layers.map(({ values }) => values))
  const highest = Math.max(0, ...stack.flatMap(({ tops }) => tops.map((value) => value ?? 0)))
  const top = ceilingFor(highest, kind === "cpu" ? "share" : "bytes")
  const format = formatFor(kind)
  const show = (value: number | null = null) => (value === null ? "–" : format(value))
  const timeOf = (i: number) => from + i * step
  const label = (part: number) => (range === "week" ? formatWeekday : formatClock)(timeOf(Math.floor(whole.length * part)))
  const look = (i: number) => {
    setAt(Math.max(0, Math.min(last, i)))
    setIsNarrow(graph.current!.clientWidth < 560)
  }
  const lookBelow = ({ clientX }: { clientX: number }) => {
    const { left, width } = graph.current!.getBoundingClientRect()
    look(Math.round(((clientX - left) / width) * last))
  }
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") setAt(undefined)
    const next = KEYS[e.key]
    if (!next || e.altKey || e.ctrlKey || e.metaKey) return
    e.preventDefault()
    look(next(at ?? last, last))
  }
  const moment = at ?? last
  const largest = layers.toSorted((a, b) => (b.values[moment] ?? 0) - (a.values[moment] ?? 0)).slice(0, MOST_NAMES)
  // As they lie on each other.
  const named = layers.filter((layer) => largest.includes(layer)).toReversed()
  const isEmpty = metrics && !layers.some(({ values }) => values.some((value) => value !== null))
  return (
    <figure className="min-w-0 rounded-lg border bg-card p-4">
      <figcaption className="flex h-7 items-center justify-between gap-3">
        <span className="flex items-center gap-2">
          <span className="text-sm text-muted-foreground">{t("stack.total")}</span>
          {metrics ? <span className="text-lg font-medium tabular-nums">{show(whole[moment])}</span> : <Waiting className="h-4 w-12" />}
        </span>
        <span className="text-xs whitespace-nowrap text-muted-foreground">{at === undefined ? t("chart.now") : formatWhen(timeOf(at))}</span>
      </figcaption>
      {!metrics ? (
        <Waiting className="mt-3 h-56 sm:h-80" />
      ) : isEmpty ? (
        <p className="mt-3 grid h-56 place-items-center text-xs text-muted-foreground sm:h-80">{t("chart.nothing")}</p>
      ) : (
        <div
          ref={graph}
          role="slider"
          tabIndex={0}
          aria-label={`${title}, ${t(`range.${range}`)}`}
          aria-valuemin={0}
          aria-valuemax={last}
          aria-valuenow={moment}
          aria-valuetext={[`${at === undefined ? t("chart.now") : formatWhen(timeOf(at))}: ${t("stack.total")} ${show(whole[moment])}`, ...(isPlain ? [] : named.map(({ name, values }) => `${name} ${show(values[moment])}`))].join(", ")}
          className="relative mt-3 h-56 cursor-crosshair touch-pan-y rounded-md sm:h-80"
          onKeyDown={onKeyDown}
          onFocus={(e) => e.currentTarget.matches(":focus-visible") && look(at ?? last)}
          onBlur={() => setAt(undefined)}
          onPointerDown={lookBelow}
          onPointerMove={lookBelow}
          // A finger is gone as soon as it lets go, and only then one can read what was below it.
          onPointerLeave={(e) => e.pointerType !== "touch" && setAt(undefined)}
        >
          <svg viewBox="0 0 1 1" preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible" aria-hidden>
            {[0, 0.25, 0.5, 0.75, 1].map((y) => (
              <path key={y} d={`M0 ${y}H1`} className="stroke-border" strokeWidth="1" vectorEffect="non-scaling-stroke" />
            ))}
            {isPlain && layers[0] && (
              <>
                <path d={pathFor(layers[0].values, top, true)} className="fill-accent" />
                <path d={pathFor(layers[0].values, top, false)} fill="none" strokeWidth="1.5" strokeLinejoin="round" vectorEffect="non-scaling-stroke" className="stroke-series-1" />
              </>
            )}
            {!isPlain &&
              layers.map(({ id, color }, i) => (
                <path
                  key={id}
                  d={pathFor(stack[i]!.tops, top, true, stack[i]!.base)}
                  className={cn(color, "fill-current transition-opacity motion-reduce:transition-none", lit !== undefined && lit !== id && "opacity-30")}
                />
              ))}
          </svg>
          <span className="absolute -top-2 right-0 bg-card pl-1 text-[0.6875rem] leading-4 text-muted-foreground tabular-nums">{format(top)}</span>
          {at !== undefined && (
            <Tooltip
              isOpen
              onClose={(e) => !graph.current?.contains(e.target as Node) && setAt(undefined)}
              // On a phone there is no room beside it, and below it is a finger.
              side={isNarrow ? "top" : "right"}
              text={
                <span className="grid grid-cols-[auto_1fr_auto] items-center gap-x-2 gap-y-0.5 text-left">
                  <span className="col-span-3 font-medium">{formatWhen(timeOf(at))}</span>
                  {!isPlain &&
                    named.map(({ id, name, color, values }) => (
                      <span key={id} className="col-span-3 grid grid-cols-subgrid items-center">
                        <span className={cn(color, "size-2.5 rounded-full bg-current")} />
                        <span className="truncate">{name}</span>
                        <span className="text-right tabular-nums">{show(values[at])}</span>
                      </span>
                    ))}
                  {!isPlain && layers.length > named.length && <span className="col-span-2 col-start-2 text-muted-foreground">{t("stack.more", { count: layers.length - named.length })}</span>}
                  <span className="col-span-2 text-muted-foreground">{t("stack.total")}</span>
                  <span className="text-right tabular-nums">{show(whole[at])}</span>
                </span>
              }
            >
              <span className="pointer-events-none absolute inset-y-0 w-px bg-foreground" style={{ left: `${(at / Math.max(last, 1)) * 100}%` }} />
            </Tooltip>
          )}
        </div>
      )}
      <p className="mt-1.5 flex justify-between text-[0.6875rem] leading-4 text-muted-foreground tabular-nums" aria-hidden>
        {[0, 0.25, 0.5, 0.75].map((part) => (
          <span key={part} className={cn(part % 0.5 !== 0 && "max-sm:hidden")}>
            {metrics && label(part)}
          </span>
        ))}
        <span>{t("chart.now")}</span>
      </p>
    </figure>
  )
}

type Props = { box: BoxInfo; boxName: string; kind: MetricsKind; range: MetricsRange; setRange: (range: MetricsRange) => void }

/** What someone chose. `shown`: missing for all of it. `picked`: taken out of the others at some time, and keeps its colour since. */
type Choice = { shown?: string[]; picked: string[] }

/** One graph of Usage, with what each app has in it. */
export function UsageGraph({ box, boxName, kind, range, setRange }: Props) {
  const ways = WAYS[kind]
  const { metrics: loaded } = useLive({ range, each: ways })
  const { folders, isLoading } = useFolders(box, may(box, "folders.manage"))
  const [isPlain, setIsPlain] = useState(false)
  const [{ shown, picked }, setChoice] = useState<Choice>({ picked: [] })
  const [lit, setLit] = useState<string>()
  // Not in another order while someone is about to click.
  const [held, setHeld] = useState<string[]>()
  const [start, setStart] = useState<Start & { of: string }>()
  // Usage and the pages of apps show the same time.
  useEffect(() => setRange(range), [range, setRange])

  // Its colours come with the folders.
  const metrics = isLoading ? undefined : loaded
  const listOf = (id: string): Values => metrics?.apps?.[id]?.[kind] ?? []
  const isOn = (id: string) => box.apps[id]?.running === true && isHere(box.apps[id])
  const ids = [...new Set([...Object.keys(metrics?.apps ?? {}).filter((id) => listOf(id).some((value) => value !== null)), ...Object.keys(box.apps).filter(isOn)])]
  const of = `${kind}/${metrics?.step}`
  if (metrics && start?.of !== of) {
    const bySize = ids.toSorted((a, b) => sizeOf(listOf(b)) - sizeOf(listOf(a)))
    // One app is no "others".
    setStart({ of, biggest: bySize.slice(0, bySize.length <= BIGGEST + 1 ? BIGGEST + 1 : BIGGEST), inBars: seriesInBars(box, folders) })
  }

  const nowOf = (id: string) => (isOn(id) ? (listOf(id).at(-1) ?? null) : null)
  const byNow = (all: string[]) => all.toSorted((a, b) => (nowOf(b) ?? -1) - (nowOf(a) ?? -1))
  const biggest = (start?.biggest ?? []).filter((id) => ids.includes(id))
  const small = ids.filter((id) => !biggest.includes(id))
  const own = [...biggest, ...picked.filter((id) => small.includes(id))]
  const colors: Record<string, string> = { ...(start && colorsFor(own, start)), [OTHERS]: "text-muted-foreground", [BOX]: "text-input" }
  const all = [...biggest, OTHERS, BOX]
  const visible = shown ?? all
  const isShown = (id: string) => visible.includes(id)
  const together = small.filter((id) => !isShown(id))

  const nameOf = (id: string) => (id === BOX ? t("space.itself", { box: boxName }) : id === OTHERS ? t("share.others") : (box.apps[id]?.name ?? id))
  const values: Record<string, Values> = {
    ...Object.fromEntries(own.map((id) => [id, listOf(id)])),
    [OTHERS]: sumOf(together.map(listOf)),
    [BOX]: restOf(metrics?.[kind] ?? [], ids.map(listOf)),
  }
  const layers = isPlain
    ? [{ id: "total", name: t("stack.total"), color: "", values: metrics?.[kind] ?? [] }]
    : [...own, ...(together.length > 0 ? [OTHERS] : []), BOX].filter(isShown).map((id) => ({ id, name: nameOf(id), color: colors[id]!, values: values[id]! }))

  const choose = (next: string[]) =>
    setChoice({ shown: next, picked: [...picked, ...next.filter((id) => small.includes(id) && !picked.includes(id))] })
  const toggle = (id: string) => choose(isShown(id) ? visible.filter((one) => one !== id) : [...visible, id])

  const now: Record<string, number | null> = { ...Object.fromEntries(ids.map((id) => [id, nowOf(id)])), [OTHERS]: together.reduce((sum, id) => sum + (nowOf(id) ?? 0), 0), [BOX]: values[BOX]!.at(-1) ?? null }
  const total = [...ids, BOX].reduce((sum, id) => sum + (now[id] ?? 0), 0)
  const machines = ways.includes("received") ? ids.filter((id) => box.apps[id]?.isMachine && isOn(id)) : []
  const placeOf = (id: string) => (held && held.includes(id) ? held.indexOf(id) : Infinity)
  const inOrder = (all: string[]) => (held ? all.toSorted((a, b) => placeOf(a) - placeOf(b)) : byNow(all))
  const rows = [...inOrder(biggest), BOX, ...(small.length > 0 ? [OTHERS, ...inOrder(small)] : [])]
  const format = formatFor(kind)

  const row = (id: string) => {
    const app = box.apps[id]
    const value = now[id] ?? null
    const name = nameOf(id)
    return (
      <li key={id} className={cn("group flex min-h-13 items-center gap-3 py-2", small.includes(id) && "pl-7.5")} onPointerEnter={() => isShown(id) && setLit(id)} onPointerLeave={() => setLit(undefined)}>
        <label className="-m-3 flex shrink-0 cursor-pointer p-3">
          <input type="checkbox" className={cn("size-4.5 [accent-color:currentColor]", colors[id])} aria-label={name} checked={isShown(id)} onChange={() => toggle(id)} />
        </label>
        {app && <AppIcon app={app} isOff={!isOn(id)} className="size-8 max-sm:hidden" />}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            {app ? (
              <a href={links.app(id)} className="line-clamp-2 min-w-0 rounded-md font-medium break-words underline-offset-3 hover:underline">
                {name}
              </a>
            ) : (
              <span className="min-w-0 font-medium break-words">{name}</span>
            )}
            {id === BOX && machines.length > 0 && <Help about={name} text={t("stack.machine.help", { app: machines.map(nameOf).join(", ") })} />}
          </div>
          {machines.includes(id) && <p className="text-xs text-muted-foreground">{t("stack.machine")}</p>}
        </div>
        <Button
          variant="ghost"
          className="h-8 px-2 text-xs text-muted-foreground group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:hover)]:opacity-0"
          aria-label={t("stack.onlyOne", { app: name })}
          onClick={() => choose([id])}
        >
          {t("stack.only")}
        </Button>
        <div className="w-24 shrink-0 text-right text-sm tabular-nums">
          {app && !isOn(id) ? (
            <AppState app={app} />
          ) : !app && ids.includes(id) ? (
            <span className="text-muted-foreground">{t("app.notInstalled")}</span>
          ) : (
            <>
              {value === null ? "–" : format(value)}
              {value !== null && total > 0 && <span className="block text-xs text-muted-foreground">{t("stack.part", { share: formatPart(value / total) })}</span>}
            </>
          )}
        </div>
      </li>
    )
  }

  return (
    <div>
      <Back href={links.usage}>{t("nav.usage")}</Back>
      <div className="space-y-8">
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Title>{t(GRAPH_TITLES[kind])}</Title>
            <RangeSwitch range={range} setRange={(next) => goInstead(links.graph(kind, next))} />
          </div>
          <div className="flex flex-wrap justify-between gap-3">
            <Segments
              label={t("stack.view")}
              options={[
                { value: "apps", label: t("stack.byApp") },
                { value: "total", label: t("stack.total") },
              ]}
              value={isPlain ? "total" : "apps"}
              set={(value) => setIsPlain(value === "total")}
            />
            {ways.length > 1 && (
              <Segments
                label={t("stack.way")}
                options={ways.map((value) => ({ value, label: <span className="block first-letter:uppercase">{t(`chart.${value as "received" | "sent" | "read" | "written"}`)}</span> }))}
                value={kind}
                set={(next) => goInstead(links.graph(next, range))}
              />
            )}
          </div>
          <Stack title={t(GRAPH_TITLES[kind])} kind={kind} range={range} metrics={metrics} layers={layers} isPlain={isPlain} lit={lit} />
        </div>
        {!isPlain && (
          <section className="space-y-3">
            <div className="flex min-h-(--control-height) items-center justify-between gap-3">
              <h2 className="font-heading text-lg font-medium">{t("usage.apps")}</h2>
              {shown && (
                <Button variant="outline" onClick={() => setChoice({ picked })}>
                  {t("stack.all")}
                </Button>
              )}
            </div>
            {metrics ? (
              <div
                onPointerEnter={() => setHeld(rows)}
                onPointerLeave={() => setHeld(undefined)}
                onFocus={() => setHeld((before) => before ?? rows)}
                onBlur={(e) => e.currentTarget.contains(e.relatedTarget) || setHeld(undefined)}
              >
                <Rows>{rows.map(row)}</Rows>
              </div>
            ) : (
              <WaitingRows count={ids.length + 1} />
            )}
          </section>
        )}
      </div>
    </div>
  )
}
