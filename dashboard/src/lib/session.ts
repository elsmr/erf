import { useCallback, useEffect, useState } from "react"
import { ApiError } from "./api.ts"
import { formatWait, type PlainKey, t } from "./text.ts"

const kinds: [RegExp, Extract<PlainKey, `kind.${string}`>][] = [
  [/iPhone/, "kind.iphone"],
  [/iPad/, "kind.ipad"],
  [/Android/, "kind.android"],
  [/Macintosh/, "kind.mac"],
  [/Windows/, "kind.windows"],
]
/** What this one is called in the list, until someone gives it a better name. */
export const deviceName = () => t(kinds.find(([pattern]) => pattern.test(navigator.userAgent))?.[1] ?? "kind.other")

/** Anyone on the same network can read along. On the box itself nobody can. */
export const isOpenLine = location.protocol === "http:" && location.hostname !== "localhost"

type Problem = { text: string; until: number | null }

/** What went wrong when signing in. After too many tries it counts down, and `isWaiting` is there to keep the button off. */
export function useProblem() {
  const [problem, setProblem] = useState<Problem>()
  const [now, setNow] = useState(() => Date.now())
  const until = problem?.until ?? null
  const isWaiting = until !== null && until > now
  useEffect(() => {
    if (!isWaiting) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [isWaiting])
  const show = useCallback((cause: unknown) => {
    const seconds = cause instanceof ApiError ? cause.seconds : undefined
    setNow(Date.now())
    setProblem({ text: (cause as Error).message, until: seconds === undefined ? null : Date.now() + seconds * 1000 })
  }, [])
  const text = () => {
    if (!problem) return undefined
    if (until === null) return problem.text
    return isWaiting ? t("signIn.wait", { span: formatWait(Math.ceil((until - now) / 1000)) }) : undefined
  }
  return { problem: text(), isWaiting, show, clear: () => setProblem(undefined) }
}
