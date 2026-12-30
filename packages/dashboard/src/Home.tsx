import type { LucideIcon } from "lucide-react"
import { ChevronLeft, ChevronRight, Ellipsis, Hourglass, LoaderCircle, Pause, Plus, TriangleAlert } from "lucide-react"
import { type KeyboardEvent, type ReactNode, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, ViewTransition } from "react"
import { Button } from "@/components/ui/button"
import { appUrl, isHere } from "@/lib/app"
import { AppsIcon, DiskIcon, InternetIcon, MemoryIcon, ProcessorIcon } from "@/lib/icons"
import { useLive } from "@/lib/live"
import { ceilingFor, lastOf, pathFor } from "@/lib/metrics"
import { may } from "@/lib/people"
import { links } from "@/lib/route"
import { formatBytes, formatShare, formatWhen, t } from "@/lib/text"
import { cn } from "@/lib/utils"
import type { AppInfo, BoxInfo, Notice } from "@erf/contract/request.ts"
import { Notices } from "./Notices.tsx"
import { AppIcon, Offline, Squircle, stateOf, Title } from "./parts.tsx"

type Entry = [id: string, app: AppInfo]

const isReady = (app: AppInfo) => app.enabled && app.running && app.healthy !== false && !app.busy

const SIGNS: Partial<Record<ReturnType<typeof stateOf>, { icon: LucideIcon; look: string }>> = {
  "app.notAnswering": { icon: TriangleAlert, look: "bg-destructive-fill text-destructive-foreground" },
  "app.waitsFor": { icon: Hourglass, look: "bg-warning-soft text-warning" },
  "app.stopped": { icon: Pause, look: "bg-accent [&>svg]:size-3.5 [&>svg]:fill-current" },
}

type SignProps = { icon: LucideIcon; look: string; text: string; isBusy?: boolean }

function Sign({ icon: Icon, look, text, isBusy = false }: SignProps) {
  return (
    <span title={text} className={cn("grid size-7 place-items-center rounded-full ring-2 ring-background", look)} aria-hidden>
      <Icon className={cn("size-4", isBusy && "animate-spin")} />
    </span>
  )
}

/** Only what is not as usual, for someone who sees it and for someone who hears it. */
function signsOf(app: AppInfo): SignProps[] {
  const state = stateOf(app)
  const sign = app.busy ? { icon: LoaderCircle, look: "bg-accent", isBusy: true } : SIGNS[state]
  const isWhole = app.exposure === "whole"
  return [
    ...(sign ? [{ ...sign, text: t(state) }] : []),
    ...(isWhole || app.exposure === "public"
      ? [{ icon: InternetIcon, look: "bg-warning-soft text-warning", text: t(isWhole ? "home.isWhole" : "home.isPublic") }]
      : []),
  ]
}

type TileProps = { name: string; signs?: SignProps[]; children: ReactNode }

/** What is in each of them, whatever it does when someone clicks on it. */
function Tile({ name, signs = [], children }: TileProps) {
  return (
    <>
      <span className="relative size-(--tile) transition-transform group-hover:scale-105">
        {children}
        <span className="absolute -right-1.5 -bottom-1.5 flex gap-1">
          {signs.map((sign) => (
            <Sign key={sign.text} {...sign} />
          ))}
        </span>
      </span>
      <span className="line-clamp-2 max-w-full text-sm font-medium break-words sm:text-base">{name}</span>
      {signs.length > 0 && (
        // Not role="status": that would leave the words out of the link's name.
        <span className="sr-only" aria-live={signs.some(({ isBusy }) => isBusy) ? "polite" : undefined}>
          {signs.map(({ text }) => text).join(", ")}
        </span>
      )}
    </>
  )
}
const TILE = "group flex w-full cursor-pointer flex-col items-center gap-2.5 rounded-lg text-center"

function AppTile({ id, app }: { id: string; app: AppInfo }) {
  return (
    <li className="group/app relative">
      {/* The page of one that can't open says why. */}
      <a href={isReady(app) ? appUrl(app) : links.app(id)} className={TILE}>
        <Tile name={app.name} signs={signsOf(app)}>
          <AppIcon app={app} isOff={!app.running && !app.busy} className="size-full" />
        </Tile>
      </a>
      <a
        href={links.app(id)}
        aria-label={t("home.manage", { app: app.name })}
        title={t("home.manage", { app: app.name })}
        // Larger than it looks, for a finger. Where there can be one, it never hides.
        className="group/manage absolute -top-3.5 left-[calc(50%+var(--tile)/2-1.875rem)] grid size-11 place-items-center rounded-full transition-opacity group-hover/app:opacity-100 group-has-focus-visible/app:opacity-100 not-any-pointer-coarse:opacity-0"
      >
        <span className="grid size-6 place-items-center rounded-full border bg-popover text-muted-foreground group-hover/manage:bg-accent group-hover/manage:text-foreground">
          <Ellipsis className="size-4" aria-hidden />
        </span>
      </a>
    </li>
  )
}

