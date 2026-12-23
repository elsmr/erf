import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { get, post } from "@/lib/api"
import { diskName, troubleOf, useBackups } from "@/lib/backups"
import { go, links } from "@/lib/route"
import { formatBytes, type PlainKey, t } from "@/lib/text"
import type { BackupDisk, BackupInfo, BackupPlace } from "../../server/request.ts"
import { Back, Choice, Section, Title } from "./parts.tsx"

const KINDS = ["ssh", "s3", "disk"] as const
type Kind = (typeof KINDS)[number]
type Values = Partial<Record<FieldName | "disk", string>>
type FieldName = "host" | "user" | "password" | "privateKey" | "port" | "path" | "endpoint" | "bucket" | "keyId" | "secretKey"

const NAMES: Record<Kind, string> = { ssh: "offsite", s3: "s3", disk: "usb" }
/** Free among those there are: saving under a name that is taken changes that one. */
const newName = (kind: Kind, taken: string[]) => {
  const names = [NAMES[kind], ...taken.map((_, i) => `${NAMES[kind]}-${i + 2}`)]
  return names.find((name) => !taken.includes(name)) ?? NAMES[kind]
}

const valuesOf = (place: BackupPlace | null): Values => {
  if (place?.kind === "ssh") return { host: place.host, user: place.user, port: String(place.port), path: place.path }
  return place?.kind === "s3" ? { endpoint: place.endpoint, bucket: place.bucket } : {}
}

const placeOf = (kind: Kind, values: Values) => {
  const { host = "", user = "", port, path, endpoint = "", bucket = "", disk } = values
  if (kind === "disk") return { kind, disk }
  if (kind === "s3") return { kind, endpoint: endpoint.trim(), bucket: bucket.trim() }
  return { kind, host: host.trim(), user: user.trim(), ...(port?.trim() && { port: Number(port) }), ...(path?.trim() && { path: path.trim() }) }
}

const secretOf = (kind: Kind, { password, privateKey, keyId, secretKey }: Values) => {
  if (kind === "ssh") return privateKey?.trim() ? privateKey : password || undefined
  return kind === "s3" && keyId?.trim() && secretKey?.trim() ? `${keyId.trim()}:${secretKey.trim()}` : undefined
}

const NEEDED: Record<Kind, (FieldName | "disk")[]> = { ssh: ["host", "user"], s3: ["endpoint", "bucket"], disk: ["disk"] }

type FieldProps = { name: FieldName; label: PlainKey; example?: string; type?: "password" | "number"; values: Values; change: (values: Values) => void }

function Field({ name, label, example, type, values, change }: FieldProps) {
  return (
    <label className="block space-y-1.5">
      <span className="block text-sm font-medium">{t(label)}</span>
      <Input
        type={type ?? "text"}
        placeholder={example}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        value={values[name] ?? ""}
        onChange={(e) => change({ [name]: e.target.value })}
      />
    </label>
  )
}

type FieldsProps = { values: Values; change: (values: Values) => void; boxName: string }

function SshFields({ values, change, boxName }: FieldsProps) {
  const [hasKey, setHasKey] = useState(false)
  return (
    <>
      <Field name="host" label="setup.address" example="u123456.your-storagebox.de" values={values} change={change} />
      <Field name="user" label="setup.user" example="u123456-sub1" values={values} change={change} />
      {hasKey ? (
        <label className="block space-y-1.5">
          <span className="block text-sm font-medium">{t("setup.privateKey")}</span>
          <textarea
            className="block h-32 w-full rounded-md border border-input bg-card px-3 py-2 font-mono text-[1rem] md:text-xs"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
            value={values.privateKey ?? ""}
            onChange={(e) => change({ privateKey: e.target.value })}
          />
        </label>
      ) : (
        <Field name="password" label="setup.password" type="password" values={values} change={change} />
      )}
      <Button
        type="button"
        variant="link"
        className="px-0"
        onClick={() => {
          setHasKey(!hasKey)
          change({ password: "", privateKey: "" })
        }}
      >
        {t(hasKey ? "setup.usePassword" : "setup.useKey")}
      </Button>
      <details>
        <summary className="w-fit cursor-pointer rounded-md text-sm text-muted-foreground hover:text-foreground">{t("setup.more")}</summary>
        <div className="space-y-4 pt-4">
          <Field name="port" label="setup.port" type="number" values={values} change={change} />
          <Field name="path" label="setup.path" values={values} change={change} />
          <p className="text-xs text-muted-foreground">{t("setup.more.text", { box: boxName })}</p>
        </div>
      </details>
    </>
  )
}

function S3Fields({ values, change }: FieldsProps) {
  return (
    <>
      <Field name="endpoint" label="setup.endpoint" example="https://s3.eu-central-003.backblazeb2.com" values={values} change={change} />
      <Field name="bucket" label="setup.bucket" values={values} change={change} />
      <p className="text-xs text-muted-foreground">{t("setup.bucket.text")}</p>
      <Field name="keyId" label="setup.key" values={values} change={change} />
      <Field name="secretKey" label="setup.secret" type="password" values={values} change={change} />
    </>
  )
}

function Disks({ chosen, choose }: { chosen?: string; choose: (disk: string) => void }) {
  const [disks, setDisks] = useState<BackupDisk[]>()
  // Someone may only plug it in now.
  useEffect(() => {
    const load = () => void get<BackupDisk[]>("backups/disks").then(setDisks, () => {})
    load()
    const timer = setInterval(load, 3000)
    return () => clearInterval(timer)
  }, [])
  if (!disks?.length) {
    return (
      <p className="text-muted-foreground" role="status">
        {t(disks ? "setup.noDisk" : "loading")}
      </p>
    )
  }
  return (
    <div className="divide-y border-y" role="radiogroup" aria-label={t("setup.disk")}>
      {disks.map((one) => (
        <Choice
          key={one.disk}
          group="disk"
          title={diskName(one)}
          text={t("setup.diskSize", { size: formatBytes(one.size) })}
          isChosen={chosen === one.disk}
          onChoose={() => choose(one.disk)}
        />
      ))}
    </div>
  )
}

