import { useCallback, useEffect, useRef, useState } from "react"
import type { LogPage } from "../../../server/request.ts"
import { ApiError, get } from "./api.ts"

/** Older ones fall off while following, or the page would get slower all day. */
const MOST = 2000
export type LogFilter = { part: string; search: string }

/** null: this box doesn't show logs. */
export function useLog(id: string, { part, search }: LogFilter, isFollowing: boolean) {
  const [page, setPage] = useState<LogPage | null>()
  const ask = useCallback(
    (more: Record<string, string>) => {
      const query = new URLSearchParams({ ...(part && { part }), ...(search && { search }), ...more })
      return get<LogPage>(`apps/${id}/log?${query}`)
    },
    [id, part, search],
  )
  const last = useRef<string>(undefined)
  useEffect(() => void (last.current = page?.lines.at(-1)?.id), [page])
  useEffect(() => {
    let isStopped = false
    let timer: number
    const wait = () => {
      timer = window.setTimeout(more, 2000)
    }
    const more = async () => {
      if (!document.hidden) {
        const after = last.current
        const next = await ask(after ? { after } : {}).catch(() => null)
        if (isStopped) return
        if (next?.lines.length) {
          setPage((before) => ({ lines: [...(before?.lines ?? []), ...next.lines].slice(-MOST), hasOlder: before?.hasOlder ?? next.hasOlder }))
        }
      }
      wait()
    }
    // A search asks once someone stops typing.
    timer = window.setTimeout(
      () =>
        void ask({}).then(
          (first) => {
            if (isStopped) return
            setPage(first)
            last.current = first.lines.at(-1)?.id
            if (isFollowing) wait()
          },
          (cause) => {
            if (isStopped) return
            if (cause instanceof ApiError && cause.status === 404) setPage(null)
            // Busy, or away for a moment.
            else wait()
          },
        ),
      search ? 300 : 0,
    )
    return () => {
      isStopped = true
      clearTimeout(timer)
    }
  }, [ask, isFollowing, search])
  const loadOlder = async () => {
    const first = page?.lines[0]
    if (!first) return
    const older = await ask({ before: first.id }).catch(() => null)
    if (older) setPage((before) => before && { lines: [...older.lines, ...before.lines], hasOlder: older.hasOlder })
  }
  return { page, loadOlder }
}
