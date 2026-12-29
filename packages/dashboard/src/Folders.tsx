import { ChevronRight, LoaderCircle } from "lucide-react"
import { type FormEvent, useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { get, post } from "@/lib/api"
import { isRestoring, restoreTroubleOf, useBackups } from "@/lib/backups"
import { accessOf, canText, type Draft, draftOf, isUsable, labelOf, type OwnFolder, spaceOf, takeText, useFolders, waitText } from "@/lib/folders"
import { FolderIcon, RemoveIcon } from "@/lib/icons"
import { may } from "@/lib/people"
import { go, links } from "@/lib/route"
import { formatBytes, formatWhen, sentence, t } from "@/lib/text"
import type { AppDetail, AppInfo, BackupInfo, BoxInfo, SharedFolder, SharedFolderSetting } from "@erf/contract/request.ts"
import { HowFields, SaveAccess } from "./AppFolders.tsx"
import { FolderBackupSection, FolderWaits } from "./Backups.tsx"
import { Confirm } from "./Confirm.tsx"
import type { Send } from "./Devices.tsx"
import { AppIcon, AppState, Back, Choice, Rows, Section, Title } from "./parts.tsx"

type Props = { box: BoxInfo; boxName: string; send: Send }

const Loading = ({ hasFailed }: { hasFailed: boolean }) => (
  <p className="text-muted-foreground" role="status">
    {t(hasFailed ? "folders.failed" : "loading")}
  </p>
)

/** What is going on with the folder itself, or went wrong. */
function State({ folder }: { folder: SharedFolder }) {
  const { busy, failure, gone } = folder
  if (busy) {
    return (
      <p className="flex items-center gap-2 text-muted-foreground" role="status">
        <LoaderCircle className="size-4 shrink-0 animate-spin" />
        {t(`folder.busy.${busy}`)}
      </p>
    )
  }
  if (!failure) return null
  return (
    <p className="text-destructive" role="alert">
      {t(gone ? `folder.gone.${gone}` : "folder.notDeleted")} {sentence(failure)}
    </p>
  )
}

const usersIn = ({ uses }: SharedFolder, box: BoxInfo) =>
  uses.map(({ app, can, inside }) => `${box.apps[app]?.name ?? app} ${canText(can, inside)}`).join(". ") || t("folder.nobody")

type DeletedProps = { deleted: [string, NonNullable<BackupInfo["deleted"]>[string]][]; send: Send; load: () => Promise<unknown> }

/** Shared folders that are only in the backups. */
function Deleted({ deleted, send, load }: DeletedProps) {
  const [chosen, setChosen] = useState<DeletedProps["deleted"][number]>()
  const restore = ([id, { last }]: DeletedProps["deleted"][number]) =>
    void send(`backups/folders/${id}/restore`, { place: last.place, backup: last.id }, t("cant.restore")).then(load)
  return (
    <Section title={t("deleted.title")}>
      <Rows>
        {deleted.map((one) => {
          const [id, { name, last, restore: now }] = one
          const hasFailed = now?.state === "failed"
          return (
            <li key={id} className="flex min-h-13 items-center gap-4 py-3">
              <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                <p className="font-medium">{name}</p>
                <p className="text-xs text-muted-foreground tabular-nums" role="status">
                  {isRestoring(now) ? `${t("restore.going", { when: formatWhen(last.time) })} ${Math.floor(now!.share * 100)}%` : t("backup.last", { when: formatWhen(last.time) })}
                </p>
                {hasFailed && <p className="text-xs text-destructive">{t("restore.failed")} {now.warning && t(restoreTroubleOf(now.warning))}</p>}
              </div>
              <Button variant="ghost" className="-mr-3.5" disabled={isRestoring(now)} aria-label={t("restore.one", { when: name })} onClick={() => setChosen(one)}>
                {t("restore.restore")}
              </Button>
            </li>
          )
        })}
      </Rows>
      <Confirm
        isOpen={chosen !== undefined}
        onClose={() => setChosen(undefined)}
        title={t("deleted.restore", { folder: chosen?.[1].name ?? "" })}
        text={t("deleted.restore.text")}
        yes={t("restore.restore")}
        onYes={() => chosen && restore(chosen)}
      />
    </Section>
  )
}

export function Folders({ box, send }: Pick<Props, "box" | "send">) {
  const { folders, hasFailed } = useFolders(box)
  const { backups, load } = useBackups(may(box, "backups.manage"))
  // One that is still being deleted is in both.
  const deleted = Object.entries(backups?.deleted ?? {}).filter(([id]) => folders?.every((folder) => folder.id !== id))
  return (
    <div>
      <Back href={links.settings}>{t("settings.title")}</Back>
      <div className="space-y-6">
        <Title>{t("folders.title")}</Title>
        {!folders && <Loading hasFailed={hasFailed} />}
        {folders?.length === 0 && <p>{t("folders.none")}</p>}
        {folders && folders.length > 0 && (
          <Rows>
            {folders.map((folder) => (
              <li key={folder.id}>
                <a href={links.folder(folder.id)} className="flex min-h-13 items-center gap-4 rounded-md py-3">
                  <FolderIcon className="size-4.5 shrink-0 text-muted-foreground" aria-hidden />
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                    <span className="block font-medium">{folder.name}</span>
                    {folder.busy || folder.failure ? (
                      <span className={folder.busy ? "block text-xs text-muted-foreground" : "block text-xs text-destructive"}>
                        {folder.busy ? t(`folder.busy.${folder.busy}`) : t(folder.gone ? `folder.gone.${folder.gone}` : "folder.notDeleted")}
                      </span>
                    ) : (
                      <>
                        {backups?.folders[folder.id]?.waiting && <span className="block text-xs text-destructive">{t("folderWaits.short")}</span>}
                        <span className="block text-xs text-muted-foreground">{usersIn(folder, box)}</span>
                      </>
                    )}
                  </span>
                  {folder.used !== null && <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{formatBytes(folder.used)}</span>}
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                </a>
              </li>
            ))}
          </Rows>
        )}
        <Button variant={folders?.length === 0 ? "default" : "outline"} asChild>
          <a href={links.addFolder}>{t("folders.add")}</a>
        </Button>
        {deleted.length > 0 && <Deleted deleted={deleted} send={send} load={load} />}
      </div>
    </div>
  )
}

const KINDS = ["data", "media"] as const

export function AddFolder({ box, boxName }: Omit<Props, "send">) {
  const { backups } = useBackups(may(box, "backups.manage"))
  const [{ name, kind }, setFolder] = useState<{ name: string; kind: NonNullable<SharedFolderSetting["kind"]> }>({ name: "", kind: "data" })
  const [problem, setProblem] = useState<string>()
  const [isSending, setIsSending] = useState(false)
  const submit = (e: FormEvent) => {
    e.preventDefault()
    // The box says the same, in words for whoever writes a program.
    if (/[/\p{C}]/u.test(name) || [".", ".."].includes(name.trim())) return setProblem(t("folder.name.wrong"))
    setIsSending(true)
    setProblem(undefined)
    post<{ id: string }>("folders/add", { name: name.trim(), kind })
      .then(({ id }) => go(links.folder(id)), (cause: Error) => setProblem(cause.message))
      .finally(() => setIsSending(false))
  }
  return (
    <div>
      <Back href={links.folders}>{t("folders.title")}</Back>
      <form className="space-y-6" onSubmit={submit}>
        <Title>{t("folders.add")}</Title>
        <label className="block max-w-64 space-y-1.5">
          <span className="block text-sm font-medium">{t("folder.name")}</span>
          <Input value={name} maxLength={60} autoComplete="off" placeholder={t("folder.name.example")} onChange={(e) => setFolder({ name: e.target.value, kind })} />
        </label>
        <fieldset>
          <legend className="pb-1.5 text-sm font-medium">{t("folder.kind")}</legend>
          <div className="divide-y border-y">
            {KINDS.map((one) => (
              <Choice key={one} group="kind" title={t(`folder.kind.${one}`)} text={t(`folder.kind.${one}.text`)} isChosen={kind === one} onChoose={() => setFolder({ name, kind: one })} />
            ))}
          </div>
        </fieldset>
        {backups && Object.keys(backups.places).length === 0 && <p className="rounded-lg bg-warning-soft px-5 py-4">{t("notice.backupNone", { box: boxName })}</p>}
        {problem && (
          <p className="text-destructive" role="alert">
            {problem}
          </p>
        )}
        <Button type="submit" disabled={isSending || !name.trim()}>
          {t("folders.add.yes")}
        </Button>
      </form>
    </div>
  )
}

type Use = SharedFolder["uses"][number]

export function FolderPage({ id, box, boxName, send }: Props & { id: string }) {
  const { folders, hasFailed, load } = useFolders(box)
  const { backups, load: loadBackups } = useBackups(may(box, "backups.manage"))
  const [taking, setTaking] = useState<Use>()
  const [isDeleting, setIsDeleting] = useState(false)
  const folder = folders?.find((one) => one.id === id)
  if (!folders || !folder) {
    return (
      <div>
        <Back href={links.folders}>{t("folders.title")}</Back>
        <Title>{t(folders ? "folder.missing" : "folders.title")}</Title>
        {!folders && <Loading hasFailed={hasFailed} />}
      </div>
    )
  }
  const { uses, leaving = [], busy, gone, used } = folder
  const names = { folder: folder.name, box: boxName, app: taking ? (box.apps[taking.app]?.name ?? taking.app) : "" }
  const backup = backups?.folders[id]
  const users = new Set([...uses.map(({ app }) => app), ...leaving])
  const take = ({ app, folder: own }: Use) => {
    void send(`apps/${app}/folders`, { [own]: null }, t("cant.folders", { app: names.app }))
      .then(load)
      // The button that has it goes away.
      .finally(() => document.getElementById("users")?.focus())
  }
  const remove = () =>
    void send(`folders/${id}/remove`, { understood: true }, t("cant.deleteFolder", names))
      .then((isTaken) => isTaken && go(links.folders))
      .finally(load)
  return (
    <div>
      <Back href={links.folders}>{t("folders.title")}</Back>
      <div className="space-y-10">
        <div className="space-y-2">
          <Title>{folder.name}</Title>
          {!gone && !backup?.waiting && <p className="text-muted-foreground">{spaceOf(folder)}</p>}
          <State folder={folder} />
        </div>
        {backup?.waiting && <FolderWaits id={id} name={folder.name} boxName={boxName} backups={backups!} load={loadBackups} send={send} />}
        {isUsable(folder) && (
          <Section id="users" title={t("folder.users")}>
            {users.size === 0 && <p>{t("folder.nobody")}</p>}
            {users.size > 0 && (
              <Rows>
                {uses.map((use) => (
                  <UseRow key={`${use.app}/${use.folder}`} id={use.app} box={box} text={`${sentence(canText(use.can, use.inside))} ${t("folder.as", { own: use.folderName ?? use.folder })}`}>
                    <Button variant="ghost" asChild>
                      <a href={links.appFolder(use.app, use.folder)} aria-label={t("folder.changeOne", { app: box.apps[use.app]?.name ?? use.app })}>
                        {t("folder.change")}
                      </a>
                    </Button>
                    <Button variant="ghost" aria-label={t("folder.takeOne", { folder: folder.name, app: box.apps[use.app]?.name ?? use.app })} onClick={() => setTaking(use)}>
                      {t("folder.take")}
                    </Button>
                  </UseRow>
                ))}
                {leaving.map((app) => (
                  <UseRow key={app} id={app} box={box} text={t("folder.leaving")} wait={(info) => waitText(info, boxName)} />
                ))}
              </Rows>
            )}
            {users.size > 1 && <p className="text-xs text-muted-foreground">{t("folder.together")}</p>}
            {!backup?.waiting && (
              <Button variant={users.size === 0 ? "default" : "outline"} asChild>
                <a href={links.giveFolder(id)}>{t("folder.give")}</a>
              </Button>
            )}
          </Section>
        )}
        {isUsable(folder) && !busy && backups && <FolderBackupSection id={id} backups={backups} load={loadBackups} boxName={boxName} stops={[...users].filter((app) => box.apps[app]?.running).map((app) => box.apps[app]!.name)} send={send} />}
        <div className="space-y-3">
          <p>
            <a className="rounded-md underline decoration-input underline-offset-3 hover:decoration-current" href={links.history}>
              {t("history.title")}
            </a>
          </p>
          {!busy && gone !== "not-made" && (
            <>
              <Button variant="outline" disabled={users.size > 0} aria-describedby={users.size > 0 ? "delete-first" : undefined} onClick={() => setIsDeleting(true)}>
                <RemoveIcon />
                {t(gone ? "folder.deleteAgain" : "folder.delete", names)}
              </Button>
              {users.size > 0 && (
                <p id="delete-first" className="text-xs text-muted-foreground">
                  {t("folder.deleteFirst")}
                </p>
              )}
            </>
          )}
        </div>
      </div>
      <Confirm
        isOpen={taking !== undefined}
        onClose={() => setTaking(undefined)}
        title={t("take.title", names)}
        text={taking ? takeText({ id: taking.app, folder: folder.name, folders, box, boxName }) : ""}
        yes={t("take.yes")}
        onYes={() => taking && take(taking)}
      />
      <Confirm
        isOpen={isDeleting}
        onClose={() => setIsDeleting(false)}
        title={t("deleteFolder.title", names)}
        text={[
          used === null ? t("deleteFolder.text") : t("deleteFolder.textSize", { size: formatBytes(used) }),
          backup && t(backup.backups.length > 0 ? "deleteFolder.backup" : "deleteFolder.noBackup"),
        ]
          .filter(Boolean)
          .join(" ")}
        no={t("deleteData.no")}
        yes={t("deleteFolder.yes")}
        onYes={remove}
      />
    </div>
  )
}

/** Something was taken away, and it did not work without, or the box could not finish that. */
const isOff = ({ failure, running, busy }: AppInfo) => !busy && !running && failure?.action === "folders" && !failure.reverted

/** `wait`: what to say while that has to wait. */
type UseRowProps = { id: string; box: BoxInfo; text: string; wait?: (app: AppInfo) => string; children?: React.ReactNode }

function UseRow({ id, box, text, wait, children }: UseRowProps) {
  const app = box.apps[id]
  if (!app) return null
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3">
      <div className="flex min-w-56 flex-1 items-center gap-3">
        <AppIcon src={app.icon} isOff={!app.running && !app.busy} className="size-8 rounded-md p-1" />
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <a href={links.app(id)} className="rounded-md font-medium underline-offset-3 hover:underline">
            {app.name}
          </a>
          <p className="text-xs text-muted-foreground">{text}</p>
          {isOff(app) && <p className="text-xs text-destructive">{t("folder.off")}</p>}
          {app.busy && (
            <div className="text-xs">
              <AppState app={app} />
              {app.busy.queued && wait && <p className="text-muted-foreground">{wait(app)}</p>}
            </div>
          )}
        </div>
      </div>
      {!app.busy && children && <div className="-mx-3.5 flex">{children}</div>}
    </li>
  )
}

