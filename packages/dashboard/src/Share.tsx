import type { LucideIcon } from "lucide-react"
import { ChevronRight } from "lucide-react"
import { type FocusEvent, type KeyboardEvent as Key, useEffect, useId, useRef, useState } from "react"
import { Tooltip } from "@/components/ui/tooltip"
import { FolderIcon } from "@/lib/icons"
import { go } from "@/lib/route"
import type { Level, Part } from "@/lib/share"
import { formatBytes, formatShare, t } from "@/lib/text"
import { cn } from "@/lib/utils"

/** `levels`: a whole, and what is zoomed in on. `hasRows`: a line for each part, instead of all of them close together. */
type Props = { icon: LucideIcon; title: string; levels: Level[]; hasRows?: boolean }

const allOf = ({ parts, free }: Level["whole"]): Part[] => [...parts, ...(free === undefined ? [] : [{ name: t("share.left"), size: free, fill: "bg-accent" }])]
const shareOf = (size: number, total: number) => (total > 0 ? size / total : 0)
const shareText = (size: number, total: number) => (size > 0 && shareOf(size, total) < 0.01 ? "< 1%" : formatShare(shareOf(size, total)))

/** Which part stands out, in the bar and in the list. */
type Lit = { lit?: number; setLit: (lit?: number) => void }
const lights = (i: number, setLit: Lit["setLit"]) => ({
  onPointerEnter: () => setLit(i),
  onPointerLeave: () => setLit(),
  // Not for a click, or it would stay.
  onFocus: (e: FocusEvent) => e.target.matches(":focus-visible") && setLit(i),
  onBlur: () => setLit(),
})

const Mark = ({ fill }: Pick<Part, "fill">) =>
  fill ? <span className={`${fill} size-2.5 shrink-0 rounded-full`} aria-hidden /> : <FolderIcon className="-mx-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />

function Name({ name, link }: Part) {
  if (!link) return <span className="min-w-0 break-words">{name}</span>
  return (
    <a className="min-w-0 rounded-md break-words underline decoration-input underline-offset-3 hover:decoration-current" href={link}>
      {name}
    </a>
  )
}

function Row({ part: { name, detail, size, fill, link }, total, className }: { part: Part; total?: number; className: string }) {
  const line = (
    <>
      <Mark fill={fill} />
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <span className="block font-medium">{name}</span>
        {detail && <span className="block text-xs text-muted-foreground">{detail}</span>}
      </span>
      <span className="shrink-0 text-right text-sm tabular-nums">
        {formatBytes(size)}
        {total !== undefined && <span className="block text-xs text-muted-foreground">{shareText(size, total)}</span>}
      </span>
      <ChevronRight className={link ? "size-4 shrink-0 text-muted-foreground" : "invisible size-4 shrink-0"} aria-hidden />
    </>
  )
  const look = cn("-mx-2 flex min-h-13 items-center gap-3 px-2 py-2.5", className)
  return link ? <a href={link} className={look}>{line}</a> : <div className={look}>{line}</div>
}

/** `total`: missing when they are not parts of one whole. */
type ListProps = Partial<Lit> & { parts: Part[]; total?: number; hasRows: boolean; label?: string }

function List({ parts, total, hasRows, label, lit, setLit = () => {} }: ListProps) {
  return (
    <ul aria-labelledby={label} className={hasRows ? "divide-y border-y" : "flex flex-wrap gap-x-5 gap-y-0.5 text-xs"}>
      {parts.map((part, i) => {
        const look = cn("rounded-md transition-colors motion-reduce:transition-none", i === lit && "bg-accent/60")
        return (
          <li key={part.link ?? i} className="min-w-0" {...lights(i, setLit)}>
            {hasRows ? (
              <Row part={part} total={total} className={look} />
            ) : (
              <div className={cn("-mx-1 flex items-center gap-1.5 px-1 py-0.5", look)}>
                <Mark fill={part.fill} />
                <Name {...part} />
                <span className="whitespace-nowrap text-muted-foreground tabular-nums">{formatBytes(part.size)}</span>
              </div>
            )}
          </li>
        )
      })}
    </ul>
  )
}

type LayerProps = Lit & {
  whole: Level["whole"]
  /** Of the part that takes all the space, because it is zoomed in on. */
  grown?: string
  isBase: boolean
  isShown: boolean
  /** The one that is seen: the others are below it or were left. */
  isTop: boolean
}

