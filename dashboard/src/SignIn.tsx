import { type SyntheticEvent, useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { post } from "@/lib/api"
import { type CodeInfo, MIN_PASSWORD, type Session } from "../../server/request.ts"

type SignedOut = Extract<Session, { state: "signed-out" }>

const kinds: [RegExp, string][] = [
  [/iPhone/, "iPhone"],
  [/iPad/, "iPad"],
  [/Android/, "Android phone"],
  [/Macintosh/, "Mac"],
  [/Windows/, "Windows computer"],
]
const device = kinds.find(([pattern]) => pattern.test(navigator.userAgent))?.[1] ?? "Computer"

function Field({ label, ...input }: { label: string } & React.ComponentProps<typeof Input>) {
  return (
    <label className="block space-y-2 text-sm">
      <span className="block">{label}</span>
      <Input {...input} />
    </label>
  )
}

/** The same for all three forms. `work` rejects with what to show. */
function Form({ button, work, children }: { button: string; work: () => Promise<unknown>; children: React.ReactNode }) {
  const [error, setError] = useState<string>()
  const [isSending, setIsSending] = useState(false)
  const onSubmit = (e: SyntheticEvent) => {
    e.preventDefault()
    setIsSending(true)
    setError(undefined)
    work()
      .catch((cause: Error) => setError(cause.message))
      .finally(() => setIsSending(false))
  }
  return (
    <form className="space-y-4" onSubmit={onSubmit}>
      {children}
      {error && (
        <p className="text-sm text-red-400" role="alert">
          {error}.
        </p>
      )}
      <Button type="submit" className="w-full" disabled={isSending}>
        {button}
      </Button>
    </form>
  )
}

function SignInForm({ onSignedIn }: { onSignedIn: () => Promise<void> }) {
  const [name, setName] = useState("")
  const [password, setPassword] = useState("")
  return (
    <Form button="Sign in" work={() => post("sign-in", { name, password, device }).then(onSignedIn)}>
      <Field label="Name" autoComplete="username" required value={name} onChange={(e) => setName(e.target.value)} />
      <Field
        label="Password"
        type="password"
        autoComplete="current-password"
        required
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
    </Form>
  )
}

function CodeForm({ onFound }: { onFound: (code: string) => void }) {
  const [code, setCode] = useState("")
  return (
    <Form button="Continue" work={() => post<CodeInfo>("codes/look", { code }).then(() => onFound(code))}>
      <Field
        label="Your claim code"
        placeholder="XXXX-XXXX"
        autoComplete="off"
        autoCapitalize="characters"
        spellCheck={false}
        className="font-mono uppercase"
        required
        value={code}
        onChange={(e) => setCode(e.target.value)}
      />
    </Form>
  )
}

function PasswordForm({ code, onSignedIn }: { code: string; onSignedIn: () => Promise<void> }) {
  const [info, setInfo] = useState<CodeInfo>()
  const [error, setError] = useState<string>()
  const [name, setName] = useState("")
  const [password, setPassword] = useState("")
  const [isShown, setIsShown] = useState(false)
  useEffect(() => void post<CodeInfo>("codes/look", { code }).then(setInfo, (cause: Error) => setError(cause.message)), [code])
  if (error) return <p className="text-sm text-red-400" role="alert">{error}.</p>
  if (!info) return null
  const { person } = info
  return (
    <Form button="Sign in" work={() => post("codes/use", { code, password, device, ...(person === null && { name }) }).then(onSignedIn)}>
      <Field
        label="Name"
        autoComplete="username"
        required
        maxLength={40}
        readOnly={person !== null}
        value={person ?? name}
        onChange={(e) => setName(e.target.value)}
      />
      <Field
        label="Choose a password"
        type={isShown ? "text" : "password"}
        autoComplete="new-password"
        required
        minLength={MIN_PASSWORD}
        maxLength={128}
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={isShown} onChange={(e) => setIsShown(e.target.checked)} />
        Show it
      </label>
      <p className="text-xs text-muted-foreground">
        At least {MIN_PASSWORD} characters; a few words are fine. Take one that you don’t use anywhere else.
      </p>
    </Form>
  )
}

/** After the #, so that it isn't sent to the box or anyone else until it is used. */
const invited = () => location.hash.match(/^#\/invite\/([\w-]+)$/)?.[1]

/** What anyone gets to see. */
export default function SignIn({ session, refresh }: { session: SignedOut; refresh: () => Promise<void> }) {
  const [code, setCode] = useState(invited)
  const [hasCode, setHasCode] = useState(session.isNew)
  useEffect(() => {
    const onHashChange = () => setCode(invited())
    window.addEventListener("hashchange", onHashChange)
    return () => window.removeEventListener("hashchange", onHashChange)
  }, [])
  const onSignedIn = () => {
    history.replaceState(null, "", "/")
    return refresh()
  }
  return (
    <main className="mx-auto flex min-h-svh max-w-sm flex-col justify-center gap-6 px-6 py-12">
      <title>{session.hostName}</title>
      <h1 className="text-lg font-medium tracking-tight">
        {session.isNew ? `Set up ${session.hostName}` : `Sign in to ${session.hostName}`}
      </h1>
      {code ? (
        <PasswordForm key={code} code={code} onSignedIn={onSignedIn} />
      ) : hasCode ? (
        <CodeForm onFound={setCode} />
      ) : (
        <SignInForm onSignedIn={onSignedIn} />
      )}
      <p className="border-t pt-4 text-xs text-muted-foreground">
        {session.isNew ? "No claim code?" : "Forgot your password? An Admin can give you a new invite link. Nobody can?"} Plug
        a screen and a keyboard into {session.hostName}, type <span className="font-mono text-foreground">code</span> and
        press Enter.{" "}
        {!session.isNew && (
          <button type="button" className="underline" onClick={() => (setCode(undefined), setHasCode(!hasCode))}>
            {hasCode ? "Sign in with a password" : "I have a claim code"}
          </button>
        )}
      </p>
      {location.protocol === "http:" && (
        <p className="text-xs text-muted-foreground">
          This connection isn’t encrypted. Someone who listens in on your network could read what you type here.
        </p>
      )}
    </main>
  )
}
