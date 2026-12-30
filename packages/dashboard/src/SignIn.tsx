import { Eye, EyeOff } from "lucide-react"
import { type FormEvent, type ReactNode, useCallback, useEffect, useEffectEvent, useId, useState } from "react"
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ApiError, get, keepProof, passwordPrompt, post } from "@/lib/api"
import { askPasskey, canUsePasskeys, isCancelled, makePasskey, suggestPasskeys } from "@/lib/passkeys"
import { roleName } from "@/lib/people"
import { go, links } from "@/lib/route"
import { deviceName, isOpenLine, useProblem } from "@/lib/session"
import { boxNameOf, formatDay, rich, t } from "@/lib/text"
import { type CodeInfo, type ConfirmPassword, type ConsentRequest, type Continue, type UseCode, type Me, MIN_PASSWORD, type NewPasskey, type NewPassword, type NewName, type OpenApp, type Passkey, type PasskeyAnswer, type Proof, type Session, type SignIn } from "@erf/contract/request.ts"
import { Confirm } from "./Confirm.tsx"
import { AskToConnect } from "./Connected.tsx"
import { NamedRow } from "./Devices.tsx"
import { Back, Mark, Rows, Section, Title } from "./parts.tsx"

function Frame({ box, isFirst = false, children }: { box: string; isFirst?: boolean; children: ReactNode }) {
  return (
    <main className="mx-auto flex min-h-svh max-w-sm flex-col justify-center gap-6 px-6 py-12">
      <title>{box}</title>
      <Mark />
      {children}
      {isOpenLine && !isFirst && <p className="text-xs text-muted-foreground">{t("signIn.http")}</p>}
    </main>
  )
}

function Problem({ children }: { children?: string }) {
  return (
    children && (
      <p className="text-destructive" role="alert">
        {children}
      </p>
    )
  )
}

type PasswordProps = {
  label: string
  value: string
  set: (value: string) => void
  /** `new-password`: a rule under it, and password managers offer to make one. */
  kind: "current-password" | "new-password"
}

export function Password({ label, value, set, kind }: PasswordProps) {
  const id = useId()
  const [isShown, setIsShown] = useState(false)
  const [isLeft, setIsLeft] = useState(false)
  const isShort = kind === "new-password" && isLeft && value !== "" && value.length < MIN_PASSWORD
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-sm font-medium">
        {label}
      </label>
      <div className="relative">
        <Input
          id={id}
          type={isShown ? "text" : "password"}
          name={kind}
          autoComplete={kind}
          autoCapitalize="none"
          spellCheck={false}
          className="pr-11"
          value={value}
          aria-describedby={kind === "new-password" ? `${id}-rule` : undefined}
          aria-invalid={isShort}
          onBlur={() => setIsLeft(true)}
          onChange={(e) => set(e.target.value)}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="absolute inset-y-0 right-0 text-muted-foreground hover:bg-transparent hover:text-foreground"
          aria-label={t(isShown ? "password.hide" : "password.show")}
          onClick={() => setIsShown(!isShown)}
        >
          {isShown ? <EyeOff /> : <Eye />}
        </Button>
      </div>
      {kind === "new-password" && (
        <p id={`${id}-rule`} className={isShort ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
          {t("password.rule", { count: MIN_PASSWORD })}
        </p>
      )}
    </div>
  )
}

/** `autoComplete`: with `webauthn`, browsers suggest passkeys there too. */
function Name({ value, set, autoComplete = "username" }: { value: string; set: (value: string) => void; autoComplete?: string }) {
  return (
    <label className="block space-y-1.5">
      <span className="block text-sm font-medium">{t("signIn.name")}</span>
      <Input
        name="username"
        autoComplete={autoComplete}
        autoCapitalize="words"
        spellCheck={false}
        maxLength={40}
        value={value}
        onChange={(e) => set(e.target.value)}
      />
    </label>
  )
}

type Done = { onSignedIn: () => Promise<unknown> }