const STEPS: Record<string, (i: number, last: number) => number> = {
  ArrowLeft: (i) => Math.max(0, i - 1),
  ArrowRight: (i, last) => Math.min(last, i + 1),
  Home: () => 0,
  End: (_, last) => last,
}

/**
 * One level, on top of the part of the level above that it is. Going in, that part grows over the others first, and then
 * shows what is in it. Back is the other way around. With the keyboard, Tab goes to the bar and the arrows along its parts.
 */
function Layer({ whole, grown, isBase, isShown, isTop, lit, setLit }: LayerProps) {
  const [stop, setStop] = useState(0)
  const { total } = whole
  const parts = allOf(whole)
  const last = parts.length - 1
  const isGrown = grown !== undefined
  const onKeyDown = (e: Key<HTMLDivElement>) => {
    const next = STEPS[e.key]?.(Math.min(stop, last), last)
    if (next === undefined || e.altKey || e.ctrlKey || e.metaKey) return
    e.preventDefault()
    ;(e.currentTarget.children[next] as HTMLElement).focus()
  }
  return (
    <div
      inert={!isTop}
      onKeyDown={onKeyDown}
      className={cn(
        "absolute inset-0 flex bg-accent",
        !isBase && "transition-[opacity,visibility] motion-reduce:transition-none starting:invisible starting:opacity-0",
        // Not there before it can be seen, or a double click would go one further.
        isShown ? "delay-200 duration-200" : "invisible opacity-0 duration-100",
      )}
    >
      {parts.map(({ name, size, fill, link }, i) => {
        const [bytes, share] = [formatBytes(size), shareText(size, total)]
        const { onFocus, ...rest } = lights(i, setLit)
        const props = {
          ...rest,
          onFocus: (e: FocusEvent) => {
            setStop(i)
            onFocus(e)
          },
          tabIndex: i === Math.min(stop, last) ? 0 : -1,
          "aria-label": `${name}, ${bytes}, ${share}`,
          // The tooltip says the same.
          "aria-describedby": undefined,
          className: cn(
            "outline-foreground transition-[width,min-width,margin] duration-(--snappy-time) ease-(--snappy-ease) focus-visible:-outline-offset-2 motion-reduce:transition-none",
            isGrown ? "min-w-0" : "min-w-1 not-last:mr-0.5 delay-100",
          ),
          style: { width: isGrown ? (link === grown ? "100%" : "0%") : `${shareOf(size, total) * 100}%` },
          children: <span className={cn(fill, "block size-full transition-opacity motion-reduce:transition-none", isTop && lit !== undefined && lit !== i && "opacity-60")} />,
        }
        return (
          // Folders can have the same name.
          <Tooltip key={link ?? i} text={<><span className="font-medium">{name}</span><span className="block text-muted-foreground tabular-nums">{bytes}, {share}</span></>}>
            {link ? <a href={link} {...props} /> : <div role="img" {...props} />}
          </Tooltip>
        )
      })}
    </div>
  )
}

function Bar({ title, levels, ...lit }: Lit & { title: string; levels: Level[] }) {
  const [last, setLast] = useState({ levels, layers: levels })
  // Those that were left are still there while they fade away.
  if (last.levels !== levels) setLast({ levels, layers: [...levels, ...last.layers.slice(levels.length)] })
  return (
    <div className="relative h-6 overflow-hidden rounded-full" role="group" aria-label={title}>
      {last.layers.map(({ whole, link }, i) => (
        <Layer key={link} whole={whole} grown={levels[i + 1]?.link} isBase={i === 0} isShown={i < levels.length} isTop={i === levels.length - 1} {...lit} />
      ))}
    </div>
  )
}

