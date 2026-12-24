import { LoaderCircle } from "lucide-react"
import { useCallback, useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { get } from "@/lib/api"
import { may } from "@/lib/people"
import { links } from "@/lib/route"
import { formatWhen, isOlderThan, t } from "@/lib/text"
import type { BoxInfo, HelpInfo } from "../../server/request.ts"
import { Back, Section, Title } from "./parts.tsx"

type Send = (path: string, body?: Record<string, unknown>, failed?: string) => Promise<boolean>
type On = NonNullable<BoxInfo["help"]>
/** Normally it is connected within seconds. */
const isLate = ({ since }: On) => isOlderThan(since, 1 / 60)

/** On every page, for everyone: someone from outside can get in. */
export function HelpBar({ help, box, boxName, send }: { help: On; box: BoxInfo; boxName: string; send: Send }) {
  const canStop = may(box, "help.manage")
  return (
    <div className="border-b bg-muted print:hidden" role="status">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5 sm:px-6">
        <p className="min-w-0 flex-1 basis-64">
          {t("help.bar", { box: boxName, until: formatWhen(help.until) })} {!canStop && t("help.bar.ask")}
        </p>
        {canStop && (
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => void send("help/stop", {}, t("cant.helpStop"))}>
              {t("help.stop")}
            </Button>
            <Button variant="ghost" asChild>
              <a href={links.help}>{t("help.more")}</a>
            </Button>
          </div>
        )}
      </div>
    </div>
  )
}

function Status({ help, boxName, stop }: { help: On; boxName: string; stop: () => void }) {
  const names = { box: boxName }
  return (
    <div className="max-w-prose space-y-4 rounded-lg border px-5 py-4">
      <div className="space-y-1" role="status">
        {help.isConnected ? (
          <>
            <p className="font-medium">{t("help.on", names)}</p>
            <p>{t("help.on.text")}</p>
          </>
        ) : isLate(help) ? (
          <>
            <p className="font-medium">{t("help.offline", names)}</p>
            <p>{t("help.offline.text", names)}</p>
          </>
        ) : (
          <>
            <p className="flex items-center gap-2 font-medium">
              <LoaderCircle className="size-4 shrink-0 animate-spin" aria-hidden />
              {t("help.connecting")}
            </p>
            <p>{t("help.connecting.text")}</p>
          </>
        )}
      </div>
      <p>{t("help.until", { until: formatWhen(help.until) })}</p>
      <Button onClick={stop}>{t("help.stop")}</Button>
    </div>
  )
}

function Start({ info, boxName, start }: { info: HelpInfo; boxName: string; start: () => Promise<unknown> }) {
  const [isBusy, setIsBusy] = useState(false)
  const names = { box: boxName }
  if (!info.isPrepared) return <p className="max-w-prose">{t("help.notPrepared", names)}</p>
  if (info.again !== null) return <p className="max-w-prose">{t("help.usedUp", { ...names, when: formatWhen(info.again) })}</p>
  return (
    <div className="max-w-prose space-y-4">
      <p>{t("help.when", names)}</p>
      <p>{t("help.stranger")}</p>
      <Button
        disabled={isBusy}
        onClick={() => {
          setIsBusy(true)
          void start().finally(() => setIsBusy(false))
        }}
      >
        {t("help.start")}
      </Button>
    </div>
  )
}

export function Help({ help, boxName, send }: { help: BoxInfo["help"]; boxName: string; send: Send }) {
  const [info, setInfo] = useState<HelpInfo>()
  const [problem, setProblem] = useState<string>()
  const isOn = !!help
  const load = useCallback(() => get<HelpInfo>("help").then(setInfo, (cause: Error) => setProblem(cause.message)), [])
  useEffect(() => void load(), [load, isOn])
  const names = { box: boxName }
  return (
    <div>
      <Back href={links.settings}>{t("settings.title")}</Back>
      <div className="space-y-8">
        <div className="space-y-4">
          <Title>{t("help.title")}</Title>
          {help ? (
            <Status help={help} boxName={boxName} stop={() => void send("help/stop", {}, t("cant.helpStop"))} />
          ) : info ? (
            <Start info={info} boxName={boxName} start={() => send("help/start", {}, t("cant.help")).then(load)} />
          ) : (
            <p role="status">{problem ?? t("loading")}</p>
          )}
        </div>
        {(help || info?.isPrepared) && (
          <Section title={t("help.what")}>
            <ul className="max-w-prose list-disc space-y-1.5 pl-5">
              <li>{t("help.who", names)}</li>
              <li>{t("help.can", names)}</li>
              <li>{t("help.cannot", names)}</li>
              <li>{t("help.ends", names)}</li>
              <li>{t("help.stays")}</li>
            </ul>
          </Section>
        )}
        {info?.isPrepared && (
          <details>
            <summary className="w-fit cursor-pointer rounded-md py-2 text-sm text-muted-foreground hover:text-foreground">{t("tech.title")}</summary>
            <div className="space-y-2 pt-2 text-xs">
              <p>{t("help.keys", names)}</p>
              <ul className="font-mono [overflow-wrap:anywhere]">
                {info.keys.map((key, i) => (
                  <li key={i}>{key || t("help.noName")}</li>
                ))}
              </ul>
            </div>
          </details>
        )}
      </div>
    </div>
  )
}
