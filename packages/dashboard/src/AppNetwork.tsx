import { ChevronRight } from "lucide-react"
import { type ReactNode, useEffect, useState } from "react"
import { flushSync } from "react-dom"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { get } from "@/lib/api"
import { AppsIcon, HomeIcon, InternetIcon, WhoIcon } from "@/lib/icons"
import { changeOf, cleanName, hintsFor, isGiven, isIp, type Part, type Parts, partsOf, REACH, reasonLine, reasonLines, summary, withChange } from "@/lib/network"
import { may } from "@/lib/people"
import { go, links } from "@/lib/route"
import { formatWhen, t } from "@/lib/text"
import { cn } from "@/lib/utils"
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
import { DesignBar, ReachSection, useDesign } from "./AppReach.tsx"
import { OpenToAll } from "./OpenToAll.tsx"
import { Back, Choice, Help, Rows, Section, Title } from "./parts.tsx"

export type SectionProps = { id: string; app: AppInfo; info: AppNetworkInfo; reasons?: Reasons; change: NetworkChange; box: BoxInfo; boxName: string }

const ICONS = { exposure: WhoIcon, internet: InternetIcon, lan: HomeIcon, apps: AppsIcon }

export function NetworkSection(props: SectionProps) {
  const design = useDesign()
  return (
    <>
      {design === "now" ? <SectionNow {...props} /> : <ReachSection design={design} {...props} />}
      <DesignBar design={design} />
    </>
  )
}

