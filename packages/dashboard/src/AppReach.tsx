// A prototype: three ways to show what an app can reach, to choose from. Not to merge.
import { ChevronRight, TriangleAlert, X } from "lucide-react"
import { type ReactNode, useSyncExternalStore } from "react"
import { AppsIcon, HomeIcon, InternetIcon, WhoIcon } from "@/lib/icons"
import { appNames, hintsFor, isGiven, type Part, type Parts, partsOf, REACH, reasonLines, withChange } from "@/lib/network"
import { may } from "@/lib/people"
import { links } from "@/lib/route"
import { rich, t } from "@/lib/text"
import { cn } from "@/lib/utils"
import type { BoxInfo, NetworkHint } from "@erf/contract/request.ts"
import type { SectionProps } from "./AppNetwork.tsx"
import { AppIcon, Help, Section, Segments } from "./parts.tsx"

const DESIGNS = ["now", "a", "b", "c"] as const
type Design = (typeof DESIGNS)[number]

const subscribe = (onChange: () => void) => {
  window.addEventListener("design", onChange)
  return () => window.removeEventListener("design", onChange)
}
const chosen = (): Design => DESIGNS.find((one) => one === new URLSearchParams(location.search).get("design")) ?? "now"
export const useDesign = () => useSyncExternalStore(subscribe, chosen)
const choose = (design: Design) => {
  const url = new URL(location.href)
  url.searchParams.set("design", design)
  history.replaceState(null, "", url)
  window.dispatchEvent(new Event("design"))
}

export function DesignBar({ design }: { design: Design }) {
  return (
    <div className="fixed bottom-3 left-1/2 z-30 -translate-x-1/2 rounded-xl border bg-popover p-1.5 shadow-lg">
      <Segments label={t("try.label")} options={DESIGNS.map((value) => ({ value, label: t(`try.${value}`) }))} value={design} set={choose} />
    </div>
  )
}

const ICONS = { exposure: WhoIcon, internet: InternetIcon, lan: HomeIcon, apps: AppsIcon }

type Level = "all" | "some" | "none"
/** `alone`: for where it is not next to what it is about, when it can do without its name. */
type Note = { text: string; tone: "bad" | "warn" | "plain"; alone?: string }
type Line = { part: Part; label: string; value: string; level: Level; isPublic: boolean; note?: Note; reasons: string[] }

const TONES = { bad: "text-destructive", warn: "text-warning", plain: "text-muted-foreground" }

const some = (names: string[]) => (names.length > 1 ? t("try.more", { name: names[0]!, count: names.length - 1 }) : names[0]!)

function valueOf(part: Part, { internet, lan, apps, exposure }: Parts, box: BoxInfo): { level: Level; value: string } {
  if (part === "exposure") return { level: "some", value: t(`exposure.${exposure}`) }
  const names = {
    internet: internet.mode === "listed" ? internet.names : [],
    lan: lan.mode === "listed" ? lan.devices.map(({ name }) => name) : [],
    apps: apps.map((id) => appNames([id], box)),
  }[part]
  if ((part === "internet" && internet.mode === "open") || (part === "lan" && lan.mode === "all")) return { level: "all", value: t("try.all") }
  return names.length > 0 ? { level: "some", value: some(names) } : { level: "none", value: t("try.none") }
}

const lower = (text: string) => text.replace(/^./, (first) => first.toLowerCase())
/** Names stay as they are. */
const inSentence = ({ part, level, value }: Pick<Line, "part" | "level" | "value">) => (part !== "exposure" && level === "some" ? value : lower(value))

/** What someone has to see without asking: at most one line, the worst first. */
function noteOf(part: Part, now: Parts, { info, box }: SectionProps): Note | undefined {
  const standard = partsOf(info.standard)
  if (part === "exposure") {
    if ((now.exposure === "public" || now.exposure === "whole") && info.link) {
      const link = info.link.replace("https://", "")
      return { text: t("try.at", { link }), tone: "warn", alone: t("try.address", { link }) }
    }
    const isLess = now.exposure === "lan" && standard.exposure !== "lan"
    return isLess ? { text: t("try.asks", { what: inSentence({ part, ...valueOf(part, standard, box) }) }), tone: "plain" } : undefined
  }
  const off = hintsFor(part, info.hints).filter((hint) => !isGiven(hint, now, box))
  const nameOf = (hint: NetworkHint) => {
    if (hint.to !== "app") return hint.name
    const name = appNames([hint.app], box)
    return box.apps[hint.app]?.enabled ? name : t("try.notInstalled", { app: name })
  }
  const listOf = (hints: NetworkHint[]) => hints.map(nameOf).join(", ")
  const missing = off.filter(({ isNeeded }) => isNeeded)
  if (missing.length > 0) {
    const text = t("try.missing", { what: listOf(missing) })
    return { text, tone: "bad", alone: text }
  }
  const lost = off.filter((hint) => isGiven(hint, standard, box))
  if (lost.length > 0) {
    const text = t("try.off", { what: listOf(lost) })
    return { text, tone: "plain", alone: text }
  }
  if (JSON.stringify(now[part]) === JSON.stringify(standard[part])) return undefined
  return { text: t("try.asks", { what: inSentence({ part, ...valueOf(part, standard, box) }) }), tone: "plain" }
}

