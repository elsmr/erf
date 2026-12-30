import { useCallback, useEffect, useState } from "react"
import type { BackupDisk, BackupInfo, BackupPlace, BackupWarning, RestoreInfo } from "@erf/contract/request.ts"
import { ApiError, get } from "./api.ts"
import { isTrace } from "./share.ts"
import { type PlainKey, t } from "./text.ts"

export const isRestoring = (restore?: RestoreInfo) => restore?.state === "fetching" || restore?.state === "placing"

/** undefined: not known yet. null: this box has no backups to show. */
export function useBackups(mayLoad = true) {
  const [backups, setBackups] = useState<BackupInfo | null>()
  const load = useCallback(
    () =>
      get<BackupInfo>("backups").then(setBackups, (cause) => {
        if (cause instanceof ApiError && cause.status === 404) setBackups(null)
      }),
    [],
  )
  const restores = backups ? [backups.apps, backups.folders, backups.deleted ?? {}].flatMap((all) => Object.values<{ restore?: RestoreInfo }>(all)).map(({ restore }) => restore) : []
  const isChanging = restores.some(isRestoring) || backups?.running || backups?.setup?.state === "checking" || backups?.setup?.state === "saving"
  useEffect(() => {
    if (!mayLoad) return
    void load()
    const timer = setInterval(() => document.hidden || void load(), isChanging ? 1000 : 5000)
    return () => clearInterval(timer)
  }, [load, isChanging, mayLoad])
  return { backups, load }
}

export type AppBackup = BackupInfo["apps"][string]
export type Folder = AppBackup["folders"][string]
export type FolderBackup = BackupInfo["folders"][string]

export const folderName = (path: string, folder: Folder) => folder.name ?? (path === "." ? t("use.data") : path)
/** Without what is next to the folders with a name, if that is nothing real. Never hidden while it is not backed up. */
export const shownFolders = (folders: AppBackup["folders"]) =>
  Object.entries(folders).filter(([path, { on, size }], _, all) => path !== "." || all.length === 1 || !on || size === null || !isTrace(size))

/** Not a problem but a choice: someone switched it off. */
export const isChoice = ({ code }: BackupWarning) => code === "off" || code === "partly-off"
/** `about`: one app or shared folder, instead of a place or the box. */
export const troubleOf = ({ code }: BackupWarning, about?: "app" | "folder"): PlainKey => {
  if (about === "app" && code === "busy") return "trouble.busy.app"
  if (about === "folder" && code === "app-stuck") return "trouble.app-stuck.folder"
  return `trouble.${code}`
}
export const restoreTroubleOf = ({ code }: BackupWarning): PlainKey =>
  code === "box-full" || code === "app-stuck" || code === "gone" || code === "busy" ? `trouble.${code}.restore` : `trouble.${code}`
/** It can also wait for the files of a shared folder, with its own data in place. */
export const appTroubleOf = ({ warning, waiting }: AppBackup): PlainKey | null => {
  if (!warning || isChoice(warning)) return null
  return warning.code === "waiting" && !waiting ? "trouble.waiting.folder" : troubleOf(warning, "app")
}

/** What needs someone, apart from choices. A box without a backup place has one problem, not one per app. */
export const problemsOf = ({ places, config, apps, folders }: BackupInfo) =>
  [...Object.values(places), config, ...Object.values(apps), ...Object.values(folders)].flatMap(({ warning }) =>
    warning && !isChoice(warning) ? [warning] : [],
  )

export const diskName = ({ label, model }: Partial<BackupDisk>) =>
  [label, model].filter(Boolean).join(", ") || t("place.usb")

/** What people know it by. `name` is what the box calls it. */
export const placeName = (place: BackupPlace | null, name: string) => {
  if (!place) return name
  if (place.kind === "ssh") return place.host
  return place.kind === "s3" ? place.bucket : diskName(place)
}
