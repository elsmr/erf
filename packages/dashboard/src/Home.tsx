import type { LucideIcon } from "lucide-react"
import { AppWindow, ChevronLeft, ChevronRight, Ellipsis, Hourglass, LoaderCircle, Pause, Play, Plus, RotateCw, Square, TriangleAlert } from "lucide-react"
import { DropdownMenu } from "radix-ui"
import { type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject, useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, ViewTransition } from "react"
import { flushSync } from "react-dom"
import { Button } from "@/components/ui/button"
import { Tooltip } from "@/components/ui/tooltip"
import { appUrl, canDo, isHere, SETTINGS_NEED } from "@/lib/app"
import { AboutIcon, AppsIcon, DiskIcon, MemoryIcon, ProcessorIcon, SettingsIcon } from "@/lib/icons"
import { useLive } from "@/lib/live"
import { ceilingFor, lastOf, pathFor } from "@/lib/metrics"
import { gentle, settle } from "@/lib/motion"
import { may } from "@/lib/people"
import { go, links } from "@/lib/route"
import { formatBytes, formatShare, t } from "@/lib/text"
import { cn } from "@/lib/utils"
import type { AppInfo, BoxInfo } from "@erf/contract/request.ts"
import type { Act } from "./AppPage.tsx"
import { AppIcon, Offline, Squircle, stateOf, Title, Waiting } from "./parts.tsx"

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
    <Tooltip text={text} side="bottom">
      <span className={cn("grid size-7 place-items-center rounded-full ring-2 ring-background", look)} aria-hidden>
        <Icon className={cn("size-4", isBusy && "animate-spin")} />
      </span>
    </Tooltip>
  )
}

/** Only what is not as usual, for someone who sees it and for someone who hears it. */
function signOf(app: AppInfo): SignProps | undefined {
  const state = stateOf(app)
  const sign = app.busy ? { icon: LoaderCircle, look: "bg-accent", isBusy: true } : SIGNS[state]
  return sign && { ...sign, text: t(state) }
}

type TileProps = { name: string; sign?: SignProps; children: ReactNode }

/** What is in each of them, whatever it does when someone clicks on it. */
function Tile({ name, sign, children }: TileProps) {
  return (
    <>
      <span className="relative size-(--tile) transition-transform group-hover:scale-105">
        {children}
        {sign && (
          <span className="absolute -right-1.5 -bottom-1.5">
            <Sign {...sign} />
          </span>
        )}
      </span>
      <span className="line-clamp-2 max-w-full text-sm font-medium break-words sm:text-base">{name}</span>
      {sign && (
        // Not role="status": that would leave the words out of the link's name.
        <span className="sr-only" aria-live={sign.isBusy ? "polite" : undefined}>
          {sign.text}
        </span>
      )}
    </>
  )
}
const TILE = "group flex w-full cursor-pointer flex-col items-center gap-2.5 rounded-lg text-center"

const Face = ({ app }: { app: AppInfo }) => (
  <Tile name={app.name} sign={signOf(app)}>
    <AppIcon app={app} isOff={!app.running && !app.busy} className="size-full" />
  </Tile>
)

type DoProps = { app: AppInfo; box: BoxInfo; act: (action: "start" | "stop" | "restart") => void }

