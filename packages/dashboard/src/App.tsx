import { Search, X } from "lucide-react"
import { type ReactNode, startTransition, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Tooltip } from "@/components/ui/tooltip"
import { ApiError, get, post } from "@/lib/api"
import { isHere } from "@/lib/app"
import { GRAPH_TITLES } from "@/lib/metrics"
import { may } from "@/lib/people"
import { settingsFor } from "@/lib/settings"
import { SettingsIcon } from "@/lib/icons"
import { graphIn, links, pageOf, useRoute } from "@/lib/route"
import { boxNameOf, t } from "@/lib/text"
import { type BoxInfo, type Busy, type Look, type MetricsRange, NOTICE_NEEDS, noticesOf, type Session } from "@erf/contract/request.ts"
import { reloadTheme } from "@/lib/look"
import { type Act, AppPage, type Before } from "./AppPage.tsx"
import { Backups } from "./Backups.tsx"
import { BackupSetup } from "./BackupSetup.tsx"
import { Connected } from "./Connected.tsx"
import { Devices } from "./Devices.tsx"
import { DrivePage, Drives } from "./Drives.tsx"
import { AddFolder, FolderPage, Folders, GiveFolder } from "./Folders.tsx"
import { History } from "./History.tsx"
import { Home } from "./Home.tsx"
import { HomeDns } from "./HomeDns.tsx"
import { LookPage } from "./LookPage.tsx"
import { AddWifi, ChangeAddress, Network } from "./Network.tsx"
import { NoticesMenu } from "./Notices.tsx"
import { Palette, type PaletteMode } from "./Palette.tsx"
import { Mark, Offline, Title } from "./parts.tsx"
import { AddPerson, People, PersonPage } from "./People.tsx"
import { RecoverySheetPage } from "./RecoverySheetPage.tsx"
import { Address } from "./Address.tsx"
import { Remote } from "./Remote.tsx"
import { About, ModePage, SettingsFrame } from "./Settings.tsx"
import { AccountPage, AppRefused, type AppRequest, AskPassword, BackToApp, FirstAdminPage, InvitePage, SignInPage } from "./SignIn.tsx"
import { Space } from "./Space.tsx"
import { TimeZone } from "./TimeZone.tsx"
import { Updates } from "./Updates.tsx"
import { Usage } from "./Usage.tsx"
import { UsageGraph } from "./UsageGraph.tsx"
import { UserMenu } from "./UserMenu.tsx"

const PLACES = [
  { place: "home", link: links.home },
  { place: "usage", link: links.usage },
] as const
type Place = (typeof PLACES)[number]["place"] | "settings"

type HeaderProps = { box?: BoxInfo; boxName: string; place?: Place; search: () => void; onSignedOut: () => void; children: ReactNode }

function Header({ box, boxName, place, search, onSignedOut, children }: HeaderProps) {
  const places = box ? PLACES : []
  return (
    <header className="border-b print:hidden">
      <div className="mx-auto flex h-15 max-w-5xl items-center gap-2 px-4 sm:gap-3 sm:px-6">
        <a href={links.home} className="mr-auto flex min-w-0 items-center gap-2.5 rounded-md font-medium">
          <Mark />
          <span className="truncate max-[27rem]:sr-only">{boxName}</span>
        </a>
        <nav aria-label={t("nav.label")} className="flex gap-0.5">
          {places.map((one) => (
            <a
              key={one.place}
              href={one.link}
              aria-current={one.place === place ? "page" : undefined}
              className="rounded-md px-2 py-1.5 text-sm font-medium whitespace-nowrap text-muted-foreground hover:text-foreground aria-[current]:bg-muted aria-[current]:text-foreground sm:px-3"
            >
              {t(`nav.${one.place}`)}
            </a>
          ))}
        </nav>
        {box && (
          <Tooltip text={SEARCH} side="bottom">
            <Button variant="ghost" size="icon" className="max-sm:-mx-1.5" aria-label={SEARCH} onClick={search}>
              <Search />
            </Button>
          </Tooltip>
        )}
        {children}
        {box?.me && <UserMenu me={box.me} onSignedOut={onSignedOut} />}
        {box && !box.me && (
          <Tooltip text={t("nav.settings")} side="bottom">
            <Button asChild variant="ghost" size="icon" aria-label={t("nav.settings")}>
              <a href={links.settings} aria-current={place === "settings" ? "page" : undefined}>
                <SettingsIcon />
              </a>
            </Button>
          </Tooltip>
        )}
      </div>
    </header>
  )
}

