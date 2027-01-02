import { type LucideIcon, TriangleAlert, X } from "lucide-react"
import { type ReactNode, useEffect, useId, useState } from "react"
import { flushSync } from "react-dom"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { get } from "@/lib/api"
import { AppsIcon, HomeIcon, InternetIcon, WhoIcon } from "@/lib/icons"
import { may } from "@/lib/people"
import { go, links } from "@/lib/route"
import { formatWhen, t } from "@/lib/text"
import { cn } from "@/lib/utils"
import { appName } from "@erf/contract/messages.ts"
import { changeOf, cleanName, differingIn, hintsFor, isGiven, isIp, mdnsOf, mergeChanges, offIn, type Part, type Parts, REACH, reachOf, standardOf, reasonLine, reasonsFor, withChange } from "@erf/contract/network.ts"
import {
  type AppInfo,
  type AppNetworkInfo,
  type BoxInfo,
  DOMAIN,
  MOST,
  namesOver,
  type NetworkChange,
  type NetworkHint,
  type Openness,
  opennessOf,
  type Reasons,
  type SeenDevice,
} from "@erf/contract/request.ts"
import { OpenToAll } from "./OpenToAll.tsx"
import { AppIcon, Back, Choice, Help, Rows, Section, Title } from "./parts.tsx"

type SectionProps = { id: string; app: AppInfo; info: AppNetworkInfo; reasons?: Reasons; change: NetworkChange; box: BoxInfo; boxName: string }

const ICONS = { internet: InternetIcon, lan: HomeIcon, apps: AppsIcon }
const STROKES = { all: "stroke-foreground", some: "stroke-foreground [stroke-dasharray:4_5]", none: "stroke-border" }
type Level = keyof typeof STROKES

/** From the app to the middle of each of the rows next to it, which are all as high. */
function Branches({ levels, path, className }: { levels: Level[]; path: (y: number) => string; className: string }) {
  const branches = levels.map((level, i) => ({ level, y: 50 + i * 100 }))
  return (
    <div className={cn("relative shrink-0", className)} aria-hidden>
      <svg viewBox={`0 0 100 ${levels.length * 100}`} preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible" fill="none">
        {/* What is open lies over what is not. */}
        {branches.toSorted((a, b) => Number(b.level === "none") - Number(a.level === "none")).map(({ level, y }) => (
          <path key={y} d={path(y)} className={STROKES[level]} strokeWidth="2" vectorEffect="non-scaling-stroke" />
        ))}
      </svg>
      <div className="absolute inset-0 grid auto-rows-fr">
        {branches.map(({ level, y }) => (
          <span key={y} className="flex items-center justify-end">
            {level === "none" && <X className="size-4 bg-background text-muted-foreground" />}
          </span>
        ))}
      </div>
    </div>
  )
}

type CardProps = {
  icon: LucideIcon
  label: string
  value: string
  level: Level
  /** Where it can be changed. */
  href?: string
  isPublic?: boolean
  note?: string
  isBad?: boolean
  help?: string
}

function Card({ icon: Icon, label, value, level, href, isPublic, note, isBad, help }: CardProps) {
  const noteId = useId()
  const text = (
    <>
      <span className="block text-xs text-muted-foreground">{label}</span>{" "}
      <span className={cn("block [overflow-wrap:anywhere]", level === "none" ? "text-muted-foreground" : "font-medium")}>{value}</span>
    </>
  )
  return (
    <div
      className={cn(
        "relative flex h-full items-center gap-3 rounded-lg border bg-card px-3.5 py-2.5",
        level === "none" && "border-dashed bg-transparent",
        isPublic && "border-warning bg-warning-soft",
        href && "hover:bg-muted",
      )}
    >
      {isPublic ? <TriangleAlert className="size-4.5 shrink-0 text-warning" aria-hidden /> : <Icon className="size-4.5 shrink-0 text-muted-foreground" aria-hidden />}
      <div className="min-w-0 flex-1">
        {href ? (
          <a
            href={href}
            aria-describedby={note && noteId}
            className="outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-ring"
          >
            {text}
          </a>
        ) : (
          text
        )}
        {note && (
          <p id={noteId} className={cn("text-xs [overflow-wrap:anywhere]", isBad ? "text-destructive" : !isPublic && "text-muted-foreground")}>
            {note}
          </p>
        )}
      </div>
      {help && (
        <span className="relative z-10 shrink-0">
          <Help about={label} text={help} />
        </span>
      )}
    </div>
  )
}