/** Over the sign of an app that is not working, for who can do something about it. */
function SignButton({ app, box, act }: DoProps) {
  const action = stateOf(app) === "app.stopped" ? "start" : stateOf(app) === "app.notAnswering" ? "restart" : undefined
  if (!action || canDo(action, app, box) !== "now") return null
  const text = t(`home.${action}`, { app: app.name })
  return (
    <Tooltip text={text} side="bottom">
      <button
        type="button"
        aria-label={text}
        onClick={({ currentTarget }) => {
          // It goes away now, and would take the focus with it.
          currentTarget.closest("li")?.querySelector("a")?.focus()
          act(action)
        }}
        className={cn(
          "absolute top-[calc(var(--tile)-1.375rem)] left-[calc(50%+var(--tile)/2-1.375rem)] grid size-7 cursor-pointer place-items-center rounded-full ring-2 ring-background",
          "not-any-pointer-coarse:not-hover:not-focus-visible:opacity-0 any-pointer-coarse:after:absolute any-pointer-coarse:after:-inset-2",
          action === "start" ? "bg-primary text-primary-foreground hover:bg-primary-hover" : "bg-destructive-fill text-destructive-foreground hover:bg-destructive-fill-hover",
        )}
      >
        {action === "start" ? <Play className="size-3.5 fill-current" aria-hidden /> : <RotateCw className="size-4" aria-hidden />}
      </button>
    </Tooltip>
  )
}

const ITEM = "flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-sm outline-none data-disabled:cursor-default data-disabled:opacity-50 data-highlighted:bg-accent any-pointer-coarse:py-3 [&>svg]:size-4 [&>svg]:text-muted-foreground"
const DO_ICONS = { start: Play, stop: Square, restart: RotateCw }