function linesOf(props: SectionProps) {
  const { info, reasons, change, box } = props
  const now = withChange(info, change)
  const line = (part: Part): Line => ({
    part,
    label: t(part === "exposure" ? "try.who" : `part.${part}`),
    ...valueOf(part, now, box),
    isPublic: part === "exposure" && (now.exposure === "public" || now.exposure === "whole"),
    note: noteOf(part, now, props),
    reasons: reasonLines(part, reasons, box),
  })
  const could = info.hints.filter((hint) => !hint.isNeeded && !isGiven(hint, now, box) && !isGiven(hint, partsOf(info.standard), box))
  return {
    who: line("exposure"),
    reach: REACH.map(line),
    mayChange: info.canChange === true && may(box, "apps.network"),
    open: t(`exposure.${now.exposure}.text`),
    about: [could.length > 0 && t("try.could", { what: could.map(({ name }) => name).join(", ") }), t("reach.rest", { box: props.boxName })].filter((text) => text !== false),
  }
}
type Lines = ReturnType<typeof linesOf>

const allReasons = (reach: Line[]) => reach.flatMap(({ label, reasons }) => reasons.map((reason) => `${label}: ${reason}`))

function Changing({ isChanging }: { isChanging: boolean }) {
  return (
    <p className="text-xs text-muted-foreground empty:hidden" role="status">
      {isChanging && t("network.changing")}
    </p>
  )
}

const Warning = () => <TriangleAlert className="size-4 shrink-0 text-warning" aria-hidden />

/** Full, half or empty, like the words next to it. */
function Dot({ level }: { level: Level }) {
  return (
    <span
      className={cn(
        "size-2.5 shrink-0 rounded-full border-[1.5px] border-current",
        level === "all" && "bg-current",
        level === "some" && "bg-[linear-gradient(90deg,currentColor_50%,transparent_50%)]",
      )}
      aria-hidden
    />
  )
}

