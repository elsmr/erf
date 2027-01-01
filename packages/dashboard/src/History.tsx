import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { get } from "@/lib/api"
import { may } from "@/lib/people"
import { links } from "@/lib/route"
import { formatWhen, sentence, t } from "@/lib/text"
import { sentencesOf } from "@erf/contract/messages.ts"
import type { BoxInfo, HistoryLine, HistoryPage } from "@erf/contract/request.ts"
import { Back, Rows, Title } from "./parts.tsx"

const ask = (before?: number) => get<HistoryPage>(`history${before === undefined ? "" : `?before=${before}`}`)

export function History({ box, boxName }: { box: BoxInfo; boxName: string }) {
  const [page, setPage] = useState<HistoryPage>()
  const [hasFailed, setHasFailed] = useState(false)
  const load = (before?: number, shown: HistoryLine[] = []) =>
    ask(before).then(
      ({ lines, hasOlder }) => {
        setPage({ lines: [...shown, ...lines], hasOlder })
        setHasFailed(false)
      },
      () => setHasFailed(true),
    )
  useEffect(() => void load(), [])
  return (
    <div>
      <Back href={links.settings}>{t("settings.title")}</Back>
      <div className="space-y-6">
        <div className="space-y-1">
          <Title>{t("history.title")}</Title>
          {!may(box, "history.all") && <p className="text-muted-foreground">{t("history.text.own")}</p>}
        </div>
        {page?.lines.length === 0 && <p>{t("history.none")}</p>}
        {page && page.lines.length > 0 && (
          <Rows>
            {page.lines.map((line, index) => (
              <li key={`${line.time}-${index}`} className="space-y-0.5 py-3">
                <p className="break-words">{sentencesOf(line, boxName).join(". ")}</p>
                {line.failure && (
                  <p className="text-sm break-words text-destructive">
                    {t(line.failure.reverted ? "history.undone" : "history.didntWork", { reason: sentence(line.failure.reason) })}
                  </p>
                )}
                <p className="text-xs text-muted-foreground">{formatWhen(line.time)}</p>
              </li>
            ))}
          </Rows>
        )}
        {page?.hasOlder && (
          <Button variant="outline" onClick={() => void load(page.lines.at(-1)?.time, page.lines)}>
            {t("history.older")}
          </Button>
        )}
        {(hasFailed || !page) && (
          <p className="text-muted-foreground" role="status">
            {t(hasFailed ? "history.failed" : "loading")}
          </p>
        )}
      </div>
    </div>
  )
}
