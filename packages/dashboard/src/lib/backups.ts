import { useCallback, useEffect, useState } from "react"
import { isRestoring } from "@erf/contract/backups.ts"
import type { BackupInfo, RestoreInfo } from "@erf/contract/request.ts"
import { ApiError, get } from "./api.ts"

export * from "@erf/contract/backups.ts"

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