function AppMenu({ id, app, box, act, isOpen, setIsOpen }: DoProps & { id: string; isOpen: boolean; setIsOpen: (isOpen: boolean) => void }) {
  const actions = (["start", "stop", "restart"] as const).flatMap((action) => {
    const can = canDo(action, app, box)
    return can ? [{ action, can, Icon: DO_ICONS[action] }] : []
  })
  const link = (href: string, Icon: LucideIcon, text: string) => (
    <DropdownMenu.Item asChild className={ITEM}>
      <a href={href}>
        <Icon aria-hidden />
        {text}
      </a>
    </DropdownMenu.Item>
  )
  return (
    <DropdownMenu.Root open={isOpen} onOpenChange={setIsOpen}>
      <DropdownMenu.Trigger
        aria-label={t("home.menu", { app: app.name })}
        // Radix opens it as soon as a finger is there, also when that is going to swipe.
        onPointerDown={(e) => e.preventDefault()}
        onClick={() => setIsOpen(true)}
        // Larger than it looks, for a finger. Where there can be one, it never hides.
        className="group/menu absolute -top-3.5 left-[calc(50%+var(--tile)/2-1.875rem)] grid size-11 cursor-pointer place-items-center rounded-full transition-opacity group-hover/app:opacity-100 group-has-focus-visible/app:opacity-100 data-[state=open]:opacity-100 not-any-pointer-coarse:opacity-0"
      >
        <span className="grid size-6 place-items-center rounded-full border bg-popover text-muted-foreground group-hover/menu:bg-accent group-hover/menu:text-foreground group-data-[state=open]/menu:bg-accent group-data-[state=open]/menu:text-foreground">
          <Ellipsis className="size-4" aria-hidden />
        </span>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="start"
          collisionPadding={8}
          className="z-50 w-44 rounded-lg border bg-popover p-1.5 shadow-lg"
          // Letting go of the right button that opened it, over one of these, would choose that.
          onPointerUpCapture={(e) => (e.button !== 0 || e.ctrlKey) && e.stopPropagation()}
          // The heading of the page that was chosen can have the focus by now.
          onCloseAutoFocus={(e) => document.activeElement !== document.body && e.preventDefault()}
        >
          {isReady(app) && link(appUrl(app), AppWindow, t("app.open"))}
          {actions.map(({ action, can, Icon }) => (
            <DropdownMenu.Item key={action} className={ITEM} disabled={can === "later"} onSelect={() => act(action)}>
              <Icon aria-hidden />
              {t(`do.${action}`)}
            </DropdownMenu.Item>
          ))}
          {(isReady(app) || actions.length > 0) && <DropdownMenu.Separator className="-mx-1.5 my-1.5 h-px bg-border" />}
          {link(links.app(id), AboutIcon, t("home.details"))}
          {app.enabled && SETTINGS_NEED.some((permission) => may(box, permission)) && link(links.appTab(id, "settings"), SettingsIcon, t("tab.settings"))}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}

type AppTileProps = {
  id: string
  app: AppInfo
  box: BoxInfo
  act: Act
  /** The id of the text that says how to move it. */
  help?: string
  /** This one or another. */
  isMoving: boolean
  className?: string
  style?: CSSProperties
}

function AppTile({ id, app, box, act, help, isMoving, className, style }: AppTileProps) {
  const [isOpen, setIsOpen] = useState(false)
  const actions: DoProps = { app, box, act: (action) => void act(id, action) }
  return (
    <li
      data-app={id}
      className={cn("group/app relative", className)}
      style={style}
      onContextMenu={(e) => {
        e.preventDefault()
        // Android says this as well for a finger that holds it, which is for the details.
        if (!isMoving && (e.nativeEvent as globalThis.PointerEvent).pointerType !== "touch") setIsOpen(true)
      }}
    >
      {/* The page of one that can't open says why. Without what a phone does itself when someone holds a link. */}
      <a href={isReady(app) ? appUrl(app) : links.app(id)} aria-describedby={help} className={cn(TILE, "select-none [-webkit-touch-callout:none]")}>
        <Face app={app} />
      </a>
      <SignButton {...actions} />
      <AppMenu id={id} {...actions} isOpen={isOpen} setIsOpen={setIsOpen} />
    </li>
  )
}

const isBad = (app: AppInfo) => ["app.notAnswering", "app.waitsFor"].includes(stateOf(app))

/** Six by two, four by three, or on a phone three by four: an app is on the same page everywhere. */
const PER_PAGE = 12
/** For coming back from an app, which can be another site. */
const PAGE_KEY = "homePage"

const pageOfPlace = (place: number) => Math.floor(place / PER_PAGE)

type Point = { x: number; y: number }
const centerOf = (element: Element): Point => {
  const { left, top, width, height } = element.getBoundingClientRect()
  return { x: left + width / 2, y: top + height / 2 }
}

/**
 * `from` and `to`: places in the order. Until it is put down the page keeps the old order, and tiles are only drawn in
 * another place: a tile that goes to another page is made anew, and would lose the finger or the focus. `slots`: the middle
 * of each place, in what scrolls. `hand`: with a mouse or finger, where that was and the tile it took. `isHeld`: it did not
 * move yet, so letting go shows the details.
 */
type Move = { id: string; from: number; to: number; slots: Point[]; hand?: Point & { left: number; top: number; width: number }; isHeld: boolean }

/** Milliseconds: for a finger before a phone does something with it itself, for a mouse longer than a slow click. */
const [HOLD, HOLD_MOUSE] = [350, 500]
/** Pixels that a finger or mouse moves without meaning it. */
const SLACK = 8
const isFar = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y) >= SLACK
/** Pixels from the side, and for how many milliseconds, to turn the page. */
const [EDGE, TURN_AFTER] = [32, 700]

type MoveProps = {
  apps: Entry[]
  scroller: RefObject<HTMLDivElement | null>
  show: (page: number, behavior?: ScrollBehavior) => void
  arrange: (order: string[]) => void
}