/** `note`: why someone has to, when it was not their idea. */
export function SignInPage({ session, note, onSignedIn }: { session: Session; note?: string } & Done) {
  const [name, setName] = useState((session.state === "signed-in" && session.me?.name) || "")
  const [password, setPassword] = useState("")
  const [isSending, setIsSending] = useState(false)
  const { problem, isWaiting, show, clear } = useProblem()
  const box = boxNameOf(session)
  const hasPasskeys = session.hasPasskeys === true && canUsePasskeys
  const signIn = (answer: Promise<PasskeyAnswer>) => {
    setIsSending(true)
    clear()
    answer
      .then(({ response, challenge }) => post<Proof>("passkeys/sign-in", { response, challenge, device: deviceName() }))
      .then(keepProof)
      .then(onSignedIn)
      .catch((cause) => isCancelled(cause) || show(cause))
      .finally(() => setIsSending(false))
  }
  const suggested = useEffectEvent((answer: PasskeyAnswer) => signIn(Promise.resolve(answer)))
  // Browsers take one question at a time.
  useEffect(() => {
    if (!hasPasskeys || isSending) return
    const stop = new AbortController()
    void suggestPasskeys((answer) => suggested(answer), stop.signal)
    return () => stop.abort()
  }, [hasPasskeys, isSending])
  const submit = (e: FormEvent) => {
    e.preventDefault()
    setIsSending(true)
    clear()
    post<Proof>("sign-in", { name: name.trim(), password, device: deviceName() } satisfies SignIn)
      .then(keepProof)
      .then(onSignedIn)
      .catch(show)
      .finally(() => setIsSending(false))
  }
  return (
    <Frame box={box}>
      <div className="space-y-1">
        <Title>{t("signIn.title", { box })}</Title>
        {note && <p className="text-muted-foreground">{note}</p>}
      </div>
      <form className="space-y-4" onSubmit={submit}>
        <Name value={name} set={setName} autoComplete={hasPasskeys ? "username webauthn" : undefined} />
        <Password kind="current-password" label={t("signIn.password")} value={password} set={setPassword} />
        <Problem>{problem}</Problem>
        {isWaiting && <p className="text-sm text-muted-foreground">{t("signIn.wait.invite")}</p>}
        <Button type="submit" className="w-full" disabled={isSending || isWaiting || !name.trim() || !password}>
          {t("signIn.yes")}
        </Button>
        {hasPasskeys && (
          <Button type="button" variant="outline" className="w-full" disabled={isSending} onClick={() => signIn(askPasskey())}>
            {t("signIn.passkey")}
          </Button>
        )}
      </form>
      <details className="text-sm">
        <summary className="w-fit cursor-pointer rounded-md text-muted-foreground hover:text-foreground">{t("signIn.trouble")}</summary>
        <div className="space-y-3 pt-3">
          <p>{t("signIn.forgot")}</p>
          <p>
            {rich("signIn.console", { box, command: <code className="font-mono">code</code> })}{" "}
            <a className="underline decoration-input underline-offset-3 hover:decoration-current" href={links.invite()}>
              {t("signIn.haveCode")}
            </a>
          </p>
        </div>
      </details>
    </Frame>
  )
}

/** `path` and `body`: what to ask the box, which says where to go. */
export type AppRequest = { path: string; body: Continue | OpenApp }
type BackProps = { session: Session; asked: AppRequest; onSignedOut: () => void } & Done

