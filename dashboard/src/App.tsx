import { EllipsisVertical, LoaderCircle, Play, RotateCw, Settings, Square, Trash2, X } from "lucide-react"
import { useCallback, useEffect, useRef, useState } from "react"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Card, CardDescription, CardTitle } from "@/components/ui/card"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { ApiError, get, post } from "@/lib/api"
import { cn } from "@/lib/utils"
import type { Action, AppInfo, BoxInfo, Permission, Session } from "../../server/request.ts"
import { ChangePassword, Devices } from "./Devices.tsx"
import SignIn from "./SignIn.tsx"

type Failure = NonNullable<AppInfo["failure"]>
type AnyAction = Action | "restart"
type Act = (id: string, action: AnyAction) => void
type May = (permission: Permission) => boolean

const doing: Record<AnyAction, string> = {
  install: "Installing…",
  remove: "Removing…",
  start: "Starting…",
  stop: "Stopping…",
  restart: "Restarting…",
}

const appUrl = (app: AppInfo) => `http://${location.hostname}:${app.port}${app.path}`

const formatTime = (seconds: number) =>
  new Date(seconds * 1000).toLocaleString([], { dateStyle: "medium", timeStyle: "short" })

const formatBytes = (bytes: number) => {
  const units = ["KB", "MB", "GB", "TB"]
  const exponent = Math.min(units.length, Math.max(1, Math.floor(Math.log(Math.max(bytes, 1)) / Math.log(1024))))
  const value = bytes / 1024 ** exponent
  return `${value.toFixed(exponent > 2 && value < 10 ? 1 : 0)} ${units[exponent - 1]}`
}

function Mark() {
  return (
    <svg viewBox="0 0 32 32" className="size-6" aria-hidden>
      <rect width="32" height="32" rx="7" className="fill-foreground" />
      <path
        d="M9 19.5 16 12.5l7 7"
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="stroke-background"
      />
    </svg>
  )
}

function status(app: AppInfo) {
  if (app.busy) return { label: doing[app.busy.action], color: "animate-pulse bg-amber-500" }
  if (!app.running) return { label: "Stopped", color: "bg-neutral-600" }
  return app.healthy
    ? { label: "Running", color: "bg-emerald-500" }
    : { label: "Not responding", color: "bg-red-500" }
}