/** On an app's page, before and after installing. The lines are only a picture: the cards say it all. */
export function NetworkSection({ id, app, info, reasons, change, box, boxName }: SectionProps) {
  const now = withChange(info, change)
  const mayChange = info.canChange === true && may(box, "apps.network")
  const hrefOf = (part: Part) => (mayChange ? links.appNetwork(id, part) : undefined)
  const { to } = now.exposure
  const isPublic = to === "public" || to === "whole"
  const others = Object.entries(differingIn(now.exposure)).map(([port, from]) => `${info.ports?.[port]}: ${t(`exposure.${from}`)}`)
  const reach = REACH.map((part) => ({ part, ...reachOf(part, now, box) }))
  const nameOf = (hint: NetworkHint) => {
    if (hint.to !== "app") return hint.name
    return box.apps[hint.app]?.enabled ? appName(box, hint.app) : t("reach.notInstalled", { app: appName(box, hint.app) })
  }
  const listOf = (hints: NetworkHint[]) => hints.map(nameOf).join(", ")
  const mdns = info.hasMdns && mdnsOf(now)
  const found = mdns && [mdns.query && t("mdns.query"), mdns.respond && t("mdns.respond")].filter(Boolean).join(", ")
  const card = ({ part, level, names }: (typeof reach)[number]) => {
    const { missing, turnedOff, extra } = offIn(part, now, info, box)
    const because = reasonsFor(part, reasons, box).map(({ about, reason }) => (part === "apps" ? t("reach.reasonApp", { app: about, reason }) : reason))
    const help = [
      extra.length > 0 && t("reach.could", { what: listOf(extra) }),
      app.enabled && because.length > 0 && t("reach.because", { app: app.name, reason: because.join(" ") }),
    ]
    const value = () => {
      if (level !== "some") return t(level === "all" ? "internet.open" : "internet.none")
      // Who can't go to the page behind it sees all of them here.
      return mayChange && names.length > 1 ? t("reach.more", { name: names[0]!, count: names.length - 1 }) : names.join(", ")
    }
    return (
      <Card
        icon={ICONS[part]}
        label={t(`part.${part}`)}
        value={value()}
        level={level}
        href={hrefOf(part)}
        note={missing.length > 0 ? t("reach.missing", { what: listOf(missing) }) : turnedOff.length > 0 ? t("reach.off", { what: listOf(turnedOff) }) : (part === "lan" && found) || undefined}
        isBad={missing.length > 0}
        help={help.filter(Boolean).join(" ")}
      />
    )
  }
  const levels = reach.map(({ level }) => level)
  // Who is about to install it reads them without asking: there can be a warning in it.
  const whyMdns = info.hasMdns && reasonLine(reasons?.mdns)
  const before = app.enabled ? [] : REACH.flatMap((part) => [...reasonsFor(part, reasons, box), ...(part === "lan" && whyMdns ? [{ about: t("mdns.title"), reason: whyMdns }] : [])])
  return (
    <Section title={t("reach.title")} help={t(`reach.help.${to}`, { app: app.name, box: boxName })}>
      <div className="sm:flex sm:items-center">
        <div className="sm:w-48 sm:shrink-0">
          <Card
            icon={WhoIcon}
            label={t("part.exposure")}
            value={t(`exposure.${to}`)}
            level="some"
            href={hrefOf("exposure")}
            isPublic={isPublic}
            note={[isPublic && info.link && t("reach.at", { link: info.link.replace("https://", "") }), ...others].filter(Boolean).join(". ") || undefined}
          />
        </div>
        <div className={cn("ml-[calc(1.5rem-1px)] h-5 w-0.5 sm:ml-0 sm:h-0.5 sm:w-8 sm:shrink-0", isPublic ? "bg-warning" : "bg-foreground")} aria-hidden />
        <div className="flex items-center gap-3">
          <AppIcon app={app} className="size-12 sm:size-14" />
          <span className="min-w-0 font-medium [overflow-wrap:anywhere] sm:sr-only">{app.name}</span>
        </div>
        <div className="flex sm:min-w-0 sm:flex-1">
          <Branches levels={levels} className="w-12 sm:hidden" path={(y) => `M50 0 V${y - 25} Q50 ${y} 100 ${y}`} />
          <Branches levels={levels} className="w-14 max-sm:hidden" path={(y) => `M0 ${levels.length * 50} C60 ${levels.length * 50} 40 ${y} 100 ${y}`} />
          <ul aria-label={t("reach.what")} className="grid min-w-0 flex-1 auto-rows-fr">
            {reach.map((one) => (
              <li key={one.part} className="py-1">
                {card(one)}
              </li>
            ))}
          </ul>
        </div>
      </div>
      {before.length > 0 && (
        <div className="space-y-1 pt-1 text-sm">
          <h3 className="text-muted-foreground">{t("reach.why", { app: app.name })}</h3>
          {before.map(({ about, reason }) => (
            <p key={about} className="[overflow-wrap:anywhere]">
              {t("reach.reasonApp", { app: about, reason })}
            </p>
          ))}
        </div>
      )}
      <p className="text-xs text-muted-foreground" role="status">
        {info.isChanging && t("network.changing")}
      </p>
    </Section>
  )
}