/** An app sent someone here, and they are signed in: back to it. The box may want the password first. */
export function BackToApp({ session, asked, onSignedOut, onSignedIn }: BackProps) {
  const [tries, setTries] = useState(0)
  const [error, setError] = useState<Error>()
  const [ask, setAsk] = useState<ConsentRequest>()
  useEffect(() => {
    let isStopped = false
    post<{ to: string } | { ask: ConsentRequest }>(asked.path, asked.body).then(
      (next) => {
        if (isStopped) return
        if ("ask" in next) setAsk(next.ask)
        else location.replace(next.to)
      },
      (cause) => {
        if (isStopped) return
        if (cause instanceof ApiError && cause.status === 401) onSignedOut()
        else setError(cause)
      },
    )
    return () => {
      isStopped = true
    }
  }, [asked, tries, onSignedOut])
  const again = () => {
    setError(undefined)
    setTries(tries + 1)
  }
  if (error instanceof ApiError && error.code === "password-needed") {
    return <SignInPage session={session} note={t("toApp.again")} onSignedIn={() => onSignedIn().then(again)} />
  }
  const box = boxNameOf(session)
  if (ask) {
    return (
      <Frame box={box}>
        <AskToConnect ask={ask} boxName={box} person={session.state === "signed-in" ? session.me?.name : undefined} onSignedOut={onSignedOut} />
      </Frame>
    )
  }
  if (!error) {
    return (
      <Frame box={box}>
        <p role="status">{t("toApp.going")}</p>
      </Frame>
    )
  }
  return (
    <Frame box={box}>
      <Title>{t("toApp.failed")}</Title>
      <Problem>{error instanceof ApiError && (error.status === 0 || error.code) ? error.message : t("error.other")}</Problem>
      <Button className="w-full" onClick={again}>
        {t("toApp.retry")}
      </Button>
      <ToBox box={box} />
    </Frame>
  )
}

/** Without what the app asked in the address. */
const ToBox = ({ box }: { box: string }) => (
  <a className="w-fit rounded-md text-sm underline decoration-input underline-offset-3 hover:decoration-current" href="/">
    {t("toApp.box", { box })}
  </a>
)

/** `reason` comes from the address, so anyone can make it up: only shown when it looks like one of the standard's codes. */
export function AppRefused({ box, reason }: { box: string; reason: string }) {
  return (
    <Frame box={box}>
      <div className="space-y-1">
        <Title>{t("toApp.refused")}</Title>
        <p className="text-muted-foreground">{t("toApp.refused.text", { box })}</p>
        {/^[a-z_]{1,40}$/.test(reason) && <p className="font-mono text-xs text-muted-foreground">{reason}</p>}
      </div>
      <ToBox box={box} />
    </Frame>
  )
}

/** Typed codes have a dash, or not, or the wrong letters; the box sorts that out. */
function CodeField({ value, set, isFirst = false }: { value: string; set: (value: string) => void; isFirst?: boolean }) {
  const id = useId()
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-sm font-medium">
        {t("invite.code")}
      </label>
      <Input
        id={id}
        value={value}
        placeholder={isFirst ? "XXXXX-XXXXX" : "XXXX-XXXX"}
        aria-describedby={isFirst ? `${id}-where` : undefined}
        autoComplete="off"
        autoCapitalize="characters"
        spellCheck={false}
        className="font-mono uppercase"
        onChange={(e) => set(e.target.value)}
      />
      {isFirst && (
        <p id={`${id}-where`} className="text-xs text-muted-foreground">
          {t("first.where")}
        </p>
      )}
    </div>
  )
}

/** Nobody is on the box yet: whoever types the code that it shows becomes the first Admin. */
export function FirstAdminPage({ session, onSignedIn }: { session: Session } & Done) {
  const [code, setCode] = useState("")
  const [name, setName] = useState("")
  const [password, setPassword] = useState("")
  const [isSending, setIsSending] = useState(false)
  const { problem, isWaiting, show, clear } = useProblem()
  const box = boxNameOf(session)
  const submit = (e: FormEvent) => {
    e.preventDefault()
    setIsSending(true)
    clear()
    post<Proof>("codes/use", { code: code.trim(), name: name.trim(), password, device: deviceName() } satisfies UseCode)
      .then(keepProof)
      .then(onSignedIn)
      .catch(show)
      .finally(() => setIsSending(false))
  }
  return (
    <Frame box={box} isFirst>
      <Title>{t("first.title", { box })}</Title>
      <form className="space-y-4" onSubmit={submit}>
        <Name value={name} set={setName} />
        <Password kind="new-password" label={t("signIn.password")} value={password} set={setPassword} />
        <CodeField isFirst value={code} set={setCode} />
        <Problem>{problem}</Problem>
        <Button
          type="submit"
          className="w-full"
          disabled={isSending || isWaiting || !code.trim() || !name.trim() || password.length < MIN_PASSWORD}
        >
          {t("first.yes")}
        </Button>
      </form>
    </Frame>
  )
}

type InviteProps = { session: Session; code: string } & Done

