import { LoaderCircle } from "lucide-react"
import { useCallback, useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { get } from "@/lib/api"
import { links } from "@/lib/route"
import { sentence, t } from "@/lib/text"
import { type HomeDnsInfo, PUBLIC_DNS } from "@erf/contract/request.ts"
import { Confirm } from "./Confirm.tsx"
import { CopyField } from "./InviteLink.tsx"
import { Back, Choice, Help, Section, Title } from "./parts.tsx"

const ROUTERS = ["fritz", "unifi", "asus", "tplink", "other", "cant"] as const

/** `pick`: null for the box itself. */
function Who({ info, boxName, pick }: { info: HomeDnsInfo; boxName: string; pick: (app: string | null) => void }) {
  const [asked, setAsked] = useState<{ id: string; name: string }>()
  return (
    <Section title={t("homeDns.who")} help={t("homeDns.who.help", { box: boxName })}>
      <div className="divide-y border-y" role="radiogroup" aria-label={t("homeDns.who")}>
        <Choice group="home-dns" isChosen={info.app === null} onChoose={() => pick(null)} title={boxName} text={t("homeDns.who.box")} />
        {info.apps.map((app) => (
          <Choice key={app.id} group="home-dns" isChosen={info.app === app.id} onChoose={() => setAsked(app)} title={app.name} text={t("homeDns.who.app")} />
        ))}
      </div>
      <Confirm
        isOpen={asked !== undefined}
        onClose={() => setAsked(undefined)}
        title={t("homeDns.app.title", { app: asked?.name ?? "" })}
        text={t("homeDns.app.text", { app: asked?.name ?? "" })}
        yes={t("homeDns.app.yes")}
        onYes={() => pick(asked!.id)}
      />
    </Section>
  )
}

function Router({ ip, app, boxName }: { ip: string; /** Its name, when one answers. */ app?: string; boxName: string }) {
  const [second, other] = PUBLIC_DNS
  return (
    <Section title={t("homeDns.router")}>
      <div className="space-y-1.5">
        <p className="text-sm font-medium">{t("homeDns.server")}</p>
        <CopyField label={t("homeDns.server")} value={ip} />
        <p className="text-xs text-muted-foreground">{t("homeDns.fixed", { box: boxName })}</p>
      </div>
      <div className="space-y-1.5">
        <p className="text-sm font-medium">{t("homeDns.second")}</p>
        <CopyField label={t("homeDns.second")} value={second} />
        <p className="text-xs text-muted-foreground">{[t("homeDns.second.text", { other, box: boxName }), app && t("homeDns.second.blocks", { app })].filter(Boolean).join(" ")}</p>
      </div>
      <details className="text-sm">
        <summary className="cursor-pointer">{t("homeDns.where")}</summary>
        <ul className="space-y-1 pt-2 text-xs text-muted-foreground">
          {ROUTERS.map((router) => (
            <li key={router}>{t(`homeDns.where.${router}`)}</li>
          ))}
        </ul>
      </details>
    </Section>
  )
}

function State({ info, boxName, turn, pick }: { info: HomeDnsInfo; boxName: string; turn: (to: "on" | "off") => void; pick: (app: string | null) => void }) {
  const [isAsking, setIsAsking] = useState(false)
  const { isOn, ip, devices, problem, busy, failure, apps, isAway } = info
  const app = apps.find(({ id }) => id === info.app)?.name
  if (busy) {
    return (
      <p className="flex items-center gap-2" role="status">
        <LoaderCircle className="size-4 animate-spin" aria-hidden />
        {t(`homeDns.busy.${busy === "on" && isOn ? "change" : busy}`)}
      </p>
    )
  }
  const failed = failure && (
    <p className="text-destructive" role="alert">
      {sentence(failure)}
    </p>
  )
  if (!isOn) {
    return (
      <>
        <p>{t("homeDns.off", { box: boxName })}</p>
        {failed}
        <Button onClick={() => turn("on")}>{t("homeDns.turnOn")}</Button>
      </>
    )
  }
  return (
    <>
      {failed}
      {problem && (
        <p className="text-destructive" role="alert">
          {t(`homeDns.${problem}`, { box: boxName })}
        </p>
      )}
      {devices !== null && <p role="status">{devices === 0 ? t("homeDns.nobody") : t("homeDns.devices", { count: devices, box: boxName })}</p>}
      {app && isAway && (
        <p className="text-destructive" role="alert">
          {t("homeDns.away", { app, box: boxName })}
        </p>
      )}
      <div className="space-y-8 py-4">
        {apps.length > 0 && <Who info={info} boxName={boxName} pick={pick} />}
        {ip && <Router ip={ip} app={app} boxName={boxName} />}
      </div>
      <Button variant="outline" onClick={() => setIsAsking(true)}>
        {t("homeDns.turnOff")}
      </Button>
      <Confirm
        isOpen={isAsking}
        onClose={() => setIsAsking(false)}
        title={t("homeDns.turnOff.title")}
        text={t("homeDns.turnOff.text", { ip: ip ?? boxName })}
        yes={t("homeDns.turnOff")}
        onYes={() => turn("off")}
      />
    </>
  )
}

export function HomeDns({ boxName, send }: { boxName: string; send: (path: string, body?: Record<string, unknown>) => Promise<unknown> }) {
  const [info, setInfo] = useState<HomeDnsInfo>()
  const load = useCallback(() => get<HomeDnsInfo>("home-dns").then(setInfo, () => {}), [])
  useEffect(() => {
    void load()
    const timer = setInterval(() => void load(), 3000)
    return () => clearInterval(timer)
  }, [load])
  return (
    <div>
      <Back href={links.settings}>{t("settings.title")}</Back>
      <div className="max-w-prose space-y-4">
        <div className="flex items-center gap-2">
          <Title>{t("homeDns.title")}</Title>
          <Help about={t("homeDns.title")} text={t("homeDns.help", { box: boxName })} />
        </div>
        {info ? <State info={info} boxName={boxName} turn={(to) => void send(`home-dns/${to}`).then(load)} pick={(app) => void send("home-dns/app", { app }).then(load)} /> : <p role="status">{t("loading")}</p>}
      </div>
    </div>
  )
}
