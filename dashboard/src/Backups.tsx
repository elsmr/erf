import { type ReactNode, useState } from "react"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { type AppBackup, folderName, isChoice, placeName, problemsOf, troubleOf, useBackups } from "@/lib/backups"
import { isUsable, nameOf, useFolders } from "@/lib/folders"
import { may } from "@/lib/people"
import { links } from "@/lib/route"
import { formatBytes, formatDate, formatWhen, isOlderThan, type PlainKey, t } from "@/lib/text"
import { cn } from "@/lib/utils"
import type { AppSharing, BackupInfo, BackupWarning, BoxInfo, SharedFolder } from "../../server/request.ts"
import { Confirm } from "./Confirm.tsx"
import type { Send } from "./Devices.tsx"
import { AppIcon, Back, Rows, Section, Title } from "./parts.tsx"

function Callout({ title, text, action }: { title: string; text: ReactNode; action: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-lg bg-warning-soft px-5 py-4">
      <div className="max-w-prose min-w-0 flex-[1_1_16rem]">
        <p className="font-medium break-words">{title}</p>
        <p>{text}</p>
      </div>
      {action && (
        <Button variant="outline" asChild>
          {action}
        </Button>
      )}
    </div>
  )
}

type AppRowProps = { name: string; icon?: string; link?: string; backup: AppBackup; isPlaceFailing: boolean }

function AppRow({ name, icon, link, backup, isPlaceFailing }: AppRowProps) {
  const { warning } = backup
  // That there is no new one then says nothing about this app.
  const isExplained = isPlaceFailing && (warning?.code === "old" || warning?.code === "never")
  const folders = Object.entries(backup.folders)
  const left = folders.filter(([, folder]) => !folder.on && folder.policy !== "none")
  const size = folders.reduce((total, [, folder]) => total + (folder.on ? (folder.size ?? 0) : 0), 0)
  const names = left
    .map(([path, folder]) => {
      const label = folderName(path, folder, folders.length)
      return folder.size === null ? label : `${label} (${formatBytes(folder.size)})`
    })
    .join(", ")
  return (
    <Line
      name={name}
      icon={icon}
      link={link}
      detail={left.length === folders.length ? t("backup.off") : left.length > 0 ? t("backup.without", { folders: names }) : undefined}
      size={size || (backup.backups[0]?.size ?? null)}
      time={backup.backups[0]?.time}
      warning={warning && !isChoice(warning) && !isExplained ? warning : null}
    />
  )
}

type LineProps = {
  name: string
  icon?: string
  link?: string
  detail?: string
  size: number | null
  time?: number
  warning: BackupWarning | null
}

function Line({ name, icon, link, detail, size, time, warning }: LineProps) {
  return (
    <li className="flex min-h-13 items-center gap-3 py-3">
      {icon && <AppIcon src={icon} className="size-8 rounded-md p-1" />}
      <div className="min-w-0 flex-1">
        {link ? (
          <a href={link} className="rounded-md font-medium break-words underline-offset-3 hover:underline">
            {name}
          </a>
        ) : (
          <p className="font-medium">{name}</p>
        )}
        {warning && <p className="text-xs text-destructive">{t(troubleOf(warning, icon !== undefined))}</p>}
        {detail && <p className="text-xs text-muted-foreground">{detail}</p>}
      </div>
      <div className="shrink-0 text-right text-xs text-muted-foreground tabular-nums">
        <p className="first-letter:uppercase">{time ? formatWhen(time) : t("backup.never")}</p>
        {size !== null && time !== undefined && <p>{formatBytes(size)}</p>}
      </div>
    </li>
  )
}

/** Adding, changing or removing one takes a minute or so, also when nobody looks. */
function Setup({ setup }: { setup: BackupInfo["setup"] }) {
  if (!setup || setup.state === "done") return null
  // After a day whoever tried has seen it, or gave up.
  if (setup.state === "failed" && isOlderThan(setup.time, 24)) return null
  if (setup.state !== "failed") {
    return (
      <p className="text-muted-foreground" role="status">
        {t(setup.state === "saving" ? "setup.saving" : "setup.checking")}
      </p>
    )
  }
  return (
    <p className="text-xs text-muted-foreground">
      {t("backup.lastSetup", { when: formatWhen(setup.time) })} {setup.warning && t(troubleOf(setup.warning))}
    </p>
  )
}

