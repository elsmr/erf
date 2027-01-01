import type { LucideIcon } from "lucide-react"
import type { BoxInfo, Permission } from "@erf/contract/request.ts"
import { AboutIcon, AccountIcon, AddressIcon, BackupsIcon, ConnectedIcon, DevicesIcon, DiskIcon, DrivesIcon, FolderIcon, HistoryIcon, HomeDnsIcon, LookIcon, ModeIcon, NetworkIcon, PeopleIcon, RemoteIcon, TimeZoneIcon, UpdatesIcon } from "./icons.ts"
import { may } from "./people.ts"
import { links } from "./route.ts"
import { t } from "./text.ts"

type Group = "you" | "people" | "safe" | "box"
/** `group`: those of one come after each other. */
export type Page = { id: string; group?: Group; link: string; title: string; icon: LucideIcon }

/** What is of the person, for everyone; what they can change about the box; and what it is. */
export function settingsFor(box: BoxInfo): Page[] {
  const page = (id: string, group: Group, link: string, title: string, icon: LucideIcon, needs?: Permission, isThere = true) =>
    isThere && (needs === undefined || may(box, needs)) ? [{ id, group, link, title, icon }] : []
  return [
    ...page("account", "you", links.account, t("account.title"), AccountIcon, undefined, box.me !== undefined),
    ...page("my-devices", "you", links.myDevices, t("me.devices"), DevicesIcon, "devices.own"),
    ...page("connected", "you", links.connected, t("connected.title"), ConnectedIcon, "devices.own", box.canConnect === true),
    ...page("mode", "you", links.mode, t("mode.title"), ModeIcon),
    ...page("people", "people", links.people, t("people.title"), PeopleIcon, "people.manage"),
    ...page("devices", "people", links.devices, t("devices.title"), DevicesIcon, "devices.manage"),
    ...page("history", "safe", links.history, t("history.title"), HistoryIcon, "devices.own"),
    ...page("backups", "safe", links.backups, t("backup.title"), BackupsIcon, "backups.manage"),
    ...page("network", "box", links.network, t("network.title"), NetworkIcon, "network.manage"),
    ...page("address", "box", links.https, t("https.title"), AddressIcon, "network.manage"),
    ...page("home-dns", "box", links.homeDns, t("homeDns.title"), HomeDnsIcon, "network.manage"),
    ...page("remote", "box", links.remote, t("remote.title"), RemoteIcon, "network.manage"),
    ...page("folders", "box", links.folders, t("folders.title"), FolderIcon, "folders.manage"),
    ...page("drives", "box", links.drives, t("drives.title"), DrivesIcon, "folders.manage"),
    ...page("space", "box", links.space, t("space.title"), DiskIcon, "apps.remove"),
    ...page("look", "box", links.look, t(box.look?.color === undefined ? "look.name" : "look.title"), LookIcon, "settings.manage", box.look !== undefined),
    ...page("time-zone", "box", links.timeZone, t("timeZone.title"), TimeZoneIcon, "settings.manage", box.timeZone !== undefined),
    ...page("updates", "box", links.updates, t("update.title"), UpdatesIcon, undefined, box.updates !== undefined),
    ...page("about", "box", links.about, t("about.title"), AboutIcon),
  ]
}