type FormProps = {
  backups: BackupInfo
  load: () => Promise<unknown>
  boxName: string
  /** The one to change; otherwise it adds one. */
  name?: string
}

function PlaceForm({ backups, load, boxName, name }: FormProps) {
  const current = name === undefined ? null : (backups.places[name] ?? null)
  const [kind, setKind] = useState<Kind>(current?.kind ?? "ssh")
  const [values, setValues] = useState<Values>(() => valuesOf(current?.place ?? null))
  const [sentAs, setSentAs] = useState<string>()
  const [isSending, setIsSending] = useState(false)
  const [problem, setProblem] = useState<string>()

  const setup = sentAs !== undefined && backups.setup?.name === sentAs ? backups.setup : null
  const isDone = setup?.state === "done"
  useEffect(() => {
    if (isDone) go(links.backups)
  }, [isDone])
  const isBusy = isSending || setup?.state === "checking" || setup?.state === "saving"

  const isComplete = NEEDED[kind].every((field) => values[field]?.trim())
  const isSame = current !== null && JSON.stringify(placeOf(kind, valuesOf(current.place))) === JSON.stringify(placeOf(kind, values))
  const secret = secretOf(kind, values)
  // Of the same place it may stay as it is; the box only tries it again.
  const canSave = isComplete && (kind === "disk" || secret !== undefined || isSame)

  const save = (more: { trustNewHost?: true } = {}) => {
    const as = name ?? newName(kind, Object.keys(backups.places))
    setIsSending(true)
    setProblem(undefined)
    setSentAs(undefined)
    post(`backups/places/${as}/save`, {
      ...(!isSame && { place: placeOf(kind, values) }),
      ...(secret !== undefined && { secret }),
      ...more,
    })
      // First what the box says now, or an earlier result would count for this one.
      .then(load)
      .then(() => setSentAs(as))
      .catch((cause: Error) => setProblem(cause.message))
      .finally(() => setIsSending(false))
  }
  const change = (changed: Values) => setValues((before) => ({ ...before, ...changed }))
  const failure = setup?.state === "failed" ? setup.warning : null

  return (
    <form
      className="space-y-10"
      onSubmit={(e) => {
        e.preventDefault()
        save()
      }}
    >
      {!current && (
        <Section title={t("setup.where")}>
          <div className="divide-y border-y" role="radiogroup" aria-label={t("setup.where")}>
            {KINDS.map((one) => (
              <Choice
                key={one}
                group="kind"
                title={t(`setup.${one}`)}
                text={t(`setup.${one}.text`)}
                isChosen={kind === one}
                onChoose={() => {
                  setKind(one)
                  // An address or a password of one is of no use for the other.
                  setValues({})
                  setProblem(undefined)
                  setSentAs(undefined)
                }}
              />
            ))}
          </div>
        </Section>
      )}
      <Section title={t(kind === "disk" ? "setup.disk" : "setup.signIn")}>
        {kind === "disk" ? (
          <Disks chosen={values.disk} choose={(disk) => change({ disk })} />
        ) : (
          <div className="max-w-md space-y-4">
            {kind === "ssh" ? (
              <SshFields values={values} change={change} boxName={boxName} />
            ) : (
              <S3Fields values={values} change={change} boxName={boxName} />
            )}
            <p className="text-xs text-muted-foreground">{t(isSame ? "setup.keep" : "setup.stored", { box: boxName })}</p>
          </div>
        )}
      </Section>
      <div className="space-y-3">
        {(problem || failure) && (
          <p className="max-w-prose text-destructive" role="alert">
            {problem ?? (failure && t(troubleOf(failure)))}
          </p>
        )}
        {failure?.code === "other-host" && (
          <div className="max-w-prose space-y-2">
            {setup?.fingerprint && (
              <p>
                {t("setup.fingerprint")} <code className="font-mono text-sm [overflow-wrap:anywhere]">{setup.fingerprint}</code>
              </p>
            )}
            {/* The one that is kept never goes to a server that nobody knows yet. */}
            {secret === undefined && <p>{t("setup.trust.signIn")}</p>}
            <Button type="button" variant="outline" disabled={isBusy || secret === undefined} onClick={() => save({ trustNewHost: true })}>
              {t("setup.trust")}
            </Button>
          </div>
        )}
        {isBusy && (
          <p className="text-muted-foreground" role="status">
            {t(setup?.state === "saving" ? "setup.saving" : "setup.checking")}
          </p>
        )}
        <Button type="submit" disabled={!canSave || isBusy}>
          {t(current ? "setup.save" : "setup.start")}
        </Button>
      </div>
    </form>
  )
}

export function BackupSetup({ boxName, name }: { boxName: string; name?: string }) {
  const { backups, load } = useBackups()
  return (
    <div>
      <Back href={links.backups}>{t("backup.title")}</Back>
      <div className="space-y-8">
        <div className="space-y-1">
          <Title>{t(name ? "setup.change" : "setup.title")}</Title>
          <p className="text-muted-foreground">{t("setup.text", { box: boxName })}</p>
        </div>
        {backups ? (
          <PlaceForm key={name} backups={backups} load={load} boxName={boxName} name={name} />
        ) : (
          <p className="text-muted-foreground" role="status">
            {t(backups === null ? "backup.unknown" : "loading", { box: boxName })}
          </p>
        )}
      </div>
    </div>
  )
}