const isMac = /Mac|iPhone|iPad/.test(navigator.userAgent)
const SEARCH = `${t("palette.title")} (${isMac ? "⌘K" : "Ctrl K"})`

/** For what happened after a click, wherever on the page that was. */
function Problem({ text, onHide }: { text: string; onHide: () => void }) {
  return (
    <div
      className="fixed inset-x-4 bottom-4 z-40 mx-auto flex max-w-md items-start gap-2 rounded-xl border bg-popover py-3 pr-2 pl-4 shadow-lg"
      role="alert"
    >
      <p className="grow py-1.5">{text}</p>
      <Button variant="ghost" size="icon" aria-label={t("hide")} onClick={onHide}>
        <X />
      </Button>
    </div>
  )
}

/** What is worth a movement when it changes. The rest is numbers, every second or three. */
const shapeOf = (box: BoxInfo) =>
  JSON.stringify([
    Object.entries(box.apps).map(([id, app]) => isHere(app) && [id, app.busy?.action, app.busy?.queued, app.enabled, app.running, app.healthy]),
    (box.notices ?? noticesOf(box)).map(({ id }) => id),
  ])

type SignedIn = Extract<Session, { state: "signed-in" }>

function Dashboard({ session, onSignedOut }: { session: SignedIn; onSignedOut: () => void }) {
  const [loaded, setLoaded] = useState<BoxInfo>()
  const [isOffline, setIsOffline] = useState(false)
  const [problem, setProblem] = useState<string>()
  const [changes, setChanges] = useState<Record<string, Before>>({})
  const [palette, setPalette] = useState<PaletteMode | null>(null)
  const [range, setRange] = useState<MetricsRange>("day")
  /** Until the box has it: what it says meanwhile can be from before. */
  const [newOrder, setNewOrder] = useState<string[]>()
  /** The same, by app. */
  const [started, setStarted] = useState<Record<string, Busy>>({})
  const box = useMemo(() => {
    if (!loaded) return undefined
    const apps = Object.entries(loaded.apps).map(([id, app]) => [id, started[id] ? { ...app, busy: started[id] } : app] as const)
    return { ...loaded, apps: Object.fromEntries(apps) }
  }, [loaded, started])
  const route = useRoute()
  const boxName = boxNameOf({ ...session, ...box?.look })

  const lastShape = useRef<string>(undefined)
  const lastVersion = useRef<string>(undefined)
  const refresh = useCallback(
    () =>
      get<BoxInfo>("apps").then(
        (loaded) => {
          // This page is still that of the version before.
          const { version } = loaded.platform ?? {}
          if (lastVersion.current !== undefined && lastVersion.current !== version) location.reload()
          lastVersion.current = version
          const shape = shapeOf(loaded)
          // What moves is drawn over everything else, also over a dialog.
          const isCovered = document.querySelector("[role=dialog], [role=alertdialog], [role=menu]") !== null
          const isMoving = lastShape.current !== undefined && lastShape.current !== shape && !isCovered
          lastShape.current = shape
          if (isMoving) startTransition(() => setLoaded(loaded))
          else setLoaded(loaded)
          setIsOffline(false)
        },
        (cause) => (cause instanceof ApiError && cause.status === 401 ? onSignedOut() : setIsOffline(true)),
      ),
    [onSignedOut],
  )

  const anyBusy = Object.values(box?.apps ?? {}).some((app) => app.busy)
  useEffect(() => {
    void refresh()
    const timer = setInterval(() => document.hidden || void refresh(), anyBusy ? 1000 : 3000)
    return () => clearInterval(timer)
  }, [refresh, anyBusy])

  const color = box?.look?.color
  const lastColor = useRef<typeof color>(undefined)
  useEffect(() => {
    if (lastColor.current !== undefined && lastColor.current !== color) reloadTheme()
    lastColor.current = color
  }, [color])

  const hasNoTimeZone = box?.timeZone?.name === null && may(box, "settings.manage")
  useEffect(() => {
    const { timeZone } = Intl.DateTimeFormat().resolvedOptions()
    // What a browser also says that hides where it is.
    if (hasNoTimeZone && timeZone !== "UTC") post("time-zone", { timeZone, isFirst: true }).catch(() => {})
  }, [hasNoTimeZone])

  const lastRoute = useRef(route)
  // Before the browser looks where things are on the new page.
  useLayoutEffect(() => {
    const isSamePage = pageOf(lastRoute.current) === pageOf(route)
    lastRoute.current = route
    if (isSamePage) return
    window.scrollTo(0, 0)
    // Below the name of an app there can be a page with a title of its own.
    ;[...document.querySelectorAll("h1")].at(-1)?.focus()
  }, [route])

  useEffect(() => {
    const onHashChange = () => setProblem(undefined)
    window.addEventListener("hashchange", onHashChange)
    return () => window.removeEventListener("hashchange", onHashChange)
  }, [])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "k" || !(isMac ? e.metaKey : e.ctrlKey) || e.shiftKey || e.altKey) return
      e.preventDefault()
      setPalette((open) => (open ? null : "all"))
    }
    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [])

  const send = (path: string, body?: Record<string, unknown>, failed?: string) => {
    setProblem(undefined)
    return post(path, body)
      .then(
        () => true,
        (cause: Error) => {
          setProblem([failed, cause.message].filter(Boolean).join(" "))
          return false
        },
      )
      .finally(refresh)
  }
  const act: Act = (id, action, body = {}) => {
    const app = box?.apps[id]
    if (!box || !app) return Promise.resolve(false)
    // Shown as busy at once, so that a second click does nothing. Of an update the page tells each step, so it begins at the first.
    setStarted((all) => ({ ...all, [id]: { action, queued: action === "update" } }))
    return send(`apps/${id}/${action}`, body, t(`cant.${action}`, { app: app.name })).finally(() =>
      // Not before what `refresh` got, which can be in a transition too.
      startTransition(() => setStarted((all) => Object.fromEntries(Object.entries(all).filter(([one]) => one !== id)))),
    )
  }

  const arrange = (order: string[]) => {
    setNewOrder(order)
    void send("me/app-order", { order }, t("cant.order")).then(() => setNewOrder((now) => (now === order ? undefined : now)))
  }

  const dismiss = (id: string) => void send(`notices/${id}/dismiss`)

  const [first, second = "", third, fourth, fifth] = route.split("/").slice(1)
  const app = first === "apps" && box && Object.hasOwn(box.apps, second) ? box.apps[second] : undefined
  const settings = box ? settingsFor(box) : []
  // Anything else, also an address from someone who may do more, is Home.
  const isUsage = first === "usage"
  const graph = graphIn(route)
  const isSettings = first === "settings"
  const isHome = !app && !isUsage && !isSettings
  const place: Place | undefined = isUsage ? "usage" : isSettings ? "settings" : isHome || app ? "home" : undefined
  const all = box ? (box.notices ?? noticesOf(box)) : []
  const notices = all.filter(({ kind }) => box && may(box, NOTICE_NEEDS[kind]))
  const needsAdmin = all.some((notice) => notice.level !== "info" && !notices.includes(notice))

  const setting = (id: string, box: BoxInfo) => {
    switch (id) {
      case "account":
        return box.me && <AccountPage me={box.me} address={session.address} onChanged={refresh} />
      case "my-devices":
        return <Devices key="mine" isMine box={box} boxName={boxName} send={send} />
      case "connected":
        return <Connected box={box} boxName={boxName} send={send} />
      case "mode":
        return <ModePage />
      case "people":
        if (third === "add") return <AddPerson box={box} boxName={boxName} />
        if (third) return <PersonPage key={third} id={third} box={box} boxName={boxName} send={send} />
        return <People box={box} boxName={boxName} send={send} />
      case "devices":
        return <Devices key="all" box={box} boxName={boxName} send={send} />
      case "backups":
        if (third === "add") return <BackupSetup key="add" boxName={boxName} />
        if (third === "place") return <BackupSetup key={fourth} boxName={boxName} name={fourth} />
        if (third === "sheet" && may(box, "backups.code")) return <RecoverySheetPage hostName={box.hostName} boxName={boxName} />
        return <Backups box={box} boxName={boxName} send={send} />
      case "history":
        return <History box={box} boxName={boxName} />
      case "address":
        return <Address hostName={box.hostName} boxName={boxName} />
      case "home-dns":
        return <HomeDns boxName={boxName} send={send} />
      case "remote":
        return <Remote box={box} boxName={boxName} send={send} />
      case "network":
        if (third === "wifi") return <AddWifi boxName={boxName} wanted={fourth ? decodeURIComponent(fourth) : undefined} />
        if (third === "address") return <ChangeAddress box={box} boxName={boxName} />
        return <Network box={box} boxName={boxName} send={send} />
      case "updates":
        return box.updates && <Updates updates={box.updates} box={box} boxName={boxName} send={send} />
      case "folders":
        if (third === "add") return <AddFolder key={fourth} box={box} boxName={boxName} drive={fourth} />
        if (third && fourth === "give") return <GiveFolder key={third} id={third} box={box} boxName={boxName} send={send} />
        if (third) return <FolderPage key={third} id={third} box={box} boxName={boxName} send={send} />
        return <Folders box={box} send={send} />
      case "drives":
        if (third) return <DrivePage key={third} wanted={third} box={box} boxName={boxName} send={send} />
        return <Drives box={box} boxName={boxName} />
      case "space":
        return <Space box={box} boxName={boxName} act={act} />
      case "look": {
        const save = (change: Partial<Look>) => send("look", change, t("cant.look"))
        return box.look && <LookPage look={box.look} hostName={session.hostName} save={save} />
      }
      case "time-zone":
        return box.timeZone && <TimeZone timeZone={box.timeZone} save={(timeZone) => send("time-zone", { timeZone }, t("cant.timeZone"))} />
      default:
        return <About box={box} />
    }
  }

  const page = () => {
    if (!box) return isOffline ? <Offline boxName={boxName} /> : <p role="status" className="late">{t("loading")}</p>
    if (app) {
      return (
        <AppPage
          key={second}
          id={second}
          app={app}
          notices={notices}
          box={box}
          boxName={boxName}
          act={act}
          send={send}
          dismiss={dismiss}
          change={changes[second] ?? {}}
          setChange={(change) => setChanges({ ...changes, [second]: change })}
          range={range}
          setRange={setRange}
          tab={third}
          part={fourth}
          folder={fifth && decodeURIComponent(fifth)}
        />
      )
    }
    if (graph) return <UsageGraph {...graph} box={box} boxName={boxName} setRange={setRange} />
    if (isUsage) return <Usage box={box} boxName={boxName} range={range} setRange={setRange} />
    if (isSettings) {
      return (
        <SettingsFrame label={t("settings.title")} title={<Title>{t("settings.title")}</Title>} pages={settings} current={second}>
          {(id) => setting(id, box)}
        </SettingsFrame>
      )
    }
    return <Home box={box} boxName={boxName} isOffline={isOffline} order={newOrder ?? box.appOrder} arrange={arrange} act={act} add={() => setPalette("add")} />
  }

  const placeTitle = app?.name ?? (graph && t(GRAPH_TITLES[graph.kind])) ?? settings.find(({ id }) => isSettings && id === second)?.title ?? (place && t(`nav.${place}`))
  return (
    <>
      <title>{isHome ? boxName : `${placeTitle} · ${boxName}`}</title>
      <Header box={box} boxName={boxName} place={place} search={() => setPalette("all")} onSignedOut={onSignedOut}>
        {box && <NoticesMenu notices={notices} needsAdmin={needsAdmin} box={box} boxName={boxName} dismiss={dismiss} />}
      </Header>
      <main className="mx-auto max-w-5xl px-4 pt-7 pb-24 sm:px-6 sm:pt-10">
        {!isHome && box && isOffline && (
          <div className="mb-10 max-w-2xl rounded-lg bg-destructive-soft px-5 py-4" role="alert">
            <p className="font-medium">{t("offline.title", { box: boxName })}</p>
            <p>{t(box.updates?.installing ? "offline.updating" : "offline.text", { box: boxName })}</p>
          </div>
        )}
        <div key={!box ? "loading" : app ? second : place}>{page()}</div>
      </main>
      {box && <Palette box={box} mode={palette} onClose={() => setPalette(null)} />}
      {box?.me && <AskPassword me={box.me} />}
      {problem && <Problem text={problem} onHide={() => setProblem(undefined)} />}
    </>
  )
}