type EditProps<P extends Part> = {
  app: AppInfo
  info: AppNetworkInfo
  reasons?: Reasons
  box: BoxInfo
  boxName: string
  value: Parts[P]
  set: (value: Parts[P]) => void
}

function Modes<M extends string>({ label, modes, mode, set }: { label: string; modes: { mode: M; title: string; text: string }[]; mode: M; set: (mode: M) => void }) {
  return (
    <div className="divide-y border-y" role="radiogroup" aria-label={label}>
      {modes.map((one) => (
        <Choice key={one.mode} group="mode" title={one.title} text={one.text} isChosen={one.mode === mode} onChoose={() => set(one.mode)} />
      ))}
    </div>
  )
}

/** The part of the catalog's lines that this choice leaves without what they need. */
function Missing({ app, hints }: { app: AppInfo; hints: NetworkHint[] }) {
  const needed = hints.filter(({ isNeeded }) => isNeeded).map(({ name }) => name)
  if (needed.length === 0) return null
  return <p className="text-destructive">{t("network.missing", { app: app.name, what: needed.join(", ") })}</p>
}

/** For a button that goes away with its row: the focus goes to the row that is next, or else to the title of the sites. */
function leaveRow(button: HTMLElement, change: () => void) {
  const row = button.closest("li")
  const next = row?.nextElementSibling ?? row?.previousElementSibling
  flushSync(change)
  const target = next?.querySelector<HTMLElement>("button, input") ?? document.getElementById("sites")
  target?.focus()
}

type RowProps = { title: string; text?: string; reason?: string | null; children: ReactNode }

function Row({ title, text, reason, children }: RowProps) {
  return (
    <li className="flex min-h-13 items-center gap-4 py-2.5">
      <div className="min-w-0 flex-1">
        <p className="font-medium [overflow-wrap:anywhere]">{title}</p>
        {text && <p className="text-xs [overflow-wrap:anywhere] text-muted-foreground">{text}</p>}
        {reason && <p className="text-xs [overflow-wrap:anywhere] text-muted-foreground">{reason}</p>}
      </div>
      {children}
    </li>
  )
}

type AddProps = { label: string; example: string; problem: string; parse: (text: string) => string | null; add: (value: string) => void }

/** `parse`: null for what it can't be. */
function Add({ label, example, problem, parse, add }: AddProps) {
  const [text, setText] = useState("")
  const [isWrong, setIsWrong] = useState(false)
  const submit = () => {
    const value = parse(text)
    setIsWrong(value === null)
    if (value === null) return
    add(value)
    setText("")
  }
  return (
    <div className="space-y-1.5">
      <label className="block text-sm font-medium" htmlFor="add">
        {label}
      </label>
      <div className="flex max-w-md gap-2">
        <Input
          id="add"
          placeholder={example}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          value={text}
          aria-invalid={isWrong}
          aria-describedby={isWrong ? "add-problem" : undefined}
          onChange={(e) => {
            setText(e.target.value)
            setIsWrong(false)
          }}
          onKeyDown={(e) => {
            // Adds this one; it does not save the page.
            if (e.key !== "Enter") return
            e.preventDefault()
            submit()
          }}
        />
        <Button type="button" variant="outline" disabled={!text.trim()} onClick={submit}>
          {t("network.add")}
        </Button>
      </div>
      {isWrong && (
        <p id="add-problem" className="text-sm text-destructive" role="alert">
          {problem}
        </p>
      )}
    </div>
  )
}

