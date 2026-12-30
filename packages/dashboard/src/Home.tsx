import { ChevronDown, ChevronRight, CircleAlert, Globe, Plus } from "lucide-react"
import type { LucideIcon } from "lucide-react"
import { type ReactNode, ViewTransition } from "react"
import { Button } from "@/components/ui/button"
import { appUrl, isHere } from "@/lib/app"
import { AppsIcon, BackupsIcon, DiskIcon, MemoryIcon, ProcessorIcon, TemperatureIcon, UptimeIcon } from "@/lib/icons"
import { useLive } from "@/lib/live"
import { ceilingFor, lastOf, pathFor } from "@/lib/metrics"
import { may } from "@/lib/people"
import { design, links } from "@/lib/route"
import { formatBytes, formatShare, formatSpan, formatWhen, t } from "@/lib/text"
import { cn } from "@/lib/utils"
import type { AppInfo, BoxInfo, Notice } from "@erf/contract/request.ts"
import { Notices } from "./Notices.tsx"
import { AppState, Offline, Title } from "./parts.tsx"

type Entry = [id: string, app: AppInfo]
type CardProps = { id: string; app: AppInfo; box: BoxInfo }

const isReady = (app: AppInfo) => app.enabled && app.running && app.healthy !== false && !app.busy
/** An app that can't open now has a page that says why. */
const mainLink = (id: string, app: AppInfo) => (isReady(app) ? appUrl(app) : links.app(id))

/** The app's icon, on its own colours. */
function Picture({ app, className, icon, glow }: { app: AppInfo; className: string; icon: string; glow: string }) {
  return (
    <span
      className={cn("relative grid shrink-0 place-items-center overflow-hidden bg-logo", !app.running && !app.busy && "opacity-50 grayscale", className)}
      aria-hidden
    >
      <img src={app.icon} alt="" className={cn("absolute size-full scale-150 object-cover blur-2xl saturate-150", glow)} />
      <img src={app.icon} alt="" className={cn("relative object-contain", icon)} />
    </span>
  )
}

/** For who may only use the apps, the same page has nothing to manage. */
function Manage({ id, app, box, className }: CardProps & { className?: string }) {
  const canManage = may(box, "apps.run")
  return (
    <a href={links.app(id)} aria-label={t(canManage ? "home.manageOne" : "home.detailsOne", { app: app.name })} className={className}>
      {t(canManage ? "home.manage" : "home.details")}
    </a>
  )
}

function OpenToEveryone({ app, className }: { app: AppInfo; className?: string }) {
  if (app.exposure !== "public" && app.exposure !== "whole") return null
  return (
    <span className={cn("inline-flex items-center gap-1 text-xs", className)}>
      <Globe className="size-3.5 shrink-0" aria-hidden />
      {t(app.exposure === "whole" ? "home.whole" : "home.public")}
    </span>
  )
}

/** A: as on a phone. Only says something when there is something. */
function LauncherApp({ id, app, box }: CardProps) {
  return (
    <li className="flex flex-col items-center text-center">
      <a href={mainLink(id, app)} className="group flex w-full flex-col items-center gap-2.5 rounded-lg">
        <Picture
          app={app}
          className="size-22 rounded-xl transition-transform group-hover:scale-105 sm:size-26"
          icon="size-14 sm:size-16"
          glow="opacity-35"
        />
        <span className="line-clamp-2 max-w-full text-sm font-medium break-words sm:text-base">{app.name}</span>
      </a>
      <div className="text-xs">{!isReady(app) && <AppState app={app} />}</div>
      <OpenToEveryone app={app} className="text-warning [&>svg]:hidden" />
      <Manage id={id} app={app} box={box} className="rounded-md px-3 py-2 text-xs text-muted-foreground underline-offset-3 hover:text-foreground hover:underline" />
    </li>
  )
}

