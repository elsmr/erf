import { LoaderCircle, SquareArrowOutUpRight } from "lucide-react"
import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { post } from "@/lib/api"
import { makersVersion } from "@/lib/app"
import { appName, reasonLine } from "@/lib/network"
import { may } from "@/lib/people"
import { links } from "@/lib/route"
import { formatDate, formatTime, formatWhen, oldDataText, sentence, t } from "@/lib/text"
import type { AppDetail, AppInfo, Asked, AvailableUpdate, BoxInfo, Updates as Info } from "@erf/contract/request.ts"
import { Progress } from "./Installing.tsx"
import { Back, Rows, Section, Title } from "./parts.tsx"

type Send = (path: string, body?: Record<string, unknown>, failed?: string) => Promise<boolean>

function Busy({ children }: { children: string }) {
  return (
    <p className="flex items-center gap-2" role="status">
      <LoaderCircle className="size-4 shrink-0 animate-spin" aria-hidden />
      {children}
    </p>
  )
}

function Available({ update, boxName, canInstall, isRetry, install }: { update: AvailableUpdate; boxName: string; canInstall: boolean; isRetry: boolean; install: () => void }) {
  return (
    <Section title={t("updates.version", { version: update.version })}>
      <p className="text-muted-foreground">
        {t(`updates.kind.${update.kind}`)} {t(update.restart ? "updates.restart" : "updates.noRestart", { box: boxName })}
      </p>
      <ul className="max-w-prose list-disc space-y-1.5 pl-5 break-words">
        {update.notes.map((note) => (
          <li key={note}>{note.replaceAll("{box}", () => boxName)}</li>
        ))}
      </ul>
      {canInstall ? (
        <Button className="mt-2" onClick={install}>
          {t(isRetry ? "updates.again" : "updates.install")}
        </Button>
      ) : (
        <p className="text-muted-foreground">{t("updates.ask")}</p>
      )}
    </Section>
  )
}

const doing = ({ version, isUndoing }: NonNullable<Info["installing"]>) => {
  if (version === null) return t("updates.starting")
  return t(isUndoing ? "updates.undoing" : "updates.installing", { version })
}

/** How things are, when there is nothing to install. After a problem nobody knows whether that is still so. */
const stateOf = ({ checked, problem, isLooking }: Info, hasNumber: boolean, boxName: string) => {
  if (!hasNumber) return t("updates.noNumber", { box: boxName })
  if (problem) return ""
  if (checked === null) return isLooking ? "" : t("updates.never", { box: boxName })
  return t("updates.none", { box: boxName })
}

export function Updates({ updates, box, boxName, send }: { updates: Info; box: BoxInfo; boxName: string; send: Send }) {
  const canInstall = may(box, "settings.manage")
  const { checked, problem, isLooking, available, installing, last } = updates
  useEffect(() => {
    // Whether that worked is in `updates`.
    if (canInstall) post("updates/look").catch(() => {})
  }, [canInstall])

  const failure = !installing && last?.failure
  const oldData = Object.entries((failure && failure.dataFrom) || {})
  const state = available ? "" : stateOf(updates, box.platform !== undefined, boxName)
  return (
    <div>
      <Back href={links.settings}>{t("settings.title")}</Back>
      <div className="space-y-8">
        <div className="space-y-2">
          <Title>{t("update.title")}</Title>
          {box.platform && (
            <p className="text-muted-foreground">
              {box.platform.updated === null
                ? t("updates.now", { box: boxName, version: box.platform.version })
                : t("updates.since", { box: boxName, version: box.platform.version, date: formatDate(box.platform.updated) })}
            </p>
          )}
        </div>
        {installing && (
          <div className="space-y-1">
            {box.stuck ? <p className="font-medium">{t("notice.stuck", { box: boxName })}</p> : <Busy>{doing(installing)}</Busy>}
            <p className="max-w-prose text-muted-foreground">
              {t(box.stuck ? "notice.stuck.text" : installing.isUndoing ? "updates.undoing.text" : "updates.installing.text", { box: boxName })}
            </p>
          </div>
        )}
        {failure && (
          <div className="max-w-prose space-y-1 rounded-lg border px-4 py-3">
            <p className="font-medium">{t(failure.reverted ? "updates.undone" : "updates.failed", { version: last.version })}</p>
            <p className="break-words text-muted-foreground">
              {sentence(failure.reason)} {t(failure.reverted ? "updates.back" : "updates.nothing", { box: boxName })} {formatTime(last.time)}.
            </p>
            {oldData.map(([app, time]) => (
              <p key={app} className="text-muted-foreground">
                {oldDataText(box.apps[app]?.name ?? app, time, last.time, boxName)}
              </p>
            ))}
            {failure.reverted && <p className="text-muted-foreground">{t(oldData.length > 0 ? "updates.back.others" : "updates.back.same")}</p>}
          </div>
        )}
        {!installing && problem === "newer" && (
          <p className="max-w-prose" role="alert">
            {t("updates.problem.newer")}
          </p>
        )}
        {!installing && available && (
          <Available
            update={available}
            boxName={boxName}
            canInstall={canInstall}
            isRetry={last?.failure != null && last.version === available.version}
            install={() => void send("updates/install", { version: available.version }, t("cant.update"))}
          />
        )}
        {!installing && (
          <div className="max-w-prose space-y-1">
            {state && <p>{state}</p>}
            {problem && problem !== "newer" && !isLooking && <p>{t(`updates.problem.${problem}`, { box: boxName })}</p>}
            {isLooking ? <Busy>{t("updates.looking")}</Busy> : checked !== null && <p className="text-muted-foreground">{t(problem && problem !== "newer" ? "updates.worked" : "updates.checked", { when: formatWhen(checked) })}</p>}
          </div>
        )}
      </div>
    </div>
  )
}

