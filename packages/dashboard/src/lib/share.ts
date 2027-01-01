import { listOf } from "./folders.ts"
import { useEffect, useState } from "react"
import { isTrace } from "@erf/contract/backups.ts"
import type { AppDetail, AppInfo, BoxInfo, SharedFolder } from "@erf/contract/request.ts"
import { get } from "./api.ts"
import { may } from "./people.ts"
import { links, useRoute, zoomOf } from "./route.ts"
import { t } from "./text.ts"

/** `link`: to what is in it. `fill`: missing for what has no place in the bar. */
export type Part = { name: string; detail?: string; size: number; fill?: string; link?: string }
/** `free`: missing for a whole that is all used. */
export type Whole = { parts: Part[]; free?: number; total: number }
/**
 * One in a stack: each is a part of the one before it, with the same `link`. Of an app: the `shared` folders it uses, which are
 * parts of the box and not of `whole`, and its own `page`.
 */
export type Level = { name: string; whole: Whole; link: string; shared?: Part[]; page?: string }
type What = "disk" | "memory"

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
    id,
    name: app.name,
    detail: undefined,
    disk: sizeOf(app, "disk"),
    memory: sizeOf(app, "memory"),
    link: undefined,
  })),
  ...folders.map(({ id, name, used }) => ({ id: `folder:${id}`, name, detail: t("backup.folder.on"), disk: used ?? 0, memory: 0, link: links.folder(id) })),
]
type User = ReturnType<typeof usersOf>[number]

/** A colour for those that are the largest. */
const fillsOf = (users: User[], largest: (user: User) => number) =>
  new Map(users.toSorted((a, b) => largest(b) - largest(a)).slice(0, SERIES.length).map((user, i) => [user, SERIES[i]!]))

/** No app has it as its id. */
const OTHERS = "other-apps"

/** Those with a colour, and the others as one part, or one by one with `isEach`. `at`: the address of what they are in. */
function split(users: User[], what: What, at: string, fills = fillsOf(users, (user) => user[what]), isEach = false) {
  const all = users.filter((user) => user[what] > 0).toSorted((a, b) => b[what] - a[what])
  const small = all.filter((user) => !fills.has(user))
  const others = isEach || small.length < 2 ? [] : small
  const parts: Part[] = [
    ...all
      .filter((user) => !others.includes(user))
      .map((user) => ({
        name: user.name,
        detail: user.detail,
        size: user[what],
        fill: fills.get(user) ?? OTHER,
        // What is in the memory of an app, nobody knows.
        link: user.link ?? (what === "disk" ? `${at}/${user.id}` : undefined),
      })),
    ...(others.length > 0 ? [{ name: t("share.others"), size: sum(others.map((user) => user[what])), fill: OTHER, link: `${at}/${OTHERS}` }] : []),
  ]
  return { parts, others }
}

type Inside = { id: string; name: string; whole: Whole }
/** What the address zooms in on. `inside`: the folders of an app, once they are there. */
type Zoom = { what?: string; steps: string[]; inside?: Inside }

/** None for an app that has nothing and uses nothing. */
function levelsInApp({ id, name, whole }: Inside, folders: SharedFolder[], link: string): Level[] {
  const shared = folders.filter(({ uses, on }) => !on && uses.some(({ app }) => app === id)).map((folder) => ({ name: folder.name, size: folder.used ?? 0, link: links.folder(folder.id) }))
  return whole.total > 0 || shared.length > 0 ? [{ name, whole, link, shared }] : []
}

/** The levels below the one at `at`. `itself`: the box, when that is one of the others. */
function levelsIn(others: User[], what: What, at: string, { steps: [step, ...steps], inside }: Zoom, folders: SharedFolder[], itself: Part[] = []): Level[] {
  const link = `${at}/${step}`
  if (inside && step === inside.id) return levelsInApp(inside, folders, link).map((level) => ({ ...level, page: links.app(inside.id) }))
  if (step !== OTHERS || others.length === 0) return []
  const { parts, others: rest } = split(others, what, link)
  const all = [...parts, ...itself]
  return [{ name: t("share.others"), whole: { parts: all, total: sum(all.map(({ size }) => size)) }, link }, ...levelsIn(rest, what, link, { steps, inside }, folders)]
}

const itselfOf = (boxName: string, size: number): Part[] => (size > 0 ? [{ name: t("space.itself", { box: boxName }), size, fill: "bg-input" }] : [])

/** The same in both bars, so they can be read together. */
function fillsOfBox(box: BoxInfo, users: User[]) {
  const wholes = { disk: wholeOf(box, "disk"), memory: wholeOf(box, "memory") }
  return fillsOf(users, (user) => Math.max(user.disk / (wholes.disk?.total ?? Infinity), user.memory / (wholes.memory?.total ?? Infinity)))
}
/** Which of the series each app has in the bars, by its id: 0 for the first. */
export const seriesInBars = (box: BoxInfo, folders: SharedFolder[] = []) =>
  Object.fromEntries([...fillsOfBox(box, usersOf(box, folders))].flatMap(([{ id }, fill]) => (Object.hasOwn(box.apps, id) ? [[id, SERIES.indexOf(fill)]] : [])))

