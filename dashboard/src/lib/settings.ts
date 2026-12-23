import type { LucideIcon } from "lucide-react"
import type { BoxInfo, Permission } from "../../../server/request.ts"
import { AboutIcon, BackupsIcon, DevicesIcon, DiskIcon, LookIcon, NetworkIcon, PeopleIcon } from "./icons.ts"
import { may } from "./people.ts"
import { links } from "./route.ts"
import { t } from "./text.ts"

export const GROUPS = ["people", "safe", "box"] as const
type Page = { id: string; group: (typeof GROUPS)[number]; link: string; title: string; icon: LucideIcon }

/** What this person can change about the box. What is of the person is in the menu at the top. */
export function settingsFor(box: BoxInfo): Page[] {
  const page = (id: string, group: Page["group"], link: string, title: string, icon: LucideIcon, needs: Permission, isThere = true) =>
    isThere && may(box, needs) ? [{ id, group, link, title, icon }] : []
  const pages = [
    ...page("people", "people", links.people, t("people.title"), PeopleIcon, "people.manage"),
    ...page("devices", "people", links.devices, t("devices.title"), DevicesIcon, "devices.manage"),
    ...page("backups", "safe", links.backups, t("backup.title"), BackupsIcon, "backups.manage"),
    ...page("network", "box", links.network, t("network.title"), NetworkIcon, "network.manage"),
    ...page("space", "box", links.space, t("space.title"), DiskIcon, "apps.remove"),
    ...page("look", "box", links.look, t("look.title"), LookIcon, "settings.manage", box.look !== undefined),
  ]
  return pages.length > 0 ? [...pages, { id: "about", group: "box", link: links.about, title: t("about.title"), icon: AboutIcon }] : []
}
