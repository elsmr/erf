import type { LucideIcon } from "lucide-react"
import { useCallback, useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { get } from "@/lib/api"
import { AppsIcon, BlockedIcon, HomeIcon, InternetIcon } from "@/lib/icons"
import { may } from "@/lib/people"
import { links } from "@/lib/route"
import { useDestinations } from "@/lib/traffic"
import { formatBytes, formatClock, formatDayMonth, formatWhen, t } from "@/lib/text"
import { cn } from "@/lib/utils"
import type { BoxInfo, Connection, ConnectionPage, Destination, Traffic } from "../../server/request.ts"
import { Segments } from "./parts.tsx"

const ICONS: Record<Destination["to"], LucideIcon> = { internet: InternetIcon, lan: HomeIcon, app: AppsIcon }
const PARTS = { internet: "internet", lan: "lan", app: "apps" } as const

function Mark({ to, isAllowed }: { to: Destination["to"]; isAllowed: boolean }) {
  const Icon = isAllowed ? ICONS[to] : BlockedIcon
  return <Icon className={cn("size-4 shrink-0", isAllowed ? "text-muted-foreground" : "text-destructive")} aria-hidden />
}

type ListProps = { id: string; box: BoxInfo; destinations: Traffic[]; isShort?: boolean }

export function Destinations({ id, box, destinations, isShort = false }: ListProps) {
  return (
    <ul className={cn("divide-y", !isShort && "border-y")}>
      {destinations.map((one) => (
        <li key={`${one.to}/${one.id}/${one.isAllowed}`} className={cn("flex items-center gap-3", isShort ? "py-2" : "min-h-13 py-2.5")}>
          <Mark {...one} />
          <div className="min-w-0 flex-1">
            <p className={cn("[overflow-wrap:anywhere]", isShort ? "text-sm" : "font-medium")}>{one.name}</p>
            <p className="text-xs text-muted-foreground">
              {!one.isAllowed && <span className="text-destructive">{t("traffic.blocked")} </span>}
              {t("network.times", { count: one.times, when: formatWhen(one.last) })}
            </p>
          </div>
          {one.isAllowed
            ? one.sent + one.received > 0 && (
                <p className="text-right text-xs whitespace-nowrap text-muted-foreground tabular-nums">
                  <span className="block">{t("traffic.received", { size: formatBytes(one.received) })}</span>
                  <span className="block">{t("traffic.sent", { size: formatBytes(one.sent) })}</span>
                </p>
              )
            : !isShort &&
              may(box, "apps.network") && (
                <Button variant="outline" asChild>
                  <a href={links.appNetwork(id, PARTS[one.to])} aria-label={t("traffic.changeOne", { name: one.name })}>
                    {t("traffic.change")}
                  </a>
                </Button>
              )}
        </li>
      ))}
    </ul>
  )
}

function Connections({ id, isBlocked }: { id: string; isBlocked: boolean }) {
  const [page, setPage] = useState<ConnectionPage>()
  const ask = useCallback(
    (before?: Connection) =>
      get<ConnectionPage>(
        `apps/${id}/connections?${new URLSearchParams({ ...(isBlocked && { blocked: "1" }), ...(before && { before: before.key }) })}`,
      ),
    [id, isBlocked],
  )
  useEffect(() => void ask().then(setPage, () => setPage({ connections: [], hasOlder: false })), [ask])
  if (!page) return <p role="status">{t("loading")}</p>
  if (page.connections.length === 0) return <p className="text-muted-foreground">{t(isBlocked ? "traffic.noneBlocked" : "traffic.none")}</p>
  const what = ({ kind, isAllowed, port }: Connection) => {
    if (!isAllowed) return t("traffic.blocked")
    return kind === "lookup" ? t("traffic.lookup") : t("traffic.connection", { port: port ?? "" })
  }
  // A new day gets a line of its own, so that the clock is enough on the others.
  const day = ({ time }: Connection) => new Date(time * 1000).toDateString()
  return (
    <div className="space-y-3">
      <ol className="divide-y border-y text-sm">
        {page.connections.map((one, i) => (
          <li key={one.key} className="flex items-center gap-3 py-2">
            <time className="w-16 shrink-0 text-xs text-muted-foreground tabular-nums" dateTime={new Date(one.time * 1000).toISOString()}>
              {i === 0 || day(one) !== day(page.connections[i - 1]!) ? (
                <span className="block font-medium text-foreground">{formatDayMonth(one.time)}</span>
              ) : null}
              {formatClock(one.time)}
            </time>
            <Mark {...one} />
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
              {one.name}
              {one.address && one.address !== one.name && <span className="ml-2 font-mono text-xs text-muted-foreground max-sm:hidden">{one.address}</span>}
            </span>
            <span className={cn("text-right text-xs", one.isAllowed ? "text-muted-foreground" : "text-destructive")}>{what(one)}</span>
          </li>
        ))}
      </ol>
      {page.hasOlder && (
        <Button
          variant="outline"
          onClick={() =>
            void ask(page.connections.at(-1)).then(
              (older) => setPage({ connections: [...page.connections, ...older.connections], hasOlder: older.hasOlder }),
              () => {},
            )
          }
        >
          {t("traffic.older")}
        </Button>
      )}
    </div>
  )
}

const VIEWS = ["where", "blocked", "each"] as const

export function AppTraffic({ id, box }: { id: string; box: BoxInfo }) {
  const destinations = useDestinations(id)
  const [view, setView] = useState<(typeof VIEWS)[number]>("where")
  if (destinations === null) return <p className="text-muted-foreground">{t("traffic.unknown")}</p>
  if (!destinations) return <p role="status">{t("loading")}</p>
  const blocked = destinations.filter(({ isAllowed }) => !isAllowed)
  return (
    <div className="max-w-3xl space-y-5">
      <Segments
        label={t("traffic.view")}
        options={VIEWS.map((value) => ({
          value,
          label: (
            <>
              {t(`traffic.view.${value}`)}
              {value === "blocked" && blocked.length > 0 && <span className="tabular-nums"> {blocked.length}</span>}
            </>
          ),
        }))}
        value={view}
        set={setView}
      />
      {view === "each" ? (
        <Connections id={id} isBlocked={false} />
      ) : (view === "blocked" ? blocked : destinations).length === 0 ? (
        <p className="text-muted-foreground">{t(view === "blocked" ? "traffic.noneBlocked" : "traffic.none")}</p>
      ) : (
        <Destinations id={id} box={box} destinations={view === "blocked" ? blocked : destinations} />
      )}
      <p className="text-xs text-muted-foreground">{t("traffic.text")}</p>
    </div>
  )
}