/** In the words of installing an app. */
function wordsOf(asked: Exclude<Asked, { what: "strangers" | "no-sign-in" }>, box: BoxInfo, boxName: string): [about: string, what: string] {
  switch (asked.what) {
    case "internet":
      return [t("part.internet"), asked.name ?? t("internet.open")]
    case "lan":
      return [t("part.lan"), asked.id === null ? t("lan.all") : asked.name === null || asked.name === asked.id ? asked.id : `${asked.name} (${asked.id})`]
    case "app":
      return [t("part.apps"), appName(asked.app, box)]
    case "port":
      return [t("given.portName"), [asked.name, `${asked.port} ${asked.protocol.toUpperCase()}`].filter(Boolean).join(", ")]
    case "device":
      return [t("tech.device"), asked.device]
    case "box-network":
      return [t("tech.network"), t("tech.network.text", { box: boxName })]
    case "folder":
      return [t("folders.title"), `${asked.folder} (${t(`folder.can.${asked.can}`)})`]
  }
}

/** Together, as an app can have a dozen of them. */
const pathsOf = (asks: Asked[], what: "strangers" | "no-sign-in") => [...new Set(asks.flatMap((asked) => (asked.what === what && asked.path !== null ? [asked.path] : [])))].join(", ")

function Asks({ asks, app, box, boxName }: { asks: Asked[]; app: AppInfo; box: BoxInfo; boxName: string }) {
  const [paths, pastSignIn] = [pathsOf(asks, "strangers"), pathsOf(asks, "no-sign-in")]
  const isSignInGone = asks.some((asked) => asked.what === "no-sign-in" && asked.path === null)
  const lines = [
    // First, as it matters most. On a box without an address that sign-in was never there.
    ...(app.hasDoor && isSignInGone ? [{ title: t("update.asks.noSignIn", { box: boxName }), text: t("update.asks.noSignIn.text") }] : []),
    ...(app.hasDoor && !isSignInGone && pastSignIn ? [{ title: t("update.asks.noSignIn.paths", { box: boxName, paths: pastSignIn }), text: t("update.asks.noSignIn.paths.text") }] : []),
    ...asks.flatMap((asked) => {
      if (asked.what === "strangers" || asked.what === "no-sign-in") return []
      const [about, what] = wordsOf(asked, box, boxName)
      return [{ title: t("reach.reasonApp", { app: about, reason: what }), text: [reasonLine(asked.reason), asked.what === "folder" && t("update.asks.folder")].filter(Boolean).join(" ") }]
    }),
    ...(paths ? [{ title: t("reach.reasonApp", { app: t("part.exposure"), reason: t("update.asks.strangers", { paths }) }), text: t("update.asks.strangers.when", { app: app.name }) }] : []),
  ]
  // All that it asks for can be something that this box doesn't have.
  if (lines.length === 0) return null
  return (
    <div className="space-y-2 pt-1">
      <h3 className="font-medium">{t("update.asks")}</h3>
      <Rows>
        {lines.map(({ title, text }) => (
          <li key={title} className="py-2.5 [overflow-wrap:anywhere]">
            <p>{title}</p>
            {text && <p className="text-sm text-muted-foreground">{text}</p>}
          </li>
        ))}
      </Rows>
    </div>
  )
}

const TITLE = "app-update"

/** On an app's page: that there is a newer version, and how installing that goes. Nothing when there is neither. */
export function AppUpdates({ app, detail, box, boxName, install }: { app: AppInfo; detail?: AppDetail; box: BoxInfo; boxName: string; install: (version: string) => void }) {
  /** Someone did that here. Not for who comes later: the version is on the page. */
  const [isStarted, setIsStarted] = useState(false)
  const { busy, failure } = app
  const names = { app: app.name, box: boxName }
  if (busy?.action === "update") {
    const state = busy.queued ? "queued" : busy.isUndoing ? "undoing" : "doing"
    return (
      <Section id={TITLE} title={t(`update.${state}`, names)}>
        {busy.progress && state === "doing" && <Progress progress={busy.progress} />}
        <p className="max-w-prose text-muted-foreground">{t(`update.${state}.text`)}</p>
      </Section>
    )
  }
  if (app.newer && !detail) return <p role="status">{t("tech.failed")}</p>
  const update = app.newer && detail?.update
  if (!update) {
    // Also while `detail` is still that of before: the title has the focus.
    return isStarted && !failure && <Section id={TITLE} title={t("update.done", names)}>{null}</Section>
  }
  const version = makersVersion(update.version)
  const isSame = detail.version !== undefined && version === makersVersion(detail.version)
  const { releases } = detail.links ?? {}
  return (
    <Section id={TITLE} title={isSame ? t("update.same", names) : t("update.available", { ...names, version })}>
      <p className="max-w-prose text-muted-foreground">
        {/* Noon, as midnight in UTC is still the day before in America. */}
        {isSame && t("update.same.text", names)} {t("update.since", { date: formatDate(Date.parse(`${update.date}T12:00`) / 1000) })}
      </p>
      <Asks asks={update.asks} app={app} box={box} boxName={boxName} />
      <div className="flex flex-wrap gap-2 pt-1">
        <Button
          disabled={busy !== null}
          onClick={() => {
            setIsStarted(true)
            // The button goes away.
            document.getElementById(TITLE)?.focus()
            install(update.version)
          }}
        >
          {t("do.update")}
        </Button>
        {releases && !isSame && (
          <Button variant="outline" asChild>
            <a href={releases} target="_blank" rel="noreferrer">
              {t("update.new")}
              <SquareArrowOutUpRight aria-hidden />
            </a>
          </Button>
        )}
      </div>
    </Section>
  )
}
