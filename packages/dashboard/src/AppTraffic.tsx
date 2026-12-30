import { ChevronRight, type LucideIcon } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { get } from "@/lib/api"
import { AppsIcon, BlockedIcon, HomeIcon, InternetIcon } from "@/lib/icons"
import { may } from "@/lib/people"
import { links } from "@/lib/route"
import { formatClock, formatDayMonth, formatWhen, t } from "@/lib/text"
import { keyOf, type TrafficFilter, useTraffic } from "@/lib/traffic"
import { cn } from "@/lib/utils"
import {
  type AppInfo,
  type AppNetworkInfo,
  type BoxInfo,
  type Connection,
  type ConnectionPage,
  type Destination,
  type Egress,
  isOpenTo,
  namesOver,
  SOME_PLACES,
  type Traffic,
  type TrafficLine,
  withPlace,
} from "@erf/contract/request.ts"
import type { Send } from "./Devices.tsx"
import { WaitingRows } from "./parts.tsx"

const ICONS: Record<Destination["to"], LucideIcon> = { internet: InternetIcon, lan: HomeIcon, app: AppsIcon }

const nameOf = ({ id, name }: Destination) =>
  id === SOME_PLACES.discovery ? t("traffic.discovery") : id === SOME_PLACES.others ? t("traffic.others") : name

function Mark({ to, isAllowed }: { to: Destination["to"]; isAllowed: boolean }) {
  const Icon = isAllowed ? ICONS[to] : BlockedIcon
  return <Icon className={cn("size-4 shrink-0", isAllowed ? "text-muted-foreground" : "text-destructive")} aria-hidden />
}

export function Destinations({ destinations }: { destinations: Traffic[] }) {
  return (
    <ul className="divide-y">
      {destinations.map((one) => (
        <li key={`${one.to}/${one.id}/${one.isAllowed}`} className="flex items-center gap-3 py-2">
          <Mark {...one} />
          <div className="min-w-0 flex-1">
            <p className="text-sm [overflow-wrap:anywhere]">
              <bdi>{nameOf(one)}</bdi>
            </p>
            <p className="text-xs text-muted-foreground">
              {!one.isAllowed && <span className="text-destructive">{t("traffic.blocked")} </span>}
              {t("network.times", { count: one.times, when: formatWhen(one.last) })}
            </p>
          </div>
        </li>
      ))}
    </ul>
  )
}

function Times({ line }: { line: TrafficLine }) {
  const { app, to, id, isAllowed, day, last } = line
  const [page, setPage] = useState<ConnectionPage>()
  const path = `apps/${app}/connections?${new URLSearchParams({ to, id, day: String(day), isAllowed: String(isAllowed) })}`
  useEffect(() => void get<ConnectionPage>(path).then(setPage, () => setPage({ connections: [], hasOlder: false })), [path, last])
  if (!page) return <p role="status">{t("loading")}</p>
  if (page.connections.length === 0) return <p>{t("traffic.gone")}</p>
  const loadOlder = ({ time }: Connection) =>
    get<ConnectionPage>(`${path}&before=${time}`).then(
      ({ connections, hasOlder }) => setPage({ connections: [...page.connections, ...connections], hasOlder }),
      () => {},
    )
  return (
    <>
      <ol className="flex flex-wrap gap-x-5 gap-y-1 tabular-nums">
        {page.connections.map(({ time, port }) => (
          <li key={time}>
            {formatClock(time, true)}
            {port !== null && port !== line.port && ` ${t("traffic.connection", { port })}`}
          </li>
        ))}
      </ol>
      {page.hasOlder && (
        <Button variant="link" className="h-auto px-0 text-xs" onClick={() => void loadOlder(page.connections.at(-1)!)}>
          {t("traffic.older")}
        </Button>
      )}
    </>
  )
}

type ChangeProps = { line: TrafficLine; app: string; egress?: Egress; save: (change: Partial<Egress>) => void }

/** By what is chosen now, which can be something else than when the app tried. */
function Change({ line, app, egress, save }: ChangeProps) {
  const isOpen = egress ? isOpenTo(egress, line) : null
  if (!egress || isOpen === null) return null
  const label = isOpen ? "traffic.blockOne" : "traffic.allowOne"
  if (isOpen && line.to === "internet" && egress.internet.mode === "open") {
    return (
      <Button variant="outline" className="min-w-18" asChild>
        <a href={links.onlySites(line.app, line.id)} aria-label={t(label, { app, name: line.id })}>
          {t("traffic.block")}
        </a>
      </Button>
    )
  }
  const over = isOpen && line.to === "internet" ? namesOver(egress.internet.names, line.id) : []
  const isWider = over.some((name) => name !== line.id)
  return (
    <Button variant="outline" className="max-w-40 min-w-18" aria-label={t(label, { app, name: isWider ? over.join(", ") : nameOf(line) })} onClick={() => save(withPlace(egress, line, !isOpen))}>
      <span className="truncate">{isOpen ? (isWider ? t("traffic.blockWider", { name: over.join(", ") }) : t("traffic.block")) : t("network.allow")}</span>
    </Button>
  )
}