/** What it may reach already, and the websites it used, but `without`. */
const onlySites = ({ now, used = [] }: AppNetworkInfo, without = ""): Parts["internet"] => {
  const names = [...new Set([...now.egress.internet.names, ...used])]
  const over = namesOver(names, without)
  return { mode: "listed", names: names.filter((name) => !over.includes(name)).slice(0, MOST) }
}

function Internet({ app, info, box, value, set }: EditProps<"internet">) {
  const { mode, names } = value
  const hints = hintsFor("internet", info.hints).flatMap((hint) => (hint.to === "internet" ? [hint] : []))
  const listed = hints.filter((hint) => hint.names.length > 0)
  const before = info.now.egress.internet
  const used = (info.used ?? []).filter((name) => namesOver(before.names, name).length === 0 && !listed.some((hint) => hint.names.includes(name)))
  const own = names.filter((name) => !used.includes(name) && !listed.some((hint) => hint.names.includes(name)))
  const blocked = info.blocked.filter(({ to, name }) => to === "internet" && !names.includes(name))
  const add = (more: string[]) => set({ mode: "listed", names: [...new Set([...names, ...more])] })
  const drop = (less: string[]) => set({ mode, names: names.filter((name) => !less.includes(name)) })
  const network = { ...info.now.egress, internet: value }
  return (
    <>
      <Modes
        label={t("part.internet")}
        mode={mode}
        set={(chosen) => {
          const isFirst = chosen === "listed" && before.mode === "open" && isEqual(names, before.names)
          set(isFirst ? onlySites(info) : { mode: chosen, names })
        }}
        modes={[
          { mode: "none", title: t("internet.none"), text: t("internet.none.text") },
          { mode: "listed", title: t("internet.listed"), text: t("internet.listed.text") },
          { mode: "open", title: t("internet.open"), text: t("internet.open.text") },
        ]}
      />
      <Missing app={app} hints={hints.filter((hint) => !isGiven(hint, network, box))} />
      {mode === "listed" && used.length > 0 && (
        <Section title={t("network.used")}>
          <Rows>
            {used.map((name) => (
              <Row key={name} title={name}>
                <Switch aria-label={name} checked={names.includes(name)} onChange={(e) => (e.target.checked ? add([name]) : drop([name]))} />
              </Row>
            ))}
          </Rows>
        </Section>
      )}
      {mode === "listed" && (
        <Section id="sites" title={t("internet.addresses")}>
          {listed.length + own.length > 0 && (
            <Rows>
              {listed.map((hint) => (
                <Row key={hint.name} title={hint.name} text={hint.names.join(", ")}>
                  {hint.isNeeded && <span className="text-xs text-muted-foreground">{t("reach.needed")}</span>}
                  <Switch
                    aria-label={hint.name}
                    checked={isGiven(hint, network, box)}
                    onChange={(e) => (e.target.checked ? add(hint.names) : drop(hint.names))}
                  />
                </Row>
              ))}
              {own.map((name) => (
                <Row key={name} title={name}>
                  <Button type="button" variant="ghost" className="-mr-3.5" aria-label={t("network.dropOne", { name })} onClick={(e) => leaveRow(e.currentTarget, () => drop([name]))}>
                    {t("network.drop")}
                  </Button>
                </Row>
              ))}
            </Rows>
          )}
          <Add
            label={t("internet.add")}
            example="example.com"
            problem={t("internet.wrong")}
            parse={(text) => (DOMAIN.test(cleanName(text)) ? cleanName(text) : null)}
            add={(name) => add([name])}
          />
          <p className="text-xs text-muted-foreground">{t("internet.names.text")}</p>
        </Section>
      )}
      {mode !== "open" && blocked.length > 0 && (
        <Section title={t("network.blocked")}>
          <Rows>
            {blocked.map(({ id, name, times, last }) => (
              <Row key={id} title={name} text={t("network.times", { count: times, when: formatWhen(last) })}>
                <Button type="button" variant="outline" aria-label={t("network.allowOne", { name })} onClick={(e) => leaveRow(e.currentTarget, () => add([name]))}>
                  {t("network.allow")}
                </Button>
              </Row>
            ))}
          </Rows>
        </Section>
      )}
    </>
  )
}