/** B: a cover in the colours of the app, what it uses now, and two buttons. */
function CoverApp({ id, app, box }: CardProps) {
  return (
    <li className="relative flex flex-col overflow-hidden rounded-lg border bg-card hover:border-input">
      <Picture app={app} className="h-24 bg-accent sm:h-32" icon="size-14 rounded-lg bg-logo p-2 sm:size-17" glow="opacity-90" />
      <div className="flex flex-1 flex-col gap-3 p-3 sm:p-4">
        <div className="flex-1">
          <p className="line-clamp-2 font-medium break-words">{app.name}</p>
          <div className="text-xs text-muted-foreground tabular-nums">
            {isReady(app) ? app.memory !== null && t("home.usesMemory", { size: formatBytes(app.memory) }) : <AppState app={app} />}
          </div>
          <OpenToEveryone app={app} className="text-warning max-sm:[&>svg]:hidden" />
        </div>
        <div className="flex gap-1.5">
          {isReady(app) && (
            <Button variant="outline" className="min-w-0 flex-1 px-0" asChild>
              {/* Stretched over the card; the other button sits above it. */}
              <a href={appUrl(app)} aria-label={t("home.open", { app: app.name })} className="after:absolute after:inset-0">
                {t("app.open")}
              </a>
            </Button>
          )}
          <Button variant={isReady(app) ? "ghost" : "outline"} className={cn("min-w-0 flex-1 px-0", isReady(app) ? "relative" : "after:absolute after:inset-0")} asChild>
            <Manage id={id} app={app} box={box} />
          </Button>
        </div>
      </div>
    </li>
  )
}

const dotOf = (app: AppInfo) => (app.healthy === false ? "bg-destructive" : app.running ? "bg-series-3" : "border border-input")

/** C: what it is, and how it is doing. */
function StatusApp({ id, app, box }: CardProps) {
  return (
    <li className="relative flex min-h-28 overflow-hidden rounded-lg border bg-card hover:border-input">
      <Picture app={app} className="w-24" icon="size-14" glow="opacity-50" />
      <div className="flex min-w-0 flex-1 flex-col p-3 pl-4">
        <a href={mainLink(id, app)} className="line-clamp-2 font-medium break-words after:absolute after:inset-0">
          {app.name}
        </a>
        <p className="line-clamp-1 text-xs text-muted-foreground">{app.description}</p>
        <OpenToEveryone app={app} className="mt-1 text-warning" />
        <div className="mt-auto flex items-end justify-between gap-2 pt-1.5 text-xs">
          <div className="flex items-center gap-1.5 py-1">
            {!app.busy && <span className={cn("size-2 shrink-0 rounded-full", dotOf(app))} aria-hidden />}
            <AppState app={app} />
          </div>
          <Manage id={id} app={app} box={box} className="relative -mr-1 rounded-md bg-muted px-2.5 py-1 font-medium hover:bg-accent" />
        </div>
      </div>
    </li>
  )
}

function Fact({ icon: Icon, name, children }: { icon: LucideIcon; name: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Icon className="size-3.5 shrink-0" aria-hidden />
        {name}
      </dt>
      <dd className="font-medium tabular-nums first-letter:uppercase">{children}</dd>
    </div>
  )
}

function Meter({ used, total }: { used: number; total: number }) {
  const share = total > 0 ? used / total : 0
  return (
    <div className="h-1.5 overflow-hidden rounded-full bg-accent" aria-hidden>
      <div className={cn("h-full rounded-full", share > 0.9 ? "bg-destructive" : "bg-series-1")} style={{ width: `${share * 100}%` }} />
    </div>
  )
}

/** What there is of these, from what the box says; an older one says less. */
const factsOf = ({ capacity, health, lastBackup }: BoxInfo) => [
  ...(capacity ? [{ icon: DiskIcon, name: t("use.disk"), text: t("home.free", { size: formatBytes(capacity.diskFree) }), used: capacity.disk - capacity.diskFree, total: capacity.disk }] : []),
  ...(capacity?.memoryFree === undefined ? [] : [{ icon: MemoryIcon, name: t("use.memory"), text: t("home.free", { size: formatBytes(capacity.memoryFree) }), used: capacity.memory - capacity.memoryFree, total: capacity.memory }]),
  ...(health?.temperature == null ? [] : [{ icon: TemperatureIcon, name: t("overview.temperature"), text: t("overview.degrees", { degrees: Math.round(health.temperature) }) }]),
  ...(health ? [{ icon: UptimeIcon, name: t("overview.uptime"), text: formatSpan(health.bootedAt) }] : []),
  ...(lastBackup ? [{ icon: BackupsIcon, name: t("overview.backup"), text: formatWhen(lastBackup) }] : []),
]

