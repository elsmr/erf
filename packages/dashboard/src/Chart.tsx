import type { LucideIcon } from "lucide-react"
import { ChevronRight } from "lucide-react"
import { useLayoutEffect, useRef, useState } from "react"
import { ceilingFor, lastOf, pathFor } from "@/lib/metrics"
import { gentle, settle } from "@/lib/motion"
import { links } from "@/lib/route"
import { formatClock, formatRate, formatShare, formatBytes, formatWeekday, formatWhen, t } from "@/lib/text"
import { type Metrics, type MetricsKind, type MetricsRange, RANGES } from "@erf/contract/request.ts"
import { cn } from "@/lib/utils"
import { Segments, Waiting } from "./parts.tsx"

export function RangeSwitch({ range, setRange }: { range: MetricsRange; setRange: (range: MetricsRange) => void }) {
  return (
    <Segments
      label={t("range.label")}
      options={RANGES.map((value) => ({ value, label: t(`range.${value}`) }))}
      value={range}
      set={setRange}
    />
  )
}

type Series = { label: string; values: (number | null)[] }
type ChartProps = {
  icon: LucideIcon
  title: string
  /** One, or two of the same kind: the second is dashed. */
  series: Series[]
  from: number
  step: number
  range: MetricsRange
  format: (value: number) => string
  unit: "share" | "bytes"
  /** Nothing is known yet. */
  isWaiting: boolean
  /** To its own page. */
  link?: string
}

/** The numbers are of now, or of the moment that someone points at. */
function Chart({ icon: Icon, title, series, from, step, range, format, unit, isWaiting, link }: ChartProps) {
  const [at, setAt] = useState<number>()
  const count = series[0]?.values.length ?? 0
  const all = series.flatMap(({ values }) => values.filter((value) => value !== null))
  const highest = Math.max(0, ...all)
  const top = ceilingFor(highest, unit)
  const graph = useRef<HTMLDivElement>(null)
  const lines = useRef<SVGGElement>(null)
  const last = useRef({ from, step, top })
  useLayoutEffect(() => {
    const before = last.current
    last.current = { from, step, top }
    const newer = (from - before.from) / step
    // Another range, or back after a while: that is another picture, not the next one.
    if (!lines.current || step !== before.step || newer < 0 || newer > 2 || (newer === 0 && top === before.top)) return
    const scale = top / before.top
    settle(lines.current, { transform: `translate(${newer / (count - 1)}px, ${1 - scale}px) scaleY(${scale})` }, gentle)
  }, [from, step, top, count])
  const timeOf = (i: number) => from + i * step
  const label = (i: number) => (range === "week" ? formatWeekday(timeOf(i)) : formatClock(timeOf(i)))
  const valueAt = ({ values }: Series) => (at === undefined ? lastOf(values) : (values[at] ?? null))
  const show = (value: number | null) => (value === null ? "–" : format(value))
  const highestAt = series.flatMap(({ values }) => values).indexOf(highest) % Math.max(count, 1)
  return (
    <figure
      className={cn("relative min-w-0 touch-pan-y rounded-lg border bg-card p-4", link && "transition-colors hover:border-input")}
      // Not on the graph itself: the link lies over it.
      onPointerMove={({ clientX, clientY }) => {
        const { left, width, top = Infinity, bottom = 0 } = graph.current?.getBoundingClientRect() ?? {}
        if (left === undefined || width === undefined || clientY < top || clientY > bottom) return setAt(undefined)
        setAt(Math.max(0, Math.min(count - 1, Math.round(((clientX - left) / width) * (count - 1)))))
      }}
      onPointerLeave={() => setAt(undefined)}
    >
      <figcaption className="flex items-start justify-between gap-3">
        <span className="flex items-center gap-2 text-sm text-muted-foreground">
          <Icon className="size-4 shrink-0" aria-hidden />
          {link ? (
            <a href={link} draggable={false} className="outline-none after:absolute after:inset-0 after:z-10 after:rounded-lg focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-ring">
              {title}
            </a>
          ) : (
            title
          )}
        </span>
        <span className="flex items-center gap-1 text-xs whitespace-nowrap text-muted-foreground">
          {at === undefined ? t("chart.now") : formatWhen(timeOf(at))}
          {link && <ChevronRight className="-mr-1 size-4" aria-hidden />}
        </span>
      </figcaption>
      {/* Each has its own half, or one would move when the other gets another digit. */}
      <p className="mt-1 grid min-h-7 auto-cols-fr grid-flow-col gap-x-4 tabular-nums">
        {series.map((one, i) => (
          <span key={one.label} className="text-lg font-medium">
            {isWaiting ? <Waiting className="inline-block h-4 w-12 align-middle" /> : show(valueAt(one))}
            {series.length > 1 && (
              <span className="flex items-center gap-1 text-xs font-normal text-muted-foreground">
                <svg viewBox="0 0 14 2" className="h-0.5 w-3.5" aria-hidden>
                  <path
                    d="M0 1H14"
                    strokeWidth="2"
                    strokeDasharray={i === 1 ? "3 2" : undefined}
                    className={i === 1 ? "stroke-series-2" : "stroke-series-1"}
                  />
                </svg>
                {one.label}
              </span>
            )}
          </span>
        ))}
      </p>
      {isWaiting ? (
        <Waiting className="mt-2 h-16 sm:h-24" />
      ) : all.length === 0 ? (
        <p className="grid h-18 place-items-center sm:h-26 text-xs text-muted-foreground">{t("chart.nothing")}</p>
      ) : (
        <div ref={graph} className="relative mt-2 h-16 sm:h-24">
          <svg
            viewBox="0 0 1 1"
            preserveAspectRatio="none"
            // A new peak is still drawn on the old axis when it starts to move.
            className="absolute inset-0 size-full overflow-visible [clip-path:inset(-1px)]"
            role="img"
            aria-label={t("chart.summary", {
              title,
              range: t(`range.${range}`),
              now: series.map((one) => show(lastOf(one.values))).join(", "),
              highest: format(highest),
              when: formatWhen(timeOf(highestAt)),
            })}
          >
            {[0, 0.5, 1].map((y) => (
              <path key={y} d={`M0 ${y}H1`} className="stroke-border" strokeWidth="1" vectorEffect="non-scaling-stroke" />
            ))}
            <g ref={lines}>
              {series.length === 1 && <path d={pathFor(series[0]!.values, top, true)} className="fill-accent" />}
              {series.map(({ label: name, values }, i) => (
                <path
                  key={name}
                  d={pathFor(values, top, false)}
                  fill="none"
                  strokeWidth="1.5"
                  strokeLinejoin="round"
                  strokeDasharray={i === 1 ? "4 3" : undefined}
                  vectorEffect="non-scaling-stroke"
                  className={i === 1 ? "stroke-series-2" : "stroke-series-1"}
                />
              ))}
            </g>
          </svg>
          <span className="absolute -top-2 right-0 bg-card pl-1 text-[0.6875rem] leading-4 text-muted-foreground tabular-nums">{format(top)}</span>
          {at !== undefined && (
            <span className="pointer-events-none absolute inset-y-0 w-px bg-ring" style={{ left: `${(at / Math.max(count - 1, 1)) * 100}%` }} />
          )}
        </div>
      )}
      <p className="mt-1.5 flex justify-between text-[0.6875rem] leading-4 text-muted-foreground tabular-nums" aria-hidden>
        <span>{!isWaiting && label(0)}</span>
        <span>{!isWaiting && label(Math.floor(count / 2))}</span>
        <span>{t("chart.now")}</span>
      </p>
    </figure>
  )
}

