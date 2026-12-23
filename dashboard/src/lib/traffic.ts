import { useEffect, useState } from "react"
import type { Traffic } from "../../../server/request.ts"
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
