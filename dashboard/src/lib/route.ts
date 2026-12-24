import { useSyncExternalStore } from "react"

// After the #, because the box only serves "/".
export const links = {
  home: "#/",
  overview: "#/overview",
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
  network: "#/settings/network",
  wifi: (name = "") => `#/settings/network/wifi/${encodeURIComponent(name)}`,
  address: "#/settings/network/address",
  look: "#/settings/look",
  backups: "#/settings/backups",
  backupSetup: "#/settings/backups/add",
  /** To change where it is, or its sign-in. */
  backupPlace: (name: string) => `#/settings/backups/place/${name}`,
  backupSheet: "#/settings/backups/sheet",
  about: "#/settings/about",
  space: "#/settings/space",
  appNetwork: (id: string, part: string) => `#/apps/${id}/settings/${part}`,
  appTab: (id: string, tab: string) => (tab === "overview" ? `#/apps/${id}` : `#/apps/${id}/${tab}`),
  app: (id: string) => `#/apps/${id}`,
}

const subscribe = (onChange: () => void) => {
  window.addEventListener("hashchange", onChange)
  return () => window.removeEventListener("hashchange", onChange)
}

/** Where we are, as "/apps/immich". */
export const useRoute = () => useSyncExternalStore(subscribe, () => location.hash.slice(1) || "/")

export const go = (link: string) => {
  location.hash = link
}
