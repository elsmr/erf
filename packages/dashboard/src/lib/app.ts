import type { AppInfo, BoxInfo, Permission } from "@erf/contract/request.ts"
import { may } from "./people"
import { formatBytes, t } from "./text"

/** On whatever name or address this page was opened with, unless it only opens at its own. */
export const appUrl = ({ port, path, url, hasDoor }: AppInfo) =>
  `${(location.protocol === "https:" || hasDoor) && url ? url : `http://${location.hostname}:${port}`}${path}`

/** On the box, or about to be: that is where people look for it. */
export const isHere = (app: AppInfo) => app.enabled || app.busy?.action === "install"

/** `later`: not until the box is done with what it does now. */
export function canDo(action: "start" | "stop" | "restart", { busy, enabled, running, waitsFor }: AppInfo, box: BoxInfo) {
  const isPossible = enabled && (action === "start" ? !running && !waitsFor : running)
  if (!isPossible || !may(box, action === "restart" ? "apps.restart" : "apps.run")) return undefined
  // A change that waits for something else must not keep anyone from stopping the app.
  return !busy || (action === "stop" && busy.queued && busy.action === "restart") ? "now" : "later"
}

/** One of these, or it has no settings for this person. */
export const SETTINGS_NEED = ["apps.network", "folders.manage", "backups.manage", "settings.manage", "apps.remove"] as const satisfies readonly Permission[]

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
