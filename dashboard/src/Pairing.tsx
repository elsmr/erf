import { LoaderCircle } from "lucide-react"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { formatCode, post } from "@/lib/api"
import type { Session } from "../../server/request.ts"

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

type ConnectProps = { session: Unpaired; refresh: () => Promise<void>; onAsked: () => void; wasRefused: boolean }

function Connect({ session, refresh, onAsked, wasRefused }: ConnectProps) {
  const [name, setName] = useState(guessName)
  const [code, setCode] = useState("")
  const [error, setError] = useState<string>()
  const [sending, setSending] = useState(false)

  const send = (path: string, body: Record<string, string>, onDone = () => {}) => {
    setSending(true)
    setError(undefined)
    post(path, body)
      .then(refresh)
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
          send("claim", { code, name })
        }}
      >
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
          <Button type="submit" disabled={sending || !code.trim() || !name.trim()}>
            Connect
          </Button>
        </div>
      </form>
      {session.state === "new" && session.canAsk && (
        <div className="space-y-2 text-sm">
          <p>No code? Someone who is already connected can let you in.</p>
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

/** What a device that is not connected gets to see. */
export default function Pairing({ session, refresh }: { session: Unpaired; refresh: () => Promise<void> }) {
  const [useCode, setUseCode] = useState(false)
  const [asked, setAsked] = useState(false)
  return (
    <main className="mx-auto flex min-h-svh max-w-sm flex-col justify-center gap-6 px-6 py-12">
      <title>{session.hostName}</title>
      {session.state === "waiting" && !useCode ? (
        <Waiting code={session.code} onUseCode={() => setUseCode(true)} />
      ) : (
        <Connect
          session={session}
          refresh={refresh}
          onAsked={() => {
            setAsked(true)
            setUseCode(false)
          }}
          wasRefused={asked && session.state === "new"}
        />
      )}
    </main>
  )
}