function StatusDot({ app }: { app: AppInfo }) {
  const { label, color } = status(app)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="relative z-10 flex size-7 items-center justify-center" role="img" aria-label={label}>
          <span className={cn("size-2 rounded-full", color)} />
        </span>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

function AppMenu({ id, app, act, may, onRemove }: { id: string; app: AppInfo; act: Act; may: May; onRemove: () => void }) {
  if (!may("apps.run") && !may("apps.remove") && !(app.running && may("apps.restart"))) return null
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          className="relative z-10 text-muted-foreground"
          disabled={app.busy !== null}
          aria-label={`Actions for ${app.name}`}
        >
          <EllipsisVertical />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-36">
        {app.running ? (
          <>
            {may("apps.restart") && (
              <DropdownMenuItem onSelect={() => act(id, "restart")}>
                <RotateCw /> Restart
              </DropdownMenuItem>
            )}
            {may("apps.run") && (
              <DropdownMenuItem onSelect={() => act(id, "stop")}>
                <Square /> Stop
              </DropdownMenuItem>
            )}
          </>
        ) : (
          may("apps.run") && (
            <DropdownMenuItem onSelect={() => act(id, "start")}>
              <Play /> Start
            </DropdownMenuItem>
          )
        )}
        {may("apps.remove") && (
          <DropdownMenuItem variant="destructive" onSelect={onRemove}>
            <Trash2 /> Remove…
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function Usage({ app }: { app: AppInfo }) {
  const parts = [
    !app.running && "Stopped",
    app.cpu !== null && `${Math.round(app.cpu * 100)}% CPU`,
    app.memory !== null && `${formatBytes(app.memory)} memory`,
    app.disk !== null && `${formatBytes(app.disk)} disk`,
  ].filter((part) => part !== false)
  return parts.join(" · ")
}

function FailureMessage({ id, app, failure }: { id: string; app: AppInfo; failure: Failure }) {
  const key = `dismissed:${id}`
  const [dismissed, setDismissed] = useState(() => Number(localStorage.getItem(key)))
  const recovered = app.healthy === true && !failure.reverted
  if (recovered || dismissed === failure.time) return null
  const dismiss = () => {
    localStorage.setItem(key, String(failure.time))
    setDismissed(failure.time)
  }
  return (
    <div className="flex items-start gap-1 text-xs text-red-400" role="alert">
      <p className="grow">
        Couldn’t {failure.action} it: {failure.reason}.{failure.reverted && " Everything is back to how it was."}{" "}
        <span className="text-muted-foreground">{formatTime(failure.time)}</span>
      </p>
      <Button
        variant="ghost"
        size="icon-xs"
        className="relative z-10 -mt-1 -mr-2 text-muted-foreground"
        onClick={dismiss}
        aria-label="Dismiss"
      >
        <X />
      </Button>
    </div>
  )
}

function Footer({ id, app }: { id: string; app: AppInfo }) {
  if (app.busy) {
    return (
      <p className="flex items-center gap-2 text-xs text-amber-500" role="status">
        <LoaderCircle className="size-3.5 animate-spin" />
        {app.busy.queued ? "Waiting for its turn…" : doing[app.busy.action]}
      </p>
    )
  }
  return (
    <div className="space-y-2">
      {app.failure && <FailureMessage id={id} app={app} failure={app.failure} />}
      <p className="font-mono text-xs text-muted-foreground">
        {app.enabled ? (
          <Usage app={app} />
        ) : (
          app.disk !== null && `${formatBytes(app.disk)} of data kept`
        )}
      </p>
    </div>
  )
}

function AppCard({ id, app, act, may, onRemove }: { id: string; app: AppInfo; act: Act; may: May; onRemove: () => void }) {
  const live = app.enabled && app.running
  return (
    <Card
      className={cn(
        "relative h-full gap-4 rounded-lg border px-5 py-5 ring-0 transition-colors has-[a:focus-visible]:ring-2 has-[a:focus-visible]:ring-ring",
        live ? "hover:border-foreground/25" : "border-dashed bg-transparent",
      )}
    >
      <div className="flex items-start justify-between">
        <img
          src={app.icon}
          alt=""
          className={cn("size-10 rounded-lg border bg-white/5 p-1.5", !live && "opacity-50 grayscale")}
        />
        {app.enabled ? (
          <div className="-mr-2 flex items-center">
            <StatusDot app={app} />
            <AppMenu id={id} app={app} act={act} may={may} onRemove={onRemove} />
          </div>
        ) : (
          may("apps.install") && (
            <Button variant="outline" size="sm" disabled={app.busy !== null} onClick={() => act(id, "install")}>
              Install
            </Button>
          )
        )}
      </div>
      <div className={cn("space-y-1", !live && "opacity-60")}>
        <CardTitle className="text-sm tracking-tight">
          {live ? (
            // Stretched over the card; the controls sit above it.
            <a href={appUrl(app)} className="outline-none after:absolute after:inset-0">
              {app.name}
            </a>
          ) : (
            app.name
          )}
        </CardTitle>
        <CardDescription>{app.description}</CardDescription>
      </div>
      <div className="mt-auto">
        <Footer id={id} app={app} />
      </div>
    </Card>
  )
}

function RemoveDialog({ app, onClose, onConfirm }: { app?: AppInfo; onClose: () => void; onConfirm: () => void }) {
  return (
    <AlertDialog open={app !== undefined} onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Remove {app?.name}?</AlertDialogTitle>
          <AlertDialogDescription>
            Its data is kept{app?.disk != null && ` (${formatBytes(app.disk)})`}. Install it again to continue where you
            left off.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onConfirm}>
            Remove
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-4">
      <h2 className="text-sm font-medium text-muted-foreground">{title}</h2>
      {children}
    </section>
  )
}

function Dashboard({ onSignedOut }: { onSignedOut: () => void }) {
  const [inSettings, setInSettings] = useState(false)
  const [query, setQuery] = useState("")
  const [box, setBox] = useState<BoxInfo>()
  const [offline, setOffline] = useState(false)
  const [error, setError] = useState<string>()
  const [removing, setRemoving] = useState<string>()
  const searchRef = useRef<HTMLInputElement>(null)

  const refresh = useCallback(
    () =>
      get<BoxInfo>("apps").then(
        (loaded) => {
          setBox(loaded)
          setOffline(false)
        },
        (cause) => (cause instanceof ApiError && cause.status === 401 ? onSignedOut() : setOffline(true)),
      ),
    [onSignedOut],
  )

  const may: May = (permission) => box?.me?.permissions.includes(permission) ?? false

  const anyBusy = Object.values(box?.apps ?? {}).some((app) => app.busy)
  useEffect(() => {
    void refresh()
    const timer = setInterval(() => document.hidden || void refresh(), anyBusy ? 1000 : 3000)
    return () => clearInterval(timer)
  }, [refresh, anyBusy])

  const send = (path: string, body?: Record<string, unknown>, failed = "That didn’t work") => {
    setError(undefined)
    post(path, body)
      .catch((cause: Error) => setError(`${failed}: ${cause.message}.`))
      .finally(refresh)
  }
  const act: Act = (id, action) => send(`apps/${id}/${action}`, {}, `Couldn’t ${action} ${box?.apps[id]?.name}`)

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "/" || document.activeElement instanceof HTMLInputElement) return
      e.preventDefault()
      searchRef.current?.focus()
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [])

  const q = query.trim().toLowerCase()
  const visible = Object.entries(box?.apps ?? {}).filter(
    ([, app]) => app.name.toLowerCase().includes(q) || app.description.toLowerCase().includes(q),
  )
  const installed = visible.filter(([, app]) => app.enabled)
  const available = visible.filter(([, app]) => !app.enabled)

  const cards = (apps: [string, AppInfo][]) => (
    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
      {apps.map(([id, app]) => (
        <AppCard key={id} id={id} app={app} act={act} may={may} onRemove={() => setRemoving(id)} />
      ))}
    </div>
  )

  return (
    <div className="min-h-svh">
      {box && <title>{box.hostName}</title>}
      <header className="sticky top-0 z-10 border-b bg-background/80 backdrop-blur">
        <div className="mx-auto flex h-16 max-w-5xl items-center justify-between gap-4 px-6">
          <div className="flex shrink-0 items-center gap-3 text-sm">
            <Mark />
            <span className="font-medium">{box?.hostName}</span>
          </div>
          <div className="flex w-full min-w-0 max-w-72 items-center justify-end gap-2">
            {!inSettings && (
              <div className="relative w-full min-w-0">
                <Input
                  ref={searchRef}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={(e) => e.key === "Escape" && e.currentTarget.blur()}
                  placeholder="Search apps…"
                  className="pr-8"
                />
                <kbd className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 rounded border px-1.5 font-mono text-[10px] text-muted-foreground">
                  /
                </kbd>
              </div>
            )}
            {may("devices.own") && (
              <Button
                variant="ghost"
                size="icon"
                aria-label={inSettings ? "Close settings" : "Settings"}
                onClick={() => setInSettings(!inSettings)}
              >
                {inSettings ? <X /> : <Settings />}
              </Button>
            )}
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-14 px-6 py-12">
        {(offline || error) && (
          <p className="rounded-lg border border-red-500/40 px-5 py-3 text-sm text-red-400" role="alert">
            {offline ? `Can’t reach ${box?.hostName ?? "the box"}. Trying again…` : error}
          </p>
        )}
        {box?.stuck && (
          <p className="rounded-lg border border-amber-500/40 px-5 py-3 text-sm text-amber-500" role="alert">
            Undoing a change on {box.hostName} hasn’t worked yet, so other changes have to wait. It keeps trying; switching
            the box off and on again can help. If this message stays, ask whoever set up the box.
          </p>
        )}
        {box?.full && (
          <p className="rounded-lg border border-amber-500/40 px-5 py-3 text-sm text-amber-500" role="alert">
            {box.hostName} is almost full, so changes may fail. Remove an app you don’t use to make space.
          </p>
        )}
        {inSettings && box && may("devices.own") ? (
          <>
            <Section title="Signed-in devices">
              <Devices hostName={box.hostName} version={box} send={send} />
            </Section>
            <Section title={`You: ${box.me?.name}`}>
              <ChangePassword />
              <Button variant="outline" onClick={() => void post("sign-out").finally(onSignedOut)}>
                Sign out
              </Button>
            </Section>
          </>
        ) : (
          <>
            <Section title="Apps">
              {installed.length > 0 ? (
                cards(installed)
              ) : (
                <p className="rounded-lg border border-dashed px-5 py-10 text-center text-sm text-muted-foreground">
                  {!box ? "Loading…" : q ? `No installed apps match “${query}”` : "No apps installed yet"}
                </p>
              )}
            </Section>
            {available.length > 0 && <Section title="Add an app">{cards(available)}</Section>}
          </>
        )}
      </main>

      <RemoveDialog
        app={removing === undefined ? undefined : box?.apps[removing]}
        onClose={() => setRemoving(undefined)}
        onConfirm={() => removing !== undefined && act(removing, "remove")}
      />
    </div>
  )
}

export default function App() {
  const [session, setSession] = useState<Session>()
  // The box refused this device though the session looks fine: an app on another port can plant a cookie that does that.
  // Signing in helps, so show that instead of asking for the session again and again.
  const [isRefused, setIsRefused] = useState(false)
  const [offline, setOffline] = useState(false)
  const refresh = useCallback(
    () =>
      get<Session>("session").then(
        (loaded) => {
          setSession(loaded)
          if (loaded.state === "signed-out") setIsRefused(false)
          setOffline(false)
        },
        () => setOffline(true),
      ),
    [],
  )

  const onSignedOut = useCallback(() => {
    setIsRefused(true)
    void refresh()
  }, [refresh])

  const isSignedIn = session?.state === "signed-in" && !isRefused
  useEffect(() => {
    void refresh()
    if (isSignedIn) return
    const timer = setInterval(() => document.hidden || void refresh(), 2000)
    return () => clearInterval(timer)
  }, [refresh, isSignedIn])

  if (isSignedIn) return <Dashboard onSignedOut={onSignedOut} />
  return (
    <>
      {offline && (
        <p className="px-6 pt-6 text-center text-sm text-red-400" role="alert">
          Can’t reach {session?.hostName ?? "the box"}. Trying again…
        </p>
      )}
      {session && (
        <SignIn
          session={session.state === "signed-out" ? session : { hostName: session.hostName, state: "signed-out", isNew: false }}
          refresh={() => refresh().then(() => setIsRefused(false))}
        />
      )}
    </>
  )
}