/** From an invite link, or a code from the box's screen. Nothing is used up before the button. */
export function InvitePage({ session, code: linked, onSignedIn }: InviteProps) {
  const [typed, setTyped] = useState("")
  const [code, setCode] = useState(linked)
  const [look, setLook] = useState<CodeInfo>()
  const [isRefused, setIsRefused] = useState(false)
  const [name, setName] = useState("")
  const [password, setPassword] = useState("")
  const [isSending, setIsSending] = useState(false)
  const { problem, isWaiting, show, clear } = useProblem()
  const box = boxNameOf(session)
  useEffect(() => {
    if (!code) return
    let isStopped = false
    post<CodeInfo>("codes/look", { code }).then(
      (found) => !isStopped && setLook(found),
      (cause) => {
        if (isStopped) return
        if (cause instanceof ApiError && cause.code === "code-refused") setIsRefused(true)
        else show(cause)
      },
    )
    return () => {
      isStopped = true
    }
  }, [code, show])
  const submit = (e: FormEvent) => {
    e.preventDefault()
    setIsSending(true)
    clear()
    const isNew = look?.person === null
    post<Proof>("codes/use", { code, password, device: deviceName(), ...(isNew && { name: name.trim() }) } satisfies UseCode)
      .then(keepProof)
      .then(onSignedIn)
      // Not left in the address: it is used up, and the page would ask for a password again.
      .then(() => go(links.home))
      .catch(show)
      .finally(() => setIsSending(false))
  }

  if (isRefused || !code) {
    const title = code === linked ? "invite.refused" : "invite.wrong"
    return (
      <Frame box={box}>
        <div className="space-y-1">
          <Title>{t(isRefused ? title : "invite.type")}</Title>
          <p className="text-muted-foreground">{t(isRefused ? "invite.refused.text" : "invite.type.text")}</p>
        </div>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            setIsRefused(false)
            clear()
            setCode(typed.trim())
          }}
        >
          <CodeField value={typed} set={setTyped} />
          <Button type="submit" variant="outline" className="w-full" disabled={!typed.trim()}>
            {t("invite.go")}
          </Button>
        </form>
        <a className="w-fit rounded-md text-sm underline decoration-input underline-offset-3 hover:decoration-current" href={links.home}>
          {t(session.state === "signed-in" ? "nav.home" : "invite.signIn")}
        </a>
      </Frame>
    )
  }
  if (!look) return <Frame box={box}>{problem ? <Problem>{problem}</Problem> : <p role="status">{t("loading")}</p>}</Frame>
  const { person } = look
  return (
    <Frame box={box}>
      <div className="space-y-1">
        <Title>{person === null ? t("first.another.title", { box }) : t("invite.title", { name: person })}</Title>
        <p className="text-muted-foreground">
          {person === null ? t("first.another") : t("invite.text", { box, name: person })}
        </p>
      </div>
      {session.state === "signed-in" && session.me && session.me.name !== person && (
        <p className="rounded-lg border px-4 py-3 text-sm">{t("invite.other", { name: session.me.name })}</p>
      )}
      <form className="space-y-4" onSubmit={submit}>
        {person === null ? (
          <Name value={name} set={setName} />
        ) : (
          // For password managers, that keep a name with a password.
          <input type="text" name="username" autoComplete="username" value={person} readOnly hidden />
        )}
        <Password kind="new-password" label={t("password.new")} value={password} set={setPassword} />
        <Problem>{problem}</Problem>
        <Button
          type="submit"
          className="w-full"
          disabled={isSending || isWaiting || (person === null && !name.trim()) || password.length < MIN_PASSWORD}
        >
          {t("invite.yes")}
        </Button>
      </form>
    </Frame>
  )
}

/** The box's sentence is about signing in, where the name can be wrong too. */
const ownPassword = (cause: unknown) =>
  cause instanceof ApiError && cause.code === "wrong-password" ? new Error(t("password.wrong")) : cause

