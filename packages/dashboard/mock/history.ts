// What a made-up box did lately, for mock/api.ts: the same every time it is asked, up to the present.

import { type BoxInfo, type LiveEvents, type ConnectionPage, type LogLine, type LogPage, type Metrics, type MetricsKind, type MetricsRange, SOME_PLACES, type Traffic, type TrafficLine, type TrafficPage } from "@erf/contract/request.ts"

const GB = 1024 ** 3
const KB = 1024
const now = () => Math.floor(Date.now() / 1000)

/** 0-1, always the same for the same two. */
const chance = (seed: string, n: number) => {
  const hash = [...`${seed}/${n}`].reduce((total, letter) => Math.imul(total ^ letter.charCodeAt(0), 16777619), 2166136261)
  const mixed = Math.imul(hash ^ (hash >>> 16), 2246822507)
  return ((Math.imul(mixed ^ (mixed >>> 13), 3266489909) ^ (mixed >>> 16)) >>> 0) / 2 ** 32
}

const STEPS: Record<MetricsRange, { step: number; count: number }> = {
  hour: { step: 10, count: 360 },
  day: { step: 300, count: 288 },
  week: { step: 1800, count: 336 },
}

/** Busy in the evening, and at three at night, when it is backed up. */
const activity = (time: number) => {
  const date = new Date(time * 1000)
  const hour = date.getHours() + date.getMinutes() / 60
  const evening = Math.exp(-((hour - 20) ** 2) / 8)
  const backup = Math.exp(-((hour - 3.3) ** 2) / 0.15)
  return { evening, backup }
}

const ITSELF = "box:"
/** `id`: an app, or what the box does itself. */
function metricsOf(id: string, range: MetricsRange, box: BoxInfo, count = STEPS[range].count): Metrics {
  const { step } = STEPS[range]
  const from = Math.floor(now() / step) * step - (count - 1) * step
  const app = box.apps[id]
  const apps = Object.values(box.apps).filter(({ running }) => running).length
  const weight = id === ITSELF ? 0.2 : id === "immich" ? 0.4 : (0.8 * chance(id, 1)) / Math.max(apps, 1)
  const memory = id === ITSELF ? 0.6 * GB : (app?.memory ?? 0)
  const at = (what: string, value: (time: number, noise: number) => number) =>
    Array.from({ length: count }, (_, i) => {
      const time = from + i * step
      const hours = (now() - time) / 3600
      // The box was off for a while, two days ago, and Paperless this night; a stopped app says nothing at all.
      const wasOff = (hours > 49 && hours < 52) || (id === "paperless" && hours > 9 && hours < 13)
      if (wasOff || (id !== ITSELF && !app?.running)) return null
      return value(time, chance(`${id}/${what}`, Math.floor(time / step)))
    })
  const bytes = (what: string, evening: number, backup: number) =>
    at(what, (time, noise) => {
      const busy = activity(time)
      return weight * KB * (4 + noise * 30 + (noise > 0.93 ? 900 : 0) + busy.evening * evening * (0.4 + noise) + busy.backup * backup)
    })
  return {
    from,
    step,
    cpu: at("cpu", (time, noise) => {
      const busy = activity(time)
      return Math.min(1, weight * (0.03 + noise * 0.05 + busy.evening * 0.22 * (0.5 + noise) + busy.backup * 0.6))
    }),
    memory: at("memory", (time, noise) => memory * (0.9 + noise * 0.04 + activity(time).evening * 0.12)),
    received: bytes("received", 1800, 60),
    sent: bytes("sent", 500, 6200),
    read: bytes("read", 700, 9000),
    written: bytes("written", 1500, 200),
  }
}

const KINDS = ["cpu", "memory", "received", "sent", "read", "written"] as const

