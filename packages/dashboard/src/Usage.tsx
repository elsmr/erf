import type { LucideIcon } from "lucide-react"
import type { ReactNode } from "react"
import { useFolders } from "@/lib/folders"
import { BackupsIcon, DiskIcon, MemoryIcon, ProcessorIcon, TemperatureIcon, TrafficIcon, UptimeIcon } from "@/lib/icons"
import { useLive } from "@/lib/live"
import { may } from "@/lib/people"
import { links } from "@/lib/route"
import { levelsOfBox, useZoom } from "@/lib/share"
import { formatSpan, formatWhen, t } from "@/lib/text"
import type { BoxInfo, MetricsRange } from "@erf/contract/request.ts"
import { Charts, RangeSwitch } from "./Chart.tsx"
import { Section, Title, Waiting } from "./parts.tsx"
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

type Props = { box: BoxInfo; boxName: string; range: MetricsRange; setRange: (range: MetricsRange) => void }

export function Usage({ box, boxName, range, setRange }: Props) {
  const { metrics } = useLive({ range })
  // They are parts in the bars, and there is a name below for each.
  const { folders, isLoading } = useFolders(box, may(box, "folders.manage"))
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
        <Charts metrics={metrics} range={range} icons={{ cpu: ProcessorIcon, memory: MemoryIcon, network: TrafficIcon, disk: DiskIcon }} hasPages />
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
    </div>
  )
}