function Places({ backups, send }: { backups: BackupInfo; send: Send }) {
  const [removing, setRemoving] = useState<string>()
  const places = Object.entries(backups.places)
  const label = (name: string) => placeName(backups.places[name]?.place ?? null, name)
  const { setup } = backups
  return (
    <Section title={t("backup.places")}>
      <Rows>
        {places.map(([name, { kind, warning, used, checked }]) => (
          <li key={name} className="flex min-h-13 flex-wrap items-center gap-x-4 gap-y-1 py-3">
            <div className="min-w-48 flex-1">
              <p className="font-medium break-words">{label(name)}</p>
              <p className="text-xs text-muted-foreground">
                {[
                  t(`place.${kind}`),
                  used !== null && t("backup.used", { size: formatBytes(used) }),
                  checked !== null && t("backup.checked", { date: formatDate(checked) }),
                ]
                  .filter(Boolean)
                  .join(" ")}
              </p>
              {warning && <p className="text-xs text-destructive">{t(troubleOf(warning))}</p>}
            </div>
            <div className="-mx-3.5 flex">
              {kind !== "disk" && (
                <Button variant="ghost" asChild>
                  <a href={links.backupPlace(name)} aria-label={t("backup.changeOne", { place: label(name) })}>
                    {t("backup.change")}
                  </a>
                </Button>
              )}
              <Button variant="ghost" aria-label={t("backup.removeOne", { place: label(name) })} onClick={() => setRemoving(name)}>
                {t("backup.remove")}
              </Button>
            </div>
          </li>
        ))}
      </Rows>
      {places.length === 1 && places[0]![1].kind === "disk" && <p className="text-xs text-muted-foreground">{t("backup.onlyHome")}</p>}
      <Setup setup={setup} />
      <Button variant="outline" asChild>
        <a href={links.backupSetup}>{t("backup.addPlace")}</a>
      </Button>
      <Confirm
        isOpen={removing !== undefined}
        onClose={() => setRemoving(undefined)}
        title={t("removePlace.title", { place: removing === undefined ? "" : label(removing) })}
        text={t(places.length === 1 ? "removePlace.last" : "removePlace.text")}
        yes={t("removePlace.yes")}
        onYes={() => void send(`backups/places/${removing}/remove`, { understood: true }, t("cant.removePlace"))}
      />
    </Section>
  )
}

export function Backups({ box, boxName, send }: { box: BoxInfo; boxName: string; send: Send }) {
  const { backups, load } = useBackups()
  const { folders: shared = [] } = useFolders(box, may(box, "folders.manage"))
  if (!backups) {
    return (
      <div>
        <Back href={links.settings}>{t("settings.title")}</Back>
        <Title>{t("backup.title")}</Title>
        <p className="mt-1 text-muted-foreground" role="status">
          {t(backups === null ? "backup.unknown" : "loading", { box: boxName })}
        </p>
      </div>
    )
  }

  const { running, next, places, config, apps, sheetShown, setup } = backups
  const canShowCode = backups.canShowCode && may(box, "backups.code")
  const hasPlace = Object.keys(places).length > 0
  const problems = problemsOf(backups)
  const failing = Object.entries(places).filter(([, { warning }]) => warning)
  // The box itself is copied after every change, so the apps say when there was a backup.
  const last = Math.max(0, ...Object.values(apps).map(({ backups }) => backups[0]?.time ?? 0))
  const title = (): PlainKey => {
    if (!hasPlace) return "backup.none"
    if (running) return "backup.running"
    if (problems.length === 0) return "backup.fine"
    return last === 0 && problems.every(({ code }) => code === "never") ? "backup.first" : "backup.trouble"
  }
  const text = () => {
    if (!hasPlace) return t("backup.none.text", { box: boxName })
    if (running) return t("backup.running.text")
    return [
      last > 0 && t("backup.last", { when: formatWhen(last) }),
      next !== null && t("backup.next", { when: formatWhen(next) }),
    ]
      .filter(Boolean)
      .join(" ")
  }

  return (
    <div>
      <Back href={links.settings}>{t("settings.title")}</Back>
      <div className="space-y-10">
        <div className="space-y-4">
          <div className="space-y-1">
            <Title>{t(title())}</Title>
            <p className="text-muted-foreground">{text()}</p>
          </div>
          {hasPlace && (
            <Button disabled={running} onClick={() => void send("backups", {}, t("cant.backup")).then(load)}>
              {t("backup.now")}
            </Button>
          )}
          {!hasPlace && (
            <>
              <Setup setup={setup} />
              <Button asChild>
                <a href={links.backupSetup}>{t("backup.setUp")}</a>
              </Button>
            </>
          )}
        </div>
        {failing.map(([name, { place, warning }]) => (
          <Callout
            key={name}
            title={placeName(place, name)}
            text={warning && t(troubleOf(warning))}
            action={
              warning &&
              ["sign-in-missing", "sign-in-refused", "sign-in-elsewhere", "other-host"].includes(warning.code) && (
                <a href={links.backupPlace(name)}>{t("backup.signIn")}</a>
              )
            }
          />
        ))}
        {hasPlace && sheetShown === null && (
          <Callout
            title={t("sheet.missing")}
            text={t(canShowCode ? "sheet.missing.text" : "sheet.missing.ask", { box: boxName })}
            action={canShowCode && <a href={links.backupSheet}>{t("sheet.open")}</a>}
          />
        )}
        {hasPlace && (
          <Section title={t("backup.what")}>
            <Rows>
              {Object.entries(apps).map(([id, backup]) => (
                <AppRow key={id} name={box.apps[id]?.name ?? id} icon={box.apps[id]?.icon} link={box.apps[id] && links.app(id)} backup={backup} isPlaceFailing={failing.length > 0} />
              ))}
              <Line
                name={t("backup.config", { box: boxName })}
                detail={t("backup.config.text")}
                size={config.backups[0]?.size ?? null}
                time={config.backups[0]?.time}
                warning={config.warning}
              />
            </Rows>
            <p className="text-xs text-muted-foreground">{t("backup.choose")}</p>
            {shared.some(isUsable) && <p>{t("backup.sharedFolders", { folders: shared.filter(isUsable).map(({ name }) => name).join(", ") })}</p>}
          </Section>
        )}
        {hasPlace && <Places backups={backups} send={(...args) => send(...args).finally(load)} />}
        {hasPlace && sheetShown !== null && (
          <Section title={t("sheet.title")}>
            <p className="text-muted-foreground">{t("sheet.shown", { date: formatDate(sheetShown), box: boxName })}</p>
            {canShowCode && (
              <Button variant="outline" asChild>
                <a href={links.backupSheet}>{t("sheet.open")}</a>
              </Button>
            )}
          </Section>
        )}
      </div>
    </div>
  )
}

