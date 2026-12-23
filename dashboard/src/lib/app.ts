import type { AppInfo } from "../../../server/request.ts"

/** On whatever name or address this page was opened with. */
export const appUrl = ({ port, path }: AppInfo) => `http://${location.hostname}:${port}${path}`

/** On the box, or about to be: that is where people look for it. */
export const isHere = (app: AppInfo) => app.enabled || app.busy?.action === "install"