/** `id`: null for the box, which is all of its apps and itself, with `each` of those numbers by app. `count`: only the newest. */
export function metrics(id: string | null, range: MetricsRange, box: BoxInfo, each: readonly MetricsKind[] = [], count?: number): Metrics {
  if (id !== null) return metricsOf(id, range, box, count)
  const apps = Object.keys(box.apps).filter((one) => box.apps[one]!.running).map((one) => [one, metricsOf(one, range, box, count)] as const)
  const { from, step, ...itself } = metricsOf(ITSELF, range, box, count)
  const sum = (kind: MetricsKind) => itself[kind].map((value, i) => value === null ? null : apps.reduce((sum, [, one]) => sum + (one[kind][i] ?? 0), value))
  return {
    from,
    step,
    ...(Object.fromEntries(KINDS.map((kind) => [kind, sum(kind)])) as Record<MetricsKind, (number | null)[]>),
    ...(each.length > 0 && { apps: Object.fromEntries(apps.map(([one, lists]) => [one, Object.fromEntries(each.map((kind) => [kind, lists[kind]]))])) }),
  }
}

/** `each` in an address. */
export const eachOf = (asked: URLSearchParams) => KINDS.filter((kind) => asked.get("each")?.split(",").includes(kind))

const TEXTS = [
  { part: "server", text: "GET /api/assets 200 in 14 ms" },
  { part: "server", text: "GET /api/albums 200 in 31 ms" },
  { part: "worker", text: "Made previews of 12 photos" },
  { part: "database", text: "checkpoint complete: wrote 412 buffers (2.5%); write=41.120 s, sync=0.004 s, total=41.131 s; distance=3012 kB" },
  { part: "server", text: "WARN Slow request: GET /api/timeline took 1204 ms" },
  { part: "worker", text: "Recognised 3 faces in IMG_2041.HEIC" },
  { part: "server", text: "ERROR Could not read /upload/tmp/7f2a.part: file is gone, skipping it" },
]
/** One line every so many seconds, since long ago. */
const EVERY = 4
const lineAt = (id: string, n: number): LogLine => ({ id: String(n), time: n * EVERY, ...TEXTS[Math.floor(chance(id, n) ** 1.7 * TEXTS.length)]! })

export function log(id: string, asked: URLSearchParams): LogPage {
  const last = Math.floor(now() / EVERY)
  const first = last - 5000
  const [before, after] = [asked.get("before"), asked.get("after")]
  const [part, search] = [asked.get("part"), asked.get("search")?.toLowerCase()]
  const fits = (line: LogLine) => (!part || line.part === part) && (!search || line.text.toLowerCase().includes(search))
  const numbers = Array.from({ length: last - first + 1 }, (_, i) => first + i)
  const wanted = numbers.filter((n) => (before === null || n < Number(before)) && (after === null || n > Number(after)))
  const lines = wanted.map((n) => lineAt(id, n)).filter(fits)
  return { lines: lines.slice(-100), hasOlder: lines.length > 100 }
}

const PLACES: Record<string, Omit<Traffic, "last">[]> = {
  immich: [
    { to: "internet", id: "tiles.immich.cloud", name: "tiles.immich.cloud", isAllowed: true, times: 412 },
    { to: "internet", id: "api.github.com", name: "api.github.com", isAllowed: false, times: 31 },
    { to: "internet", id: "huggingface.co", name: "huggingface.co", isAllowed: true, times: 6 },
    { to: "lan", id: SOME_PLACES.discovery, name: "", isAllowed: false, times: 1 },
  ],
}
const placesOf = (id: string) =>
  PLACES[id] ?? [{ to: "internet" as const, id: "example.com", name: "example.com", isAllowed: true, times: 12 }]

export const destinations = (id: string): Traffic[] => placesOf(id).map((place, i) => ({ ...place, last: now() - 60 * (4 + i * i * 900) }))