/** With the name of the page that has all of it. */
function Numbers({ children }: { children: ReactNode }) {
  return (
    <section className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-heading text-lg font-medium">{t(`nav.overview.${design}`)}</h2>
        <a href={links.overview} className="-mr-1 inline-flex items-center gap-1 rounded-md p-1 text-sm text-muted-foreground hover:text-foreground">
          {t("home.more")}
          <ChevronRight className="size-4" aria-hidden />
        </a>
      </div>
      {children}
    </section>
  )
}

function PlainNumbers({ box }: { box: BoxInfo }) {
  return (
    <Numbers>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-4 rounded-lg border bg-card p-4 empty:hidden sm:flex sm:flex-wrap sm:justify-between sm:px-6">
        {factsOf(box).map(({ icon, name, text }) => (
          <Fact key={name} icon={icon} name={name}>
            {text}
          </Fact>
        ))}
      </dl>
    </Numbers>
  )
}

function Small({ icon, name, value, children }: { icon: LucideIcon; name: string; value: string; children: ReactNode }) {
  return (
    <dl className="flex flex-col justify-between gap-3 rounded-lg border bg-card p-4">
      <Fact icon={icon} name={name}>
        {value}
      </Fact>
      {children}
    </dl>
  )
}

function Line({ values, unit }: { values: (number | null)[]; unit: "share" | "bytes" }) {
  const top = ceilingFor(Math.max(0, ...values.map((value) => value ?? 0)), unit)
  return (
    <svg viewBox="0 0 1 1" preserveAspectRatio="none" className="h-10 w-full" aria-hidden>
      <path d={pathFor(values, top, true)} className="fill-accent" />
      <path d={pathFor(values, top, false)} fill="none" strokeWidth="1.5" vectorEffect="non-scaling-stroke" className="stroke-series-1" />
    </svg>
  )
}

function DrawnNumbers({ box: { capacity } }: { box: BoxInfo }) {
  const { metrics } = useLive({ range: "day" })
  const [cpu, memory] = [lastOf(metrics?.cpu ?? []), lastOf(metrics?.memory ?? [])]
  return (
    <Numbers>
      <div className="grid gap-3 sm:grid-cols-3">
        <Small icon={ProcessorIcon} name={t("use.processor")} value={cpu === null ? "–" : formatShare(cpu)}>
          <Line values={metrics?.cpu ?? []} unit="share" />
        </Small>
        <Small icon={MemoryIcon} name={t("use.memory")} value={memory === null ? "–" : formatBytes(memory)}>
          <Line values={metrics?.memory ?? []} unit="bytes" />
        </Small>
        {capacity && (
          <Small icon={DiskIcon} name={t("use.disk")} value={t("home.free", { size: formatBytes(capacity.diskFree) })}>
            <Meter used={capacity.disk - capacity.diskFree} total={capacity.disk} />
          </Small>
        )}
      </div>
    </Numbers>
  )
}

function ListedNumbers({ box }: { box: BoxInfo }) {
  return (
    <Numbers>
      <dl className="space-y-4">
        {factsOf(box).map(({ icon: Icon, name, text, used, total }) => (
          <div key={name} className="space-y-1.5">
            <div className="flex items-center justify-between gap-3 text-sm">
              <dt className="flex items-center gap-2 text-muted-foreground">
                <Icon className="size-4 shrink-0" aria-hidden />
                {name}
              </dt>
              <dd className="text-right font-medium tabular-nums first-letter:uppercase">{text}</dd>
            </div>
            {used !== undefined && total !== undefined && <Meter used={used} total={total} />}
          </div>
        ))}
      </dl>
    </Numbers>
  )
}

