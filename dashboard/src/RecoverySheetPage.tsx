import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ApiError, post } from "@/lib/api"
import { links } from "@/lib/route"
import { formatDate, t } from "@/lib/text"
import type { RecoverySheet } from "../../server/request.ts"
import { Confirm } from "./Confirm.tsx"
import { Back, Section, Title } from "./parts.tsx"

function Sheet({ sheet, boxName, replace }: { sheet: RecoverySheet; boxName: string; replace: () => void }) {
  const [shown] = useState(() => Date.now() / 1000)
  return (
    <div className="space-y-6">
      <Title>{t("sheet.for", { box: boxName })}</Title>
      <p>{t("sheet.text", { box: boxName })}</p>
      <div className="space-y-1 rounded-lg border px-5 py-4">
        <p className="text-xs text-muted-foreground">{t("sheet.code")}</p>
        <p className="font-mono text-xl font-medium break-words">{sheet.code}</p>
      </div>
      <p>{t("sheet.date", { date: formatDate(shown) })}</p>
      <Section title={t("sheet.signIn")}>
        <p>{t("sheet.signIn.text")}</p>
        <div className="mt-10 border-b" />
      </Section>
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

/** The code is only asked for after a click and a password: it opens every backup. Gone from here with the page. */
export function RecoverySheetPage({ boxName }: { boxName: string }) {
  const [sheet, setSheet] = useState<RecoverySheet>()
  const [problem, setProblem] = useState<string>()
  const [isAsking, setIsAsking] = useState(false)
  const [busy, setBusy] = useState<"show" | "replace">()
  const [isShownBefore, setIsShownBefore] = useState(false)
  const [typed, setTyped] = useState("")
  const load = (action: "show" | "replace") => {
    setProblem(undefined)
    setBusy(action)
    // Or someone could print the old one in the meantime.
    setSheet(undefined)
    post<RecoverySheet>(`backup-code/${action}`, action === "replace" ? { code: sheet?.code ?? typed } : {})
      .then(setSheet, (cause: Error) => {
        if (cause instanceof ApiError && cause.code === "code-shown-before") setIsShownBefore(true)
        else setProblem(cause.message)
      })
      .finally(() => setBusy(undefined))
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
          {isShownBefore && !busy ? (
            <form
              className="space-y-3"
              onSubmit={(event) => {
                event.preventDefault()
                setIsAsking(true)
              }}
            >
              <p role="status">{t("sheet.before", { box: boxName })}</p>
              <p>{t("sheet.before.lost", { box: boxName })}</p>
              <label className="block space-y-1">
                <span>{t("sheet.before.replace")}</span>
                <Input required autoComplete="off" value={typed} onChange={(event) => setTyped(event.target.value)} />
              </label>
              <Button type="submit">{t("sheet.replace")}</Button>
            </form>
          ) : (
            <>
              <p role="status">{t(busy === "replace" ? "sheet.replacing" : "sheet.alone")}</p>
              <Button disabled={busy !== undefined} onClick={() => load("show")}>
                {t("sheet.show")}
              </Button>
            </>
          )}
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
