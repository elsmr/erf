import { ChevronDown, CircleAlert, Info, X } from "lucide-react"
import { Popover } from "radix-ui"
import { useEffect, useRef, useState, ViewTransition } from "react"
import { Button } from "@/components/ui/button"
import { Tooltip } from "@/components/ui/tooltip"
import { MessagesIcon } from "@/lib/icons"
import { settle, snappy } from "@/lib/motion"
import { links } from "@/lib/route"
import { formatTime, formatWhen, oldDataText, sentence, t } from "@/lib/text"
import { cn } from "@/lib/utils"
import type { BoxInfo, Notice } from "@erf/contract/request.ts"

/** Buttons of one message. With more apps than this it only names them: their tiles have a sign. */
const MOST_STEPS = 3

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
    case "home-dns":
      return notice.problem === "moved"
        ? { title: t("notice.homeDns.moved", { box: boxName, ip: notice.ip }), text: t("notice.homeDns.moved.text", { ip: notice.ip }) }
        : notice.problem === "away"
          ? { title: t("notice.homeDns.away", { app: nameOf(box, notice.app) }), text: t("notice.homeDns.away.text", names) }
          : { title: t("notice.homeDns.circle"), text: t(`homeDns.${notice.problem}`, names) }
    case "update-available":
      return { title: t("notice.update", names), text: t("notice.update.text", { version: notice.version }) }
    case "app-updates": {
      const apps = notice.apps.map((app) => nameOf(box, app))
      return { title: t("notice.apps", { count: apps.length, app: apps[0]! }), text: `${apps.length > MOST_STEPS ? `${apps.join(", ")}. ` : ""}${t("notice.apps.text")}` }
    }
    case "updating":
      return { title: t("notice.updating", names), text: t("notice.updating.text", names) }
    case "update-failed":
      return notice.reverted
        ? { title: t("notice.updateUndone", names), text: `${t("updates.back", names)} ${t(notice.hasOldData ? "updates.back.some" : "updates.back.same")}` }
        : { title: t("notice.updateFailed", names), text: t("updates.nothing", names) }
    case "app-down":
      if (notice.failing) return { title: t("notice.part", { app: nameOf(box, notice.app) }), text: [notice.failing.length > 0 && t("notice.part.which", { parts: notice.failing.join(", ") }), t("notice.down.text", names)].filter(Boolean).join(" ") }
      return { title: t("notice.down", { app: nameOf(box, notice.app) }), text: t("notice.down.text", names) }
    case "change-failed": {
      const reason = notice.code ? t(`reason.${notice.code}`) : sentence(notice.reason)
      if (notice.dataFrom !== undefined) {
        const app = nameOf(box, notice.app)
        return { title: t("notice.update-app.undone", { app }), text: `${reason} ${t("updates.back", { box: app })} ${oldDataText(app, notice.dataFrom, notice.time, boxName)}` }
      }
      return {
        title: t(notice.action === "update" ? "notice.update-app" : `notice.${notice.action}`, { app: nameOf(box, notice.app) }),
        text: notice.action === "folders" && !notice.reverted ? `${reason} ${t("notice.folders.next")}` : notice.reverted ? `${reason} ${t(notice.action === "network" ? "notice.reverted.network" : "notice.reverted", { app: nameOf(box, notice.app) })}` : reason,
      }
    }
  }
}

type Step = { link: string; label: string }

