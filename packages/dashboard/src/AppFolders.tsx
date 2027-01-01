import { ChevronRight, Plus } from "lucide-react"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { accessOf, accessText, calledIn, callIn, calledProblem, type Chosen, type Draft, draftOf, insideFor, isLess, isUsable, isWaiting, labelOf, listOf, nameOf, type OwnFolder, placeOf, takeText, waitText } from "@/lib/folders"
import { FolderIcon, RemoveIcon } from "@/lib/icons"
import { go, links } from "@/lib/route"
import { formatBytes, t } from "@/lib/text"
import { type Access, type Drive, type AppDetail, type AppInfo, type AppSharing, type BoxInfo, idIn, type SharedFolder } from "@erf/contract/request.ts"
import { Confirm } from "./Confirm.tsx"
import type { Send } from "./Devices.tsx"
import { Back, Choice, Rows, Section, Title } from "./parts.tsx"

type SectionProps = { id: string; app: AppInfo; sharing: AppSharing; /** How large its own are. */ sizes?: AppDetail["folders"]; folders?: SharedFolder[]; chosen?: Chosen; boxName: string }

/** On an app's page. Before installing only the folders of which its maker says that sharing them is useful. */
export function FoldersSection({ id, app, sharing, sizes, folders, chosen = {}, boxName }: SectionProps) {
  const own = sharing.folders.filter(({ path, share }) => !listOf(path, sharing.folders) && (app.enabled || share === "useful"))
  const nowOf = ({ path, now }: OwnFolder) => (app.enabled ? now : (chosen[path] ?? null))
  const shown = own.filter((folder) => !folder.many || nowOf(folder))
  const lists = own.filter((folder) => !shown.includes(folder))
  const inList = (list: OwnFolder): [path: string, access: Access][] =>
    app.enabled
      ? sharing.folders.flatMap(({ path, now }) => (now && listOf(path, [list]) ? [[path, now]] : []))
      : Object.entries(chosen).filter(([path]) => listOf(path, [list]))
  if (own.length === 0) return null
  const rest = () => {
    if (!sharing.isChanging) return ""
    return app.busy?.queued ? waitText(app, boxName) : t("network.changing")
  }
  return (
    <Section title={t("folders.section")}>
      {shown.length > 0 && (
        <Rows>
          {shown.map((folder) => (
            <FolderRow key={folder.path} href={links.appFolder(id, folder.path)} title={labelOf(folder)} text={accessText(nowOf(folder), folders)} />
          ))}
        </Rows>
      )}
      {lists.map((list) => {
        const [given, size] = [inList(list), sizes?.find(({ path }) => path === list.path)?.size]
        return (
          <div key={list.path} className="space-y-1 pt-3">
            <h3 className="font-medium">{labelOf(list)}</h3>
            <Rows>
              {/* All of it can be a shared one instead, but not beside others. */}
              <FolderRow href={given.length === 0 ? links.appFolder(id, list.path) : undefined} title={t("folder.onBox", { box: boxName })} text={size === undefined ? t("folder.own") : formatBytes(size)} />
              {given.map(([path, access]) => (
                <FolderRow key={path} href={links.appFolder(id, path)} title={calledIn(path)} text={accessText(access, folders)} />
              ))}
              <li>
                <a href={links.appFolder(id, `${list.path}/`)} aria-label={t("folder.more.to", { list: labelOf(list) })} className="flex min-h-13 items-center gap-4 rounded-md py-3 font-medium">
                  <Plus className="size-4.5 shrink-0 text-muted-foreground" aria-hidden />
                  {t("folder.more")}
                </a>
              </li>
            </Rows>
          </div>
        )
      })}
      <p className="text-xs text-muted-foreground empty:hidden" role="status">
        {rest()}
      </p>
    </Section>
  )
}

/** Without `href` there is nothing to change about it. */
function FolderRow({ href, title, text }: { href?: string; title: string; text: string }) {
  const look = "flex min-h-13 items-center gap-4 rounded-md py-3"
  const line = (
    <>
      <FolderIcon className="size-4.5 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <span className="block font-medium">{title}</span>
        <span className="block text-xs text-muted-foreground">{text}</span>
      </span>
      {href && <ChevronRight className="size-4 shrink-0 text-muted-foreground" />}
    </>
  )
  return <li>{href ? <a href={href} className={look}>{line}</a> : <div className={look}>{line}</div>}</li>
}