/** For one shared folder: which app, in the place of which of its folders, and what it may do. */
export function GiveFolder({ id, box, boxName, send }: Props & { id: string }) {
  const { folders, hasFailed } = useFolders(box)
  const [app, setApp] = useState("")
  const [own, setOwn] = useState<OwnFolder[]>()
  const [chosen, setChosen] = useState<{ path: string; draft?: Draft }>()
  const [problem, setProblem] = useState<string>()
  useEffect(() => {
    if (!app) return
    const last = { is: true }
    get<AppDetail>(`apps/${app}`).then(
      ({ sharing }) => {
        if (!last.is) return
        const all = sharing?.folders ?? []
        const useful = all.filter(({ share }) => share === "useful")
        setOwn([...useful, ...all.filter((one) => !useful.includes(one))])
        if (useful.length === 1) setChosen({ path: useful[0]!.path })
      },
      (cause: Error) => last.is && setProblem(cause.message),
    )
    return () => {
      last.is = false
    }
  }, [app])
  const shared = folders?.find((one) => one.id === id)
  if (!folders || !shared) {
    return (
      <div>
        <Back href={links.folders}>{t("folders.title")}</Back>
        <Title>{t(folders ? "folder.missing" : "folders.title")}</Title>
        {!folders && <Loading hasFailed={hasFailed} />}
      </div>
    )
  }
  const installed = Object.entries(box.apps).filter(([, { enabled }]) => enabled)
  const info = box.apps[app]
  const folder = own?.find(({ path }) => path === chosen?.path)
  const draft = folder && (chosen?.draft ?? { ...draftOf({ ...folder, now: null }), id })
  return (
    <div>
      <Back href={links.folder(id)}>{shared.name}</Back>
      <form className="space-y-8" onSubmit={(e) => e.preventDefault()}>
        <Title>{t("give.title", { folder: shared.name })}</Title>
        {installed.length === 0 ? (
          <p>{t("give.noApps")}</p>
        ) : (
          <div className="max-w-64 space-y-1.5">
            <label className="block text-sm font-medium" htmlFor="app">
              {t("give.app")}
            </label>
            <select
              id="app"
              className="h-(--control-height) w-full rounded-md border border-input bg-card px-3 text-[1rem] md:text-sm"
              value={app}
              onChange={(e) => {
                setApp(e.target.value)
                setOwn(undefined)
                setChosen(undefined)
                setProblem(undefined)
              }}
            >
              <option value="" disabled>
                {t("give.choose")}
              </option>
              {installed.map(([one, { name }]) => (
                <option key={one} value={one}>
                  {name}
                </option>
              ))}
            </select>
          </div>
        )}
        {problem && (
          <p className="text-destructive" role="alert">
            {problem}
          </p>
        )}
        {info && !own && !problem && <p role="status">{t("loading")}</p>}
        {info && own?.length === 0 && <p>{t("give.noFolders", { app: info.name })}</p>}
        {info && own && own.length > 0 && (
          <Section title={t("give.which", { app: info.name })}>
            <div className="divide-y border-y" role="radiogroup" aria-label={t("give.which", { app: info.name })}>
              {own.map((one) => (
                <Choice
                  key={one.path}
                  group="own"
                  title={labelOf(one)}
                  text={one.now ? t("give.now", { access: folders.find((other) => one.now?.use.split("/")[0] === other.id)?.name ?? "" }) : t(one.share === "useful" ? "give.useful" : "folder.own")}
                  isChosen={one === folder}
                  onChoose={() => setChosen({ path: one.path })}
                />
              ))}
            </div>
          </Section>
        )}
        {info && folder && draft && (
          <>
            <HowFields app={info} folder={folder} draft={draft} set={(draft) => setChosen({ path: folder.path, draft })} folders={folders} boxName={boxName} />
            <SaveAccess id={app} box={box} boxName={boxName} folder={folder} next={accessOf(draft)} folders={folders} send={send} onDone={() => go(links.folder(id))} />
          </>
        )}
      </form>
    </div>
  )
}
