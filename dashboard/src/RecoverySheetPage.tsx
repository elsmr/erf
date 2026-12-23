import { useState } from "react"
import { Button } from "@/components/ui/button"
import { post } from "@/lib/api"
import { links } from "@/lib/route"
import { t } from "@/lib/text"
import type { RecoverySheet } from "../../server/request.ts"
import { Confirm } from "./Confirm.tsx"
import { Back, Section, Title } from "./parts.tsx"

function Sheet({ sheet, boxName, replace }: { sheet: RecoverySheet; boxName: string; replace: () => void }) {
  return (
    <div className="space-y-6">
      <Title>{t("sheet.for", { box: boxName })}</Title>
      <p>{t("sheet.text", { box: boxName })}</p>
      <div className="space-y-1 rounded-lg border px-5 py-4">
        <p className="text-xs text-muted-foreground">{t("sheet.code")}</p>
        <p className="font-mono text-xl font-medium break-words">{sheet.code}</p>
      </div>
      <Section title={t("sheet.steps")}>
        <ol className="list-decimal space-y-1 pl-5">
          <li>{t("sheet.step1", { box: boxName })}</li>
          <li>{t("sheet.step2")}</li>
          <li>{t("sheet.step3")}</li>
        </ol>
      </Section>
      <Section title={t("sheet.helper")}>
        <p>{t("sheet.helper.text")}</p>
        <ul className="font-mono text-xs [overflow-wrap:anywhere]">
          {sheet.places.map((place) => (
            <li key={place}>{place}</li>
          ))}
        </ul>
      </Section>
      <div className="flex flex-wrap gap-2 print:hidden">
        <Button onClick={() => window.print()}>{t("sheet.print")}</Button>
        <Button variant="outline" onClick={replace}>
          {t("sheet.replace")}
        </Button>
      </div>
    </div>
  )
}

/** The code is only asked for after a click: it opens every backup, and the box writes down who saw it. */
export function RecoverySheetPage({ boxName }: { boxName: string }) {
  const [sheet, setSheet] = useState<RecoverySheet>()
  const [problem, setProblem] = useState<string>()
  const [isAsking, setIsAsking] = useState(false)
  const load = (action: "show" | "replace") => {
    setProblem(undefined)
    post<RecoverySheet>(`backup-code/${action}`).then(setSheet, (cause: Error) => setProblem(cause.message))
  }
  return (
    <div>
      <div className="print:hidden">
        <Back href={links.backups}>{t("backup.title")}</Back>
      </div>
      {sheet ? (
        <Sheet sheet={sheet} boxName={boxName} replace={() => setIsAsking(true)} />
      ) : (
        <div className="space-y-5">
          <div className="space-y-1">
            <Title>{t("sheet.for", { box: boxName })}</Title>
            <p>{t("sheet.text", { box: boxName })}</p>
          </div>
          <p>{t("sheet.alone")}</p>
          <Button onClick={() => load("show")}>{t("sheet.show")}</Button>
        </div>
      )}
      {problem && (
        <p className="mt-4 text-destructive" role="alert">
          {problem}
        </p>
      )}
      <Confirm
        isOpen={isAsking}
        onClose={() => setIsAsking(false)}
        title={t("replaceCode.title")}
        text={t("replaceCode.text")}
        yes={t("replaceCode.yes")}
        onYes={() => load("replace")}
      />
    </div>
  )
}