type SaveProps = {
  id: string
  box: BoxInfo
  boxName: string
  folder: OwnFolder
  /** undefined: not a choice that can be saved. */
  next?: Access | null
  /** What it was called before. */
  was?: string
  folders: SharedFolder[]
  send: Send
  onDone: () => void
}

/** The button, with what it does to the app. Taking away is asked about first, as the box never undoes that. */
export function SaveAccess({ id, box, boxName, folder, next, was = folder.path, folders, send, onDone }: SaveProps) {
  const [isAsking, setIsAsking] = useState(false)
  const [isSending, setIsSending] = useState(false)
  const app = box.apps[id]!
  const { now, path } = folder
  const isSame = next === undefined || (path === was && JSON.stringify(next) === JSON.stringify(now))
  const isTaking = next !== undefined && isLess(now, next)
  const names = { app: app.name, folder: now ? nameOf(now, folders) : "" }
  const isGone = isTaking && (next === null || idIn(next) !== idIn(now!))
  const save = () => {
    setIsSending(true)
    void send(`apps/${id}/folders`, { ...(path !== was && { [was]: null }), [path]: next }, t("cant.folders", names))
      .then((isTaken) => isTaken && onDone())
      .finally(() => setIsSending(false))
  }
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <Button type="submit" disabled={isSame || isSending} onClick={() => (isTaking ? setIsAsking(true) : save())}>
        {t("network.save")}
      </Button>
      {!isSame && !isTaking && <p className="min-w-0 flex-1 text-xs text-muted-foreground">{t(app.running ? "folder.restarts" : app.waitsForDrives ? "folder.later.drive" : "folder.later", names)}</p>}
      <Confirm
        isOpen={isAsking}
        onClose={() => setIsAsking(false)}
        title={t(isGone ? "take.title" : "take.less", names)}
        text={takeText({ id, folder: names.folder, folders, box, boxName, isLess: !isGone })}
        yes={t(isGone ? "take.yes" : "take.less.yes")}
        onYes={save}
      />
    </div>
  )
}

/** Of the folders inside a shared one: it can have one for every film. */
const SHOWN = 12

export function InsideButtons({ inside = [], chosen, choose }: { inside?: string[]; chosen: string; choose: (one: string) => void }) {
  if (inside.length === 0) return null
  return (
    <div className="flex flex-wrap gap-2 pt-1">
      {inside.slice(0, SHOWN).map((one) => (
        <Button key={one} type="button" variant="outline" className="max-w-full" aria-pressed={chosen === one} onClick={() => choose(one)}>
          <span className="truncate">{one}</span>
        </Button>
      ))}
    </div>
  )
}

type HowProps = { app: AppInfo; folder: OwnFolder; draft: Draft; set: (draft: Draft) => void; folders: SharedFolder[]; drives?: Drive[]; boxName: string; /** What it has itself stays in sight. */ isBeside?: boolean }

/** What the app may do in the shared folder that was chosen. */
export function HowFields({ app, folder, draft, set, folders, drives, boxName, isBeside = false }: HowProps) {
  const shared = folders.find(({ id }) => id === draft.id)
  if (!shared) return null
  const names = { app: app.name, folder: shared.name, own: labelOf(folder), box: boxName }
  const isWrong = accessOf(draft) === undefined
  const drive = drives?.find(({ id }) => id === shared.on?.drive)
  return (
    <>
      <Section title={t("folder.what", names)}>
        <div className="divide-y border-y" role="radiogroup" aria-label={t("folder.what", names)}>
          {(["read", "change"] as const).map((can) => (
            <Choice key={can} group="can" title={t(`folder.can.${can}.title`)} text={t(`folder.can.${can}.text`)} isChosen={draft.can === can} onChoose={() => set({ ...draft, can })} />
          ))}
        </div>
      </Section>
      <div className="space-y-1.5">
        <label className="block text-sm font-medium" htmlFor="inside">
          {t("folder.inside")} <span className="font-normal text-muted-foreground">{t("input.optional")}</span>
        </label>
        <Input
          id="inside"
          className="max-w-64"
          autoComplete="off"
          spellCheck={false}
          value={draft.inside}
          aria-invalid={isWrong}
          aria-describedby={isWrong ? "inside-problem" : "inside-text"}
          onChange={(e) => set({ ...draft, inside: e.target.value })}
        />
        {isWrong ? (
          <p id="inside-problem" className="text-sm text-destructive" role="alert">
            {t("folder.inside.wrong")}
          </p>
        ) : (
          <p id="inside-text" className="text-xs text-muted-foreground">
            {t("folder.inside.text", names)}
          </p>
        )}
        <InsideButtons inside={shared.inside} chosen={draft.inside} choose={(inside) => set({ ...draft, inside })} />
      </div>
      {drive?.isReadOnly && draft.can === "change" && <p>{t("folder.onDrive.readOnly", { ...names, drive: drive.name! })}</p>}
      {(drive?.format === "ntfs" || drive?.format === "ext4") && <p>{t("folder.onDrive.private")}</p>}
      {folder.share === "risky" && <p className="text-destructive">{t("folder.risky", names)}</p>}
      {folder.now === null && !isBeside && app.enabled && <p>{t("folder.aside", names)}</p>}
    </>
  )
}