function Line({ line, app, isOfAll, ...change }: Omit<ChangeProps, "app"> & { app?: AppInfo; isOfAll: boolean }) {
  const [isOpen, setIsOpen] = useState(false)
  const { times, isAllowed, port, last } = line
  const canOpen = times > 1 && line.id !== SOME_PLACES.others
  const appName = app?.name ?? line.app
  const details = [
    !isAllowed && t("traffic.isBlocked"),
    port !== null && t("traffic.connection", { port }),
    times > 1 && t("traffic.times", { count: times }),
  ].filter(Boolean)
  const what = (
    <>
      <time className="w-14 shrink-0 whitespace-nowrap text-xs text-muted-foreground tabular-nums" dateTime={new Date(last * 1000).toISOString()}>
        {formatClock(last)}
      </time>
      <Mark {...line} />
      {isOfAll && <span className="w-28 shrink-0 truncate text-muted-foreground max-sm:hidden">{appName}</span>}
      <span className="min-w-0 flex-1">
        {isOfAll && <span className="block text-xs text-muted-foreground sm:hidden">{appName}</span>}
        <bdi className="block [overflow-wrap:anywhere]">{nameOf(line)}</bdi>
        {details.length > 0 && <span className={cn("block text-xs", isAllowed ? "text-muted-foreground" : "text-destructive")}>{details.join(" · ")}</span>}
      </span>
      {canOpen && <ChevronRight className={cn("size-4 shrink-0 text-muted-foreground", isOpen && "rotate-90")} aria-hidden />}
    </>
  )
  return (
    <li className="py-1.5 text-sm">
      <div className="flex items-center gap-3">
        {canOpen ? (
          <button type="button" className="flex min-h-10 min-w-0 flex-1 items-center gap-3 rounded-md text-left" aria-expanded={isOpen} onClick={() => setIsOpen(!isOpen)}>
            {what}
          </button>
        ) : (
          <div className="flex min-h-10 min-w-0 flex-1 items-center gap-3">{what}</div>
        )}
        <Change line={line} app={appName} {...change} />
      </div>
      {isOpen && (
        <div className="space-y-1 pt-1 pb-2 pl-17 text-xs text-muted-foreground">
          <Times line={line} />
        </div>
      )}
    </li>
  )
}

/** Asks for more before someone gets there; again after each page, as that can be too short to scroll. */
function More({ older, load }: { older: number; load: () => void }) {
  const end = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => entry?.isIntersecting && load(), { rootMargin: "400px" })
    observer.observe(end.current!)
    return () => observer.disconnect()
  }, [older, load])
  return (
    <p ref={end} role="status" className="text-sm text-muted-foreground">
      {t("loading")}
    </p>
  )
}

const dayOf = ({ last }: TrafficLine) => new Date(last * 1000).toDateString()

/** `id`: of one app, or null for all. */
export function TrafficLog({ id, box, send }: { id: string | null; box: BoxInfo; send: Send }) {
  const [filter, setFilter] = useState<TrafficFilter>({ isRefused: false, search: "" })
  const { page, older, isSearching, loadOlder, setEgress } = useTraffic(id, filter)
  if (page === null) return <p className="text-muted-foreground">{t("traffic.unknown")}</p>
  const lines = page?.lines ?? []
  const save = (app: string, egress: Egress) => (change: Partial<Egress>) =>
    void send(`apps/${app}/network`, { egress: change }, t("cant.network", { app: box.apps[app]?.name ?? app })).then(
      (isTaken) => isTaken && setEgress(app, { ...egress, ...change }),
    )
  const days = [...new Set(lines.map(dayOf))].map((day) => ({ day, lines: lines.filter((line) => dayOf(line) === day) }))
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <Input
          type="search"
          className="sm:w-64"
          aria-label={t("traffic.search")}
          placeholder={t("traffic.search")}
          value={filter.search}
          onChange={(e) => setFilter({ ...filter, search: e.target.value })}
        />
        <label className="flex items-center gap-2 text-sm">
          <Switch checked={filter.isRefused} onChange={(e) => setFilter({ ...filter, isRefused: e.target.checked })} />
          {t("traffic.onlyBlocked")}
        </label>
      </div>
      <div className={cn("space-y-5", isSearching && "opacity-60")} aria-busy={isSearching}>
        {days.map(({ day, lines }) => (
          <section key={day}>
            <h3 className="border-b pb-1.5 text-xs font-medium text-muted-foreground">{formatDayMonth(lines[0]!.last)}</h3>
            <ul className="divide-y">
              {lines.map((line) => {
                const egress = page?.egress[line.app]
                return <Line key={keyOf(line)} line={line} app={box.apps[line.app]} isOfAll={id === null} egress={egress} save={egress ? save(line.app, egress) : () => {}} />
              })}
            </ul>
          </section>
        ))}
        {!page && <WaitingRows count={6} />}
        {page && lines.length === 0 && older === null && !isSearching && (
          <p className="text-muted-foreground">{t(filter.search.trim() ? "traffic.nothingFound" : filter.isRefused ? "traffic.noneBlocked" : "traffic.none")}</p>
        )}
        {older !== null && <More older={older} load={loadOlder} />}
      </div>
      {page && older === null && <p className="text-xs text-muted-foreground">{t("traffic.text")}</p>}
    </div>
  )
}

type Props = { id: string; box: BoxInfo; network?: AppNetworkInfo; send: Send }

export function AppTraffic({ id, box, network, send }: Props) {
  return (
    <div className="max-w-3xl space-y-5">
      {may(box, "apps.network") && (
        <div className="min-h-(--control-height)">
          {network?.canChange && (
            <Button variant="outline" asChild>
              {network.now.egress.internet.mode === "open" ? (
                <a href={links.onlySites(id)}>{t("traffic.onlySites")}</a>
              ) : (
                <a href={links.appNetwork(id, "internet")}>{t("traffic.sites")}</a>
              )}
            </Button>
          )}
        </div>
      )}
      <TrafficLog id={id} box={box} send={send} />
    </div>
  )
}