/** Nothing on the box yet. */
function NoApps({ apps, canInstall, boxName, add }: { apps: Entry[]; canInstall: boolean; boxName: string; add: () => void }) {
  const isChoice = canInstall && apps.length > 0
  return (
    <div className="flex flex-col items-center gap-7 rounded-lg border bg-card px-4 py-10 text-center sm:py-14">
      {isChoice ? (
        <ul className="flex flex-wrap justify-center gap-x-4 gap-y-5 sm:gap-x-7">
          {apps.slice(0, 6).map(([id, app]) => (
            <li key={id} className="w-24">
              <a href={links.app(id)} className="group flex flex-col items-center gap-2 rounded-lg">
                <Picture app={{ ...app, running: true }} className="size-18 rounded-xl transition-transform group-hover:scale-105" icon="size-11" glow="opacity-35" />
                <span className="line-clamp-2 max-w-full text-xs break-words">{app.name}</span>
              </a>
            </li>
          ))}
        </ul>
      ) : (
        <AppsIcon className="size-12 text-muted-foreground" aria-hidden />
      )}
      {isChoice ? (
        <div className="space-y-4">
          <Title>{t("home.first")}</Title>
          <Button onClick={add}>
            <Plus />
            {t("home.first.all")}
          </Button>
        </div>
      ) : (
        <p className="text-muted-foreground">{canInstall ? t("home.noCatalog", { box: boxName }) : t("home.first.ask")}</p>
      )}
    </div>
  )
}

type Props = {
  box: BoxInfo
  boxName: string
  notices: Notice[]
  /** There is something that only an Admin can solve. */
  needsAdmin: boolean
  isOffline: boolean
  dismiss: (id: string) => void
  /** Opens the list of what there is. */
  add: () => void
}

/** All in one line until someone opens it: only in A. */
function Messages({ notices, box, boxName, needsAdmin, dismiss }: Omit<Props, "isOffline" | "add">) {
  const needs = notices.filter(({ level }) => level !== "info").length
  if (notices.length === 0 && !needsAdmin) return null
  const list = <Notices notices={notices} box={box} boxName={boxName} dismiss={dismiss} />
  return (
    <div className="space-y-3">
      {needsAdmin && (
        <p className="flex items-center gap-3 rounded-lg border px-4 py-2.5 text-sm">
          <CircleAlert className="size-4 shrink-0 text-warning" aria-hidden />
          {t("home.admin", { box: boxName })}
        </p>
      )}
      {design === "a" && needs > 1 ? (
        <details className="group/all">
          <summary className="flex cursor-pointer list-none items-center gap-3 rounded-lg bg-destructive-soft px-4 py-2.5 text-sm font-medium [&::-webkit-details-marker]:hidden">
            <CircleAlert className="size-4 shrink-0 text-destructive" aria-hidden />
            <span className="min-w-0 flex-1">{t("home.needs", { box: boxName, count: needs })}</span>
            <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform group-open/all:rotate-180" aria-hidden />
          </summary>
          <div className="pt-2">{list}</div>
        </details>
      ) : (
        list
      )}
    </div>
  )
}

