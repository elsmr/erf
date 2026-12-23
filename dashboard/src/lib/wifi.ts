import { useCallback, useEffect, useState } from "react"
import type { WifiInfo, WifiNetwork } from "../../../server/request.ts"
import { ApiError, get } from "./api.ts"
import type { PlainKey } from "./text.ts"

/** undefined: not known yet. null: this box has no Wi-Fi. Every time it is asked, the box also looks for networks. */
export function useWifi() {
  const [wifi, setWifi] = useState<WifiInfo | null>()
  const load = useCallback(
    () =>
      get<WifiInfo | null>("wifi").then(setWifi, (cause) => {
        if (cause instanceof ApiError && cause.status === 404) setWifi(null)
      }),
    [],
  )
  useEffect(() => {
    void load()
    const timer = setInterval(() => document.hidden || void load(), 5000)
    return () => clearInterval(timer)
  }, [load])
  return { wifi, load }
}

export const strengthOf = ({ signal }: WifiNetwork): PlainKey => {
  if (signal === null) return "wifi.away"
  return signal >= 3 ? "wifi.strong" : signal === 2 ? "wifi.good" : "wifi.weak"
}