/** The next step, where there is one. */
function stepFor(notice: Notice, box: BoxInfo): Step | Step[] | null {
  switch (notice.kind) {
    case "app-updates":
      return notice.apps.length > MOST_STEPS ? null : notice.apps.map((app) => ({ link: links.app(app), label: t("notice.look", { app: nameOf(box, app) }) }))
    case "app-down":
    case "change-failed":
      return { link: links.app(notice.app), label: t("notice.look", { app: nameOf(box, notice.app) }) }
    case "guessing":
      return { link: links.appNetwork(notice.app, "exposure"), label: t("notice.guessing.look") }
    case "box-full":
      return { link: links.usage, label: t("notice.full.look") }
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
    case "home-dns":
      return { link: links.homeDns, label: t("notice.homeDns.look") }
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
const SOFT = { bad: "bg-destructive-soft", warn: "bg-warning-soft", info: "text-muted-foreground" }

type Props = { notices: Notice[]; box: BoxInfo; boxName: string; dismiss: (id: string) => void; isAppPage?: boolean }

/** One box with a line for each. What it means and what to do opens under the line. */
export function Notices({ notices, box, boxName, dismiss, isAppPage = false }: Props) {
  if (notices.length === 0) return null
  return (
    <ViewTransition enter="slide" exit="slide">
      <div className={cn(isAppPage && "rounded-lg border")}>
        <ul className="divide-y">
          {notices.map((notice) => {
            const { title, text } = wordsFor(notice, box, boxName)
            const steps = isAppPage ? [] : [stepFor(notice, box) ?? []].flat()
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
                        {notice.since !== null && notice.kind !== "app-updates" && !notice.kind.startsWith("backup-") && !("dataFrom" in notice) && ` ${formatTime(notice.since)}.`}
                      </p>
                      {(steps.length > 0 || notice.canDismiss) && (
                        <div className="flex flex-wrap gap-2">
                          {steps.map(({ link, label }) => (
                            <Button key={link} variant="outline" className="max-w-full" asChild>
                              <a href={link}>
                                <span className="truncate">{label}</span>
                              </a>
                            </Button>
                          ))}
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
      </div>
    </ViewTransition>
  )
}

type MenuProps = Omit<Props, "isAppPage"> & {
  /** There is something that only an Admin can solve. */
  needsAdmin: boolean
}

/** In the bar, as long as there is something to say. */
export function NoticesMenu({ notices, needsAdmin, box, boxName, dismiss }: MenuProps) {
  const [isOpen, setIsOpen] = useState(false)
  const [heard, setHeard] = useState("")
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const admin = needsAdmin ? [{ id: "admin", level: "warn" as const, title: t("notice.admin", { box: boxName }) }] : []
  const lines = [...admin, ...notices.map((notice) => ({ id: notice.id, level: notice.level, title: wordsFor(notice, box, boxName).title }))]
  const level = (["bad", "warn"] as const).find((one) => lines.some((line) => line.level === one)) ?? "info"

  const shape = JSON.stringify(lines)
  const known = useRef(shape)
  useEffect(() => {
    const before: typeof lines = JSON.parse(known.current)
    const now: typeof lines = JSON.parse(shape)
    known.current = shape
    const fresh = now.filter(({ id }) => !before.some((line) => line.id === id))
    // Empty when one goes, so that the same one is heard again when it comes back.
    setHeard(fresh.map(({ title }) => title).join(". "))
    if (trigger.current && fresh.some((line) => line.level !== "info")) settle(trigger.current, { scale: 1.3 }, snappy)
    // Or the next one would open it.
    if (now.length === 0) setIsOpen(false)
  }, [shape])

  const Icon = level === "info" ? MessagesIcon : CircleAlert
  const label = t(level === "info" ? "notice.count" : "notice.count.wrong", { count: lines.length })
  return (
    <>
      <span className="sr-only" role="status">
        {heard}
      </span>
      {lines.length > 0 && (
        <Popover.Root open={isOpen} onOpenChange={setIsOpen}>
          <Tooltip text={label} side="bottom">
            <Popover.Trigger asChild aria-label={label}>
              <Button ref={trigger} variant="ghost" className={cn("gap-1.5 px-2 tabular-nums", SOFT[level])}>
                <Icon className={TONES[level]} />
                {lines.length}
              </Button>
            </Popover.Trigger>
          </Tooltip>
          <Popover.Portal>
            <Popover.Content
              ref={panel}
              aria-label={t("notice.list")}
              align="end"
              sideOffset={6}
              collisionPadding={12}
              className="z-50 max-h-(--radix-popover-content-available-height) w-104 max-w-(--radix-popover-content-available-width) overflow-y-auto overscroll-contain rounded-lg border bg-popover shadow-lg outline-none"
              onClick={(e) => e.target instanceof Element && e.target.closest("a") && setIsOpen(false)}
              onCloseAutoFocus={(e) => {
                // The heading of the page that was chosen can have the focus by now.
                if (document.activeElement !== document.body) return e.preventDefault()
                // The icon goes with the last message.
                if (!trigger.current) document.querySelector("h1")?.focus()
              }}
            >
              {admin.map(({ id, title }) => (
                <p key={id} className="flex items-center gap-3 px-4 py-2.5 text-sm not-last:border-b">
                  <CircleAlert className={cn("size-4 shrink-0", TONES.warn)} aria-hidden />
                  {title}
                </p>
              ))}
              <Notices
                notices={notices}
                box={box}
                boxName={boxName}
                dismiss={(id) => {
                  dismiss(id)
                  // The button that has it goes away.
                  panel.current?.focus()
                }}
              />
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      )}
    </>
  )
}
