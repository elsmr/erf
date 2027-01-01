import { useCallback, useEffect, useState } from "react"
import type { BoxInfo, Drive } from "@erf/contract/request.ts"
import { get } from "./api.ts"
import { formatBytes, t } from "./text.ts"

/** Again when `box` is, which is every few seconds: someone may only plug it in now. */
export function useDrives(box: BoxInfo, mayLoad = true) {
  const [drives, setDrives] = useState<Drive[]>()
  const [hasFailed, setHasFailed] = useState(false)
  const load = useCallback(
    () =>
      get<Drive[]>("drives").then(
        (loaded) => {
          // Nearly every drive has one of those, next to what people know it for.
          setDrives(loaded.filter(({ trouble }) => trouble !== "starts-computers"))
          setHasFailed(false)
        },
        () => setHasFailed(true),
      ),
    [],
  )
  useEffect(() => void (mayLoad && load()), [load, mayLoad, box])
  return { drives, hasFailed, load }
}

/** Apps can have files on it. Not yet while it is being added, or when that failed. */
export const isAdded = ({ id, state, busy }: Drive) => id !== undefined && state !== "plugged" && busy !== "add"
/** What an address has for it. Its UUID first: that is the same before and after it is added. */
export const keyOf = ({ id, uuid }: Drive) => uuid ?? id

export const driveName = ({ name, label, model }: Drive) => name ?? ([label, model].filter(Boolean).join(", ") || t("drive.nameless"))

const FORMATS: Record<string, string> = { exfat: "exFAT", ntfs: "NTFS", vfat: "FAT" }
export const formatOf = ({ format }: Drive) => {
  if (format === null) return t("drive.noFormat")
  return format === "apfs" || format === "hfsplus" ? t("drive.mac") : (FORMATS[format] ?? format)
}

/** "628 GB free of 1.8 TB, exFAT". One that is away says nothing of itself. */
export const aboutDrive = (drive: Drive) => {
  const { size, free, isReadOnly } = drive
  if (size === null) return ""
  return [free === undefined ? formatBytes(size) : t("share.free", { free: formatBytes(free), total: formatBytes(size) }), formatOf(drive), isReadOnly && t("drive.readOnly")].filter(Boolean).join(", ")
}