function Home({ app, info, box, value, set, boxName }: EditProps<"lan">) {
  const [seen, setSeen] = useState<SeenDevice[]>()
  useEffect(() => void get<SeenDevice[]>("network/devices").then(setSeen, () => setSeen([])), [])
  const { mode, devices } = value
  const hints = hintsFor("lan", info.hints)
  // Chosen ones stay in sight when they are switched off.
  const all = [...(seen ?? []), ...devices.filter(({ id }) => !seen?.some((one) => one.id === id)).map((one) => ({ ...one, ip: "" }))]
  const blockedTimes = (id: string) => info.blocked.find((one) => one.to === "lan" && one.id === id)
  const choose = (device: SeenDevice, isOn: boolean) =>
    set({ mode, devices: isOn ? [...devices, { id: device.id, name: device.name }] : devices.filter(({ id }) => id !== device.id) })
  const textFor = (device: SeenDevice) => {
    const blocked = blockedTimes(device.id)
    const isChosen = devices.some(({ id }) => id === device.id)
    return [
      device.ip || t("lan.away"),
      blocked && !isChosen && t("lan.tried", { app: app.name, when: formatWhen(blocked.last) }),
    ]
      .filter(Boolean)
      .join(". ")
  }
  return (
    <>
      <Modes
        label={t("part.lan")}
        mode={mode}
        set={(chosen) => set({ mode: chosen, devices })}
        modes={[
          { mode: "none", title: t("lan.none"), text: t("lan.none.text") },
          { mode: "listed", title: t("lan.listed"), text: t("lan.listed.text") },
          { mode: "all", title: t("lan.all"), text: t("lan.all.text", { box: boxName }) },
        ]}
      />
      <Missing app={app} hints={hints.filter((hint) => !isGiven(hint, { ...info.now.egress, lan: value }, box))} />
      {mode === "listed" && (
        <Section title={t("lan.devices")}>
          {seen === undefined && <p role="status">{t("lan.looking")}</p>}
          {all.length > 0 && (
            <Rows>
              {all.map((device) => (
                <Row key={device.id} title={device.name} text={textFor(device)}>
                  <Switch
                    aria-label={device.name}
                    checked={devices.some(({ id }) => id === device.id)}
                    onChange={(e) => choose(device, e.target.checked)}
                  />
                </Row>
              ))}
            </Rows>
          )}
          <Add
            label={t("lan.add")}
            example="192.168.1.20"
            problem={t("lan.wrong")}
            parse={(text) => (isIp(text.trim()) ? text.trim() : null)}
            add={(ip) => devices.some(({ id }) => id === ip) || set({ mode, devices: [...devices, { id: ip, name: ip }] })}
          />
          <p className="text-xs text-muted-foreground">{t("lan.add.text")}</p>
        </Section>
      )}
    </>
  )
}

function FindEachOther({ app, reasons, value, set }: Pick<EditProps<"lan">, "app" | "reasons"> & { value: Parts["mdns"]; set: (value: Parts["mdns"]) => void }) {
  const reason = reasonLine(reasons?.mdns)
  const { query, respond } = mdnsOf({ mdns: value })
  return (
    <Section title={t("mdns.title")}>
      {reason && <p className="[overflow-wrap:anywhere] text-muted-foreground">{t("reach.because", { app: app.name, reason })}</p>}
      <Rows>
        <Row title={t("mdns.query")} text={t("mdns.query.text")}>
          <Switch aria-label={t("mdns.query")} checked={query} disabled={respond} onChange={(e) => set({ ...value, query: e.target.checked })} />
        </Row>
        <Row title={t("mdns.respond")} text={t("mdns.respond.text")}>
          <Switch aria-label={t("mdns.respond")} checked={respond} onChange={(e) => set({ ...value, respond: e.target.checked })} />
        </Row>
      </Rows>
      <p className="text-xs text-muted-foreground">{t("mdns.text")}</p>
    </Section>
  )
}

