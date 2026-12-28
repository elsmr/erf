import type { AppInfo } from "../../../server/request.ts"
import { formatBytes, t } from "./text"

/** On whatever name or address this page was opened with, unless it only opens at its own. */
export const appUrl = ({ port, path, url, hasDoor }: AppInfo) =>
  `${(location.protocol === "https:" || hasDoor) && url ? url : `http://${location.hostname}:${port}`}${path}`

/** On the box, or about to be: that is where people look for it. */
export const isHere = (app: AppInfo) => app.enabled || app.busy?.action === "install"

/** "2 GB memory, 5 GB storage" */
export const sizesOf = ({ memory, disk }: NonNullable<AppInfo["needs"]>) =>
  [memory !== undefined && t("needs.memory", { size: formatBytes(memory) }), disk !== undefined && t("needs.disk", { size: formatBytes(disk) })]
    .filter(Boolean)
    .join(", ")

/** Empty for an app that doesn't say. */
export const needsOf = ({ needs = {} }: AppInfo) => {
  const what = sizesOf(needs)
  return what && t("needs.about", { what })
}