function useMove({ apps, scroller, show, arrange }: MoveProps) {
  const [move, setMove] = useState<Move>()
  const [said, setSaid] = useState("")
  const inHand = useRef<HTMLDivElement>(null)
  // Something came or went.
  if (move && (apps.length !== move.slots.length || apps[move.from]?.[0] !== move.id)) setMove(undefined)

  const tiles = () => [...(scroller.current?.querySelectorAll<HTMLElement>("[data-app]") ?? [])]
  const placing = (id: string, place: number) => ({ app: apps.find(([one]) => one === id)![1].name, place: place + 1, places: apps.length })

  const lift = (tile: HTMLElement, at?: Point, isHeld = false) => {
    const all = tiles()
    const [id, from] = [tile.dataset.app!, all.indexOf(tile)]
    const { left, top } = scroller.current!.getBoundingClientRect()
    const slots = all.map(centerOf).map(({ x, y }) => ({ x: x - left + scroller.current!.scrollLeft, y: y - top }))
    const { left: tileLeft, top: tileTop, width } = tile.getBoundingClientRect()
    // At once: letting go can be the next thing that happens.
    flushSync(() => {
      setMove({ id, from, to: from, slots, hand: at && { ...at, left: tileLeft, top: tileTop, width }, isHeld })
      setSaid(t("move.lifted", placing(id, from)))
    })
  }
  const place = (to: number) => {
    if (!move || to === move.to) return
    setMove({ ...move, to })
    setSaid([t("move.at", placing(move.id, to)), apps.length > PER_PAGE && t("home.page", { page: pageOfPlace(to) + 1, pages: pageOfPlace(apps.length - 1) + 1 })].filter(Boolean).join(", "))
    if (!move.hand) show(pageOfPlace(to))
  }
  const finish = (isKept: boolean, at?: Point) => {
    if (!move) return
    const { id, from, to, hand } = move
    const isForDetails = isKept && move.isHeld && hand && at && !isFar(at, hand)
    const before = new Map(tiles().map((tile) => [tile.dataset.app, centerOf(tile.dataset.app === id && inHand.current ? inHand.current : tile)]))
    flushSync(() => {
      setMove(undefined)
      setSaid(isForDetails ? "" : isKept ? t("move.done", placing(id, to)) : t("move.back", placing(id, from)))
      if (isKept && to !== from) arrange(apps.map(([one]) => one).toSpliced(from, 1).toSpliced(to, 0, id))
    })
    // Not smoothly: a browser stops with that when what scrolls just changed.
    show(pageOfPlace(isKept ? to : from), "instant")
    // On another page it is a new one.
    if (isKept && !hand) tiles()[to]?.querySelector("a")?.focus()
    for (const tile of tiles()) {
      const [was, is, isIt] = [before.get(tile.dataset.app), centerOf(tile), tile.dataset.app === id]
      if (!was) continue
      if (isIt || was.x !== is.x || was.y !== is.y) settle(tile, { translate: `${was.x - is.x}px ${was.y - is.y}px`, ...(isIt && { scale: "1.1" }) }, gentle)
    }
    if (!hand) return
    // The click that comes with letting go would open an app.
    const done = new AbortController()
    const endSoon = () => setTimeout(() => done.abort(), 100)
    window.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation() }, { capture: true, signal: done.signal })
    window.addEventListener("pointerdown", () => done.abort(), { capture: true, signal: done.signal })
    if (isKept) endSoon()
    else window.addEventListener("pointerup", endSoon, { signal: done.signal })
    if (isForDetails) go(links.app(id))
  }

  /** On each frame: what is below the hand also moves when the page turns or scrolls. */
  const follow = useEffectEvent((at: Point) => {
    const shown = scroller.current
    if (!shown || !move?.hand || !inHand.current) return
    if (move.isHeld) return isFar(at, move.hand) ? setMove({ ...move, isHeld: false }) : undefined
    inHand.current.style.translate = `${at.x - move.hand.x}px ${at.y - move.hand.y}px`
    if (at.y < EDGE || at.y > innerHeight - EDGE) window.scrollBy(0, at.y < EDGE ? -8 : 8)
    const page = shown.scrollLeft / shown.clientWidth
    if (Math.abs(page - Math.round(page)) > 0.01) return
    const [{ left, top }, { x, y }] = [shown.getBoundingClientRect(), centerOf(inHand.current)]
    const distances = move.slots.map((slot, i) => (pageOfPlace(i) === Math.round(page) ? Math.hypot(slot.x - (x - left + shown.scrollLeft), slot.y - (y - top)) : Infinity))
    place(distances.indexOf(Math.min(...distances)))
  })
  const turn = useEffectEvent((side: number) => {
    const page = Math.round(scroller.current!.scrollLeft / scroller.current!.clientWidth) + side
    if (page >= 0 && page <= pageOfPlace(apps.length - 1)) show(page)
  })
  const end = useEffectEvent(finish)

  const [isMoving, hand] = [move !== undefined, move?.hand]
  useLayoutEffect(() => {
    if (!isMoving) return
    const done = new AbortController()
    const { signal } = done
    window.addEventListener("resize", () => end(false), { signal })
    window.addEventListener("keydown", (e) => e.key === "Escape" && end(false), { signal })
    if (!hand) return () => done.abort()

    const now = { at: { x: hand.x, y: hand.y }, side: 0, since: 0, frame: 0 }
    const onFrame = (time: number) => {
      now.frame = requestAnimationFrame(onFrame)
      follow(now.at)
      const { left, right } = scroller.current!.getBoundingClientRect()
      const side = now.at.x < left + EDGE ? -1 : now.at.x > right - EDGE ? 1 : 0
      if (side !== now.side || time - now.since > TURN_AFTER) {
        if (side !== 0 && side === now.side) turn(side)
        Object.assign(now, { side, since: time })
      }
    }
    now.frame = requestAnimationFrame(onFrame)
    window.addEventListener("pointermove", ({ isPrimary, clientX, clientY }) => isPrimary && (now.at = { x: clientX, y: clientY }), { signal })
    window.addEventListener("pointerup", ({ isPrimary, clientX, clientY }) => isPrimary && end(true, { x: clientX, y: clientY }), { signal })
    window.addEventListener("pointercancel", () => end(false), { signal })
    window.addEventListener("contextmenu", (e) => e.preventDefault(), { signal })
    return () => {
      done.abort()
      cancelAnimationFrame(now.frame)
    }
  }, [isMoving, hand, scroller])

  // Or the finger that moves a tile scrolls as well. React's own can't stop that, and it has to be there before the finger is.
  useEffect(() => {
    const element = scroller.current
    const onTouchMove = (e: TouchEvent) => inHand.current && e.cancelable && e.preventDefault()
    element?.addEventListener("touchmove", onTouchMove, { passive: false })
    return () => element?.removeEventListener("touchmove", onTouchMove)
  }, [scroller])

  /** Holding a tile takes it, and so does moving it with a mouse: a finger that moves scrolls. */
  const onPointerDown = ({ target, button, ctrlKey, isPrimary, pointerType, clientX: x, clientY: y }: PointerEvent) => {
    const tile = (target as Element).closest("a")?.closest<HTMLElement>("[data-app]")
    if (!tile || move || button !== 0 || ctrlKey || !isPrimary) return
    const isMouse = pointerType === "mouse"
    const done = new AbortController()
    const { signal } = done
    const take = (isHeld: boolean) => {
      done.abort()
      if (tile.isConnected) lift(tile, { x, y }, isHeld)
    }
    const timer = setTimeout(take, isMouse ? HOLD_MOUSE : HOLD, true)
    signal.addEventListener("abort", () => clearTimeout(timer))
    const onMove = (e: globalThis.PointerEvent) => {
      if (!isFar({ x: e.clientX, y: e.clientY }, { x, y })) return
      if (isMouse && apps.length > 1) take(false)
      else done.abort()
    }
    window.addEventListener("pointermove", onMove, { signal })
    for (const name of ["pointerup", "pointercancel"]) window.addEventListener(name, () => done.abort(), { signal })
  }

  /** Where the tile at a place is drawn meanwhile. */
  const drawn = (i: number): Pick<AppTileProps, "className" | "style"> => {
    if (!move) return {}
    const { from, to, slots, hand } = move
    const now = i === from ? to : i > from && i <= to ? i - 1 : i < from && i >= to ? i + 1 : i
    return {
      className: cn("transition-[translate,scale] duration-(--gentle-time) ease-(--gentle-ease) motion-reduce:transition-none", i === from && (hand ? "opacity-0" : "z-10 scale-110")),
      style: { translate: `${slots[now]!.x - slots[i]!.x}px ${slots[now]!.y - slots[i]!.y}px` },
    }
  }
  return { move, said, inHand, lift, place, finish, onPointerDown, drawn }
}