function OtherApps({ id, app, info, reasons, box, value, set }: EditProps<"apps"> & { id: string }) {
  const hints = hintsFor("apps", info.hints).flatMap((hint) => (hint.to === "app" ? [hint] : []))
  const others = Object.entries(box.apps).filter(([other, { enabled }]) => other !== id && (enabled || value.includes(other) || reasons?.apps[other]))
  const textOf = (other: string, { description, enabled }: AppInfo) => {
    if (!enabled) return t("app.notInstalled")
    return reasons?.apps[other] ? undefined : (hints.find((hint) => hint.app === other)?.name ?? description)
  }
  const reasonOf = (other: string) => {
    const reason = reasonLine(reasons?.apps[other])
    return reason && t("reach.because", { app: app.name, reason })
  }
  return (
    <>
      <Missing app={app} hints={hints.filter((hint) => !isGiven(hint, { ...info.now.egress, apps: value }, box))} />
      {others.length === 0 ? (
        <p>{t("apps.noOthers")}</p>
      ) : (
        <Rows>
          {others.map(([other, one]) => (
            <Row key={other} title={one.name} text={textOf(other, one)} reason={reasonOf(other)}>
              <Switch
                aria-label={one.name}
                checked={value.includes(other)}
                onChange={(e) => set(e.target.checked ? [...value, other] : value.filter((one) => one !== other))}
              />
            </Row>
          ))}
        </Rows>
      )}
    </>
  )
}

function WhoCanOpen({ app, info, box, value, set, boxName }: EditProps<"exposure">) {
  const [asked, setAsked] = useState<"public" | "whole">()
  // Who may not open it to everyone may still leave it that way.
  const mayPublish = (openness: Openness) => may(box, "apps.public") || (info.now.ingress.from === "public" && openness !== "whole") || opennessOf(info.now.ingress) === "whole"
  const can = (openness: Openness) => info.exposures.includes(openness) && ((openness !== "public" && openness !== "whole") || mayPublish(openness))
  const opens = info.opens.length > 0 ? info.opens : (["public"] as const)
  const first = opens.find(can)
  const { to } = value
  const isAway = to !== "lan" && to !== "apps"
  const setTo = (to: Openness) => set({ ...value, to })
  return (
    <>
      <div className="divide-y border-y" role="radiogroup" aria-label={t("part.exposure")}>
        {(info.exposures.includes("apps") || to === "apps") && (
          <Choice group="where" title={t("exposure.apps")} text={t(app.port === undefined ? "exposure.apps.text" : "exposure.apps.page", { app: app.name })} isChosen={to === "apps"} onChoose={() => setTo("apps")} />
        )}
        <Choice group="where" title={t("exposure.lan")} text={t("exposure.lan.text")} isChosen={to === "lan"} onChoose={() => setTo("lan")} />
        <Choice
          group="where"
          title={t("exposure.away")}
          text={t(can("private") || first ? "exposure.away.text" : info.exposures.includes(opens[0]!) ? "exposure.public.ask" : "exposure.away.not")}
          isChosen={isAway}
          isDisabled={!can("private") && !first}
          onChoose={() => (can("private") ? setTo("private") : setAsked(first))}
        />
      </div>
      {isAway && (
        <Section title={t("exposure.how")}>
          <div className="divide-y border-y" role="radiogroup" aria-label={t("exposure.how")}>
            <Choice
              group="how"
              title={t("exposure.private")}
              text={t(can("private") ? "exposure.private.text" : "exposure.private.not", { box: boxName })}
              isChosen={to === "private"}
              isDisabled={!can("private")}
              onChoose={() => setTo("private")}
            />
            {opens.map((one) => (
              <Choice
                key={one}
                group="how"
                title={t(`exposure.${one}`)}
                text={t(!mayPublish(one) ? "exposure.public.ask" : info.publicNeeds ? `exposure.public.${info.publicNeeds}` : `exposure.${one}.text`, { box: boxName, app: app.name })}
                isChosen={to === one}
                isDisabled={!can(one)}
                onChoose={() => to !== one && setAsked(one)}
              />
            ))}
          </div>
        </Section>
      )}
      <OpenToAll
        asked={asked}
        app={app}
        boxName={boxName}
        info={info}
        canPrivate={can("private")}
        onClose={() => setAsked(undefined)}
        choose={(openness) => {
          setTo(openness)
          setAsked(undefined)
        }}
      />
      {Object.entries(value.ports).map(([port, from]) => (
        <Section key={port} title={info.ports?.[port] ?? port}>
          <div className="divide-y border-y" role="radiogroup" aria-label={info.ports?.[port] ?? port}>
            {(["apps", "lan", "private"] as const).map((one) => (
              <Choice
                key={one}
                group={port}
                title={t(`exposure.${one}`)}
                text={t(one === "private" && !can("private") ? "exposure.private.not" : `exposure.${one}.text`, { app: app.name, box: boxName })}
                isChosen={from === one}
                isDisabled={one === "private" && !can("private")}
                onChoose={() => set({ ...value, ports: { ...value.ports, [port]: one } })}
              />
            ))}
          </div>
        </Section>
      ))}
    </>
  )
}