/** Comes up when `post` hears that the box wants the password again. */
export function AskPassword({ me }: { me: Me }) {
  const [asked, setAsked] = useState<{ isTyped: boolean; answer: (isRight: boolean) => void }>()
  const [password, setPassword] = useState("")
  const [isSending, setIsSending] = useState(false)
  const { problem, isWaiting, show, clear } = useProblem()
  useEffect(() => {
    passwordPrompt.ask = (isTyped) => new Promise<boolean>((answer) => setAsked({ isTyped, answer }))
    return () => {
      passwordPrompt.ask = undefined
    }
  }, [])
  // Also when the page goes away, or another request asks: nobody is left waiting.
  useEffect(() => () => asked?.answer(false), [asked])
  const close = (isRight: boolean) => {
    asked?.answer(isRight)
    setAsked(undefined)
    setPassword("")
    clear()
  }
  const confirm = (proof: Promise<Proof>) => {
    setIsSending(true)
    clear()
    proof
      .then(keepProof)
      .then(() => close(true))
      .catch((cause) => isCancelled(cause) || show(ownPassword(cause)))
      .finally(() => setIsSending(false))
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    confirm(post<Proof>("password/confirm", { password } satisfies ConfirmPassword))
  }
  return (
    <AlertDialog open={asked !== undefined} onOpenChange={(isOpen) => !isOpen && close(false)}>
      <AlertDialogContent
        onOpenAutoFocus={(e) => {
          e.preventDefault()
          ;(e.currentTarget as HTMLElement).querySelector<HTMLInputElement>("input[type=password]")?.focus()
        }}
      >
        <AlertDialogTitle>{t("askPassword.title")}</AlertDialogTitle>
        <AlertDialogDescription>{t("askPassword.text")}</AlertDialogDescription>
        <form className="space-y-4" onSubmit={submit}>
          <input type="text" name="username" autoComplete="username" value={me.name} readOnly hidden />
          <Password kind="current-password" label={t("askPassword.label")} value={password} set={setPassword} />
          <Problem>{problem}</Problem>
          {me.hasPasskey && canUsePasskeys && !asked?.isTyped && (
            <Button
              type="button"
              variant="outline"
              className="w-full"
              disabled={isSending}
              onClick={() => confirm(askPasskey().then((answer) => post<Proof>("passkeys/confirm", answer)))}
            >
              {t("askPassword.passkey")}
            </Button>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel type="button">{t("cancel")}</AlertDialogCancel>
            <Button type="submit" disabled={isSending || isWaiting || !password}>
              {t("askPassword.yes")}
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function OwnName({ name, onChanged }: { name: string; onChanged: () => Promise<unknown> }) {
  const [changed, setChanged] = useState(name)
  const [isSending, setIsSending] = useState(false)
  const [isDone, setIsDone] = useState(false)
  const { problem, show, clear } = useProblem()
  const isSame = changed.trim() === name
  const submit = (e: FormEvent) => {
    e.preventDefault()
    setIsSending(true)
    clear()
    post("me/name", { name: changed.trim() } satisfies NewName)
      .then(onChanged)
      .then(() => setIsDone(true))
      .catch(show)
      .finally(() => setIsSending(false))
  }
  return (
    <form className="max-w-sm space-y-4" onSubmit={submit}>
      <Name
        value={changed}
        set={(value) => {
          setChanged(value)
          setIsDone(false)
        }}
      />
      <Problem>{problem}</Problem>
      <Button type="submit" disabled={isSending || isSame || !changed.trim()}>
        {t("account.yes")}
      </Button>
      {isDone && isSame && <p role="status">{t("account.done", { name })}</p>}
    </form>
  )
}

/** `address`: where people can use them; a box without one has none. */
function Passkeys({ address, onChanged }: { address?: string; onChanged: () => Promise<unknown> }) {
  const [passkeys, setPasskeys] = useState<Passkey[]>([])
  const [removing, setRemoving] = useState<Passkey>()
  const [isSending, setIsSending] = useState(false)
  const { problem, show, clear } = useProblem()
  const load = useCallback(() => get<Passkey[]>("passkeys").then(setPasskeys), [])
  useEffect(() => void load().catch(show), [load, show])
  const send = (path: string, body: Record<string, unknown> = {}) => {
    clear()
    void post(`passkeys/${path}`, body).then(load).then(onChanged).catch(show)
  }
  const add = () => {
    setIsSending(true)
    clear()
    makePasskey()
      .then((answer) => post("passkeys/add", { ...answer, name: deviceName() } satisfies NewPasskey))
      .then(load)
      .then(onChanged)
      .catch((cause) => {
        if (isCancelled(cause)) return
        const isKnown = cause instanceof DOMException && cause.name === "InvalidStateError"
        show(cause instanceof ApiError ? cause : new Error(t(isKnown ? "passkeys.known" : "passkeys.failed")))
      })
      .finally(() => setIsSending(false))
  }
  if (!address && passkeys.length === 0) return null
  return (
    <Section title={t("passkeys.title")}>
      <p className="text-muted-foreground">{t("passkeys.text")}</p>
      {passkeys.length > 0 && (
        <Rows>
          {passkeys.map((passkey) => (
            <NamedRow
              key={passkey.id}
              name={passkey.name}
              text={t("passkeys.added", { added: formatDay(passkey.added) })}
              remove={{ text: t("passkeys.remove"), label: t("passkeys.removeOne", { passkey: passkey.name }) }}
              onRename={(name) => send(`${passkey.id}/rename`, { name })}
              onRemove={() => setRemoving(passkey)}
            />
          ))}
        </Rows>
      )}
      <Problem>{problem}</Problem>
      {canUsePasskeys && (
        <Button variant="outline" disabled={isSending} onClick={add}>
          {t("passkeys.add")}
        </Button>
      )}
      {address && location.protocol !== "https:" && (
        <p>
          <a className="underline decoration-input underline-offset-3 hover:decoration-current" href={`https://${address}/${location.hash}`}>
            {t("passkeys.at", { address: `https://${address}` })}
          </a>
        </p>
      )}
      <Confirm
        isOpen={removing !== undefined}
        onClose={() => setRemoving(undefined)}
        title={t("removePasskey.title", { passkey: removing?.name ?? "" })}
        text={t("removePasskey.text")}
        yes={t("removePasskey.yes")}
        onYes={() => removing && send(`${removing.id}/remove`)}
      />
    </Section>
  )
}

/** Everyone has this one, also who can't change anything about the box. */
export function AccountPage({ me, address, onChanged }: { me: Me; address?: string; onChanged: () => Promise<unknown> }) {
  const [current, setCurrent] = useState("")
  const [password, setPassword] = useState("")
  const [isSending, setIsSending] = useState(false)
  const [isDone, setIsDone] = useState(false)
  const { problem, isWaiting, show, clear } = useProblem()
  const submit = (e: FormEvent) => {
    e.preventDefault()
    setIsSending(true)
    setIsDone(false)
    clear()
    post<Proof>("password", { current, password } satisfies NewPassword)
      .then((proof) => {
        keepProof(proof)
        setIsDone(true)
        setCurrent("")
        setPassword("")
      })
      .catch((cause) => show(ownPassword(cause)))
      .finally(() => setIsSending(false))
  }
  return (
    <div>
      <Back href={links.settings}>{t("settings.title")}</Back>
      <div className="space-y-12">
        <div className="space-y-1">
          <Title>{t("account.title")}</Title>
          <p>{t("account.name", { name: me.name, role: roleName(me.role) })}</p>
        </div>
        <OwnName name={me.name} onChanged={onChanged} />
        <Passkeys address={address} onChanged={onChanged} />
        <Section title={t("password.title")}>
          <p className="text-muted-foreground">{t("password.text")}</p>
          <form className="max-w-sm space-y-4" onSubmit={submit}>
            <input type="text" name="username" autoComplete="username" value={me.name} readOnly hidden />
            <Password kind="current-password" label={t("password.current")} value={current} set={setCurrent} />
            <Password kind="new-password" label={t("password.new")} value={password} set={setPassword} />
            <Problem>{problem}</Problem>
            <Button type="submit" disabled={isSending || isWaiting || !current || password.length < MIN_PASSWORD}>
              {t("password.yes")}
            </Button>
            {isDone && <p role="status">{t("password.done")}</p>}
          </form>
        </Section>
      </div>
    </div>
  )
}