/** The focus goes along, and Escape goes one level up. */
function useZoomKeys(levels: Level[]) {
  const area = useRef<HTMLDivElement>(null)
  const title = useRef<HTMLElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [here, up] = [levels.at(-1)?.link, levels.at(-2)?.link]
  const lastHere = useRef(up === undefined ? here : undefined)
  useEffect(() => {
    const left = lastHere.current
    lastHere.current = here
    if (left === here) return
    const { activeElement } = document
    // Zooming in on the other bar closes this one.
    const isOurs = activeElement === document.body || area.current?.contains(activeElement)
    if (up === undefined && !isOurs) return
    // The nearest: the address of one part can start with that of another.
    const name = [...(list.current?.querySelectorAll("a") ?? [])]
      .filter((one) => `${left}/`.startsWith(`${one.getAttribute("href")}/`))
      .toSorted((a, b) => b.href.length - a.href.length)[0]
    ;(name ?? title.current)?.focus({ preventScroll: true })
  }, [here, up])
  useEffect(() => {
    if (up === undefined) return
    // For a second: on a page that just opened, the graphs above it can still push it away.
    const inSight = new ResizeObserver(() => area.current?.scrollIntoView({ block: "nearest" }))
    inSight.observe(document.body)
    const timer = setTimeout(() => inSight.disconnect(), 1000)
    return () => {
      clearTimeout(timer)
      inSight.disconnect()
    }
  }, [here, up])
  useEffect(() => {
    if (up === undefined) return
    const onKeyDown = (e: KeyboardEvent) => {
      // What is open on top of the page closes first.
      if (e.key === "Escape" && !e.defaultPrevented) go(up)
    }
    // But a tooltip of the bar is no reason to press it twice. Before that closes, or there is nothing to see it by.
    const onTooltip = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector("[role=dialog]") && area.current?.querySelector("[data-state$=-open]")) go(up)
    }
    window.addEventListener("keydown", onKeyDown)
    window.addEventListener("keydown", onTooltip, true)
    return () => {
      window.removeEventListener("keydown", onKeyDown)
      window.removeEventListener("keydown", onTooltip, true)
    }
  }, [up])
  return { area, title, list }
}

/** Parts of a whole, side by side, and what is left. The list below says the same in words. */
export function Share({ icon: Icon, title, levels, hasRows = false }: Props) {
  const { area, title: titleRef, list } = useZoomKeys(levels)
  const sharedId = useId()
  const here = levels.at(-1)
  const [now, setNow] = useState<{ at?: string; lit?: number }>({ at: here?.link })
  // What was clicked is gone before the mouse can leave it.
  if (now.at !== here?.link) setNow({ at: here?.link })
  if (!here) return null
  const { free, total } = here.whole
  const light = { lit: now.lit, setLit: (lit?: number) => setNow({ at: here.link, lit }) }
  const above = levels.slice(0, -1)
  return (
    <div ref={area} className="min-w-0 scroll-my-4 space-y-3">
      <div className="flex items-start justify-between gap-3 text-sm">
        <div className="flex min-w-0 gap-2 text-muted-foreground">
          <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
          {above.length > 0 ? (
            <nav aria-label={title} className="min-w-0">
              <ol className="flex flex-wrap gap-x-1.5">
                {above.map(({ name, link }) => (
                  <li key={link} className="flex min-w-0 gap-1.5">
                    <a href={link} className="min-w-0 rounded-md break-words underline decoration-input underline-offset-3 hover:text-foreground hover:decoration-current">
                      {name}
                    </a>
                    <span aria-hidden>/</span>
                  </li>
                ))}
                <li ref={(item) => void (titleRef.current = item)} tabIndex={-1} aria-current="true" className="min-w-0 font-medium break-words text-foreground outline-none">
                  {here.name}
                </li>
              </ol>
            </nav>
          ) : (
            <p ref={(line) => void (titleRef.current = line)} tabIndex={-1} className="outline-none">
              {title}
            </p>
          )}
        </div>
        <p className="shrink-0 tabular-nums">{free === undefined ? formatBytes(total) : t("share.free", { free: formatBytes(free), total: formatBytes(total) })}</p>
      </div>
      <Bar title={title} levels={levels} {...light} />
      <div ref={list} key={here.link} className="transition-opacity duration-200 motion-reduce:transition-none starting:opacity-0">
        <List parts={allOf(here.whole)} total={total} hasRows={hasRows} {...light} />
        {here.shared && here.shared.length > 0 && (
          <div className="mt-5 space-y-2">
            <p id={sharedId} className="text-xs text-muted-foreground">
              {t("share.shared")}
            </p>
            <List parts={here.shared} hasRows={hasRows} label={sharedId} />
          </div>
        )}
        {here.page && (
          <a href={here.page} className="mt-4 inline-flex items-center gap-1 rounded-md text-sm underline decoration-input underline-offset-3 hover:decoration-current">
            {t("share.page", { app: here.name })}
          </a>
        )}
      </div>
    </div>
  )
}