type DotProps = { apps: Entry[]; label: string; isCurrent: boolean; show: () => void }

/** Of one page. It is another shape when something is wrong with an app there. */
function Dot({ apps, label, isCurrent, show }: DotProps) {
  const wrong = apps.flatMap(([, app]) => (isBad(app) ? [t("home.wrong", { app: app.name, state: t(stateOf(app)) })] : [])).join(", ")
  return (
    <Tooltip text={wrong}>
      <button
        type="button"
        aria-label={[label, wrong].filter(Boolean).join(". ")}
        aria-current={isCurrent ? "page" : undefined}
        // The tooltip has nothing that the label doesn't.
        aria-describedby={undefined}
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
    </Tooltip>
  )
}

/** Pages next to each other, as on a tablet. The browser moves them; this only says where to. */
function Apps({ apps, box, act, arrange, add }: { apps: Entry[]; box: BoxInfo; act: Act; arrange: MoveProps["arrange"]; add?: () => void }) {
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

  const { move, said, inHand, lift, place, finish, onPointerDown, drawn } = useMove({ apps, scroller, show, arrange })
  const help = useId()
  const isByKeys = move && !move.hand
  const taken = move?.hand && apps[move.from]?.[1]

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // Keys in a menu come here too, and those that open it.
    if (e.defaultPrevented || !e.currentTarget.contains(e.target as Node)) return
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
    const tiles = [...e.currentTarget.querySelectorAll("li")]
    const focused = tiles.findIndex((one) => one.contains(e.target as Node))
    if (e.key === " " && tiles[focused]?.dataset.app && apps.length > 1 && !(e.target as Element).closest("button")) {
      e.preventDefault()
      if (!e.repeat && !move) return lift(tiles[focused])
    }
    if (isByKeys && !e.repeat && (e.key === " " || e.key === "Enter")) {
      e.preventDefault()
      return finish(true)
    }
    const tile = isByKeys ? move.to : focused
    const columns = getComputedStyle(e.currentTarget.querySelector("ul")!).gridTemplateColumns.split(" ").length
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns }[e.key]
    const next = step && tiles[tile + step]
    if (step && isByKeys) e.preventDefault()
    // Up and down stay on the page.
    if (!next || (Math.abs(step) > 1 && next.parentElement !== tiles[tile]!.parentElement)) return
    e.preventDefault()
    if (isByKeys) return next.dataset.app ? place(tile + step) : undefined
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
      <p id={help} hidden>
        {t("move.how")}
      </p>
      <p className="sr-only" role="status" aria-live="assertive">
        {said}
      </p>
      {/* The browser drags links and pictures itself: also the one in the hand, when a mouse is fast. */}
      <div onDragStart={(e) => e.preventDefault()} className="group/pages relative -mx-4 [--tile:5.5rem] sm:-mx-6 sm:[--tile:6.5rem]">
        <div
          ref={scroller}
          // Firefox lets the focus stop at what scrolls.
          tabIndex={-1}
          onKeyDown={onKeyDown}
          onBlur={() => isByKeys && finish(false)}
          onPointerDown={onPointerDown}
          onScroll={({ currentTarget: { scrollLeft, clientWidth } }) => setAt(Math.round(scrollLeft / clientWidth))}
          className="flex snap-x snap-mandatory overflow-x-auto overscroll-x-contain scroll-smooth outline-none [scrollbar-width:none] motion-reduce:scroll-auto [&::-webkit-scrollbar]:hidden"
        >
          {pages.map((shown, i) => (
            <ul
              key={i}
              aria-label={hasPages ? `${t("palette.apps")}, ${t("home.page", { page: i + 1, pages: pages.length })}` : t("palette.apps")}
              onFocus={({ target }) => target.matches(":focus-visible") && show(i)}
              className="grid w-full shrink-0 snap-start snap-always grid-cols-3 content-start gap-x-3 gap-y-6 px-4 pt-4 pb-3 sm:grid-cols-4 sm:gap-y-8 sm:px-6 md:grid-cols-6"
            >
              {shown.map(([id, app], j) => (
                // On another page it would move outside of this one, over the rest.
                <ViewTransition key={id} default={i === page ? "auto" : "none"} enter={i === page ? "grow" : "none"} exit={i === page ? "shrink" : "none"}>
                  <AppTile id={id} app={app} box={box} act={act} help={apps.length > 1 ? help : undefined} isMoving={move !== undefined} {...drawn(i * PER_PAGE + j)} />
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
        {taken && (
          <div
            ref={inHand}
            className={cn(TILE, "fixed z-30 w-auto scale-110 cursor-grabbing transition-[scale] motion-reduce:transition-none starting:scale-100")}
            style={{ left: move.hand!.left, top: move.hand!.top, width: move.hand!.width }}
            aria-hidden
          >
            {move.isHeld && <span className="absolute bottom-full mb-1.5 rounded-md border bg-popover px-2.5 py-1 text-sm shadow-lg">{t("home.details")}</span>}
            <Face app={taken} />
          </div>
        )}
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

function Figure({ icon: Icon, name, value, children }: { icon: LucideIcon; name: string; value: ReactNode; children: ReactNode }) {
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
  const { metrics } = useLive({ range: "day" })
  const now = (values: (number | null)[], format: (value: number) => string) => {
    const last = lastOf(values)
    return last === null ? "–" : format(last)
  }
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
        <Figure icon={ProcessorIcon} name={t("use.processor")} value={metrics ? now(metrics.cpu, formatShare) : <Waiting className="inline-block h-4 w-10 align-middle" />}>
          {metrics ? <Line values={metrics.cpu} unit="share" /> : <Waiting className="h-10" />}
        </Figure>
        <Figure icon={MemoryIcon} name={t("use.memory")} value={metrics ? now(metrics.memory, formatBytes) : <Waiting className="inline-block h-4 w-14 align-middle" />}>
          {metrics ? <Line values={metrics.memory} unit="bytes" /> : <Waiting className="h-10" />}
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
  isOffline: boolean
  /** Of the apps, as this person wants them: ids. */
  order?: string[]
  arrange: (order: string[]) => void
  act: Act
  /** Opens the list of what there is. */
  add: () => void
}

export function Home({ box, boxName, isOffline, order = [], arrange, act, add }: Props) {
  const all = Object.entries(box.apps)
  // One that is not in it comes last.
  const placeOf = new Map(order.map((id, i) => [id, i]))
  const here = all.filter(([, app]) => isHere(app)).toSorted(([a], [b]) => (placeOf.get(a) ?? order.length) - (placeOf.get(b) ?? order.length))
  const isFirst = here.length === 0
  const canInstall = may(box, "apps.install")
  return (
    <div className="space-y-8 sm:space-y-10">
      {isOffline ? (
        <Offline boxName={boxName} isUpdating={box.updates?.installing != null} />
      ) : (
        !isFirst && (
          <div className="sr-only">
            <Title>{t("palette.apps")}</Title>
          </div>
        )
      )}
      {isFirst ? (
        <NoApps apps={all} canInstall={canInstall} boxName={boxName} add={add} />
      ) : (
        <Apps apps={here} box={box} act={act} arrange={arrange} add={canInstall ? add : undefined} />
      )}
      {box.capacity && <Numbers capacity={box.capacity} isFull={box.full} />}
    </div>
  )
}
