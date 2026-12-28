import { useCallback, useEffect, useRef, useState } from "react"
import type { Egress, Traffic, TrafficLine, TrafficPage } from "../../../server/request.ts"
import { ApiError, get } from "./api.ts"

/** null: this box doesn't keep track of it. */
export function useDestinations(id: string) {
  const [destinations, setDestinations] = useState<Traffic[] | null>()
  useEffect(() => {
    const load = () =>
      get<Traffic[]>(`apps/${id}/destinations`).then(setDestinations, (cause) => {
        if (cause instanceof ApiError && cause.status === 404) setDestinations(null)
      })
    void load()
    const timer = setInterval(() => document.hidden || void load(), 30_000)
    return () => clearInterval(timer)
  }, [id])
  return destinations
}

const EVERY = 3000

export const keyOf = ({ day, app, to, id, isAllowed }: TrafficLine) => [day, app, to, id, isAllowed].join("/")
const without = (lines: TrafficLine[], others: TrafficLine[]) => {
  const keys = new Set(others.map(keyOf))
  return lines.filter((line) => !keys.has(keyOf(line)))
}

/** With the newest page over what is there: a line that was used again moves up. */
function renewed(old: TrafficPage, fresh: TrafficPage): TrafficPage {
  // More than a page came in the meantime, as when the computer slept.
  const isGap = fresh.older !== null && (fresh.lines.at(-1)?.last ?? 0) > (old.lines[0]?.last ?? 0)
  if (isGap) return fresh
  return { lines: [...fresh.lines, ...without(old.lines, fresh.lines)], older: old.older, egress: { ...old.egress, ...fresh.egress } }
}

export type TrafficFilter = { isRefused: boolean; search: string }
type Loaded = { asked: string; page: TrafficPage }

/** Of one app, or null for all. `page` is null when this box doesn't keep track of it. */
export function useTraffic(id: string | null, { isRefused, search }: TrafficFilter) {
  const text = search.trim()
  const asked = `${id === null ? "" : `apps/${id}/`}traffic?${new URLSearchParams({ ...(isRefused && { refused: "1" }), ...(text && { search: text }) })}`
  const [loaded, setLoaded] = useState<Loaded | null>()
  const isLoading = useRef(false)
  useEffect(() => {
    const state = { isGone: false }
    const load = () =>
      get<TrafficPage>(asked).then(
        (page) => {
          if (!state.isGone) setLoaded((old) => ({ asked, page: old?.asked === asked ? renewed(old.page, page) : page }))
        },
        (cause) => {
          if (!state.isGone && cause instanceof ApiError && cause.status === 404) setLoaded(null)
        },
      )
    // Not for every letter.
    const first = setTimeout(load, text ? 300 : 0)
    const timer = setInterval(() => document.hidden || void load(), EVERY)
    return () => {
      state.isGone = true
      clearTimeout(first)
      clearInterval(timer)
    }
  }, [asked, text])
  const older = loaded?.asked === asked ? loaded.page.older : null
  const loadOlder = useCallback(() => {
    if (older === null || isLoading.current) return
    isLoading.current = true
    void get<TrafficPage>(`${asked}&before=${older}`)
      .then(
        (page) =>
          setLoaded((now) =>
            now?.asked === asked
              ? { asked, page: { lines: [...now.page.lines, ...without(page.lines, now.page.lines)], older: page.older, egress: { ...page.egress, ...now.page.egress } } }
              : now,
          ),
        () => {},
      )
      .finally(() => {
        isLoading.current = false
      })
  }, [asked, older])
  const setEgress = (app: string, egress: Egress) =>
    setLoaded((now) => now && { ...now, page: { ...now.page, egress: { ...now.page.egress, [app]: egress } } })
  return { page: loaded === null ? null : loaded?.page, older, isSearching: loaded !== null && loaded?.asked !== asked, loadOlder, setEgress }
}