/** On an app's page, before and after installing. Each line leads to where it can be changed. */
function SectionNow({ id, app, info, reasons, change, box, boxName }: SectionProps) {
  const network = withChange(info, change)
  const mayChange = info.canChange === true && may(box, "apps.network")
  const standard = partsOf(info.standard)
  const line = (part: Part) => {
    const off = hintsFor(part, info.hints).filter((hint) => !isGiven(hint, network, box))
    const missing = off.filter(({ isNeeded }) => isNeeded).map(({ name }) => name)
    const extra = off.filter(({ isNeeded }) => !isNeeded).map(({ name }) => name)
    return (
        <span className="min-w-0 flex-1">
          {/* Its name is the section's title already. */}
          <span className="block font-medium">{part === "exposure" ? summary(part, network, box) : t(`part.${part}`)}</span>
          <span className="line-clamp-3 block text-xs [overflow-wrap:anywhere] text-muted-foreground">
            {part === "exposure" ? t(`exposure.${network.exposure}.text`) : summary(part, network, box)}
          </span>
          {!isEqual(network[part], standard[part]) && (
            <span className="block text-xs [overflow-wrap:anywhere] text-muted-foreground">
              {t("reach.standard", { what: summary(part, standard, box) })}
            </span>
          )}
          {reasonLines(part, reasons, box).map((line) => (
            // Whole for who is about to install it, and on the page behind this.
            <span key={line} className={cn("text-xs [overflow-wrap:anywhere] text-muted-foreground", app.enabled && mayChange ? "line-clamp-3" : "block")}>
              {line}
            </span>
          ))}
          {missing.length > 0 && (
            <span className="block text-xs text-destructive">{t("network.missing", { app: app.name, what: missing.join(", ") })}</span>
          )}
          {extra.length > 0 && (
            <span className="block text-xs text-muted-foreground">{t("network.extra", { what: extra.join(", ") })}</span>
          )}
          {part === "exposure" && info.link && network.exposure !== "lan" && (
            <span className="block text-xs [overflow-wrap:anywhere] text-muted-foreground">{info.link}</span>
          )}
        </span>
    )
  }
  const row = (part: Part) => {
    const Icon = ICONS[part]
    const icon = <Icon className="size-4.5 shrink-0 text-muted-foreground" aria-hidden />
    return (
    <li key={part}>
      {mayChange ? (
        <a href={links.appNetwork(id, part)} className="flex min-h-13 items-center gap-4 rounded-md py-3">
          {icon}
          {line(part)}
          <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
        </a>
      ) : (
        <div className="flex min-h-13 items-center gap-4 py-3">
          {icon}
          {line(part)}
        </div>
      )}
    </li>
    )
  }
  return (
    <>
      <Section title={t("part.exposure")}>
        <Rows>{row("exposure")}</Rows>
      </Section>
      <Section title={t("reach.title")}>
        <Rows>{REACH.map(row)}</Rows>
        <p className="text-xs text-muted-foreground" role="status">
          {t(info.isChanging ? "network.changing" : "reach.rest", { box: boxName })}
        </p>
      </Section>
    </>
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

function OtherApps({ id, app, info, reasons, box, value, set }: EditProps<"apps"> & { id: string }) {
  const hints = hintsFor("apps", info.hints).flatMap((hint) => (hint.to === "app" ? [hint] : []))
  const others = Object.entries(box.apps).filter(([other, { enabled }]) => other !== id && (enabled || value.includes(other) || reasons?.apps[other]))
  return (
    <>
      <Missing app={app} hints={hints.filter((hint) => !isGiven(hint, { ...info.now.egress, apps: value }, box))} />
      {others.length === 0 ? (
        <p>{t("apps.noOthers")}</p>
      ) : (
        <Rows>
          {others.map(([other, { name, description, enabled }]) => (
            <Row
              key={other}
              title={name}
              text={enabled ? (hints.find((hint) => hint.app === other)?.name ?? description) : t("app.notInstalled")}
              reason={reasonLine(reasons?.apps[other])}
            >
              <Switch
                aria-label={name}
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
  const can = (openness: Openness) => info.exposures.includes(openness) && (openness === "lan" || openness === "private" || mayPublish(openness))
  const opens = info.opens.length > 0 ? info.opens : (["public"] as const)
  const first = opens.find(can)
  const isAway = value !== "lan"
  return (
    <>
      <div className="divide-y border-y" role="radiogroup" aria-label={t("part.exposure")}>
        <Choice group="where" title={t("exposure.lan")} text={t("exposure.lan.text")} isChosen={!isAway} onChoose={() => set("lan")} />
        <Choice
          group="where"
          title={t("exposure.away")}
          text={t(can("private") || first ? "exposure.away.text" : info.exposures.includes(opens[0]!) ? "exposure.public.ask" : "exposure.away.not")}
          isChosen={isAway}
          isDisabled={!can("private") && !first}
          onChoose={() => (can("private") ? set("private") : setAsked(first))}
        />
      </div>
      {isAway && (
        <Section title={t("exposure.how")}>
          <div className="divide-y border-y" role="radiogroup" aria-label={t("exposure.how")}>
            <Choice
              group="how"
              title={t("exposure.private")}
              text={t(can("private") ? "exposure.private.text" : "exposure.private.not", { box: boxName })}
              isChosen={value === "private"}
              isDisabled={!can("private")}
              onChoose={() => set("private")}
            />
            {opens.map((one) => (
              <Choice
                key={one}
                group="how"
                title={t(`exposure.${one}`)}
                text={t(!mayPublish(one) ? "exposure.public.ask" : info.publicNeeds ? `exposure.public.${info.publicNeeds}` : `exposure.${one}.text`, { box: boxName, app: app.name })}
                isChosen={value === one}
                isDisabled={!can(one)}
                onChoose={() => value !== one && setAsked(one)}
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
          set(openness)
          setAsked(undefined)
        }}
      />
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
  const back = only !== undefined ? links.appTab(id, "access") : app.enabled ? links.appTab(id, "settings") : links.app(id)
  // The catalog's own choice can be one that this person may not make.
  const mayReset = part !== "exposure" || info.standard.ingress.from !== "public" || may(box, "apps.public")
  const props = { app, info, reasons, box, boxName }
  const submit = (value: Parts[Part] | null) => {
    setIsSending(true)
    void save(changeOf(part, value))
      .then((isDone) => isDone && go(back))
      .finally(() => setIsSending(false))
  }
  return (
    <div>
      <Back href={back}>{app.name}</Back>
      <form
        className="space-y-8"
        onSubmit={(e) => {
          e.preventDefault()
          submit(network[part])
        }}
      >
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Title>{t(`part.${part}`)}</Title>
            {part === "lan" && <Help about={t("part.lan")} text={t("part.lan.help")} />}
          </div>
          <p className="text-muted-foreground">{t(`part.${part}.text`, { app: app.name })}</p>
          {/* Of other apps, each has its own in its row. */}
          {part !== "apps" &&
            reasonLines(part, reasons, box).map((line) => (
              <p key={line} className="[overflow-wrap:anywhere] text-muted-foreground">
                {line}
              </p>
            ))}
        </div>
        {part === "internet" && <Internet {...props} value={network.internet} set={(internet) => setNetwork({ ...network, internet })} />}
        {part === "lan" && <Home {...props} value={network.lan} set={(lan) => setNetwork({ ...network, lan })} />}
        {part === "apps" && <OtherApps {...props} id={id} value={network.apps} set={(apps) => setNetwork({ ...network, apps })} />}
        {part === "exposure" && <WhoCanOpen {...props} value={network.exposure} set={(exposure) => setNetwork({ ...network, exposure })} />}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={isSending || isEqual(network[part], saved[part])}>
            {t("network.save")}
          </Button>
          {mayReset && !isEqual(saved[part], partsOf(info.standard)[part]) && (
            <Button type="button" variant="outline" disabled={isSending} onClick={() => submit(null)}>
              {t("network.standard")}
            </Button>
          )}
        </div>
      </form>
    </div>
  )
}