const isEqual = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

type PageProps = Omit<SectionProps, "info"> & {
  part: Part
  info: AppNetworkInfo
  /** Starts with only the websites it used, but this one. */
  only?: string
  /** For an app that is not installed yet it is only kept for the installation. */
  save: (change: NetworkChange) => Promise<boolean>
}

export function NetworkPage({ id, app, info, reasons, change, box, boxName, part, only, save }: PageProps) {
  const saved = withChange(info, change)
  const [network, setNetwork] = useState(only === undefined ? saved : { ...saved, internet: onlySites(info, only) })
  const [isSending, setIsSending] = useState(false)
  const back = only !== undefined ? links.appTab(id, "access") : app.enabled ? links.appSettings(id, "network") : links.app(id)
  // The catalog's own choice can be one that this person may not make.
  const mayReset = part !== "exposure" || info.standard.ingress.from !== "public" || may(box, "apps.public")
  const props = { app, info, reasons, box, boxName }
  // Of other apps, each has its own in its row.
  const reason = part === "internet" || part === "lan" ? reasonLine(reasons?.[part]) : null
  const parts: (keyof Parts)[] = part === "lan" && info.hasMdns ? ["lan", "mdns"] : [part]
  const changed = parts.filter((one) => !isEqual(network[one], saved[one]))
  const submit = (changes: NetworkChange[]) => {
    setIsSending(true)
    void save(changes.reduce(mergeChanges))
      .then((isDone) => isDone && go(back))
      .finally(() => setIsSending(false))
  }
  return (
    <div>
      <Back href={back}>{only !== undefined ? t("tab.access") : app.enabled ? t("app.network") : app.name}</Back>
      <form
        className="space-y-8"
        onSubmit={(e) => {
          e.preventDefault()
          submit(changed.map((one) => changeOf(one, network[one])))
        }}
      >
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Title>{t(`part.${part}`)}</Title>
            {part === "lan" && <Help about={t("part.lan")} text={t("part.lan.help")} />}
            {part === "apps" && <Help about={t("part.apps")} text={t("part.apps.help", { app: app.name })} />}
          </div>
          <p className="[overflow-wrap:anywhere] text-muted-foreground">{reason ? t("reach.because", { app: app.name, reason }) : t(`part.${part}.text`, { app: app.name })}</p>
        </div>
        {part === "internet" && <Internet {...props} value={network.internet} set={(internet) => setNetwork({ ...network, internet })} />}
        {part === "lan" && <Home {...props} value={network.lan} set={(lan) => setNetwork({ ...network, lan })} />}
        {part === "lan" && info.hasMdns && <FindEachOther app={app} reasons={reasons} value={network.mdns} set={(mdns) => setNetwork({ ...network, mdns })} />}
        {part === "apps" && <OtherApps {...props} id={id} value={network.apps} set={(apps) => setNetwork({ ...network, apps })} />}
        {part === "exposure" && <WhoCanOpen {...props} value={network.exposure} set={(exposure) => setNetwork({ ...network, exposure })} />}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={isSending || changed.length === 0}>
            {t("network.save")}
          </Button>
          {mayReset && parts.some((one) => !isEqual(saved[one], standardOf(info)[one])) && (
            <Button type="button" variant="outline" disabled={isSending} onClick={() => submit(parts.map((one) => changeOf(one, null)))}>
              {t("network.standard")}
            </Button>
          )}
        </div>
      </form>
    </div>
  )
}
