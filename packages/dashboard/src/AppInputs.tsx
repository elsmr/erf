import { useState } from "react"
import { flushSync } from "react-dom"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { missingIn, toSend, valueOf } from "@/lib/inputs"
import { t } from "@/lib/text"
import type { AppInfo, AppInput, InputValues } from "@erf/contract/request.ts"
import type { Send } from "./Devices.tsx"
import { Rows, Section } from "./parts.tsx"

const chosenIn = (value: string) => value.split(" ").filter(Boolean)
/** Undefined: as it is. */
type FieldProps = { input: AppInput; values: InputValues; set: (value: string | undefined) => void; isMissing: boolean }

/** For a button that makes place for something else, which then has the focus. */
const switchTo = (id: string, change: () => void) => {
  flushSync(change)
  document.getElementById(id)?.focus()
}

function Control({ input, values, set }: Omit<FieldProps, "isMissing">) {
  const { id, kind, isSet, options, required, default: standard } = input
  const value = valueOf(input, values)
  const about = `about-${id}`
  switch (kind) {
    case "secret":
      if (isSet && values[id] === undefined) {
        return (
          <div className="flex flex-wrap items-center gap-2">
            <span className="mr-2 text-sm">{t("input.set")}</span>
            <Button id={`replace-${id}`} type="button" variant="outline" onClick={() => switchTo(id, () => set(""))}>
              {t("input.replace")}
            </Button>
          </div>
        )
      }
      return (
        <div className="flex gap-2">
          <Input id={id} type="password" autoComplete="new-password" aria-describedby={about} value={value} onChange={(e) => set(e.target.value)} />
          {isSet && (
            <Button type="button" variant="outline" onClick={() => switchTo(`replace-${id}`, () => set(undefined))}>
              {t("input.keep")}
            </Button>
          )}
        </div>
      )
    case "text":
      return <Input id={id} autoComplete="off" autoCapitalize="none" spellCheck={false} aria-describedby={about} value={value} onChange={(e) => set(e.target.value)} />
    case "yes-no":
      return <Switch id={id} aria-describedby={about} checked={value === "true"} onChange={(e) => set(String(e.target.checked))} />
    case "choice":
      return (
        <select
          id={id}
          aria-describedby={about}
          className="h-(--control-height) w-full rounded-md border border-input bg-card px-3 text-[1rem] md:text-sm"
          value={value}
          onChange={(e) => set(e.target.value)}
        >
          {((!required && standard === null) || value === "") && <option value="">{t("input.none")}</option>}
          {sorted(options).map(([one, label]) => (
            <option key={one} value={one}>
              {label}
            </option>
          ))}
        </select>
      )
    case "choices": {
      const chosen = chosenIn(value)
      return (
        <div id={id} tabIndex={-1} role="group" aria-labelledby={`name-${id}`} aria-describedby={about} className="grid gap-x-6 sm:grid-cols-2">
          {sorted(options).map(([one, label]) => (
            <label key={one} className="flex cursor-pointer items-center gap-3 py-1.5">
              <input
                type="checkbox"
                className="size-4.5 shrink-0 accent-primary"
                checked={chosen.includes(one)}
                onChange={(e) => set((e.target.checked ? [...chosen, one] : chosen.filter((other) => other !== one)).join(" "))}
              />
              {label}
            </label>
          ))}
        </div>
      )
    }
  }
}

const sorted = (options: AppInput["options"]) => Object.entries(options).toSorted(([, a], [, b]) => a.localeCompare(b))

function Field({ input, values, set, isMissing }: FieldProps) {
  const { id, kind, name, description, link, isSet, required, default: standard } = input
  return (
    <li className="space-y-2 py-4">
      <div>
        <label id={`name-${id}`} htmlFor={id} className="font-medium">
          {name}
        </label>
        {!required && standard === null && kind !== "yes-no" && <span className="text-sm text-muted-foreground"> {t("input.optional")}</span>}
        <p id={`about-${id}`} className="text-xs text-muted-foreground">
          {description}{" "}
          {link && (
            <a className="rounded-md underline underline-offset-3" href={link} target="_blank" rel="noreferrer">
              {t("input.link")}
            </a>
          )}
        </p>
      </div>
      <Control input={input} values={values} set={set} />
      {isMissing && (
        <p className="text-sm text-destructive" role="alert">
          {t("input.missing")}
        </p>
      )}
      {kind === "secret" && isSet && !required && values[id] === "" && <p className="text-sm">{t("input.goes")}</p>}
    </li>
  )
}

type FieldsProps = { inputs: AppInput[]; values: InputValues; setValues: (values: InputValues) => void; missing: string[] }

function Fields({ inputs, values, setValues, missing }: FieldsProps) {
  const set = (id: string) => (value: string | undefined) => {
    const { [id]: _, ...others } = values
    setValues(value === undefined ? others : { ...others, [id]: value })
  }
  return (
    <Rows>
      {inputs.map((input) => (
        <Field key={input.id} input={input} values={values} set={set(input.id)} isMissing={missing.includes(input.id) && missingIn([input], values).length > 0} />
      ))}
    </Rows>
  )
}

export function InputsBefore(props: FieldsProps & { app: AppInfo }) {
  return (
    <Section title={t("input.title", { app: props.app.name })}>
      <Fields {...props} />
    </Section>
  )
}

export function InputsSection({ id, app, inputs, send, load }: { id: string; app: AppInfo; inputs: AppInput[]; send: Send; load: () => Promise<unknown> }) {
  const [values, setValues] = useState<InputValues>({})
  const [missing, setMissing] = useState<string[]>([])
  const names = { app: app.name }
  const save = async () => {
    const empty = missingIn(inputs, values).map((input) => input.id)
    setMissing(empty)
    if (empty[0]) return document.getElementById(empty[0])?.focus()
    if (await send(`apps/${id}/inputs`, toSend(values), t("cant.inputs", names))) setValues({})
    await load()
  }
  return (
    <Section title={t("input.title", names)}>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault()
          void save()
        }}
      >
        <Fields inputs={inputs} values={values} setValues={setValues} missing={missing} />
        {Object.keys(values).length > 0 && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <Button type="submit" disabled={app.busy !== null}>
              {t("input.save")}
            </Button>
            <p className="min-w-0 flex-1 text-xs text-muted-foreground">{t(app.running ? "input.restarts" : "input.later", names)}</p>
          </div>
        )}
      </form>
    </Section>
  )
}
