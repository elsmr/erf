import type { LucideIcon } from "lucide-react"
import { ChevronRight } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { go } from "@/lib/route"
import type { Level, Part } from "@/lib/share"
import { formatBytes, formatShare, t } from "@/lib/text"
import { cn } from "@/lib/utils"
import { Rows } from "./parts.tsx"

/** `levels`: a whole, and what is zoomed in on. `hasRows`: a line for each part, instead of all of them close together. */
type Props = { icon: LucideIcon; title: string; levels: Level[]; hasRows?: boolean }

function Name({ name, link }: Part) {
  if (!link) return <span className="min-w-0 break-words">{name}</span>
  return (
    <a className="min-w-0 rounded-md break-words underline decoration-input underline-offset-3 hover:decoration-current" href={link}>
      {name}
    </a>
  )
}

function Row({ part: { name, detail, size, fill, link }, total }: { part: Part; total: number }) {
  const line = (
    <>
      <span className={`${fill} size-2.5 shrink-0 rounded-full`} aria-hidden />
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <span className="block font-medium">{name}</span>
        {detail && <span className="block text-xs text-muted-foreground">{detail}</span>}
      </span>
      <span className="shrink-0 text-right text-sm tabular-nums">
        {formatBytes(size)}
        <span className="block text-xs text-muted-foreground">{size > 0 && size / total < 0.01 ? "< 1%" : formatShare(size / total)}</span>
      </span>
      <ChevronRight className={link ? "size-4 shrink-0 text-muted-foreground" : "invisible size-4 shrink-0"} aria-hidden />
    </>
  )
  const look = "flex min-h-13 items-center gap-3 py-2.5"
  return <li>{link ? <a href={link} className={`${look} rounded-md`}>{line}</a> : <div className={look}>{line}</div>}</li>
}

type LayerProps = {
  whole: Level["whole"]
  /** Of the part that takes all the space, because it is zoomed in on. */
  grown?: string
  isBase: boolean
  isShown: boolean
}

/**
 * One level, on top of the part of the level above that it is. Going in, that part grows over the others first, and then
 * shows what is in it. Back is the other way around.
 */
function Layer({ whole: { parts, total }, grown, isBase, isShown }: LayerProps) {
  const isGrown = grown !== undefined
  return (
    <div
      className={cn(
        "absolute inset-0 flex bg-accent",
        !isBase && "transition-[opacity,visibility] motion-reduce:transition-none starting:invisible starting:opacity-0",
        // Not there before it can be seen, or a double click would go one further.
        isShown ? "delay-200 duration-200" : "invisible opacity-0 duration-100",
      )}
    >
      {parts.map(({ name, size, fill, link }, i) => {
        const look = {
          className: cn(
            fill,
            "transition-[width,min-width,margin] duration-(--snappy-time) ease-(--snappy-ease) motion-reduce:transition-none",
            isGrown ? "min-w-0" : "min-w-1 not-last:mr-0.5 delay-100",
          ),
          style: { width: isGrown ? (link === grown ? "100%" : "0%") : `${(size / total) * 100}%` },
        }
        // Folders can have the same name.
        return link ? <a key={link} href={link} tabIndex={-1} title={name} {...look} /> : <div key={i} title={name} {...look} />
      })}
    </div>
  )
}

function Bar({ levels }: { levels: Level[] }) {
  const [last, setLast] = useState({ levels, layers: levels })
  // Those that were left are still there while they fade away.
  if (last.levels !== levels) setLast({ levels, layers: [...levels, ...last.layers.slice(levels.length)] })
  return (
    <div className="relative h-6 overflow-hidden rounded-full" aria-hidden>
      {last.layers.map(({ whole, link }, i) => (
        <Layer key={link} whole={whole} grown={levels[i + 1]?.link} isBase={i === 0} isShown={i < levels.length} />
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
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [up])
  return { area, title, list }
}

/** Parts of a whole, side by side, and what is left. The list below says the same in words. */
export function Share({ icon: Icon, title, levels, hasRows = false }: Props) {
  const { area, title: titleRef, list } = useZoomKeys(levels)
  const here = levels.at(-1)
  if (!here) return null
  const { parts, free, total } = here.whole
  const above = levels.slice(0, -1)
  const all = [...parts, ...(free === undefined ? [] : [{ name: t("share.left"), size: free, fill: "bg-accent" }])]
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
      <Bar levels={levels} />
      <div ref={list} key={here.link} className="transition-opacity duration-200 motion-reduce:transition-none starting:opacity-0">
        {hasRows ? (
          <Rows>
            {all.map((part, i) => (
              <Row key={part.link ?? i} part={part} total={total} />
            ))}
          </Rows>
        ) : (
          <ul className="flex flex-wrap gap-x-5 gap-y-1.5 text-xs">
            {all.map((part, i) => (
              <li key={part.link ?? i} className="flex min-w-0 items-center gap-1.5">
                <span className={`${part.fill} size-2.5 shrink-0 rounded-full`} aria-hidden />
                <Name {...part} />
                <span className="whitespace-nowrap text-muted-foreground tabular-nums">{formatBytes(part.size)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
