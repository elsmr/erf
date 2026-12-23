import { useCallback, useEffect, useState } from "react"
import type { BackupDisk, BackupInfo, BackupPlace, BackupWarning } from "../../../server/request.ts"
import { ApiError, get } from "./api.ts"
import { type PlainKey, t } from "./text.ts"

/** undefined: not known yet. null: this box has no backups to show. */
export function useBackups() {
  const [backups, setBackups] = useState<BackupInfo | null>()
  const load = useCallback(
    () =>
      get<BackupInfo>("backups").then(setBackups, (cause) => {
        if (cause instanceof ApiError && cause.status === 404) setBackups(null)
      }),
    [],
  )
  const isChanging = backups?.running || backups?.setup?.state === "checking" || backups?.setup?.state === "saving"
  useEffect(() => {
    void load()
    const timer = setInterval(() => document.hidden || void load(), isChanging ? 1000 : 5000)
    return () => clearInterval(timer)
  }, [load, isChanging])
  return { backups, load }
}

export type AppBackup = BackupInfo["apps"][string]
export type Folder = AppBackup["folders"][string]

export const folderName = (path: string, folder: Folder, count: number) =>
  folder.name ?? (path !== "." ? path : t(count === 1 ? "backup.everything" : "backup.everythingElse"))

/** Not a problem but a choice: someone switched it off. */
export const isChoice = ({ code }: BackupWarning) => code === "off" || code === "partly-off"
/** `isApp`: about one app, instead of a place or the box. */
export const troubleOf = ({ code }: BackupWarning, isApp = false): PlainKey =>
  isApp && code === "busy" ? "trouble.busy.app" : `trouble.${code}`

/** What needs someone, apart from choices. A box without a backup place has one problem, not one per app. */
export const problemsOf = ({ places, config, apps }: BackupInfo) =>
  [...Object.values(places), config, ...Object.values(apps)].flatMap(({ warning }) =>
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