type CalledProps = { app: AppInfo; list: OwnFolder; name: string; /** As `calledProblem` says. */ problem?: ReturnType<typeof calledProblem>; set: (name: string) => void }

/** For one in a folder that takes any number. */
export function CalledField({ app, list, name, problem, set }: CalledProps) {
  const isWrong = name !== "" && problem !== undefined
  const names = { app: app.name, list: labelOf(list) }
  return (
    <div className="space-y-1.5">
      <label className="block text-sm font-medium" htmlFor="called">
        {t("folder.more.name", names)}
      </label>
      <Input id="called" className="max-w-64" autoComplete="off" spellCheck={false} maxLength={60} value={name} aria-invalid={isWrong} aria-describedby="called-text" onChange={(e) => set(e.target.value)} />
      <p id="called-text" className={isWrong ? "text-sm text-destructive" : "text-xs text-muted-foreground"} role={isWrong ? "alert" : undefined}>
        {t(isWrong ? problem : "folder.more.text", names)}
      </p>
    </div>
  )
}

type SharedProps = { box: BoxInfo; folders: SharedFolder[]; id: string | null; choose: (folder: SharedFolder) => void }

function SharedChoices({ box, folders, id, choose }: SharedProps) {
  const usedBy = ({ uses }: SharedFolder) => [...new Set(uses.map(({ app }) => box.apps[app]?.name ?? app))].join(", ")
  return folders.map((one) => {
    const where = one.on && (isWaiting(one) ? t("drive.waits", { drives: one.on.name }) : placeOf(one.on))
    return (
      <Choice
        key={one.id}
        group="shared"
        title={one.name}
        text={[where, one.uses.length > 0 ? t("folder.usedBy", { apps: usedBy(one) }) : t("folder.nobody")].filter(Boolean).join(". ")}
        isChosen={id === one.id}
        // Nobody can see whether the folder is there.
        isDisabled={isWaiting(one) && id !== one.id}
        onChoose={() => choose(one)}
      />
    )
  })
}

const NewFolder = () => (
  <a className="inline-block rounded-md text-sm underline decoration-input underline-offset-3 hover:decoration-current" href={links.addFolder}>
    {t("folders.add")}
  </a>
)

type PageProps = Omit<SaveProps, "next" | "was" | "onDone"> & { drives?: Drive[]; chosen?: Access; choose: (changes: Record<string, Access | null>) => void }

