import { LoaderCircle } from "lucide-react"
import { useCallback, useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { formatCode, post } from "@/lib/api"
import type { JoinAnswer, JoinStatus, Session } from "../../server/request.ts"

type Unpaired = Exclude<Session, { state: "paired" }>

const kinds: [RegExp, string][] = [
  [/iPhone/, "iPhone"],
  [/iPad/, "iPad"],
  [/Android/, "Android phone"],
  [/Macintosh/, "Mac"],
  [/Windows/, "Windows computer"],
]
const guessName = () => kinds.find(([pattern]) => pattern.test(navigator.userAgent))?.[1] ?? "Computer"

function Waiting({ code, onUseCode }: { code: string; onUseCode: () => void }) {
  return (
    <>
      <h1 className="text-lg font-medium tracking-tight">Now say yes on another device</h1>
      <p className="text-sm text-muted-foreground">
        Open this page on a phone or computer that is already connected. It asks about this device and shows a code. Only
        say yes if it is the same as this one:
      </p>
      <p className="rounded-lg border py-6 text-center font-mono text-4xl tracking-wider">{formatCode(code)}</p>
      <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
        <LoaderCircle className="size-4 animate-spin" />
        Waiting…
      </p>
      <Button variant="link" className="px-0 text-muted-foreground" onClick={onUseCode}>
        I have a code to type instead
      </Button>
    </>
  )
}

type ConnectProps = { session: Unpaired; onConnected: () => Promise<void>; onAsked: (join: JoinAnswer) => void; wasRefused: boolean }

function Connect({ session, onConnected, onAsked, wasRefused }: ConnectProps) {
  const [name, setName] = useState(guessName)
  const [person, setPerson] = useState("")
  const [code, setCode] = useState("")
  const [error, setError] = useState<string>()
  const [sending, setSending] = useState(false)

  const send = <T,>(path: string, body: Record<string, string>, onDone: (answer: T) => unknown) => {
    setSending(true)
    setError(undefined)
    post<T>(path, body)
      .then(onDone)
      .catch((cause: Error) => setError(cause.message))
      .finally(() => setSending(false))
  }

  return (
    <>
      <h1 className="text-lg font-medium tracking-tight">Connect this device to {session.hostName}</h1>
      <label className="block space-y-2 text-sm">
        <span className="block">What should this device be called?</span>
        <Input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
      </label>
      <form
        className="space-y-2 text-sm"
        onSubmit={(e) => {
          e.preventDefault()
          send("claim", { code, name, person }, onConnected)
        }}
      >
        <label className="block space-y-2">
          <span className="block">Your name</span>
          <Input value={person} maxLength={40} autoComplete="given-name" onChange={(e) => setPerson(e.target.value)} />
        </label>
        <label htmlFor="code" className="block">The code you were given</label>
        <div className="flex gap-2">
          <Input
            id="code"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            placeholder="XXXX-XXXX"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            className="font-mono uppercase"
          />
          <Button type="submit" disabled={sending || !code.trim() || !name.trim() || !person.trim()}>
            Connect
          </Button>
        </div>
      </form>
      {session.canAsk && (
        <div className="space-y-2 text-sm">
          <p>No code? An admin who is already connected can let you in.</p>
          <Button
            variant="outline"
            className="w-full"
            disabled={sending || !name.trim()}
            onClick={() => send("join", { name }, onAsked)}
          >
            Ask to be let in
          </Button>
        </div>
      )}
      {(error || wasRefused) && (
        <p className="text-sm text-red-400" role="alert">
          {error ?? "Nobody let this device in"}.
        </p>
      )}
      <p className="border-t pt-4 text-xs text-muted-foreground">
        No code, and no other device that is connected? Plug a screen and a keyboard into {session.hostName}, type{" "}
        <span className="font-mono text-foreground">code</span> and press Enter. The screen then shows one.
      </p>
      {location.hostname !== `${session.hostName}.local` && (
        <p className="text-xs text-muted-foreground">
          Connected this device before? It may only be known at{" "}
          <a className="underline" href={`http://${session.hostName}.local/`}>
            {session.hostName}.local
          </a>
          .
        </p>
      )}
    </>
  )
}

// For a reload while waiting. Not in a cookie: apps on other ports can set those, and so make this page show the code of
// another device.
const KEY = "join"
const storedJoin = (): JoinAnswer | undefined => JSON.parse(sessionStorage.getItem(KEY) ?? "null") ?? undefined

/** What a device that is not connected gets to see. */
export default function Pairing({ session, refresh }: { session: Unpaired; refresh: () => Promise<void> }) {
  const [join, setJoin] = useState(storedJoin)
  const [useCode, setUseCode] = useState(false)
  const [wasRefused, setWasRefused] = useState(false)
  const onConnected = useCallback(() => {
    sessionStorage.removeItem(KEY)
    return refresh()
  }, [refresh])

  useEffect(() => {
    if (!join) return sessionStorage.removeItem(KEY)
    sessionStorage.setItem(KEY, JSON.stringify(join))
    let isStopped = false
    let timer: number
    // One after the other: the yes is only told once.
    const poll = async () => {
      // `App` shows it when the box can't be reached.
      const { state } = await post<JoinStatus>("join/status", { secret: join.secret }).catch(() => ({ state: "waiting" }))
      if (isStopped) return
      if (state === "paired") await onConnected()
      else if (state === "refused") {
        setJoin(undefined)
        setWasRefused(true)
      } else timer = window.setTimeout(poll, 2000)
    }
    timer = window.setTimeout(poll, 0)
    return () => {
      isStopped = true
      clearTimeout(timer)
    }
  }, [join, onConnected])

  return (
    <main className="mx-auto flex min-h-svh max-w-sm flex-col justify-center gap-6 px-6 py-12">
      <title>{session.hostName}</title>
      {join && !useCode ? (
        <Waiting code={join.code} onUseCode={() => setUseCode(true)} />
      ) : (
        <Connect
          session={session}
          onConnected={onConnected}
          onAsked={(asked) => {
            setJoin(asked)
            setUseCode(false)
            setWasRefused(false)
          }}
          wasRefused={wasRefused}
        />
      )}
    </main>
  )
}
