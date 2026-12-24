import { useCallback, useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { ApiError, get, post } from "@/lib/api"
import { textOf } from "@/lib/people"
import { links } from "@/lib/route"
import { isOpenLine } from "@/lib/session"
import { formatDay, t } from "@/lib/text"
import type { AppConnection, BoxInfo, ConnectedApp, Consent, ConsentRequest } from "../../server/request.ts"
import { Confirm } from "./Confirm.tsx"
import type { Send } from "./Devices.tsx"
import { Back, Rows, Title } from "./parts.tsx"

const nameOf = (app: ConnectedApp) => app.name || t("connect.nameless")
const scopeText = (scope: string) => textOf(`scope.${scope}`, scope)

/** Where an app is from for certain, or that nobody knows. */
function Origin({ app }: { app: ConnectedApp }) {
  if (app.site) {
    return (
      <div>
        <p className="text-lg font-medium break-all">{app.site}</p>
        <p className="text-xs break-all text-muted-foreground">{app.address}</p>
      </div>
    )
  }
  if (app.isChecked) return null
  return (
    <p className="rounded-lg bg-destructive-soft px-4 py-3">
      <b className="font-medium">{t("connect.notChecked")}</b> {t("connect.notChecked.text")}
    </p>
  )
}

type AskProps = { ask: ConsentRequest; boxName: string; person?: string; onSignedOut: () => void }

/** An app that nobody installed wants to know who someone is. */
export function AskToConnect({ ask: { app, goesTo, scopes, query }, boxName, person, onSignedOut }: AskProps) {
  const [isSending, setIsSending] = useState(false)
  const [problem, setProblem] = useState<string>()
  // Or the second click of a double one, on the page before this, could be a yes.
  const [isReady, setIsReady] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setIsReady(true), 500)
    return () => clearTimeout(timer)
  }, [])
  const answer = (accept: boolean) => {
    setIsSending(true)
    setProblem(undefined)
    post<{ to: string }>("consent", { query, accept } satisfies Consent).then(
      ({ to }) => location.replace(to),
      (cause: Error) => {
        setIsSending(false)
        if (cause instanceof ApiError && cause.status === 401) onSignedOut()
        else setProblem(cause.message)
      },
    )
  }
  return (
    <>
      <div className="space-y-3">
        <Title>{t("connect.title", { app: nameOf(app), box: boxName })}</Title>
        <Origin app={app} />
        <p className="text-muted-foreground">
          {goesTo === null ? t("connect.here") : t("connect.goesTo", { site: goesTo })}
          {/* Any program here can say that it is this app. */}
          {(goesTo === null || !app.isChecked) && ` ${t("connect.started")}`}
        </p>
      </div>
      <div className="space-y-2">
        <h2 className="font-medium">{person === undefined ? t("connect.can") : t("connect.canAs", { name: person })}</h2>
        <ul className="list-disc space-y-1 pl-5">
          {scopes.map((scope) => (
            <li key={scope}>{scopeText(scope)}</li>
          ))}
        </ul>
      </div>
      {problem && (
        <p className="text-destructive" role="alert">
          {problem}
        </p>
      )}
      <div className="grid grid-cols-2 gap-3">
        <Button variant="outline" disabled={isSending} onClick={() => answer(false)}>
          {t("connect.no")}
        </Button>
        <Button disabled={isSending || !isReady} onClick={() => answer(true)}>
          {t("connect.yes")}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">{t("connect.end")}</p>
    </>
  )
}

type Props = { box: BoxInfo; boxName: string; send: Send }

export function Connected({ box, boxName, send }: Props) {
  const [all, setAll] = useState<AppConnection[]>()
  const [hasFailed, setHasFailed] = useState(false)
  const [ending, setEnding] = useState<AppConnection>()
  const load = useCallback(
    () =>
      get<AppConnection[]>("connections").then(
        (loaded) => {
          setAll(loaded)
          setHasFailed(false)
        },
        () => setHasFailed(true),
      ),
    [],
  )
  // `box` is new after every change and every few seconds.
  useEffect(() => void load(), [load, box])
  return (
    <div>
      <Back href={links.settings}>{t("settings.title")}</Back>
      <div className="space-y-6">
        <div className="space-y-1">
          <Title>{t("connected.title")}</Title>
          <p className="text-muted-foreground">{t("connected.text", { box: boxName })}</p>
        </div>
        {!all && (
          <p className="text-muted-foreground" role="status">
            {t(hasFailed ? "connected.failed" : "loading")}
          </p>
        )}
        {all?.length === 0 && <p>{t("connected.none")}</p>}
        {all && all.length > 0 && (
          <Rows>
            {all.map((one) => (
              <li key={one.id} className="flex flex-wrap items-start gap-x-4 gap-y-1 py-3">
                <div className="min-w-40 flex-1 space-y-0.5">
                  <p className="font-medium break-words">{nameOf(one.app)}</p>
                  <p className="text-sm break-words">{one.app.site ?? (one.app.isChecked ? "" : t("connect.notChecked"))}</p>
                  <p className="text-xs text-muted-foreground">{one.scopes.map(scopeText).join(" · ")}</p>
                  <p className="text-xs text-muted-foreground">
                    {one.person !== box.me?.id && `${one.personName}. `}
                    {t("connected.times", { used: formatDay(one.used), since: formatDay(one.since) })}
                  </p>
                </div>
                {one.canChange && (
                  <Button variant="ghost" className="-mr-3.5" aria-label={t("connected.endOne", { app: nameOf(one.app) })} onClick={() => setEnding(one)}>
                    {t("connected.end")}
                  </Button>
                )}
              </li>
            ))}
          </Rows>
        )}
        {isOpenLine && <p className="text-sm text-muted-foreground">{t("connected.http", { box: boxName })}</p>}
      </div>
      <Confirm
        isOpen={ending !== undefined}
        onClose={() => setEnding(undefined)}
        title={t("disconnect.title", { app: ending ? nameOf(ending.app) : "" })}
        text={t("disconnect.text")}
        yes={t("disconnect.yes")}
        onYes={() => ending && void send(`connections/${ending.id}/remove`)}
      />
    </div>
  )
}