const isBad = (app: AppInfo) => ["app.notAnswering", "app.waitsFor"].includes(stateOf(app))

/** Six by two, four by three, or on a phone three by four: an app is on the same page everywhere. */
const PER_PAGE = 12
/** For coming back from an app, which can be another site. */
const PAGE_KEY = "homePage"

type DotProps = { apps: Entry[]; label: string; isCurrent: boolean; show: () => void }

/** Of one page. It is another shape when something is wrong with an app there. */
function Dot({ apps, label, isCurrent, show }: DotProps) {
  const wrong = apps.flatMap(([, app]) => (isBad(app) ? [t("home.wrong", { app: app.name, state: t(stateOf(app)) })] : [])).join(", ")
  return (
    <button
      type="button"
      aria-label={[label, wrong].filter(Boolean).join(". ")}
      aria-current={isCurrent ? "page" : undefined}
      title={wrong || undefined}
      onClick={show}
      className="group/dot grid size-8 cursor-pointer place-items-center rounded-full aria-[current]:text-foreground pointer-coarse:h-11"
    >
      {wrong ? (
        <span className={cn("grid size-6 place-items-center rounded-full text-destructive", isCurrent && "bg-destructive-soft")}>
          <TriangleAlert className="size-4" aria-hidden />
        </span>
      ) : (
        <span className={cn("size-2 rounded-full", isCurrent ? "bg-foreground" : "bg-input/50 group-hover/dot:bg-input")} />
      )}
    </button>
  )
}