const NOTHING: Metrics = { from: 0, step: 1, cpu: [], memory: [], received: [], sent: [], read: [], written: [] }

type ChartsProps = { /** Missing until they are there. */ metrics?: Metrics; range: MetricsRange; icons: Record<"cpu" | "memory" | "network" | "disk", LucideIcon>; /** Each opens its own page. */ hasPages?: boolean }

/** The same four for the box and for one app, also without anything in them: the first number must not push the page away. */
export function Charts({ metrics = NOTHING, range, icons, hasPages = false }: ChartsProps) {
  const { from, step } = metrics
  const same = { from, step, range, isWaiting: metrics === NOTHING }
  const linkTo = (kind: MetricsKind) => (hasPages ? links.graph(kind, range) : undefined)
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Chart {...same} link={linkTo("cpu")} icon={icons.cpu} title={t("use.processor")} unit="share" format={formatShare} series={[{ label: t("use.processor"), values: metrics.cpu }]} />
      <Chart {...same} link={linkTo("memory")} icon={icons.memory} title={t("use.memory")} unit="bytes" format={formatBytes} series={[{ label: t("use.memory"), values: metrics.memory }]} />
      <Chart
        {...same}
        link={linkTo("received")}
        icon={icons.network}
        title={t("chart.network")}
        unit="bytes"
        format={formatRate}
        series={[
          { label: t("chart.received"), values: metrics.received },
          { label: t("chart.sent"), values: metrics.sent },
        ]}
      />
      <Chart
        {...same}
        link={linkTo("read")}
        icon={icons.disk}
        title={t("chart.disk")}
        unit="bytes"
        format={formatRate}
        series={[
          { label: t("chart.read"), values: metrics.read },
          { label: t("chart.written"), values: metrics.written },
        ]}
      />
    </div>
  )
}
