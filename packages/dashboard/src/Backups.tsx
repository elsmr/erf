import { ChevronDown, CircleAlert, CircleCheck, Clock } from "lucide-react"
import { Fragment, type ReactNode, useState } from "react"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import { type AppBackup, appTroubleOf, type Folder, type FolderBackup, folderName, isChoice, isRestoring, problemsOf, restoreTroubleOf, shownFolders, troubleOf, useBackups } from "@/lib/backups"
import { may } from "@/lib/people"
import { links } from "@/lib/route"
import { formatBytes, formatDate, formatWhen, isOlderThan, placeName, type PlainKey, rich, t } from "@/lib/text"
import { cn } from "@/lib/utils"
import { type AppInfo, type AppSharing, type Backup, type BackupInfo, type BackupWarning, type BoxInfo, idIn, type RestoreInfo, type SharedFolder } from "@erf/contract/request.ts"
import { Confirm } from "./Confirm.tsx"
import type { Send } from "./Devices.tsx"
import { AppIcon, Back, Rows, Section, Title, WaitingRows } from "./parts.tsx"

/** `isCalm`: nothing is wrong. */
export function Callout({ title, text, action, isCalm = false }: { title: string; text: ReactNode; action: ReactNode; isCalm?: boolean }) {
  return (
    <div className={cn("flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-lg px-5 py-4", isCalm ? "border bg-card" : "bg-warning-soft")}>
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

/** That there is no new one says nothing about this one while a place fails. */
const isExplained = (warning: BackupWarning | null, isPlaceFailing: boolean) => isPlaceFailing && (warning?.code === "old" || warning?.code === "never")

/** With how large they are. */
const namesOf = (folders: [string, Folder][]) =>
  folders.map(([path, folder]) => (folder.size === null ? folderName(path, folder) : `${folderName(path, folder)} (${formatBytes(folder.size)})`)).join(", ")

type AppRowProps = { name: string; app?: AppInfo; link?: string; backup: AppBackup; isPlaceFailing: boolean }

function AppRow({ name, app, link, backup, isPlaceFailing }: AppRowProps) {
  const folders = Object.entries(backup.folders)
  const left = folders.filter(([, folder]) => !folder.on && folder.policy !== "none")
  const size = folders.reduce((total, [, folder]) => total + (folder.on ? (folder.size ?? 0) : 0), 0)
  return (
    <Line
      name={name}
      app={app}
      link={link}
      detail={left.length === folders.length ? t("backup.off") : left.length > 0 ? t("backup.without", { folders: namesOf(left) }) : undefined}
      size={size || (backup.backups[0]?.size ?? null)}
      time={backup.backups[0]?.time}
      trouble={isExplained(backup.warning, isPlaceFailing) ? null : appTroubleOf(backup)}
    />
  )
}

function FolderRow({ id, backup, isPlaceFailing }: { id: string; backup: FolderBackup; isPlaceFailing: boolean }) {
  const { name, on, policy, size, backups, warning } = backup
  return (
    <Line
      name={name}
      link={links.folder(id)}
      detail={t(on ? "backup.folder.on" : "backup.folder.off")}
      size={size || (backups[0]?.size ?? null)}
      time={backups[0]?.time ?? (on || policy === "required" ? undefined : null)}
      trouble={warning && !isChoice(warning) && !isExplained(warning, isPlaceFailing) ? troubleOf(warning, "folder") : null}
    />
  )
}

type LineProps = {
  name: string
  app?: AppInfo
  link?: string
  detail?: string
  size: number | null
  /** null: there doesn't have to be one. */
  time?: number | null
  trouble: PlainKey | null
}

function Line({ name, app, link, detail, size, time, trouble }: LineProps) {
  return (
    <li className="flex min-h-13 items-center gap-3 py-3">
      {app && <AppIcon app={app} className="size-8" />}
      <div className="min-w-0 flex-1">
        {link ? (
          <a href={link} className="rounded-md font-medium break-words underline-offset-3 hover:underline">
            {name}
          </a>
        ) : (
          <p className="font-medium">{name}</p>
        )}
        {trouble && <p className="text-xs text-destructive">{t(trouble)}</p>}
        {detail && <p className="text-xs text-muted-foreground">{detail}</p>}
      </div>
      <div className="shrink-0 text-right text-xs text-muted-foreground tabular-nums">
        {time !== null && <p className="first-letter:uppercase">{time ? formatWhen(time) : t("backup.never")}</p>}
        {size !== null && time && <p>{formatBytes(size)}</p>}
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

  const { running, next, places, config, apps, folders, sheetShown, setup } = backups
  const canShowCode = backups.canShowCode && may(box, "backups.code")
  const hasPlace = Object.keys(places).length > 0
  const problems = problemsOf(backups)
  const failing = Object.entries(places).filter(([, { warning }]) => warning)
  // The box itself is copied after every change, so the others say when there was a backup.
  const last = Math.max(0, ...[...Object.values(apps), ...Object.values(folders)].map(({ backups }) => backups[0]?.time ?? 0))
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
                <AppRow key={id} name={box.apps[id]?.name ?? id} app={box.apps[id]} link={box.apps[id] && links.app(id)} backup={backup} isPlaceFailing={failing.length > 0} />
              ))}
              {Object.entries(folders).map(([id, backup]) => (
                <FolderRow key={id} id={id} backup={backup} isPlaceFailing={failing.length > 0} />
              ))}
              <Line
                name={t("backup.config", { box: boxName })}
                detail={t("backup.config.text")}
                size={config.backups[0]?.size ?? null}
                time={config.backups[0]?.time}
                trouble={config.warning && troubleOf(config.warning)}
              />
            </Rows>
          </Section>
        )}
        {hasPlace && <Places backups={backups} send={(...args) => send(...args).finally(load)} />}
        {hasPlace && sheetShown !== null && (
          <Section title={t("sheet.title")}>
            <p className="text-muted-foreground">{t("sheet.shown", { date: formatDate(sheetShown) })}</p>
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

/** There is nothing to choose yet. */
function NoPlace({ boxName }: { boxName: string }) {
  return (
    <Section title={t("backup.section")}>
      <Callout title={t("notice.backupNone", { box: boxName })} text={t("notice.backupNone.text")} action={<a href={links.backupSetup}>{t("backup.setUp")}</a>} />
    </Section>
  )
}

type AppBackupProps = { id: string; name: string; boxName: string; backups?: BackupInfo | null; load: () => Promise<unknown>; sharing?: AppSharing; sharedFolders?: SharedFolder[]; send: Send }

/** On an app's page: what of it is backed up. */
export function AppBackupSection({ id, name, boxName, backups, load, sharing, sharedFolders, send }: AppBackupProps) {
  const [chosen, setChosen] = useState<Record<string, boolean>>({})
  const [leaving, setLeaving] = useState<string>()
  const backup = backups?.apps[id]
  if (!backups || !backup) return <WaitingRows count={3} />
  if (Object.keys(backups.places).length === 0) return <NoPlace boxName={boxName} />
  const given = (sharing?.folders ?? []).filter(({ now }) => now !== null)
  const own = shownFolders(backup.folders).filter(([path]) => !given.some((one) => one.path === path))
  const [folders, remade] = [own.filter(([, { policy, on }]) => policy !== "none" || on), own.filter(([, { policy, on }]) => policy === "none" && !on)]
  const shared = [...new Set(given.map(({ now }) => idIn(now!)))]

  const choose = (folder: string, on: boolean) => {
    setChosen((before) => ({ ...before, [folder]: on }))
    void send(`backups/apps/${id}/${on ? "on" : "off"}`, { folder, ...(!on && { understood: true }) }, t("cant.backupChoice"))
      .then(load)
      .finally(() => setChosen((before) => Object.fromEntries(Object.entries(before).filter(([path]) => path !== folder))))
  }
  const leavingFolder = leaving === undefined ? undefined : backup.folders[leaving]
  return (
    <div className="space-y-10">
      <Section title={t("backup.section")}>
        <AppBackupState backup={backup} folders={folders} backups={backups} />
      </Section>
      <Section title={t("backup.what")} help={remade.length > 0 ? t("backup.remade", { app: name, folders: namesOf(remade) }) : undefined}>
        {folders.length > 0 && (
          <Rows>
            {folders.map(([path, folder]) => {
              const label = folderName(path, folder)
              return (
                <li key={path} className="flex min-h-13 items-center gap-4 py-3">
                  <div className="min-w-0 flex-1">
                    <p className="font-medium break-words">{label}</p>
                    <p className="text-xs text-muted-foreground">{folder.size !== null && formatBytes(folder.size)}</p>
                    {!folder.on && folder.policy === "required" && <p className="text-xs text-destructive">{t("backup.risk", { box: boxName })}</p>}
                  </div>
                  <Switch
                    aria-label={t("backup.folder", { folder: label })}
                    checked={chosen[path] ?? folder.on}
                    disabled={backup.busy || path in chosen}
                    onChange={({ target: { checked } }) => (!checked && folder.policy === "required" ? setLeaving(path) : choose(path, checked))}
                  />
                </li>
              )
            })}
          </Rows>
        )}
        {shared.length > 0 && (
          <p className="text-sm text-muted-foreground">
            {rich("backup.shared", {
              folders: shared.map((one, index) => {
                const its = backups.folders[one]
                const folder = sharedFolders?.find(({ id }) => id === one)
                return (
                  <Fragment key={one}>
                    {index > 0 && ", "}
                    <a href={links.folder(one)} className="rounded-md text-foreground underline decoration-input underline-offset-3 hover:decoration-current">
                      {folder?.name ?? t("folder.unknown")}
                    </a>
                    {(its?.on === false || folder?.on) && <span className={its?.policy === "required" ? "text-destructive" : undefined}> {t("backup.shared.off")}</span>}
                  </Fragment>
                )
              }),
            })}
          </p>
        )}
      </Section>
      {(backup.backups.length > 0 || backup.restore) && (
        <Section title={t("restore.restore")}>
          <Restores path={`apps/${id}`} backup={backup} places={backups.places} stops={[name]} send={send} load={load} isFolded={!backup.waiting} />
        </Section>
      )}
      <Confirm
        isOpen={leaving !== undefined}
        onClose={() => setLeaving(undefined)}
        title={t("noBackup.title", {
          folder: leavingFolder && leaving !== undefined ? folderName(leaving, leavingFolder) : "",
          app: name,
        })}
        text={t("noBackup.text", { box: boxName })}
        no={t("noBackup.no")}
        yes={t("noBackup.yes")}
        onYes={() => leaving !== undefined && choose(leaving, false)}
      />
    </div>
  )
}

/** Whether there is one, of when and how large; and what is wrong with it. `folders`: those that matter. */
function AppBackupState({ backup, folders, backups: { places, next } }: { backup: AppBackup; folders: [string, Folder][]; backups: BackupInfo }) {
  const last = backup.backups[0]
  const failing = Object.entries(places).flatMap(([name, { place, warning }]) => (warning ? [{ name: placeName(place, name), text: t(troubleOf(warning)) }] : []))
  const trouble = appTroubleOf(backup)
  const look = <a href={links.backups}>{t("notice.backup.look")}</a>
  // The first one is made at night, so that there is none yet is only bad when it can't be made.
  if (trouble && (backup.warning?.code !== "never" || failing.length > 0)) {
    const text = [last && t("backup.lastOne", { when: formatWhen(last.time), size: formatBytes(last.size) }), ...failing.map(({ name, text }) => `${name}: ${text}`)].filter(Boolean)
    const lines = text.map((line) => (
      <span key={String(line)} className="block break-words">
        {line}
      </span>
    ))
    return <Callout title={t(trouble)} text={lines} action={backup.warning?.code !== "waiting" && look} />
  }
  const left = folders.filter(([, { on }]) => !on)
  const isOff = left.length === folders.length && folders.length > 0
  const lines = [
    last && !isOff && formatBytes(last.size),
    last && isOff && t("backup.lastOne", { when: formatWhen(last.time), size: formatBytes(last.size) }),
    !last && !isOff && next !== null && t("backup.next", { when: formatWhen(next) }),
    left.length > 0 && !isOff && t("backup.without", { folders: namesOf(left) }),
  ].filter(Boolean)
  const Icon = isOff ? CircleAlert : last ? CircleCheck : Clock
  return (
    <>
      <div className="flex gap-3 rounded-lg border px-4 py-3.5">
        <Icon className={cn("mt-0.5 size-5 shrink-0", isOff && "text-warning")} aria-hidden />
        <div className="min-w-0">
          <p className="font-medium">{isOff ? t("backup.app.off") : last ? t("backup.app.done", { when: formatWhen(last.time) }) : t("backup.app.first")}</p>
          {lines.map((line) => (
            <p key={String(line)} className="text-sm break-words text-muted-foreground">
              {line}
            </p>
          ))}
        </div>
      </div>
      {failing.map(({ name, text }) => (
        <Callout key={name} title={name} text={text} action={look} />
      ))}
    </>
  )
}

type RestoresProps = {
  /** As in the API. */
  path: `apps/${string}` | `folders/${string}`
  backup: AppBackup | FolderBackup
  places: BackupInfo["places"]
  /** Names of the apps that stop for it. */
  stops: string[]
  send: Send
  load: () => Promise<unknown>
  /** The list only after a click: most people never need it. */
  isFolded?: boolean
}

/** The backups that there are, to restore one, and how that goes or went. */
function Restores({ path, backup: { backups, restore }, places, stops, send, load, isFolded = false }: RestoresProps) {
  const [chosen, setChosen] = useState<Backup>()
  const [isAll, setIsAll] = useState(false)
  const isBusy = isRestoring(restore)
  const ask = (what: "restore" | "put-back", body = {}) => void send(`backups/${path}/${what}`, body, t("cant.restore")).then(load)
  const isApp = path.startsWith("apps/")
  const hasMorePlaces = new Set(backups.map(({ place }) => place)).size > 1
  return (
    <>
      {restore && (isBusy || restore.keptUntil !== null || !isOlderThan(restore.time, 7 * 24)) && (
        <Restored restore={restore} stops={stops} putBack={() => ask("put-back")} />
      )}
      {isFolded && backups.length > 0 && (
        <Button variant="outline" aria-expanded={isAll} onClick={() => setIsAll(!isAll)}>
          {t("restore.choose")}
          <ChevronDown className={cn("transition-transform", isAll && "rotate-180")} />
        </Button>
      )}
      {backups.length > 0 && (isAll || !isFolded) && (
        <Rows>
          {backups.slice(0, isAll ? undefined : 3).map((one) => {
            const when = formatWhen(one.time)
            return (
              <li key={`${one.place}/${one.id}`} className="flex min-h-13 items-center gap-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="font-medium first-letter:uppercase">{when}</p>
                  <p className="text-xs break-words text-muted-foreground">
                    {hasMorePlaces && `${placeName(places[one.place]?.place ?? null, one.place)}, `}
                    {formatBytes(one.size)}
                  </p>
                </div>
                <Button variant="ghost" className="-mr-3.5" disabled={isBusy} aria-label={t("restore.one", { when })} onClick={() => setChosen(one)}>
                  {t("restore.restore")}
                </Button>
              </li>
            )
          })}
        </Rows>
      )}
      {!isFolded && backups.length > 3 && !isAll && (
        <Button variant="outline" className="flex" onClick={() => setIsAll(true)}>
          {t("restore.older")}
        </Button>
      )}
      <Confirm
        isOpen={chosen !== undefined}
        onClose={() => setChosen(undefined)}
        title={t("restore.title", { when: chosen ? formatWhen(chosen.time) : "" })}
        text={[t("restore.kept"), stops.length > 0 && t("restore.stops", { apps: stops.join(", ") }), isApp && t("restore.accounts")].filter(Boolean).join(" ")}
        yes={t("restore.restore")}
        onYes={() => chosen && ask("restore", { place: chosen.place, backup: chosen.id })}
      />
    </>
  )
}

function Restored({ restore, stops, putBack }: { restore: RestoreInfo; stops: string[]; putBack: () => void }) {
  const { state, backup, share, keptUntil, warning } = restore
  const when = backup === null ? "" : formatWhen(backup)
  if (isRestoring(restore)) {
    const percent = Math.floor(share * 100)
    return (
      <div className="space-y-3 rounded-lg bg-muted px-5 py-4" role="status">
        <p className="flex justify-between gap-4 font-medium tabular-nums">
          {backup === null ? t("restore.puttingBack") : t("restore.going", { when })}
          {state === "fetching" && backup !== null && <span>{percent}%</span>}
        </p>
        {state === "fetching" && backup !== null && (
          <div role="progressbar" aria-label={t("restore.going", { when })} aria-valuenow={percent} className="h-1.5 overflow-hidden rounded-full bg-accent">
            <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${percent}%` }} />
          </div>
        )}
        {state === "placing" && stops.length > 0 && <p>{t("restore.stops", { apps: stops.join(", ") })}</p>}
      </div>
    )
  }
  const hasFailed = state === "failed"
  return (
    <div className={cn("flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-lg px-5 py-4", hasFailed ? "bg-warning-soft" : "bg-muted")} role={hasFailed ? "alert" : "status"}>
      <div className="min-w-0 flex-[1_1_16rem]">
        <p className="font-medium">
          {hasFailed ? t(warning?.code === "not-undone" ? "restore.broken" : "restore.failed") : backup === null ? t("restore.isBack") : t("restore.done", { when })}
        </p>
        {hasFailed && warning && <p>{t(restoreTroubleOf(warning))}</p>}
        {keptUntil !== null && <p className="text-xs text-muted-foreground">{t("restore.until", { date: formatDate(keptUntil) })}</p>}
      </div>
      {keptUntil !== null && (
        <Button variant="outline" onClick={putBack}>
          {t("restore.putBack")}
        </Button>
      )}
    </div>
  )
}

type FolderWaitsProps = { id: string; name: string; boxName: string; backups: BackupInfo; load: () => Promise<unknown>; send: Send }

/** On the page of a shared folder whose files are gone. */
export function FolderWaits({ id, name, boxName, backups, load, send }: FolderWaitsProps) {
  const [isLeaving, setIsLeaving] = useState(false)
  const names = { folder: name, box: boxName }
  const backup = backups.folders[id]!
  return (
    <div className="space-y-3">
      <Callout title={t("folderWaits.title", names)} text={t("folderWaits.text")} action={null} />
      <Restores path={`folders/${id}`} backup={backup} places={backups.places} stops={[]} send={send} load={load} />
      <Button variant="outline" disabled={isRestoring(backup.restore)} onClick={() => setIsLeaving(true)}>
        {t("folderWaits.empty")}
      </Button>
      <Confirm
        isOpen={isLeaving}
        onClose={() => setIsLeaving(false)}
        title={t("folderWaits.empty.title", names)}
        text={t("folderWaits.empty.text")}
        yes={t("folderWaits.empty")}
        onYes={() => void send(`backups/folders/${id}/start-empty`, {}, t("cant.startEmpty")).then(load)}
      />
    </div>
  )
}

type FolderBackupProps = { id: string; backups: BackupInfo; load: () => Promise<unknown>; boxName: string; /** Names of the apps that use it. */ stops: string[]; send: Send }

/** On the page of a shared folder. */
export function FolderBackupSection({ id, backups, load, boxName, stops, send }: FolderBackupProps) {
  const [chosen, setChosen] = useState<boolean>()
  const [isLeaving, setIsLeaving] = useState(false)
  const backup = backups.folders[id]
  if (!backup) return null
  const { name, policy, on, busy, warning, waiting } = backup
  const names = { folder: name, box: boxName }
  const isMedia = policy !== "required"
  if (Object.keys(backups.places).length === 0) return <NoPlace boxName={boxName} />
  const choose = (next: boolean) => {
    setChosen(next)
    void send(`backups/folders/${id}/${next ? "on" : "off"}`, next ? {} : { understood: true }, t("cant.backupChoice"))
      .then(load)
      .finally(() => setChosen(undefined))
  }
  // That it waits is above it.
  const trouble = warning && !isChoice(warning) && !waiting ? troubleOf(warning, "folder") : null
  return (
    <Section title={t("backup.section")}>
      <Rows>
        <li className="flex min-h-13 items-center gap-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="font-medium">{t("folderBackup.title")}</p>
            <p className="text-xs text-muted-foreground">{t(on ? "folderBackup.on" : isMedia ? "folderBackup.offMedia" : "folderBackup.off", names)}</p>
          </div>
          <Switch
            aria-label={t("backup.folder", names)}
            checked={chosen ?? on}
            disabled={busy || chosen !== undefined}
            onChange={({ target: { checked } }) => (!checked && !isMedia ? setIsLeaving(true) : choose(checked))}
          />
        </li>
      </Rows>
      {trouble && <p className="text-xs text-destructive">{t(trouble)}</p>}
      {!trouble && on && !waiting && backup.backups.length === 0 && <p className="text-xs text-muted-foreground">{t("folderBackup.first")}</p>}
      {!waiting && <Restores path={`folders/${id}`} backup={backup} places={backups.places} stops={stops} send={send} load={load} />}
      <Confirm
        isOpen={isLeaving}
        onClose={() => setIsLeaving(false)}
        title={t("folderBackup.stop.title", names)}
        text={t("noBackup.text", names)}
        no={t("noBackup.no")}
        yes={t("noBackup.yes")}
        onYes={() => choose(false)}
      />
    </Section>
  )
}
