import { useCallback, useEffect, useRef, useState } from "react"
import { LIVE_SILENCE, type LiveEvents, type LogPage, type Metrics, type MetricsKind, type MetricsRange } from "@erf/contract/request.ts"
import { get } from "./api.ts"
import { withPoint } from "./metrics.ts"

export type LogFilter = { part: string; search: string }
export const EVERYTHING: LogFilter = { part: "", search: "" }
/** Older lines fall off, or the page would get slower all day. */
const MOST = 2000
const RETRY = 3000

type Heard = { [E in keyof LiveEvents]: { event: E; data: LiveEvents[E]; id?: string } }[keyof LiveEvents]

/** Until it ends. Not an EventSource: that can't send the header which tells the box that no app's page is asking. */
async function listen(query: string, signal: AbortSignal, hear: (heard: Heard) => void) {
  const response = await fetch(`/api/live?${query}`, { headers: { "x-erf": "1" }, signal })
  if (!response.ok || !response.body) return
  const [reader, decoder] = [response.body.getReader(), new TextDecoder()]
  for (let rest = ""; ; ) {
    const { done, value } = await reader.read()
    if (done) return
    const events = (rest + decoder.decode(value, { stream: true })).split("\n\n")
    rest = events.pop() ?? ""
    for (const event of events) {
      const { data, ...others } = Object.fromEntries(event.split("\n").map((line) => line.split(/: (.*)/s, 2)))
      if (data) hear({ ...others, data: JSON.parse(data) } as Heard)
    }
  }
}

type Wanted = {
  /** Missing: the box itself. */
  app?: string
  range?: MetricsRange
  /** Of the box: these numbers of each app as well. */
  each?: readonly MetricsKind[]
  log?: LogFilter
  isPaused?: boolean
}

/**
 * What the box says of now, as it happens. Use it once per page: a browser opens only six connections to a box. That is
 * also why a page that nobody sees closes its own, and goes on where it was when it is looked at again.
 */
export function useLive({ app, range, each, log: filter, isPaused = false }: Wanted) {
  const [metrics, setMetrics] = useState<Metrics>()
  const [log, setLog] = useState<LogPage>()
  /** What the lines on the page were chosen with. */
  const [shown, setShown] = useState<string>()
  const { part = "", search = "" } = filter ?? {}
  const query = new URLSearchParams({
    ...(app !== undefined && { app }),
    ...(range && { range }),
    ...(each && { each: each.join() }),
    ...(filter && { log: "1", ...(part && { part }), ...(search && { search }) }),
  }).toString()

  /** Of the lines for this same choice. */
  const last = useRef<{ query: string; isShown?: true; id?: string }>({ query })
  useEffect(() => {
    if (last.current.query !== query) last.current = { query }
    if (isPaused) {
      if (last.current.isShown) return
      // Another choice, once: nothing follows.
      const once: { isStopped?: true } = {}
      const timer = setTimeout(() => {
        get<LogPage>(`apps/${app}/log?${new URLSearchParams({ part, search })}`).then(
          (page) => {
            if (once.isStopped) return
            last.current = { query, isShown: true, id: page.lines.at(-1)?.id }
            setLog(page)
            setShown(query)
          },
          () => {},
        )
      }, 300)
      return () => {
        once.isStopped = true
        clearTimeout(timer)
      }
    }
    const live: { stop?: AbortController; timer?: number; heard: number } = { heard: 0 }
    const close = () => {
      clearTimeout(live.timer)
      live.stop?.abort()
      live.stop = undefined
    }
    const openIn = (time: number) => {
      close()
      if (!document.hidden) live.timer = window.setTimeout(open, time)
    }
    const on: { [E in keyof LiveEvents]: (data: LiveEvents[E], id?: string) => void } = {
      metrics: setMetrics,
      point: (point) => setMetrics((before) => before && withPoint(before, point)),
      log: ({ isStart, ...page }, id) => {
        last.current = { query, isShown: true, ...(id && { id }) }
        setShown(query)
        setLog((before) => {
          if (isStart || !before) return page
          const lines = [...before.lines, ...page.lines]
          return { ...before, lines: lines.slice(-MOST), hasOlder: before.hasOlder || lines.length > MOST }
        })
      },
      alive: () => {},
      // Too many open on this device: this one waits until someone looks at it again.
      elsewhere: close,
    }
    const open = () => {
      const { id } = last.current
      const stop = new AbortController()
      live.stop = stop
      live.heard = Date.now()
      const hear = <E extends keyof LiveEvents>({ event, data, id }: { event: E; data: LiveEvents[E]; id?: string }) => {
        if (stop.signal.aborted) return
        live.heard = Date.now()
        on[event]?.(data, id)
      }
      void listen(`${query}${id ? `&after=${encodeURIComponent(id)}` : ""}`, stop.signal, hear)
        .catch(() => {})
        .then(() => live.stop === stop && openIn(RETRY))
    }
    // A search asks once someone stops typing.
    openIn(search ? 300 : 0)
    const watch = setInterval(() => live.stop && Date.now() - live.heard > LIVE_SILENCE * 1000 && openIn(0), 5000)
    const look = () => (document.hidden ? close() : live.stop || openIn(0))
    document.addEventListener("visibilitychange", look)
    window.addEventListener("focus", look)
    return () => {
      close()
      clearInterval(watch)
      document.removeEventListener("visibilitychange", look)
      window.removeEventListener("focus", look)
    }
  }, [query, app, part, search, isPaused])

  const first = log?.lines[0]?.id
  const loadOlder = useCallback(async () => {
    if (app === undefined || first === undefined) return
    const asked = new URLSearchParams({ before: first, ...(part && { part }), ...(search && { search }) })
    const older = await get<LogPage>(`apps/${app}/log?${asked}`).catch(() => null)
    if (older) setLog((before) => before && { lines: [...older.lines, ...before.lines], hasOlder: older.hasOlder })
  }, [app, part, search, first])
  return { metrics, log, loadOlder, isSearching: log !== undefined && shown !== query }
}