const DAY = 86_400
const dayAgo = (n: number) => Math.floor(now() / DAY) - n
/** A few made-up ones more each day, so that there is something to scroll through. */
const linesOf = (app: string, n: number): TrafficLine[] => {
  const more = Array.from({ length: 6 }, (_, i) => ({ to: "internet" as const, id: `cdn${n * 6 + i}.example.net`, name: `cdn${n * 6 + i}.example.net`, isAllowed: true, times: 1 }))
  const end = n === 0 ? now() : (dayAgo(n) + 1) * DAY
  return [...placesOf(app), ...more].map((place, i) => ({
    ...place,
    app,
    day: dayAgo(n),
    last: end - (n === 0 ? 5 : 900) - (n === 0 ? (now() % DAY) / 12 : 5000) * i * (0.6 + 0.4 * chance(app, n * 20 + i)),
    port: place.to === "lan" ? 1900 : null,
  }))
}

export function traffic(ids: string[], asked: URLSearchParams): Omit<TrafficPage, "egress"> {
  const before = Number(asked.get("before") ?? Infinity)
  const search = asked.get("search")?.toLowerCase() ?? ""
  const lines = Array.from({ length: 30 }, (_, n) => ids.flatMap((id) => linesOf(id, n)))
    .flat()
    .filter(({ id, app, last, isAllowed }) => last < before && (id.includes(search) || (ids.length > 1 && app.includes(search))) && !(asked.has("refused") && isAllowed))
    .toSorted((a, b) => b.last - a.last)
  return { lines: lines.slice(0, 50), older: lines.length > 50 ? lines[49]!.last : null }
}

export function connections(app: string, asked: URLSearchParams): ConnectionPage {
  const line = linesOf(app, Math.floor(now() / DAY) - Number(asked.get("day"))).find(({ id }) => id === asked.get("id"))
  if (!line) return { connections: [], hasOlder: false }
  const all = Array.from({ length: line.times }, (_, n) => ({ time: line.last - n * 61, port: line.port })).filter(({ time }) => time < Number(asked.get("before") ?? Infinity))
  return { connections: all.slice(0, 50), hasOlder: all.length > 50 }
}

/** The newest number and new lines every second; the box has them every ten and at once. */
export function live(id: string | null, asked: URLSearchParams, boxNow: () => BoxInfo): Response {
  const range = asked.get("range") as MetricsRange | null
  const encoder = new TextEncoder()
  const state: { timer?: ReturnType<typeof setInterval>; last?: string } = {}
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = <E extends keyof LiveEvents>(event: E, data: LiveEvents[E], lastId?: string) =>
        controller.enqueue(encoder.encode(`event: ${event}\n${lastId ? `id: ${lastId}\n` : ""}data: ${JSON.stringify(data)}\n\n`))
      const numbers = (count?: number) => metrics(id, range!, boxNow(), eachOf(asked), count)
      const lines = (after: string | null) => {
        const query = new URLSearchParams({ part: asked.get("part") ?? "", search: asked.get("search") ?? "", ...(after && { after }) })
        const page = log(id!, query)
        state.last = page.lines.at(-1)?.id ?? state.last ?? String(Math.floor(now() / EVERY))
        if (page.lines.length > 0 || !after) send("log", { ...page, isStart: !after }, page.lines.at(-1)?.id)
      }
      if (range) send("metrics", numbers())
      if (asked.has("log")) lines(asked.get("after"))
      state.timer = setInterval(() => {
        send("alive", {})
        if (asked.has("log")) lines(state.last!)
        if (!range) return
        const { from, step: _, apps, ...lists } = numbers(1)
        const newest = (lists: Partial<Record<MetricsKind, (number | null)[]>>) => Object.fromEntries(Object.entries(lists).map(([kind, list]) => [kind, list.at(-1) ?? null]))
        send("point", { time: from, ...newest(lists), ...(apps && { apps: Object.fromEntries(Object.entries(apps).map(([one, lists]) => [one, newest(lists)])) }) } as LiveEvents["point"])
      }, 1000)
    },
    cancel: () => clearInterval(state.timer),
  })
  return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } })
}