type Of = { box: BoxInfo; boxName: string; what: What; folders?: SharedFolder[]; zoom: Zoom }

/** The biggest ones, the others, the box itself, and what is free; and what is zoomed in on. `page`: its address. */
export function levelsOfBox({ box, boxName, what, folders = [], zoom, page, isEach }: Of & { page: string; isEach?: boolean }): Level[] | null {
  const whole = wholeOf(box, what)
  if (!whole) return null
  const users = usersOf(box, folders)
  const fills = fillsOfBox(box, users)
  const at = `${page}/${what}`
  const { parts, others } = split(users, what, at, fills, isEach)
  const itself = itselfOf(boxName, whole.total - whole.free - sum(users.map((user) => user[what])))
  return [{ name: boxName, whole: { ...whole, parts: [...parts, ...itself] }, link: page }, ...(zoom.what === what ? levelsIn(others, what, at, zoom, folders) : [])]
}

/** One app next to everything else. `isLoading`: its `detail` is still to come. */
export function levelsOfApp({ id, detail, isLoading, box, boxName, what, folders = [], zoom }: Of & { id: string; detail?: AppDetail; isLoading: boolean }): Level[] | null {
  const whole = wholeOf(box, what)
  const app = box.apps[id]
  if (!whole || !app) return null
  const size = sizeOf(app, what)
  const rest = Math.max(0, whole.total - whole.free - size)
  const others = usersOf(box, folders).filter((user) => user.id !== id && user[what] > 0)
  const itself = itselfOf(boxName, rest - sum(others.map((user) => user[what])))
  const own = what === "disk" ? levelsInApp({ id, name: app.name, whole: shareOfFolders(id, app, detail) }, folders, links.appSpace(id)) : []
  const at = `${links.appSpace(id)}/${what}`
  const parts = [
    { name: app.name, size, fill: SERIES[0]!, link: own[0]?.link },
    { name: t("share.others"), size: rest, fill: OTHER, link: others.length + itself.length > 1 ? `${at}/${OTHERS}` : undefined },
  ]
  const below = zoom.steps[0] === id ? (isLoading ? [] : own) : levelsIn(others, what, at, zoom, folders, itself)
  return [{ name: boxName, whole: { ...whole, parts }, link: links.app(id) }, ...(zoom.what === what ? below : [])]
}

/**
 * What an app uses, by folder. Not the shared ones, which are parts of the box. What is left is what the box downloaded to run
 * its parts; a virtual machine has none, and there it is the app's data.
 */
export function shareOfFolders(id: string, app: AppInfo, { folders, sharing, parts = [] }: Partial<Pick<AppDetail, "folders" | "sharing" | "parts">> = {}): Whole {
  // All of one that takes any number can't be a shared folder while there are some in it.
  const canOpen = (path: string) => sharing?.folders.some((folder) => folder.path === path) && !sharing.folders.some((one) => one.now && listOf(one.path, sharing.folders)?.path === path)
  const own = folders?.filter(({ path, size }) => path !== "." || !isTrace(size)) ?? [{ path: ".", name: null, kind: null, size: sizeOf(app, "disk") }]
  const all = [
    ...own.map(({ path, name, kind, size }) => ({
      name: name ?? (path === "." ? t(parts.length > 0 ? "use.app" : "use.data") : path),
      size,
      ...(kind && { detail: t(`space.kind.${kind}`) }),
      ...(canOpen(path) && { link: links.appFolder(id, path) }),
    })),
  ].toSorted((a, b) => b.size - a.size)
  return { total: sum(all.map(({ size }) => size)), parts: all.map((part, i) => ({ ...part, fill: SERIES[i] ?? OTHER })) }
}

/** From the address. `own`: the app whose page this is, if it is one. */
export function useZoom(box: BoxInfo, own?: string): Zoom {
  const [what, ...steps] = zoomOf(useRoute())
  const [loaded, setLoaded] = useState<{ id: string; detail?: AppDetail }>()
  const id = steps.at(-1) ?? ""
  const app = Object.hasOwn(box.apps, id) ? box.apps[id] : undefined
  const isInside = what === "disk" && id !== own
  const mayLoad = isInside && app?.enabled === true && may(box, "apps.install")
  useEffect(() => {
    if (!mayLoad) return
    const left = new AbortController()
    const show = (detail?: AppDetail) => left.signal.aborted || setLoaded({ id, detail })
    get<AppDetail>(`apps/${id}`).then(show, () => show())
    return () => left.abort()
  }, [id, mayLoad])
  const known = loaded?.id === id ? loaded : undefined
  const isReady = isInside && (!mayLoad || known !== undefined)
  return { what, steps, ...(app && isReady && { inside: { id, name: app.name, whole: shareOfFolders(id, app, known?.detail) } }) }
}
