import { ChevronRight } from "lucide-react"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { accessOf, accessText, type Chosen, type Draft, draftOf, insideFor, isLess, isUsable, labelOf, nameOf, type OwnFolder, takeText, waitText } from "@/lib/folders"
import { FolderIcon } from "@/lib/icons"
import { go, links } from "@/lib/route"
import { t } from "@/lib/text"
import { type Access, type AppInfo, type AppSharing, type BoxInfo, idIn, type SharedFolder } from "@erf/contract/request.ts"
import { Confirm } from "./Confirm.tsx"
import type { Send } from "./Devices.tsx"
import { Back, Choice, Rows, Section, Title } from "./parts.tsx"

type SectionProps = { id: string; app: AppInfo; sharing: AppSharing; folders?: SharedFolder[]; chosen?: Chosen; boxName: string }

/** On an app's page. Before installing only the folders of which its maker says that sharing them is useful. */
export function FoldersSection({ id, app, sharing, folders, chosen = {}, boxName }: SectionProps) {
  const shown = app.enabled ? sharing.folders : sharing.folders.filter(({ share }) => share === "useful")
  if (shown.length === 0) return null
  const rest = () => {
    if (!sharing.isChanging) return ""
    return app.busy?.queued ? waitText(app, boxName) : t("network.changing")
  }
  return (
    <Section title={t("folders.section")}>
      <Rows>
        {shown.map((folder) => (
          <li key={folder.path}>
            <a href={links.appFolder(id, folder.path)} className="flex min-h-13 items-center gap-4 rounded-md py-3">
              <FolderIcon className="size-4.5 shrink-0 text-muted-foreground" aria-hidden />
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                <span className="block font-medium">{labelOf(folder)}</span>
                <span className="block text-xs text-muted-foreground">{accessText(app.enabled ? folder.now : (chosen[folder.path] ?? null), folders)}</span>
              </span>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
            </a>
          </li>
        ))}
      </Rows>
      <p className="text-xs text-muted-foreground empty:hidden" role="status">
        {rest()}
      </p>
    </Section>
  )
}

type SaveProps = {
  id: string
  box: BoxInfo
  boxName: string
  folder: OwnFolder
  /** undefined: not a choice that can be saved. */
  next?: Access | null
  folders: SharedFolder[]
  send: Send
  onDone: () => void
}

/** The button, with what it does to the app. Taking away is asked about first, as the box never undoes that. */
export function SaveAccess({ id, box, boxName, folder, next, folders, send, onDone }: SaveProps) {
  const [isAsking, setIsAsking] = useState(false)
  const [isSending, setIsSending] = useState(false)
  const app = box.apps[id]!
  const { now, path } = folder
  const isSame = next === undefined || JSON.stringify(next) === JSON.stringify(now)
  const isTaking = next !== undefined && isLess(now, next)
  const names = { app: app.name, folder: now ? nameOf(now, folders) : "" }
  const isGone = isTaking && (next === null || idIn(next) !== idIn(now!))
  const save = () => {
    setIsSending(true)
    void send(`apps/${id}/folders`, { [path]: next }, t("cant.folders", names))
      .then((isTaken) => isTaken && onDone())
      .finally(() => setIsSending(false))
  }
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
      <Button type="submit" disabled={isSame || isSending} onClick={() => (isTaking ? setIsAsking(true) : save())}>
        {t("network.save")}
      </Button>
      {!isSame && !isTaking && <p className="min-w-0 flex-1 text-xs text-muted-foreground">{t(app.running ? "folder.restarts" : "folder.later", names)}</p>}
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

type HowProps = { app: AppInfo; folder: OwnFolder; draft: Draft; set: (draft: Draft) => void; folders: SharedFolder[]; boxName: string }

/** What the app may do in the shared folder that was chosen. */
export function HowFields({ app, folder, draft, set, folders, boxName }: HowProps) {
  const shared = folders.find(({ id }) => id === draft.id)
  if (!shared) return null
  const names = { app: app.name, folder: shared.name, own: labelOf(folder), box: boxName }
  const isWrong = accessOf(draft) === undefined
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
        {shared.inside && (
          <div className="flex flex-wrap gap-2 pt-1">
            {shared.inside.slice(0, SHOWN).map((one) => (
              <Button key={one} type="button" variant="outline" className="max-w-full" aria-pressed={draft.inside === one} onClick={() => set({ ...draft, inside: one })}>
                <span className="truncate">{one}</span>
              </Button>
            ))}
          </div>
        )}
      </div>
      {folder.share === "risky" && <p className="text-destructive">{t("folder.risky", names)}</p>}
      {folder.now === null && app.enabled && <p>{t("folder.aside", names)}</p>}
    </>
  )
}

type PageProps = Omit<SaveProps, "next" | "onDone"> & { chosen?: Access; choose: (access: Access | null) => void }

/** Where one folder of an app is. For an app that is not installed yet it is only kept for the installation. */
export function AppFolderPage({ folder, chosen, choose, ...props }: PageProps) {
  const { id, box, boxName, folders } = props
  const app = box.apps[id]!
  const [draft, setDraft] = useState(() => draftOf(chosen ? { ...folder, now: chosen } : folder))
  const back = app.enabled ? links.appSettings(id, "folders") : links.app(id)
  const next = accessOf(draft)
  const usable = folders.filter((one) => isUsable(one) || one.id === draft.id)
  const usedBy = ({ uses }: SharedFolder) => [...new Set(uses.map(({ app }) => box.apps[app]?.name ?? app))].join(", ")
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
            {usable.map((one) => (
              <Choice
                key={one.id}
                group="shared"
                title={one.name}
                text={one.uses.length > 0 ? t("folder.usedBy", { apps: usedBy(one) }) : t("folder.nobody")}
                isChosen={draft.id === one.id}
                onChoose={() => setDraft({ ...draft, id: one.id, inside: insideFor(one, labelOf(folder)) })}
              />
            ))}
          </div>
          {usable.length === 0 && <p className="text-muted-foreground">{t("folders.none")}</p>}
          <a className="inline-block rounded-md text-sm underline decoration-input underline-offset-3 hover:decoration-current" href={links.addFolder}>
            {t("folders.add")}
          </a>
        </div>
        <HowFields app={app} folder={folder} draft={draft} set={setDraft} folders={folders} boxName={boxName} />
        {app.enabled ? (
          <SaveAccess {...props} folder={folder} next={next} onDone={() => go(back)} />
        ) : (
          <Button
            type="submit"
            disabled={next === undefined}
            onClick={() => {
              choose(next ?? null)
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