/** A: a list, with the answer at the end of each line. */
function List({ id, who, reach, mayChange }: { id: string } & Lines) {
  const row = ({ part, label, value, level, isPublic, note }: Line) => {
    const Icon = ICONS[part]
    const content = (
      <>
        <Icon className="size-4.5 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center justify-between gap-x-3">
            <span className="shrink-0">{label}</span>
            <span className={cn("ml-auto flex min-w-0 items-center gap-2 text-right font-medium", level === "none" && "font-normal text-muted-foreground")}>
              {isPublic && <Warning />}
              <span className="min-w-0 [overflow-wrap:anywhere]">{value}</span>
              {part !== "exposure" && <Dot level={level} />}
            </span>
          </span>
          {note && <span className={cn("block text-xs [overflow-wrap:anywhere]", TONES[note.tone])}>{note.text}</span>}
        </span>
        {mayChange && <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
      </>
    )
    const look = "flex min-h-12 items-center gap-3 px-3 py-2.5 sm:px-4"
    return <li key={part}>{mayChange ? <a href={links.appNetwork(id, part)} className={cn(look, "-outline-offset-2 hover:bg-muted")}>{content}</a> : <div className={look}>{content}</div>}</li>
  }
  return (
    <div className="space-y-4">
      <ul className="overflow-hidden rounded-lg border bg-card">{row(who)}</ul>
      <div className="space-y-2">
        <h3 className="text-sm text-muted-foreground">{t("try.reach")}</h3>
        <ul className="divide-y overflow-hidden rounded-lg border bg-card">{reach.map(row)}</ul>
      </div>
    </div>
  )
}

const STROKES = { all: "stroke-foreground", some: "stroke-foreground [stroke-dasharray:4_5]", none: "stroke-border" }

/** From the app to the middle of each of the rows next to it, however high those are. */
function Branches({ reach, path, className }: { reach: Line[]; path: (y: number) => string; className: string }) {
  return (
    <div className={cn("relative", className)} aria-hidden>
      <svg viewBox="0 0 100 300" preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible" fill="none">
        {/* What is open lies over what is not. */}
        {reach.map(({ part, level }, i) => ({ part, level, i })).toSorted((a, b) => Number(b.level === "none") - Number(a.level === "none")).map(({ part, level, i }) => (
          <path key={part} d={path(50 + i * 100)} className={STROKES[level]} strokeWidth="2" vectorEffect="non-scaling-stroke" />
        ))}
      </svg>
      <div className="absolute inset-0 grid auto-rows-fr">
        {reach.map(({ part, level }) => (
          <span key={part} className="flex items-center justify-end">
            {level === "none" && <X className="size-4 bg-background text-muted-foreground" />}
          </span>
        ))}
      </div>
    </div>
  )
}

/** B: a drawing. A whole line is everything, a dashed one is some, and a cross is nothing. */
function Picture({ id, app, who, reach, mayChange }: { id: string } & Lines & Pick<SectionProps, "app">) {
  const card = ({ part, label, value, level, isPublic, note, reasons }: Line) => {
    const Icon = ICONS[part]
    const text = (
      <>
        <span className="block text-xs text-muted-foreground">{label}</span>
        <span className={cn("block font-medium [overflow-wrap:anywhere]", level === "none" && "font-normal text-muted-foreground")}>{value}</span>
      </>
    )
    return (
      <div className={cn("relative flex w-full items-center gap-3 rounded-lg border bg-card px-3.5 py-2.5", level === "none" && "border-dashed bg-transparent", isPublic && "border-warning bg-warning-soft", mayChange && "hover:bg-muted")}>
        {isPublic ? <Warning /> : <Icon className="size-4.5 shrink-0 text-muted-foreground" aria-hidden />}
        <div className="min-w-0 flex-1">
          {mayChange ? (
            <a href={links.appNetwork(id, part)} className="outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-ring">
              {text}
            </a>
          ) : (
            text
          )}
          {note && <p className={cn("text-xs [overflow-wrap:anywhere]", isPublic ? "text-foreground" : TONES[note.tone])}>{note.text}</p>}
        </div>
        {reasons.length > 0 && (
          <span className="relative z-10 shrink-0">
            <Help about={label} text={reasons.join("\n\n")} />
          </span>
        )}
      </div>
    )
  }
  const line = who.isPublic ? "bg-warning" : "bg-foreground"
  return (
    <div className="sm:flex sm:items-center">
      <div className="sm:w-48 sm:shrink-0">{card(who)}</div>
      <div className={cn("ml-[calc(1.5rem-1px)] h-5 w-0.5 sm:ml-0 sm:h-0.5 sm:w-8 sm:shrink-0", line)} aria-hidden />
      <div className="flex items-center gap-3">
        <AppIcon src={app.icon} className="size-12 p-2 sm:size-14" />
        <span className="font-medium sm:sr-only">{app.name}</span>
      </div>
      <div className="flex sm:min-w-0 sm:flex-1">
        <Branches reach={reach} className="w-12 shrink-0 sm:hidden" path={(y) => `M50 0 V${y - 25} Q50 ${y} 100 ${y}`} />
        <Branches reach={reach} className="w-14 shrink-0 max-sm:hidden" path={(y) => `M0 150 C60 150 40 ${y} 100 ${y}`} />
        <ul aria-label={t("try.reach")} className="grid min-w-0 flex-1 auto-rows-fr">
          {reach.map((one) => (
            <li key={one.part} className="flex items-center py-1">
              {card(one)}
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}

/** C: a sentence, in which each answer leads to where it can be changed. */
function Sentence({ id, app, who, reach, mayChange, openness }: { id: string; openness: Parts["exposure"] } & Lines & Pick<SectionProps, "app">) {
  const answer = (line: Line): ReactNode => {
    const text = line.part === "exposure" && openness !== "lan" ? line.value : inSentence(line)
    const look = cn("font-medium [overflow-wrap:anywhere]", line.isPublic && "text-warning")
    if (!mayChange) return <strong className={look}>{text}</strong>
    return (
      <a href={links.appNetwork(id, line.part)} aria-label={`${line.label}: ${line.value}`} className={cn(look, "rounded-md underline decoration-input underline-offset-4 hover:decoration-current")}>
        {text}
      </a>
    )
  }
  const [internet, lan, apps] = reach
  const notes = [who, ...reach].flatMap(({ part, label, note }) => (note ? [{ part, label, ...note }] : []))
  return (
    <div className="space-y-3">
      <div className="space-y-1 text-[1.0625rem] leading-8">
        <p>{rich(openness === "lan" ? "try.opens" : "try.canOpen", { app: app.name, who: answer(who) })}</p>
        <p>{rich("try.reaches", { internet: answer(internet!), lan: answer(lan!), apps: answer(apps!) })}</p>
      </div>
      {notes.length > 0 && (
        <ul className="space-y-1 text-sm">
          {notes.map(({ part, label, text, tone, alone }) => (
            <li key={part} className={cn("[overflow-wrap:anywhere]", TONES[tone])}>
              {alone ?? `${label}: ${lower(text)}`}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function ReachSection({ design, ...props }: SectionProps & { design: Exclude<Design, "now"> }) {
  const { id, app, info, change } = props
  const lines = linesOf(props)
  // In the drawing, each has its reason next to it.
  const help = [lines.open, ...(design === "b" ? [] : allReasons(lines.reach)), ...lines.about].join("\n\n")
  return (
    <Section title={t("try.title")} help={help}>
      {design === "a" && <List id={id} {...lines} />}
      {design === "b" && <Picture id={id} app={app} {...lines} />}
      {design === "c" && <Sentence id={id} app={app} openness={withChange(info, change).exposure} {...lines} />}
      <Changing isChanging={info.isChanging} />
    </Section>
  )
}