export function Home({ isOffline, add, ...rest }: Props) {
  const { box, boxName } = rest
  const all = Object.entries(box.apps)
  const here = all.filter(([, app]) => isHere(app))
  const canInstall = may(box, "apps.install")
  const canAdd = canInstall && all.length > 0
  const isFirst = here.length === 0
  const top = isOffline ? <Offline boxName={boxName} isUpdating={box.updates?.installing != null} /> : <Messages {...rest} />
  const empty = <NoApps apps={all} canInstall={canInstall} boxName={boxName} add={add} />
  const list = (Card: typeof CoverApp, className: string, last?: ReactNode) => (
    <ul aria-label={t("palette.apps")} className={cn("grid", className)}>
      {here.map(([id, app]) => (
        <ViewTransition key={id} enter="grow" exit="shrink">
          <Card id={id} app={app} box={box} />
        </ViewTransition>
      ))}
      {canAdd && last}
    </ul>
  )
  const hidden = !isFirst && !isOffline && (
    <div className="sr-only">
      <Title>{t("home.apps")}</Title>
    </div>
  )

  if (design === "b") {
    return (
      <div className="space-y-10">
        <div className="space-y-5">
          {top}
          {!isFirst && (
            <div className="flex items-center justify-between gap-4">
              {isOffline ? <span /> : <Title>{t("home.apps")}</Title>}
              {canAdd && (
                <Button variant="outline" onClick={add}>
                  <Plus />
                  {t("home.add")}
                </Button>
              )}
            </div>
          )}
          {isFirst ? empty : list(CoverApp, "grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4 lg:grid-cols-4")}
        </div>
        <DrawnNumbers box={box} />
      </div>
    )
  }

  if (design === "c") {
    const addCard = (
      <li>
        <button type="button" onClick={add} className="flex min-h-28 w-full cursor-pointer items-center justify-center gap-2 rounded-lg border border-dashed border-input text-sm font-medium hover:bg-muted">
          <Plus className="size-4" aria-hidden />
          {t("home.add")}
        </button>
      </li>
    )
    return (
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_17rem] lg:grid-rows-[auto_1fr] lg:gap-x-10">
        {hidden}
        <div className="empty:hidden lg:col-start-2">{top}</div>
        <div className="lg:col-start-1 lg:row-span-2 lg:row-start-1">{isFirst ? empty : list(StatusApp, "gap-3 sm:grid-cols-2", addCard)}</div>
        <div className="lg:col-start-2">
          <ListedNumbers box={box} />
        </div>
      </div>
    )
  }

  const addIcon = (
    <li className="flex flex-col items-center">
      <button type="button" onClick={add} className="group flex cursor-pointer flex-col items-center gap-2.5 rounded-lg text-sm font-medium sm:text-base">
        <span className="grid size-22 place-items-center rounded-xl border border-dashed border-input group-hover:bg-muted sm:size-26">
          <Plus className="size-7 text-muted-foreground" aria-hidden />
        </span>
        {t("home.add")}
      </button>
    </li>
  )
  return (
    <div className="space-y-10 sm:space-y-12">
      {hidden}
      <div className="space-y-8">
        {top}
        {isFirst ? empty : list(LauncherApp, "grid-cols-3 gap-x-3 gap-y-5 sm:grid-cols-4 sm:gap-y-7 lg:grid-cols-6", addIcon)}
      </div>
      <PlainNumbers box={box} />
    </div>
  )
}

const TRIES = { fine: "As usual", one: "1 app", many: "20 apps", first: "No apps", attention: "Trouble", update: "An update", member: "A member", membertrouble: "A member, trouble" }

/** Only for choosing one: it goes when that is done. */
export function DesignBar() {
  const params = new URLSearchParams(location.search)
  const to = (change: Record<string, string>) => `/?${new URLSearchParams({ ...Object.fromEntries(params), ...change })}`
  return (
    <div className="fixed bottom-3 left-1/2 z-30 flex -translate-x-1/2 items-center gap-1 rounded-xl border bg-popover p-1.5 text-sm shadow-lg print:hidden">
      {(["a", "b", "c"] as const).map((one) => (
        <a
          key={one}
          href={`${to({ design: one })}${location.hash}`}
          aria-current={one === design ? "true" : undefined}
          className="rounded-md px-3.5 py-1.5 font-medium text-muted-foreground uppercase hover:text-foreground aria-[current]:bg-primary aria-[current]:text-primary-foreground"
        >
          {one}
        </a>
      ))}
      <select
        aria-label="Situation"
        className="ml-1 rounded-md border border-input bg-popover px-2 py-1.5"
        value={params.get("mock") ?? "fine"}
        onChange={(e) => location.assign(to({ mock: e.target.value }))}
      >
        {Object.entries(TRIES).map(([mock, name]) => (
          <option key={mock} value={mock}>
            {name}
          </option>
        ))}
      </select>
    </div>
  )
}