/** One in `list`, which takes any number of them. `given`: where the app has one already. `folder`: with the name that it has, or none for a new one. */
export function MoreFolderPage({ list, given, folder, chosen, choose, ...props }: PageProps & { list: OwnFolder; given: string[] }) {
  const { id, box, boxName, folders, drives, send } = props
  const app = box.apps[id]!
  const now = folder.now ?? chosen ?? null
  const was = now ? folder.path : undefined
  const [draft, setDraft] = useState(() => draftOf({ ...folder, now }))
  const [typed, setTyped] = useState(was && calledIn(was))
  const [isTaking, setIsTaking] = useState(false)
  const shared = folders.find((one) => one.id === draft.id)
  const called = typed ?? (shared ? callIn(list, given, shared, draft.inside) : "")
  const path = `${list.path}/${called}`
  const access = accessOf(draft)
  const problem = calledProblem(called, list, given, was)
  const next = access && !problem ? access : undefined
  const back = app.enabled ? links.appSettings(id, "folders") : links.app(id)
  const usable = folders.filter((one) => isUsable(one) || one.id === draft.id)
  const names = { app: app.name, folder: now ? nameOf(now, folders) : "" }
  const take = () => {
    if (app.enabled) return void send(`apps/${id}/folders`, { [was!]: null }, t("cant.folders", names)).then((isTaken) => isTaken && go(back))
    choose({ [was!]: null })
    go(back)
  }
  return (
    <div>
      <Back href={back}>{app.enabled ? t("folders.section") : app.name}</Back>
      <form className="space-y-8" onSubmit={(e) => e.preventDefault()}>
        <div className="space-y-1">
          <Title>{was ? calledIn(was) : t("folder.more.to", { list: labelOf(list) })}</Title>
          {was && <p className="text-muted-foreground">{t("folder.more.in", { list: labelOf(list) })}</p>}
        </div>
        <Section title={t("folder.more.which")}>
          {usable.length === 0 ? (
            <p>{t("folders.none")}</p>
          ) : (
            <div className="divide-y border-y" role="radiogroup" aria-label={t("folder.more.which")}>
              <SharedChoices box={box} folders={usable} id={draft.id} choose={(one) => setDraft({ ...draft, id: one.id, inside: "" })} />
            </div>
          )}
          <NewFolder />
        </Section>
        <HowFields app={app} folder={folder} draft={draft} set={setDraft} folders={folders} drives={drives} boxName={boxName} isBeside />
        {shared && <CalledField app={app} list={list} name={called} problem={problem} set={setTyped} />}
        <div className="space-y-4">
          {app.enabled ? (
            <SaveAccess {...props} folder={{ ...folder, path }} was={was} next={next} onDone={() => go(back)} />
          ) : (
            <Button
              type="submit"
              disabled={!next}
              onClick={() => {
                choose({ ...(was && { [was]: null }), [path]: next! })
                go(back)
              }}
            >
              {t("network.save")}
            </Button>
          )}
          {was && (
            <Button type="button" variant="outline" onClick={() => (app.enabled ? setIsTaking(true) : take())}>
              <RemoveIcon />
              {t("folder.take")}
            </Button>
          )}
        </div>
      </form>
      <Confirm isOpen={isTaking} onClose={() => setIsTaking(false)} title={t("take.title", names)} text={takeText({ id, folder: names.folder, folders, box, boxName })} yes={t("take.yes")} onYes={take} />
    </div>
  )
}


/** Where one folder of an app is. For an app that is not installed yet it is only kept for the installation. */
export function AppFolderPage({ folder, chosen, choose, ...props }: PageProps) {
  const { id, box, boxName, folders, drives } = props
  const app = box.apps[id]!
  const [draft, setDraft] = useState(() => draftOf(chosen ? { ...folder, now: chosen } : folder))
  const back = app.enabled ? links.appSettings(id, "folders") : links.app(id)
  const next = accessOf(draft)
  const usable = folders.filter((one) => isUsable(one) || one.id === draft.id)
  const group = t("folder.which", { app: app.name, own: labelOf(folder) })
  return (
    <div>
      <Back href={back}>{app.enabled ? t("folders.section") : app.name}</Back>
      <form className="space-y-8" onSubmit={(e) => e.preventDefault()}>
        <div className="space-y-1">
          <Title>{labelOf(folder)}</Title>
          <p className="text-muted-foreground">{group}</p>
        </div>
        <div className="space-y-3">
          <div className="divide-y border-y" role="radiogroup" aria-label={group}>
            <Choice group="shared" title={t("folder.own")} text={t("folder.own.text")} isChosen={draft.id === null} onChoose={() => setDraft({ ...draft, id: null })} />
            <SharedChoices box={box} folders={usable} id={draft.id} choose={(one) => setDraft({ ...draft, id: one.id, inside: insideFor(one, labelOf(folder)) })} />
          </div>
          {usable.length === 0 && <p className="text-muted-foreground">{t("folders.none")}</p>}
          <NewFolder />
        </div>
        <HowFields app={app} folder={folder} draft={draft} set={setDraft} folders={folders} drives={drives} boxName={boxName} />
        {app.enabled ? (
          <SaveAccess {...props} folder={folder} next={next} onDone={() => go(back)} />
        ) : (
          <Button
            type="submit"
            disabled={next === undefined}
            onClick={() => {
              choose({ [folder.path]: next ?? null })
              go(back)
            }}
          >
            {t("network.save")}
          </Button>
        )}
      </form>
    </div>
  )
}
