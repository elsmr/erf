import { useCallback, useEffect, useState } from "react"
import { type Access, type AppInfo, type AppSharing, type BoxInfo, idIn, isAccess, type SharedFolder, takenAway } from "@erf/contract/request.ts"
import { get } from "./api.ts"
import { formatBytes, t } from "./text.ts"

/** Again when `box` is, which is every few seconds, and after every change. */
export function useFolders(box: BoxInfo, mayLoad = true) {
  const [folders, setFolders] = useState<SharedFolder[]>()
  const [hasFailed, setHasFailed] = useState(false)
  const load = useCallback(
    () =>
      get<SharedFolder[]>("folders").then(
        (loaded) => {
          // The box forgets the name of one that was deleted, and then calls it by its id.
          setFolders(loaded.map((one) => (one.gone && one.name === one.id ? { ...one, name: t("folder.nameless") } : one)))
          setHasFailed(false)
        },
        () => setHasFailed(true),
      ),
    [],
  )
  useEffect(() => void (mayLoad && load()), [load, mayLoad, box])
  return { folders, isLoading: mayLoad && !folders && !hasFailed, hasFailed, load }
}

/** Before installing: by the folder of the app. */
export type Chosen = Record<string, Access>
export type OwnFolder = AppSharing["folders"][number]
export const labelOf = ({ name, path }: Pick<OwnFolder, "name" | "path">) => name ?? path

/** Apps can be given it, or will be once it is made. */
export const isUsable = ({ gone, busy }: SharedFolder) => !gone && busy !== "remove"

export const insideOf = ({ use }: Access) => use.split("/").slice(1).join("/")
export const nameOf = (access: Access, folders: SharedFolder[] = []) => folders.find(({ id }) => id === idIn(access))?.name ?? t("folder.unknown")
/** "can read and change, only Kids" */
export const canText = (can: Access["can"], inside: string | null) => (inside ? t("folder.only", { can: t(`folder.can.${can}`), inside }) : t(`folder.can.${can}`))
export const accessText = (access: Access | null, folders?: SharedFolder[]) =>
  access ? `${nameOf(access, folders)}: ${canText(access.can, insideOf(access))}` : t("folder.own")

/** Taking away, also when it gets something else instead. */
export const isLess = (now: Access | null, next: Access | null) => now !== null && takenAway({ one: now }, { one: next }).length > 0

const appsOf = ({ uses, leaving = [] }: SharedFolder) => [...uses.map(({ app }) => app), ...leaving]
const sharing = (found: string[], folders: SharedFolder[]): string[] => {
  const near = folders.map(appsOf).filter((apps) => apps.some((app) => found.includes(app)))
  const all = [...new Set([...found, ...near.flat()])]
  return all.length > found.length ? sharing(all, folders) : all
}
/** The other apps that restart when something is taken away from this one: as sharingWith in packages/box/apply.ts. */
const restartsWith = (id: string, folders: SharedFolder[], box: BoxInfo) =>
  sharing([id], folders).flatMap((one) => (one !== id && box.apps[one]?.running ? [box.apps[one].name] : []))

export const waitText = (app: AppInfo, boxName: string) =>
  [t("folders.waiting", { box: boxName }), app.running && t("folders.waiting.stop", { app: app.name })].filter(Boolean).join(" ")

/** What happens to it, and to which others, before something is taken away. */
type Taking = { id: string; folder: string; folders: SharedFolder[]; box: BoxInfo; boxName: string; /** The app itself goes. */ isRemoving?: true; /** It keeps part of its access. */ isLess?: boolean }
export function takeText({ id, folder, folders, box, boxName, isRemoving, isLess = false }: Taking) {
  const app = box.apps[id]
  const names = { app: app?.name ?? id, folder, box: boxName }
  const others = restartsWith(id, folders, box)
  return [
    !isRemoving && t(!app?.running ? "take.later" : isLess ? "take.less.restarts" : "take.restarts", names),
    others.length > 0 && t("take.others", { apps: others.join(", ") }),
    t("take.stays", names),
    app?.running && !isRemoving && t(isLess ? "take.less.stopped" : "take.stopped", names),
  ]
    .filter(Boolean)
    .join(" ")
}

/**
 * What to fill in when someone chooses `shared` for the folder that the app calls `own`: that name, as it is written there
 * already. Nothing when it is the shared folder's own name, or when another app uses all of that.
 */
export function insideFor({ id, name, inside = [], uses }: SharedFolder, own: string): string {
  const isOwn = (one: string) => one.toLowerCase() === own.toLowerCase()
  if (isOwn(name) || uses.some((use) => use.inside === null)) return ""
  return inside.find(isOwn) ?? (accessOf({ id, inside: own, can: "read" }) ? own : "")
}

export type Draft = { id: string | null; inside: string; can: Access["can"] }
export const draftOf = ({ now, writes }: OwnFolder): Draft =>
  now ? { id: idIn(now), inside: insideOf(now), can: now.can } : { id: null, inside: "", can: writes ? "change" : "read" }
/** undefined: what was typed can't be a folder. */
export function accessOf({ id, inside, can }: Draft): Access | null | undefined {
  if (id === null) return null
  const parts = inside.split("/").map((part) => part.trim()).filter(Boolean)
  const access = { use: [id, ...parts].join("/"), can }
  return isAccess(access) ? access : undefined
}

const UNITS: Record<string, string> = { M: "MB", G: "GB", T: "TB" }
/** "12 GB, at most 90% of the disk" */
export function spaceOf({ used, limit }: SharedFolder) {
  const most = limit.endsWith("%") ? t("folder.most.disk", { share: limit }) : t("folder.most", { size: limit.replace(/[MGT]$/, (unit) => ` ${UNITS[unit]}`) })
  return `${used === null ? t("folder.unused") : formatBytes(used)}, ${most}`
}
