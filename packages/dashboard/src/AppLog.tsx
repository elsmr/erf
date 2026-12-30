import { Fragment, useEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { EVERYTHING, type LogFilter, useLive } from "@/lib/live"
import { formatClock, formatDate, t } from "@/lib/text"
import { cn } from "@/lib/utils"
import type { LogLine } from "@erf/contract/request.ts"

// What apps themselves write; there is no level that all of them share.
const toneOf = (text: string) => {
  if (/\b(error|fatal|panic|exception)\b/i.test(text)) return "text-destructive"
  return /\bwarn(ing)?\b/i.test(text) ? "text-warning" : undefined
}

const dayOf = (seconds = Date.now() / 1000) => new Date(seconds * 1000).toDateString()

/** With the date where another day begins, and at the top when that isn't today. */
export function Lines({ lines, isShort = false }: { lines: LogLine[]; isShort?: boolean }) {
  return (
    <ol className="font-mono text-xs leading-relaxed">
      {lines.map(({ id, time, part, text }, i) => (
        // The newest few stay where they are, and get other words.
        <Fragment key={isShort ? i : id}>
          {dayOf(time) !== dayOf(lines[i - 1]?.time) && <li className="font-medium">{formatDate(time)}</li>}
          <li className={cn("flex gap-3", toneOf(text))}>
            <time className="shrink-0 text-muted-foreground tabular-nums" dateTime={new Date(time * 1000).toISOString()}>
              {formatClock(time, true)}
            </time>
            {!isShort && <span className="w-16 shrink-0 truncate text-muted-foreground max-sm:hidden">{part}</span>}
            <span className={cn("min-w-0", isShort ? "truncate" : "[overflow-wrap:anywhere]")}>{text}</span>
          </li>
        </Fragment>
      ))}
    </ol>
  )
}

export function AppLog({ id, parts }: { id: string; parts: string[] }) {
  const [filter, setFilter] = useState<LogFilter>(EVERYTHING)
  const [isFollowing, setIsFollowing] = useState(true)
  const { log: page, loadOlder, isSearching } = useLive({ app: id, log: filter, isPaused: !isFollowing })
  const scroller = useRef<HTMLDivElement>(null)
  // Stays at the end while following, unless someone scrolled up to read.
  const isAtEnd = useRef(true)
  // From the lines when the box doesn't list them; those of before stay to choose from while only one is shown.
  const [seen, setSeen] = useState<string[]>([])
  const fresh = [...new Set(page?.lines.map(({ part }) => part))].filter((part) => part && !seen.includes(part) && !parts.includes(part))
  if (fresh.length > 0) setSeen([...seen, ...fresh])
  const choices = [...parts, ...seen]
  const lastId = page?.lines.at(-1)?.id
  useEffect(() => {
    const element = scroller.current
    if (element && isAtEnd.current) element.scrollTop = element.scrollHeight
  }, [lastId])
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <Input
          type="search"
          className="sm:w-64"
          aria-label={t("log.search")}
          placeholder={t("log.search")}
          value={filter.search}
          onChange={(e) => setFilter({ ...filter, search: e.target.value })}
        />
        {choices.length > 1 && (
          <select
            aria-label={t("log.part")}
            // It comes later than the others.
            className="h-(--control-height) rounded-md border border-input bg-card px-2.5 text-sm max-sm:order-last"
            value={filter.part}
            onChange={(e) => setFilter({ ...filter, part: e.target.value })}
          >
            <option value="">{t("log.allParts")}</option>
            {choices.map((part) => (
              <option key={part}>{part}</option>
            ))}
          </select>
        )}
        <label className="flex min-h-(--control-height) items-center gap-2 text-sm sm:ml-auto">
          <Switch checked={isFollowing} onChange={(e) => setIsFollowing(e.target.checked)} />
          {t("log.follow")}
        </label>
      </div>
      <div
        ref={scroller}
        tabIndex={0}
        role="region"
        aria-label={t("tab.log")}
        aria-busy={isSearching}
        className={cn("h-[60svh] min-h-72 overflow-auto rounded-lg border bg-card p-4", isSearching && "text-muted-foreground")}
        onScroll={({ currentTarget: { scrollTop, scrollHeight, clientHeight } }) => {
          isAtEnd.current = scrollHeight - scrollTop - clientHeight < 40
        }}
      >
        {!page || (isSearching && page.lines.length === 0) ? (
          <p role="status" className="late">{t("loading")}</p>
        ) : page.lines.length === 0 ? (
          <p className="text-muted-foreground">{t(page.isCut ? "log.cut" : filter.search || filter.part ? "log.nothingFound" : "log.empty")}</p>
        ) : (
          <>
            {page.hasOlder && (
              <Button variant="link" className="mb-2 h-auto px-0 text-xs" onClick={() => void loadOlder()}>
                {t("log.older")}
              </Button>
            )}
            <Lines lines={page.lines} />
          </>
        )}
      </div>
    </div>
  )
}