type AppBackupProps = { id: string; name: string; boxName: string; sharing?: AppSharing; shared?: SharedFolder[]; send: Send }

/** On an app's page: what of it is backed up. */
export function AppBackupSection({ id, name, boxName, sharing, shared, send }: AppBackupProps) {
  const { backups, load } = useBackups()
  const [chosen, setChosen] = useState<Record<string, boolean>>({})
  const [leaving, setLeaving] = useState<string>()
  const backup = backups?.apps[id]
  // Without a backup place there is nothing to choose here.
  if (!backups || !backup || Object.keys(backups.places).length === 0) return null
  const given = (sharing?.folders ?? []).filter(({ now }) => now !== null)
  const folders = Object.entries(backup.folders).filter(([path]) => !given.some((one) => one.path === path))
  const count = folders.length + given.length

  const choose = (folder: string, on: boolean) => {
    setChosen((before) => ({ ...before, [folder]: on }))
    void send(`backups/apps/${id}/${on ? "on" : "off"}`, { folder, ...(!on && { understood: true }) }, t("cant.backupChoice"))
      .then(load)
      .finally(() => setChosen((before) => Object.fromEntries(Object.entries(before).filter(([path]) => path !== folder))))
  }
  const leavingFolder = leaving === undefined ? undefined : backup.folders[leaving]
  return (
    <Section title={t("backup.section")}>
      <Rows>
        {folders.map(([path, folder]) => {
          const label = folderName(path, folder, count)
          const isOn = chosen[path] ?? folder.on
          const isUseless = folder.policy === "none" && !folder.on
          return (
            <li key={path} className="flex min-h-13 items-center gap-4 py-3">
              <div className="min-w-0 flex-1">
                <p className="font-medium break-words">{label}</p>
                <p className="text-xs text-muted-foreground">
                  {[folder.size !== null && `${formatBytes(folder.size)}.`, isUseless && t("backup.again", { app: name })]
                    .filter(Boolean)
                    .join(" ")}
                </p>
              </div>
              {isUseless ? (
                <span className="text-xs text-muted-foreground">{t("backup.notNeeded")}</span>
              ) : (
                <Switch
                  aria-label={t("backup.folder", { folder: label })}
                  checked={isOn}
                  disabled={backup.busy || path in chosen}
                  onChange={({ target: { checked } }) =>
                    !checked && folder.policy === "required" ? setLeaving(path) : choose(path, checked)
                  }
                />
              )}
            </li>
          )
        })}
        {given.map((folder) => (
          <li key={folder.path} className="flex min-h-13 items-center gap-4 py-3">
            <div className="min-w-0 flex-1">
              <p className="font-medium break-words">{folder.name ?? folder.path}</p>
              <p className="text-xs text-muted-foreground">{t("backup.shared", { folder: nameOf(folder.now!, shared) })}</p>
            </div>
            <span className="text-xs text-destructive">{t("backup.notYet")}</span>
          </li>
        ))}
      </Rows>
      <p className={cn("text-xs", backup.warning && !isChoice(backup.warning) ? "text-destructive" : "text-muted-foreground")}>
        {[
          backup.warning && !isChoice(backup.warning) && t(troubleOf(backup.warning, true)),
          backup.backups[0] && t("backup.last", { when: formatWhen(backup.backups[0].time) }),
        ]
          .filter(Boolean)
          .join(" ")}
      </p>
      <Confirm
        isOpen={leaving !== undefined}
        onClose={() => setLeaving(undefined)}
        title={t("noBackup.title", {
          folder: leavingFolder && leaving !== undefined ? folderName(leaving, leavingFolder, count) : "",
          app: name,
        })}
        text={t("noBackup.text", { box: boxName })}
        no={t("noBackup.no")}
        yes={t("noBackup.yes")}
        onYes={() => leaving !== undefined && choose(leaving, false)}
      />
    </Section>
  )
}
