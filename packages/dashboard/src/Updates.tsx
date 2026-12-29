import { LoaderCircle } from "lucide-react"
import { useEffect } from "react"
import { Button } from "@/components/ui/button"
import { post } from "@/lib/api"
import { may } from "@/lib/people"
import { links } from "@/lib/route"
import { formatDate, formatTime, formatWhen, sentence, t } from "@/lib/text"
import type { AvailableUpdate, BoxInfo, Updates as Info } from "@erf/contract/request.ts"
import { Back, Section, Title } from "./parts.tsx"

/** Seconds, as in dropOldWork in packages/box/backup.ts. */
const KEPT = 7 * 86_400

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
          <li key={note}>{note.replaceAll("{box}", boxName)}</li>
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
                {t("updates.back.data", { app: box.apps[app]?.name ?? app, when: formatWhen(time), box: boxName, until: formatDate(last.time + KEPT) })}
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
