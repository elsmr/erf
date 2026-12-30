import type { AppDetail, AppInfo, BoxInfo, SharedFolder } from "@erf/contract/request.ts"
import { links } from "./route.ts"
import { t } from "./text.ts"

/** `link`: to what is in it. */
export type Part = { name: string; detail?: string; size: number; fill: string; link?: string }
/** `free`: missing for a whole that is all used. */
export type Whole = { parts: Part[]; free?: number; total: number }
type What = "disk" | "memory"

/** Some kilobytes, such as of the folders themselves. */
export const isTrace = (size: number) => size < 100_000
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0)
const sizeOf = (app: AppInfo, what: What) => app[what] ?? 0

/** null: the box doesn't say how much there is. */
function wholeOf({ capacity }: BoxInfo, what: What) {
  if (!capacity) return null
  if (what === "disk") return { total: capacity.disk, free: capacity.diskFree }
  return capacity.memoryFree === undefined ? null : { total: capacity.memory, free: capacity.memoryFree }
}

const SERIES = ["bg-series-1", "bg-series-2", "bg-series-3", "bg-series-4"]
const OTHER = "bg-muted-foreground"

/** Apps and shared folders. */
const usersOf = (box: BoxInfo, folders: SharedFolder[]) => [
  ...Object.entries(box.apps).map(([id, app]) => ({
    name: app.name,
    detail: undefined,
    disk: sizeOf(app, "disk"),
    memory: sizeOf(app, "memory"),
    links: { disk: app.enabled ? links.appSpace(id) : links.app(id), memory: links.app(id) },
  })),
  ...folders.map(({ id, name, used }) => ({ name, detail: t("backup.folder.on"), disk: used ?? 0, memory: 0, links: { disk: links.folder(id), memory: links.folder(id) } })),
]
type User = ReturnType<typeof usersOf>[number]

/** Those that take the largest share of either. Each keeps its colour, so the two bars can be read together. */
function fillsOf(users: User[], box: BoxInfo) {
  const wholes = { disk: wholeOf(box, "disk"), memory: wholeOf(box, "memory") }
  const largest = (user: User) => Math.max(user.disk / (wholes.disk?.total ?? Infinity), user.memory / (wholes.memory?.total ?? Infinity))
  const biggest = users.toSorted((a, b) => largest(b) - largest(a)).slice(0, SERIES.length)
  return new Map(biggest.map((user, i) => [user, SERIES[i]!]))
}

/** The biggest ones, the others, the box itself, and what is free. `isEach`: the others one by one. */
export function shareOfBox(box: BoxInfo, boxName: string, what: What, folders: SharedFolder[] = [], isEach = false): Whole | null {
  const whole = wholeOf(box, what)
  if (!whole) return null
  const users = usersOf(box, folders).toSorted((a, b) => b[what] - a[what])
  const fills = fillsOf(users, box)
  const others = users.filter((user) => !isEach && !fills.has(user))
  return {
    ...whole,
    parts: [
      ...users
        .filter((user) => !others.includes(user))
        .map((user) => ({ name: user.name, detail: user.detail, size: user[what], fill: fills.get(user) ?? OTHER, link: user.links[what] })),
      { name: t("share.others"), size: sum(others.map((user) => user[what])), fill: OTHER },
      { name: t("space.itself", { box: boxName }), size: whole.total - whole.free - sum(users.map((user) => user[what])), fill: "bg-input" },
    ].filter(({ size }) => size > 0),
  }
}

/** One app next to everything else. */
export function shareOfApp(id: string, box: BoxInfo, what: What): Whole | null {
  const whole = wholeOf(box, what)
  const app = box.apps[id]
  if (!whole || !app) return null
  const size = sizeOf(app, what)
  return {
    ...whole,
    parts: [
      { name: app.name, size, fill: SERIES[0]!, ...(what === "disk" && { link: links.appSpace(id) }) },
      { name: t("share.others"), size: Math.max(0, whole.total - whole.free - size), fill: OTHER },
    ],
  }
}

/**
 * What an app uses, by folder. `shared`: those that it can use. What is left is what the box downloaded to run its parts; a
 * virtual machine has none, and there it is the app's data.
 */
export function shareOfFolders(id: string, app: AppInfo, { folders, sharing, parts = [] }: Partial<Pick<AppDetail, "folders" | "sharing" | "parts">> = {}, shared: SharedFolder[] = []): Whole {
  const canOpen = (path: string) => sharing?.folders.some((folder) => folder.path === path)
  const own = folders?.filter(({ path, size }) => path !== "." || !isTrace(size)) ?? [{ path: ".", name: null, kind: null, size: sizeOf(app, "disk") }]
  const all = [
    ...own.map(({ path, name, kind, size }) => ({
      name: name ?? (path === "." ? t(parts.length > 0 ? "use.app" : "use.data") : path),
      size,
      ...(kind && { detail: t(`space.kind.${kind}`) }),
      ...(canOpen(path) && { link: links.appFolder(id, path) }),
    })),
    ...shared
      .filter(({ uses }) => uses.some((use) => use.app === id))
      .map((folder) => ({ name: folder.name, detail: t("backup.folder.on"), size: folder.used ?? 0, link: links.folder(folder.id) })),
  ].toSorted((a, b) => b.size - a.size)
  return { total: sum(all.map(({ size }) => size)), parts: all.map((part, i) => ({ ...part, fill: SERIES[i] ?? OTHER })) }
}
