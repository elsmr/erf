import { useSyncExternalStore } from "react"
import { METRICS_KINDS, type MetricsKind, type MetricsRange, RANGES } from "@erf/contract/request.ts"

// After the #, because the box only serves "/".
export const links = {
  home: "#/",
  usage: "#/usage",
  /** One graph of it, by app. */
  graph: (kind: MetricsKind, range: MetricsRange) => `#/usage/graph/${kind}/${range}`,
  add: "#/add",
  settings: "#/settings",
  account: "#/settings/account",
  myDevices: "#/settings/my-devices",
  connected: "#/settings/connected",
  mode: "#/settings/mode",
  /** Without a code: to type one. */
  invite: (code = "") => `#/invite/${code}`,
  people: "#/settings/people",
  addPerson: "#/settings/people/add",
  person: (id: string) => `#/settings/people/${id}`,
  devices: "#/settings/devices",
  history: "#/settings/history",
  network: "#/settings/network",
  wifi: (name = "") => `#/settings/network/wifi/${encodeURIComponent(name)}`,
  address: "#/settings/network/address",
  https: "#/settings/address",
  look: "#/settings/look",
  timeZone: "#/settings/time-zone",
  backups: "#/settings/backups",
  backupSetup: "#/settings/backups/add",
  /** To change where it is, or its sign-in. */
  backupPlace: (name: string) => `#/settings/backups/place/${name}`,
  backupSheet: "#/settings/backups/sheet",
  remote: "#/settings/remote",
  homeDns: "#/settings/home-dns",
  updates: "#/settings/updates",
  about: "#/settings/about",
  space: "#/settings/space",
  folders: "#/settings/folders",
  addFolder: "#/settings/folders/add",
  /** With this drive chosen. */
  addFolderOn: (drive: string) => `#/settings/folders/add/${drive}`,
  folder: (id: string) => `#/settings/folders/${id}`,
  giveFolder: (id: string) => `#/settings/folders/${id}/give`,
  drives: "#/settings/drives",
  /** By its UUID, or by its id once it was added. */
  drive: (one: string) => `#/settings/drives/${one}`,
  /** `path`: as the app has it, with a / in it for one inside another, and at the end for a new one in there. */
  appFolder: (id: string, path: string) => `#/apps/${id}/settings/folders/${encodeURIComponent(path)}`,
  appSettings: (id: string, page: string) => `#/apps/${id}/settings/${page}`,
  appNetwork: (id: string, part: string) => `#/apps/${id}/settings/${part}`,
  /** To let it reach only the websites it used, but `without`. */
  onlySites: (id: string, without = "") => `#/apps/${id}/settings/internet/only${without && `:${encodeURIComponent(without)}`}`,
  appTab: (id: string, tab: string) => (tab === "overview" ? `#/apps/${id}` : `#/apps/${id}/${tab}`),
  /** Its page, zoomed in on its storage. */
  appSpace: (id: string) => `#/apps/${id}/space`,
  app: (id: string) => `#/apps/${id}`,
}

const subscribe = (onChange: () => void) => {
  const onHashChange = () => {
    // React waits for what still moves before it shows another page; nobody should have to. Skipped before it is ready,
    // it would be an error for React.
    const moving = document.activeViewTransition
    moving?.ready.then(() => moving.skipTransition(), () => {})
    onChange()
  }
  window.addEventListener("hashchange", onHashChange)
  return () => window.removeEventListener("hashchange", onHashChange)
}

/** Usage was at /overview, which people can have kept. */
const routeIn = (hash: string) => hash.slice(1).replace(/^\/overview(?=\/|$)/, "/usage") || "/"
const now = { route: routeIn(location.hash) }
// The address changes a moment before the browser says so. Whatever is drawn in between, such as a new line in a log, must not be
// the old page at the new address. Here, so that it comes before those of `subscribe`.
window.addEventListener("hashchange", () => void (now.route = routeIn(location.hash)))

/** Where we are, as "/apps/immich". */
export const useRoute = () => useSyncExternalStore(subscribe, () => now.route)

const ZOOMED = /^(\/usage|\/settings\/space|\/apps\/[^/]+(?=\/space))\/(.+)$/
const GRAPH = /^\/usage\/graph(?=\/|$)/
/** Zooming in on storage or memory stays on the same page, and so does another time in a graph. */
export const pageOf = (route: string) => GRAPH.exec(route)?.[0] ?? ZOOMED.exec(route)?.[1] ?? route
/** "/usage/graph/cpu/week" */
export function graphIn(route: string) {
  if (!GRAPH.test(route)) return undefined
  const [, , , asked, time] = route.split("/")
  const kind = METRICS_KINDS.find((one) => one === asked)
  return kind && { kind, range: RANGES.find((one) => one === time) ?? "day" }
}
/** "/usage/disk/other-apps/immich" is ["disk", "other-apps", "immich"], and "/apps/immich/space" is ["disk", "immich"]. */
export const zoomOf = (route: string) => {
  const [, page = "", path = ""] = ZOOMED.exec(route) ?? []
  if (path === "space") return ["disk", page.slice("/apps/".length)]
  return path.replace(/^space\//, "").split("/")
}

export const go = (link: string) => {
  location.hash = link
}
/** Another view of this page: Back goes to the page before it. */
export const goInstead = (link: string) => location.replace(link)
