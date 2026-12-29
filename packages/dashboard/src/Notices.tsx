import { ChevronDown, CircleAlert, Info, X } from "lucide-react"
import { useState, ViewTransition } from "react"
import { Button } from "@/components/ui/button"
import { links } from "@/lib/route"
import { formatTime, formatWhen, sentence, t } from "@/lib/text"
import { cn } from "@/lib/utils"
import type { BoxInfo, Notice } from "@erf/contract/request.ts"

const nameOf = (box: BoxInfo, app: string) => box.apps[app]?.name ?? app

function wordsFor(notice: Notice, box: BoxInfo, boxName: string): { title: string; text: string } {
  const names = { box: boxName }
  switch (notice.kind) {
    case "undo-stuck":
      return { title: t("notice.stuck", names), text: t("notice.stuck.text", names) }
    case "box-full":
      return { title: t("notice.full", names), text: t("notice.full.text") }
    case "backup-none":
      return { title: t("notice.backupNone", names), text: t("notice.backupNone.text") }
    case "backup-code-unseen":
      return { title: t("sheet.missing"), text: t("sheet.missing.text", names) }
    case "backup-late":
      return notice.since === null
        ? { title: t("notice.backupNever"), text: t("notice.backupNever.text", names) }
        : { title: t("notice.backupLate", { when: formatWhen(notice.since) }), text: t("notice.backupLate.text", names) }
    case "address-taken":
      return {
        title: t("notice.address", { box: boxName, address: `http://${notice.address}` }),
        text: t("notice.address.text", { name: box.hostName }),
      }
    case "address-ends":
      return { title: t("notice.https", names), text: t("notice.https.text") }
    case "tunnel-down":
      return { title: t("notice.tunnel"), text: t("notice.tunnel.text") }
    case "guessing":
      return { title: t("notice.guessing", { app: nameOf(box, notice.app) }), text: t("notice.guessing.text", { app: nameOf(box, notice.app) }) }
    case "remote-ends":
      return { title: t("notice.remote"), text: t("notice.remote.text", names) }
    case "ssh-key":
      return { title: t("notice.sshKey", { person: notice.person, key: notice.key }), text: t("notice.sshKey.text", names) }
    case "remote-moved":
      return { title: t("notice.moved"), text: t("notice.moved.text", names) }
    case "update-available":
      return { title: t("notice.update", names), text: t("notice.update.text", { version: notice.version }) }
    case "updating":
      return { title: t("notice.updating", names), text: t("notice.updating.text", names) }
    case "update-failed":
      return notice.reverted
        ? { title: t("notice.updateUndone", names), text: `${t("updates.back", names)} ${t(notice.hasOldData ? "updates.back.some" : "updates.back.same")}` }
        : { title: t("notice.updateFailed", names), text: t("updates.nothing", names) }
    case "app-down":
      return { title: t("notice.down", { app: nameOf(box, notice.app) }), text: t("notice.down.text", names) }
    case "change-failed": {
      const reason = notice.code ? t(`reason.${notice.code}`) : sentence(notice.reason)
      return {
        title: t(`notice.${notice.action}`, { app: nameOf(box, notice.app) }),
        text: notice.action === "folders" && !notice.reverted ? `${reason} ${t("notice.folders.next")}` : notice.reverted ? `${reason} ${t(notice.action === "network" ? "notice.reverted.network" : "notice.reverted", { app: nameOf(box, notice.app) })}` : reason,
      }
    }
  }
}

