import { hasPage, lacksHttps } from "@erf/contract/apps.ts"
import type { AppInfo, AppPort, BoxInfo, Permission } from "@erf/contract/request.ts"
import { Play, RotateCw, Square } from "lucide-react"
import { may } from "./people"

export * from "@erf/contract/apps.ts"

/** On whatever name or address this page was opened with, unless it only opens at its own. Only for one with a page. */
export const appUrl = ({ port, path, url, hasDoor, needsHttps }: AppInfo) =>
  `${(location.protocol === "https:" || hasDoor || needsHttps) && url ? url : `http://${location.hostname}:${port}`}${path}`

export const addressOf = ({ type, port }: AppPort) => `${type === "api" ? "http://" : ""}${location.hostname}:${port}`

/** On the box, or about to be: that is where people look for it. */
export const isHere = (app: AppInfo) => app.enabled || app.busy?.action === "install"

/** Not only on, but also there when someone opens it. */
export const isReady = (app: AppInfo) => hasPage(app) && app.enabled && app.running && (app.healthy !== false || app.failing !== undefined) && !app.busy && !lacksHttps(app)

/** `later`: not until the box is done with what it does now. */
export function canDo(action: "start" | "stop" | "restart", { busy, enabled, running, waitsFor, waitsForDrives }: AppInfo, box: BoxInfo) {
  const isPossible = enabled && (action === "start" ? !running && !waitsFor && !waitsForDrives : running)
  if (!isPossible || !may(box, action === "restart" ? "apps.restart" : "apps.run")) return undefined
  // A change that waits for something else must not keep anyone from stopping the app.
  return !busy || (action === "stop" && busy.queued && busy.action === "restart") ? "now" : "later"
}

const ACTIONS = [
  { action: "start", Icon: Play },
  { action: "restart", Icon: RotateCw },
  { action: "stop", Icon: Square },
] as const

/** In the order of a menu. */
export const actionsFor = (app: AppInfo, box: BoxInfo) =>
  ACTIONS.flatMap((one) => {
    const can = canDo(one.action, app, box)
    return can ? [{ ...one, can }] : []
  })

/** What gets an app that is not working going again. */
export const remedyFor = (app: AppInfo, box: BoxInfo) =>
  actionsFor(app, box).find(({ action, can }) => can === "now" && (action === "start" || (action === "restart" && app.healthy === false && !app.failing)))

/** One of these, or it has no settings for this person. */
export const SETTINGS_NEED = ["apps.network", "folders.manage", "backups.manage", "settings.manage", "apps.remove"] as const satisfies readonly Permission[]

export const hasSettings = (app: AppInfo, box: BoxInfo) => app.enabled && SETTINGS_NEED.some((permission) => may(box, permission))
