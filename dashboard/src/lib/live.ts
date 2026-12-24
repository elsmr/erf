import { useCallback, useEffect, useRef, useState } from "react"
import { LIVE_SILENCE, type LiveEvents, type LogPage, type Metrics, type MetricsRange } from "../../../server/request.ts"
import { get } from "./api.ts"
import { withPoint } from "./metrics.ts"

export type LogFilter = { part: string; search: string }
export const EVERYTHING: LogFilter = { part: "", search: "" }
/** Older lines fall off, or the page would get slower all day. */
const MOST = 2000
const RETRY = 5000

type Wanted = {
  /** Missing: the box itself. */
  app?: string
  range?: MetricsRange
  log?: LogFilter
  isPaused?: boolean
}

/**
 * What the box says of now, as it happens. Use it once per page: a browser opens only six connections to a box. That is
 * also why a page that nobody sees closes its own, and goes on where it was when it is looked at again.
 */
export function useLive({ app, range, log: filter, isPaused = false }: Wanted) {
  const [metrics, setMetrics] = useState<Metrics>()
  const [log, setLog] = useState<LogPage>()
  /** What the lines on the page were chosen with. */
  const [shown, setShown] = useState<string>()
  const { part = "", search = "" } = filter ?? {}
  const query = new URLSearchParams({
    ...(app !== undefined && { app }),
    ...(range && { range }),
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
    const live: { source?: EventSource; timer?: number; heard: number } = { heard: 0 }
    const close = () => {
      clearTimeout(live.timer)
      live.source?.close()
      live.source = undefined
    }
    const openIn = (time: number) => {
      close()
      if (!document.hidden) live.timer = window.setTimeout(open, time)
    }
    const open = () => {
      const { id } = last.current
      const source = new EventSource(`/api/live?${query}${id ? `&after=${encodeURIComponent(id)}` : ""}`)
      live.source = source
      live.heard = Date.now()
      const on = <E extends keyof LiveEvents>(event: E, handle: (data: LiveEvents[E], id: string) => void) =>
        source.addEventListener(event, ({ data, lastEventId }: MessageEvent<string>) => {
          live.heard = Date.now()
          handle(JSON.parse(data), lastEventId)
        })
      on("metrics", setMetrics)
      on("point", (point) => setMetrics((before) => before && withPoint(before, point)))
      on("log", ({ isStart, ...page }, id) => {
        last.current = { query, isShown: true, ...(id && { id }) }
        setShown(query)
        setLog((before) => {
          if (isStart || !before) return page
          const lines = [...before.lines, ...page.lines]
          return { lines: lines.slice(-MOST), hasOlder: before.hasOlder || lines.length > MOST }
        })
      })
      on("alive", () => {})
      // Too many open on this device: this one waits until someone looks at it again.
      on("elsewhere", close)
      // By itself it only goes on after a connection that broke, not after a refusal.
      source.addEventListener("error", () => source.readyState === EventSource.CLOSED && openIn(RETRY))
    }
    // A search asks once someone stops typing.
    openIn(search ? 300 : 0)
    const watch = setInterval(() => live.source && Date.now() - live.heard > LIVE_SILENCE * 1000 && openIn(0), 5000)
    const look = () => (document.hidden ? close() : live.source || openIn(0))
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