/** Pages next to each other, as on a tablet. The browser moves them; this only says where to. */
function Apps({ apps, add }: { apps: Entry[]; add?: () => void }) {
  const scroller = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState(() => Number(sessionStorage.getItem(PAGE_KEY)))
  const pages = Array.from({ length: Math.ceil(apps.length / PER_PAGE) }, (_, i) => apps.slice(i * PER_PAGE, (i + 1) * PER_PAGE))
  const last = pages.length - 1
  const page = Math.min(at, last)
  const hasPages = last > 0
  const isLastFull = pages[last]?.length === PER_PAGE
  // A block: what `scrollTo` returns, a promise in a new Chrome, is not for an effect.
  const show = (i: number, behavior?: ScrollBehavior) => {
    scroller.current?.scrollTo({ left: i * scroller.current.clientWidth, behavior })
  }
  const stay = useEffectEvent(() => show(page, "instant"))
  useLayoutEffect(() => {
    stay()
    // Not every browser stays on the page when that gets another width.
    const onResize = () => stay()
    window.addEventListener("resize", onResize)
    return () => window.removeEventListener("resize", onResize)
  }, [])
  useEffect(() => sessionStorage.setItem(PAGE_KEY, `${page}`), [page])

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
    const tiles = [...e.currentTarget.querySelectorAll("li")]
    const tile = tiles.findIndex((one) => one.contains(e.target as Node))
    const columns = getComputedStyle(e.currentTarget.querySelector("ul")!).gridTemplateColumns.split(" ").length
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns }[e.key]
    const next = step && tiles[tile + step]
    // Up and down stay on the page.
    if (!next || (Math.abs(step) > 1 && next.parentElement !== tiles[tile]!.parentElement)) return
    e.preventDefault()
    next.querySelector<HTMLElement>("a, button")?.focus()
  }
  const arrow = (to: number, Icon: LucideIcon, side: string) =>
    to >= 0 && to <= last && (
      // Only for a mouse: the dots and the keys do the same.
      <button
        type="button"
        tabIndex={-1}
        aria-hidden
        onClick={() => show(to)}
        className={cn(
          "absolute top-1/2 grid size-9 -translate-y-1/2 cursor-pointer place-items-center rounded-full border bg-popover text-muted-foreground opacity-0 transition-opacity group-hover/pages:opacity-100 hover:bg-accent hover:text-foreground any-pointer-coarse:hidden",
          side,
        )}
      >
        <Icon className="size-4" />
      </button>
    )
  return (
    // Wider and higher than the tiles, so that what sticks out of them isn't cut off.
    <div className="-mt-4">
      <div className="group/pages relative -mx-4 sm:-mx-6">
        <div
          ref={scroller}
          // Firefox lets the focus stop at what scrolls.
          tabIndex={-1}
          onKeyDown={onKeyDown}
          onScroll={({ currentTarget: { scrollLeft, clientWidth } }) => setAt(Math.round(scrollLeft / clientWidth))}
          className="flex snap-x snap-mandatory overflow-x-auto overscroll-x-contain scroll-smooth outline-none [--tile:5.5rem] [scrollbar-width:none] motion-reduce:scroll-auto sm:[--tile:6.5rem] [&::-webkit-scrollbar]:hidden"
        >
          {pages.map((shown, i) => (
            <ul
              key={i}
              aria-label={hasPages ? `${t("palette.apps")}, ${t("home.page", { page: i + 1, pages: pages.length })}` : t("palette.apps")}
              onFocus={({ target }) => target.matches(":focus-visible") && show(i)}
              className="grid w-full shrink-0 snap-start snap-always grid-cols-3 content-start gap-x-3 gap-y-6 px-4 pt-4 pb-3 sm:grid-cols-4 sm:gap-y-8 sm:px-6 md:grid-cols-6"
            >
              {shown.map(([id, app]) => (
                // On another page it would move outside of this one, over the rest.
                <ViewTransition key={id} default={i === page ? "auto" : "none"} enter={i === page ? "grow" : "none"} exit={i === page ? "shrink" : "none"}>
                  <AppTile id={id} app={app} />
                </ViewTransition>
              ))}
              {add && i === last && !isLastFull && (
                <li>
                  <button type="button" onClick={add} className={TILE}>
                    <Tile name={t("home.add")}>
                      <Squircle className="bg-background group-hover:bg-muted">
                        <Plus className="size-7 text-muted-foreground" aria-hidden />
                      </Squircle>
                    </Tile>
                  </button>
                </li>
              )}
            </ul>
          ))}
        </div>
        {arrow(page - 1, ChevronLeft, "left-1")}
        {arrow(page + 1, ChevronRight, "right-1")}
      </div>
      {(hasPages || (add && isLastFull)) && (
        <div className="mt-2 flex items-center">
          <div className="flex-1 basis-0" />
          <nav aria-label={t("home.pages")} className="flex">
            {hasPages && pages.map((shown, i) => (
              <Dot key={i} apps={shown} label={t("home.page", { page: i + 1, pages: pages.length })} isCurrent={i === page} show={() => show(i)} />
            ))}
          </nav>
          <div className="flex min-w-0 flex-1 basis-0 justify-end">
            {add && (
              <Button variant="ghost" onClick={add} className={cn("-mr-2 px-2 text-muted-foreground", page === last && !isLastFull && "invisible")}>
                <Plus />
                {t("home.add")}
              </Button>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

/** Nothing on the box yet. An app's page says what it needs before it is installed. */
function NoApps({ apps, canInstall, boxName, add }: { apps: Entry[]; canInstall: boolean; boxName: string; add: () => void }) {
  return (
    <div className="flex flex-col items-center gap-7 rounded-lg border bg-card px-4 py-10 text-center sm:py-14">
      {canInstall && apps.length > 0 ? (
        <>
          <ul className="flex flex-wrap justify-center gap-x-1 gap-y-5 [--tile:4.5rem] sm:gap-x-3">
            {apps.slice(0, 6).map(([id, app]) => (
              <li key={id} className="w-26 sm:w-32">
                <a href={links.app(id)} className={TILE}>
                  <Tile name={app.name}>
                    <AppIcon app={app} className="size-full" />
                  </Tile>
                </a>
              </li>
            ))}
          </ul>
          <div className="space-y-4">
            <Title>{t("home.first")}</Title>
            <Button onClick={add}>
              <Plus />
              {t("home.add")}
            </Button>
          </div>
        </>
      ) : (
        <>
          <AppsIcon className="size-12 text-muted-foreground" aria-hidden />
          <div className="sr-only">
            <Title>{t("palette.apps")}</Title>
          </div>
          <p className="text-muted-foreground">{canInstall ? t("home.noCatalog", { box: boxName }) : t("home.first.ask")}</p>
        </>
      )}
    </div>
  )
}

function Figure({ icon: Icon, name, value, children }: { icon: LucideIcon; name: string; value: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-3 rounded-lg border bg-card p-4 max-sm:py-3 sm:flex-col sm:items-stretch sm:justify-between">
      <dl className="min-w-0 flex-1">
        <dt className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <Icon className="size-3.5 shrink-0" aria-hidden />
          {name}
        </dt>
        <dd className="font-medium tabular-nums">{value}</dd>
      </dl>
      <div className="w-1/2 sm:w-full">{children}</div>
    </div>
  )
}

function Line({ values, unit }: { values: (number | null)[]; unit: "share" | "bytes" }) {
  const top = ceilingFor(Math.max(0, ...values.map((value) => value ?? 0)), unit)
  return (
    <svg viewBox="0 0 1 1" preserveAspectRatio="none" className="block h-10 w-full overflow-visible" aria-hidden>
      <path d={pathFor(values, top, true)} className="fill-accent" />
      <path d={pathFor(values, top, false)} fill="none" strokeWidth="1.5" strokeLinejoin="round" vectorEffect="non-scaling-stroke" className="stroke-series-1" />
    </svg>
  )
}

function Numbers({ capacity, isFull }: { capacity: NonNullable<BoxInfo["capacity"]>; isFull: boolean }) {
  const { metrics: { cpu, memory } = { cpu: [], memory: [] } } = useLive({ range: "day" })
  const [cpuNow, memoryNow] = [lastOf(cpu), lastOf(memory)]
  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-heading text-lg font-medium">{t("nav.usage")}</h2>
        <a href={links.usage} className="-mr-1 inline-flex items-center gap-1 rounded-md p-1 text-sm text-muted-foreground hover:text-foreground">
          {t("home.all")}
          <ChevronRight className="size-4" aria-hidden />
        </a>
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <Figure icon={ProcessorIcon} name={t("use.processor")} value={cpuNow === null ? "–" : formatShare(cpuNow)}>
          <Line values={cpu} unit="share" />
        </Figure>
        <Figure icon={MemoryIcon} name={t("use.memory")} value={memoryNow === null ? "–" : formatBytes(memoryNow)}>
          <Line values={memory} unit="bytes" />
        </Figure>
        <Figure icon={DiskIcon} name={t("use.disk")} value={t("home.free", { size: formatBytes(capacity.diskFree) })}>
          <div className="h-1.5 overflow-hidden rounded-full bg-accent" aria-hidden>
            <div className={cn("h-full rounded-full", isFull ? "bg-destructive" : "bg-series-1")} style={{ width: `${(1 - capacity.diskFree / capacity.disk) * 100}%` }} />
          </div>
        </Figure>
      </div>
    </section>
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

export function Home({ box, boxName, notices, needsAdmin, isOffline, dismiss, add }: Props) {
  const all = Object.entries(box.apps)
  const here = all.filter(([, app]) => isHere(app))
  const needs = notices.filter(({ level }) => level !== "info").length
  const isFirst = here.length === 0
  const isPublic = here.filter(([, app]) => app.exposure === "public" || app.exposure === "whole")
  const canInstall = may(box, "apps.install")
  const heading = () => {
    if (needs > 0) return t("home.needs", { box: boxName, count: needs })
    if (needsAdmin) return t("home.admin", { box: boxName })
    return t("home.fine", { box: boxName })
  }
  return (
    <div className="space-y-8 sm:space-y-10">
      {isOffline ? (
        <Offline boxName={boxName} isUpdating={box.updates?.installing != null} />
      ) : (
        <div className="space-y-4">
          {!isFirst && (
            <div className="min-w-0 space-y-1">
              <Title>{heading()}</Title>
              {box.lastBackup && (
                <p className="text-muted-foreground">{t("home.backup", { when: formatWhen(box.lastBackup) })}</p>
              )}
              {isPublic.length > 0 && (
                <p className="text-muted-foreground">
                  {isPublic.map(([id, app]) => (
                    <a key={id} href={links.app(id)} className="mr-3 underline decoration-input underline-offset-3 hover:decoration-current">
                      {t(app.exposure === "whole" ? "home.whole" : "home.public", { app: app.name })}
                    </a>
                  ))}
                </p>
              )}
            </div>
          )}
          <div className="space-y-3 empty:hidden">
            <Notices notices={notices} box={box} boxName={boxName} dismiss={dismiss} />
          </div>
        </div>
      )}
      {isFirst ? (
        <NoApps apps={all} canInstall={canInstall} boxName={boxName} add={add} />
      ) : (
        <Apps apps={here} add={canInstall ? add : undefined} />
      )}
      {box.capacity && <Numbers capacity={box.capacity} isFull={box.full} />}
    </div>
  )
}
