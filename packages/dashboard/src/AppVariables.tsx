import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { t } from "@/lib/text"
import { type AppDetail, type AppInfo, type AppVariable, readVariable, type VariableValues, warningFor } from "@erf/contract/request.ts"
import { Confirm } from "./Confirm.tsx"
import type { Send } from "./Devices.tsx"
import { Choice, Help, Rows, Section } from "./parts.tsx"

type Parts = AppDetail["parts"]
type Names = { app: string; box: string }
const keyOf = ({ part, name }: Pick<AppVariable, "part" | "name">) => `${part}/${name}`

function ownText({ own }: AppVariable, names: Names) {
  if (own === undefined) return null
  return typeof own === "string" ? t("variables.own", { app: names.app, value: own || t("variables.empty") }) : t(`variables.own.${own.from}`, names)
}

type FormProps = {
  /** One that is there already; its name and part stay. */
  variable?: AppVariable
  parts: Parts
  names: Names
  isRunning: boolean
  onClose: () => void
  save: (key: string, wanted: { value: string; secret: boolean }) => void
}

function VariableForm({ variable, parts, names, isRunning, onClose, save }: FormProps) {
  const [name, setName] = useState(variable?.name ?? "")
  const [value, setValue] = useState(typeof variable?.value === "string" ? variable.value : "")
  const [isSecret, setIsSecret] = useState(typeof variable?.value !== "string")
  const [part, setPart] = useState(variable?.part ?? (parts.length === 1 ? parts[0]!.name : undefined))
  const isName = readVariable(`x/${name}`) !== null
  const own = variable && ownText(variable, names)
  return (
    <form
      className="space-y-4 rounded-lg border bg-card p-4 sm:p-5"
      onSubmit={(e) => {
        e.preventDefault()
        if (part !== undefined) save(keyOf({ part, name }), { value: value.trim(), secret: isSecret })
      }}
    >
      <h3 className="font-heading text-lg font-medium [overflow-wrap:anywhere]">{variable ? t("variables.change", { name: variable.name }) : t("variables.add")}</h3>
      <div className="max-w-md space-y-4">
        {!variable && (
          <div className="space-y-1.5">
            <label htmlFor="variable-name" className="block text-sm font-medium">
              {t("variables.name")}
            </label>
            <Input id="variable-name" aria-describedby="variable-name-wrong" autoFocus className="font-mono" value={name} autoComplete="off" autoCapitalize="none" spellCheck={false} aria-invalid={name !== "" && !isName} onChange={(e) => setName(e.target.value.trim())} />
            {name !== "" && !isName && (
              <p id="variable-name-wrong" className="text-sm text-destructive">
                {t("variables.name.wrong")}
              </p>
            )}
          </div>
        )}
        <div className="space-y-1.5">
          <label htmlFor="variable-value" className="block text-sm font-medium">
            {t("variables.value")}
          </label>
          <Input
            id="variable-value"
            aria-describedby="variable-own"
            autoFocus={variable !== undefined}
            className="font-mono"
            type={isSecret ? "password" : "text"}
            value={value}
            maxLength={2000}
            autoComplete={isSecret ? "new-password" : "off"}
            autoCapitalize="none"
            spellCheck={false}
            onChange={(e) => setValue(e.target.value)}
          />
          {own && (
            <p id="variable-own" className="text-xs [overflow-wrap:anywhere] text-muted-foreground">
              {own}
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          <label className="flex cursor-pointer items-center gap-3 text-sm">
            <Switch checked={isSecret} onChange={(e) => setIsSecret(e.target.checked)} />
            {t("variables.secret")}
          </label>
          <Help about={t("variables.secret")} text={t("variables.secret.help", { box: names.box })} />
        </div>
      </div>
      {!variable && parts.length > 1 && (
        <div className="space-y-1.5">
          <p className="text-sm font-medium">{t("variables.part")}</p>
          <div className="divide-y border-y" role="radiogroup" aria-label={t("variables.part")}>
            {parts
              .toSorted((a, b) => Number(a.startsOnly ?? false) - Number(b.startsOnly ?? false))
              .map((one) => (
                <Choice
                  key={one.name}
                  group="part"
                  title={one.name}
                  text={
                    <span className="[overflow-wrap:anywhere]">
                      {one.image.split("@")[0]}
                      {one.startsOnly && <span className="block text-foreground">{t("variables.atStart", { app: names.app })}</span>}
                    </span>
                  }
                  isChosen={part === one.name}
                  onChoose={() => setPart(one.name)}
                />
              ))}
          </div>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={!isName || part === undefined || (isSecret && value.trim() === "")}>
          {t("input.save")}
        </Button>
        <Button type="button" variant="ghost" onClick={onClose}>
          {t("cancel")}
        </Button>
        <p className="min-w-40 flex-1 text-xs text-muted-foreground">{t(isRunning ? "input.restarts" : "input.later", { app: names.app })}</p>
      </div>
    </form>
  )
}

type RowProps = { variable: AppVariable; parts: Parts; names: Names; onChange?: () => void; onRemove?: () => void }

function VariableRow({ variable, parts, names, onChange, onRemove }: RowProps) {
  const { name, part, value, own } = variable
  const isGone = !parts.some((one) => one.name === part)
  const shown = value ?? own ?? ""
  const from = typeof own === "object" && value === undefined ? t(`variables.from.${own.from}`, names) : t("variables.isSecret")
  const isOwn = own !== undefined
  return (
    <li className="flex min-h-13 flex-wrap items-center gap-x-4 gap-y-1 py-3">
      <div className="min-w-40 flex-1 [overflow-wrap:anywhere]">
        <p className="font-mono text-sm font-medium">{name}</p>
        {typeof shown === "string" && shown !== "" ? <p className="font-mono text-xs">{shown}</p> : <p className="text-xs">{typeof shown === "string" ? t("variables.empty") : from}</p>}
        {value !== undefined && isOwn && <p className="text-xs text-muted-foreground">{ownText(variable, names)}</p>}
        {isGone ? <p className="text-xs text-destructive">{t("variables.gone", { app: names.app, part })}</p> : parts.length > 1 && <p className="text-xs text-muted-foreground">{t("variables.isIn", { part })}</p>}
      </div>
      <div className="-mx-3.5 flex flex-wrap">
        {onChange && !isGone && (
          <Button variant="ghost" aria-label={t(typeof value === "object" ? "variables.replace" : "variables.change", { name })} onClick={onChange}>
            {t(typeof value === "object" ? "input.replace" : "folder.change")}
          </Button>
        )}
        {onRemove && (
          <Button variant="ghost" aria-label={isOwn ? t("variables.backOne", { name, app: names.app }) : t("variables.removeOne", { name })} onClick={onRemove}>
            {isOwn ? t("variables.back", { app: names.app }) : t("variables.remove")}
          </Button>
        )}
      </div>
    </li>
  )
}

type Props = { id: string; app: AppInfo; parts: Parts; variables: AppVariable[]; boxName: string; send: Send; load: () => Promise<unknown> }

export function VariablesSection({ id, app, parts, variables, boxName, send, load }: Props) {
  /** "": a new one. */
  const [open, setOpen] = useState<string>()
  const [asking, setAsking] = useState<{ variable: AppVariable; wanted: VariableValues[string] }>()
  const names = { app: app.name, box: boxName }
  const [yours, others] = [variables.filter(({ value }) => value !== undefined), variables.filter(({ value }) => value === undefined)]
  const change = async (key: string, wanted: VariableValues[string], confirmed = false) => {
    if (await send(`apps/${id}/variables`, { variables: { [key]: wanted }, confirmed }, t("cant.variables", { app: app.name }))) setOpen(undefined)
    await load()
  }
  /** What the box fills in itself is asked about first. */
  const ask = (key: string, wanted: VariableValues[string]) => {
    const variable = variables.find((one) => keyOf(one) === key)
    if (variable && warningFor(variable.own, wanted)) setAsking({ variable, wanted })
    else void change(key, wanted)
  }
  const rowOf = (variable: AppVariable) => {
    const key = keyOf(variable)
    if (open === key) {
      return (
        <li key={key} className="py-3">
          <VariableForm variable={variable} parts={parts} names={names} isRunning={app.running} onClose={() => setOpen(undefined)} save={ask} />
        </li>
      )
    }
    return <VariableRow key={key} variable={variable} parts={parts} names={names} onChange={() => setOpen(key)} onRemove={variable.value === undefined ? undefined : () => ask(key, null)} />
  }
  const warning = asking && warningFor(asking.variable.own, asking.wanted)
  return (
    <Section title={t("variables.title")} help={t("variables.help", { app: app.name })}>
      {yours.length > 0 ? <Rows>{yours.map(rowOf)}</Rows> : <p className="text-muted-foreground">{t("variables.none", { app: app.name })}</p>}
      {open === "" ? (
        <VariableForm parts={parts} names={names} isRunning={app.running} onClose={() => setOpen(undefined)} save={ask} />
      ) : (
        parts.length > 0 && (
          <Button variant="outline" onClick={() => setOpen("")}>
            {t("variables.add")}
          </Button>
        )
      )}
      {others.length > 0 && (
        <details className="pt-3">
          <summary className="w-fit cursor-pointer rounded-md text-sm text-muted-foreground hover:text-foreground">{t("variables.ofApp", { app: app.name, count: others.length })}</summary>
          <div className="pt-3">
            <Rows>{others.map(rowOf)}</Rows>
          </div>
        </details>
      )}
      {asking && warning && (
        <Confirm
          isOpen
          onClose={() => setAsking(undefined)}
          title={t(warning === "back" ? "variables.sureBack" : "variables.sure", { name: asking.variable.name, box: boxName })}
          text={t(`variables.sure.${warning}`, names)}
          yes={t(warning === "back" ? "variables.sureBack.yes" : "variables.sure.yes")}
          onYes={() => void change(keyOf(asking.variable), asking.wanted, true)}
        />
      )}
    </Section>
  )
}