/** What an app asked, when the box sent someone here to sign in for it. It stays in the address until they go back. */
const appRequest = ((): AppRequest | undefined => {
  const params = new URLSearchParams(location.search)
  if (params.has("sig")) return { path: "continue", body: { query: location.search.slice(1) } }
  // The box's sign-in is in front of that app.
  const door = params.get("door")
  return door ? { path: `apps/${encodeURIComponent(door)}/open`, body: { to: params.get("to") ?? "/" } } : undefined
})()
/** Or why the box refuses it. */
const appError = new URLSearchParams(location.search).get("error")

export default function App() {
  const [session, setSession] = useState<Session>()
  // The box refused this device though the session looks fine: an app on another port can plant a cookie that does that.
  // Signing in helps, so show that instead of asking for the session again and again.
  const [isRefused, setIsRefused] = useState(false)
  const [isOffline, setIsOffline] = useState(false)
  const refresh = useCallback(
    () =>
      get<Session>("session").then(
        (loaded) => {
          setSession(loaded)
          if (loaded.state === "signed-out") setIsRefused(false)
          setIsOffline(false)
        },
        () => setIsOffline(true),
      ),
    [],
  )

  const onSignedOut = useCallback(() => {
    setIsRefused(true)
    void refresh()
  }, [refresh])
  const onSignedIn = () => refresh().then(() => setIsRefused(false))

  const isSignedIn = session?.state === "signed-in" && !isRefused
  useEffect(() => {
    void refresh()
    if (isSignedIn) return
    // For when the box comes back, or someone becomes the first Admin on another device.
    const timer = setInterval(() => document.hidden || void refresh(), 5000)
    return () => clearInterval(timer)
  }, [refresh, isSignedIn])

  const address = session?.address
  useEffect(() => {
    if (!address || location.protocol === "https:") return
    // Only if this browser gets there: the name can be unknown here, or the certificate over.
    fetch(`https://${address}/`, { mode: "no-cors" }).then(
      () => location.replace(`https://${address}/${location.search}${location.hash}`),
      () => {},
    )
  }, [address])

  const [first, second = ""] = useRoute().split("/").slice(1)
  if (session && appError !== null) return <AppRefused box={boxNameOf(session)} reason={appError} />
  if (session) {
    // Also for who is signed in: an invite can be someone else's, on the same computer.
    const isInvite = first === "invite"
    if (isSignedIn && !isInvite && appRequest !== undefined) {
      return <BackToApp session={session} asked={appRequest} onSignedOut={onSignedOut} onSignedIn={onSignedIn} />
    }
    if (isSignedIn && !isInvite) return <Dashboard key={session.me?.id} session={session} onSignedOut={onSignedOut} />
    return (
      <>
        {/* Above it, not instead of it: someone may be typing. */}
        {isOffline && (
          <p className="px-6 pt-6 text-center text-destructive" role="alert">
            {t("offline.title", { box: boxNameOf(session) })}. {t("offline.trying")}
          </p>
        )}
        {isInvite ? (
          <InvitePage key={second} session={session} code={decodeURIComponent(second)} onSignedIn={onSignedIn} />
        ) : session.state === "signed-out" && session.isNew ? (
          <FirstAdminPage session={session} onSignedIn={onSignedIn} />
        ) : (
          <SignInPage session={session} note={appRequest === undefined ? undefined : t("toApp.note")} onSignedIn={onSignedIn} />
        )}
      </>
    )
  }
  if (!isOffline) return null
  return (
    <main className="mx-auto flex min-h-svh max-w-sm flex-col justify-center px-6">
      <title>{t("offline.title", { box: t("offline.box") })}</title>
      <Offline boxName={t("offline.box")} />
    </main>
  )
}