/** The one next step, where there is one. */
function stepFor(notice: Notice, box: BoxInfo): { link: string; label: string } | null {
  switch (notice.kind) {
    case "app-down":
    case "change-failed":
      return { link: links.app(notice.app), label: t("notice.look", { app: nameOf(box, notice.app) }) }
    case "guessing":
      return { link: links.appNetwork(notice.app, "exposure"), label: t("notice.guessing.look") }
    case "box-full":
      return { link: links.overview, label: t("notice.full.look") }
    case "address-taken":
      return { link: links.address, label: t("notice.address.look") }
    case "tunnel-down":
    case "address-ends":
      return { link: links.https, label: t("notice.https.look") }
    case "remote-ends":
      return { link: links.remote, label: t("remote.again") }
    case "ssh-key":
      return { link: links.people, label: t("notice.sshKey.look") }
    case "remote-moved":
      return { link: links.remote, label: t("notice.moved.look") }
    case "backup-none":
    case "backup-late":
      return { link: links.backups, label: t("notice.backup.look") }
    case "backup-code-unseen":
      return { link: links.backupSheet, label: t("sheet.open") }
    case "update-available":
      return { link: links.updates, label: t("notice.update.look") }
    case "update-failed":
      return { link: links.updates, label: t("notice.updateFailed.look") }
    case "updating":
    case "undo-stuck":
      return null
  }
}

const TONES = { bad: "text-destructive", warn: "text-warning", info: "text-muted-foreground" }
/** More than this is a wall; the most urgent come first. */
const SHOWN = 3

type Props = { notices: Notice[]; box: BoxInfo; boxName: string; dismiss: (id: string) => void; isAppPage?: boolean }

/** One box with a line for each. What it means and what to do opens under the line. */
export function Notices({ notices, box, boxName, dismiss, isAppPage = false }: Props) {
  const [isAll, setIsAll] = useState(false)
  if (notices.length === 0) return null
  // Never "1 more": the line itself is as short.
  const shown = isAll || notices.length <= SHOWN + 1 ? notices : notices.slice(0, SHOWN)
  return (
    <ViewTransition enter="slide" exit="slide">
      <div className="rounded-lg border">
        <ul className="divide-y">
          {shown.map((notice) => {
            const { title, text } = wordsFor(notice, box, boxName)
            const step = isAppPage ? null : stepFor(notice, box)
            const Icon = notice.level === "info" ? Info : CircleAlert
            return (
              <ViewTransition key={notice.id} enter="slide" exit="slide">
                <li>
                  {/* On an app's own page there is room for it at once. */}
                  <details className="group" open={isAppPage}>
                    <summary className="flex cursor-pointer list-none items-center gap-3 rounded-lg px-4 py-2.5 -outline-offset-2 [&::-webkit-details-marker]:hidden">
                      <Icon className={cn("size-4 shrink-0", TONES[notice.level])} aria-hidden />
                      <span className="min-w-0 flex-1 text-sm break-words">{title}</span>
                      <ChevronDown className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" aria-hidden />
                    </summary>
                    <div className="space-y-3 pr-4 pb-4 pl-11 text-sm">
                      <p className="max-w-prose break-words text-muted-foreground">
                        {text}
                        {notice.since !== null && !notice.kind.startsWith("backup-") && ` ${formatTime(notice.since)}.`}
                      </p>
                      {(step || notice.canDismiss) && (
                        <div className="flex flex-wrap gap-2">
                          {step && (
                            <Button variant="outline" className="max-w-full" asChild>
                              <a href={step.link}>
                                <span className="truncate">{step.label}</span>
                              </a>
                            </Button>
                          )}
                          {notice.canDismiss && (
                            <Button variant="ghost" onClick={() => dismiss(notice.id)}>
                              <X />
                              {t("notice.hide")}
                            </Button>
                          )}
                        </div>
                      )}
                    </div>
                  </details>
                </li>
              </ViewTransition>
            )
          })}
        </ul>
        {shown.length < notices.length && (
          <button
            type="button"
            className="w-full rounded-b-lg border-t px-4 py-2.5 text-left text-sm text-muted-foreground -outline-offset-2 hover:text-foreground"
            onClick={() => setIsAll(true)}
          >
            {t("notice.more", { count: notices.length - shown.length })}
          </button>
        )}
      </div>
    </ViewTransition>
  )
}
