import type { LucideIcon } from "lucide-react"
import { ArrowDown } from "lucide-react"
import { type ReactNode, useState } from "react"
import { isHere } from "@/lib/app"
import { useFolders } from "@/lib/folders"
import { BackupsIcon, DiskIcon, MemoryIcon, ProcessorIcon, TemperatureIcon, TrafficIcon, UptimeIcon } from "@/lib/icons"
import { useLive } from "@/lib/live"
import { may } from "@/lib/people"
import { links } from "@/lib/route"
import { levelsOfBox, useZoom } from "@/lib/share"
import { formatBytes, formatShare, formatSpan, formatWhen, t } from "@/lib/text"
import { cn } from "@/lib/utils"
import type { AppInfo, BoxInfo, MetricsRange } from "@erf/contract/request.ts"
import { Charts, RangeSwitch } from "./Chart.tsx"
import { AppIcon, AppState, Section, Title, Waiting } from "./parts.tsx"
import { Share } from "./Share.tsx"

function Fact({ icon: Icon, name, children }: { icon: LucideIcon; name: string; children: ReactNode }) {
  return (
    <div>
      <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Icon className="size-3.5 shrink-0" aria-hidden />
        {name}
      </dt>
      <dd className="first-letter:uppercase">{children}</dd>
    </div>
  )
}

const COLUMNS = ["cpu", "memory", "disk"] as const
type Column = (typeof COLUMNS)[number]
const TITLES = { cpu: "use.processor", memory: "use.memory", disk: "use.disk" } as const
const show = (app: AppInfo, column: Column) => {
  const value = app[column]
  if (value === null) return ""
  return column === "cpu" ? formatShare(value) : formatBytes(value)
}

/** Behind each number, how much it is of the highest one. */
function WhatUsesIt({ box }: { box: BoxInfo }) {
  const [column, setColumn] = useState<Column>("memory")
  const apps = Object.entries(box.apps)
    .filter(([, app]) => isHere(app))
    .toSorted(([, a], [, b]) => (b[column] ?? -1) - (a[column] ?? -1))
  if (apps.length === 0) return null
  const highest = Math.max(...apps.map(([, app]) => app[column] ?? 0))
  return (
    <Section title={t("usage.apps")}>
      <table className="w-full table-fixed">
        <thead className="text-xs text-muted-foreground">
          <tr>
            <th className="w-[34%] pb-2 text-left font-normal sm:w-2/5">{t("space.app")}</th>
            {COLUMNS.map((one) => (
              <th key={one} aria-sort={one === column ? "descending" : undefined} className="pb-2 pl-2 text-right font-normal">
                <button
                  type="button"
                  className={cn("inline-flex items-center gap-1 rounded-md hover:text-foreground", one === column && "font-medium text-foreground")}
                  onClick={() => setColumn(one)}
                >
                  {one === column && <ArrowDown className="size-3" aria-hidden />}
                  {t(TITLES[one])}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y border-y">
          {apps.map(([id, app]) => (
            <tr key={id}>
              <th scope="row" className="py-2.5 text-left font-normal">
                <a href={links.app(id)} className="flex items-center gap-3 rounded-md font-medium underline-offset-3 hover:underline max-sm:text-sm">
                  <AppIcon app={app} isOff={!app.running && !app.busy} className="size-8 max-sm:hidden" />
                  <span className="line-clamp-2 min-w-0 break-words">{app.name}</span>
                </a>
              </th>
              {COLUMNS.map((one) => (
                <td key={one} className="py-2.5 pl-2 text-right text-sm tabular-nums">
                  {one === "memory" && !app.running ? (
                    <AppState app={app} />
                  ) : one === "disk" && app.disk !== null ? (
                    <a href={links.appSpace(id)} className="rounded-md underline decoration-input underline-offset-3 hover:decoration-current">
                      {show(app, one)}
                    </a>
                  ) : (
                    show(app, one)
                  )}
                  {one === column && (
                    <span className="mt-1 ml-auto block h-1 max-w-24 overflow-hidden rounded-full bg-accent" aria-hidden>
                      <span
                        className="ml-auto block h-full rounded-full bg-foreground"
                        style={{ width: `${highest > 0 ? ((app[one] ?? 0) / highest) * 100 : 0}%` }}
                      />
                    </span>
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </Section>
  )
}

type Props = { box: BoxInfo; boxName: string; range: MetricsRange; setRange: (range: MetricsRange) => void }

export function Usage({ box, boxName, range, setRange }: Props) {
  const { metrics } = useLive({ range })
  const mayLoad = may(box, "folders.manage")
  const { folders, hasFailed } = useFolders(box, mayLoad)
  // They are parts in the bars, which are as high as all their names together.
  const isLoading = mayLoad && !folders && !hasFailed
  const { health, lastBackup } = box
  const all = { box, boxName, folders, zoom: useZoom(box), page: links.usage }
  const [disk, memory] = [levelsOfBox({ ...all, what: "disk" }), levelsOfBox({ ...all, what: "memory" })]
  return (
    <div className="space-y-10">
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Title>{t("nav.usage")}</Title>
          <RangeSwitch range={range} setRange={setRange} />
        </div>
        {(health || lastBackup) && (
          <dl className="flex flex-wrap gap-x-8 gap-y-4 sm:gap-x-10">
            {health && (
              <Fact icon={UptimeIcon} name={t("usage.uptime")}>
                {formatSpan(health.bootedAt)}
              </Fact>
            )}
            {health?.temperature != null && (
              <Fact icon={TemperatureIcon} name={t("usage.temperature")}>
                {t("usage.degrees", { degrees: Math.round(health.temperature) })}
              </Fact>
            )}
            {lastBackup && (
              <Fact icon={BackupsIcon} name={t("usage.backup")}>
                {formatWhen(lastBackup)}
              </Fact>
            )}
          </dl>
        )}
        <Charts metrics={metrics} range={range} icons={{ cpu: ProcessorIcon, memory: MemoryIcon, network: TrafficIcon, disk: DiskIcon }} />
      </div>
      {(disk || memory) && (
        <Section title={t("space.title")}>
          <div className="grid gap-x-10 gap-y-8 pt-1 sm:grid-cols-2">
            {isLoading ? (
              [disk, memory].map((levels, i) => levels && <Waiting key={i} className="h-22 max-sm:h-30" />)
            ) : (
              <>
                {disk && <Share icon={DiskIcon} title={t("use.disk")} levels={disk} />}
                {memory && <Share icon={MemoryIcon} title={t("use.memory")} levels={memory} />}
              </>
            )}
          </div>
        </Section>
      )}
      {!isLoading && <WhatUsesIt box={box} />}
    </div>
  )
}
