import type { LucideIcon } from "lucide-react"
import { ChevronDown, Ellipsis, SquareArrowOutUpRight } from "lucide-react"
import { DropdownMenu } from "radix-ui"
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Tooltip } from "@/components/ui/tooltip"
import { ApiError, get, post } from "@/lib/api"
import { actionsFor, addressOf, appUrl, goneText, hasPage, hasSettings, isHere, isReady, lacksHttps, SETTINGS_NEED, stateText } from "@/lib/app"
import { useBackups } from "@/lib/backups"
import { useDrives } from "@/lib/drives"
import { type Chosen, nameOf, takeText, useFolders } from "@/lib/folders"
import { AboutIcon, BackupsIcon, DiskIcon, FolderIcon, InputsIcon, LogIcon, LookIcon, MemoryIcon, NetworkIcon, OverviewIcon, ProcessorIcon, RemoveIcon, SettingsIcon, TrafficIcon, UsbIcon, VariablesIcon } from "@/lib/icons"
import { missingIn, toSend } from "@/lib/inputs"
import { EVERYTHING, useLive } from "@/lib/live"
import { may } from "@/lib/people"
import { go, links } from "@/lib/route"
import type { Page } from "@/lib/settings"
import { levelsOfApp, useZoom } from "@/lib/share"
import { formatBytes, makersVersion, rich, sentence, t } from "@/lib/text"
import { useDestinations } from "@/lib/traffic"
import { cn } from "@/lib/utils"
import type { Access, AppAccount, AppDetail, AppInfo, BoxInfo, Busy, InputValues, LogPage, MetricsRange, NetworkChange, Notice, Permission, SharedFolder } from "@erf/contract/request.ts"
import { isPart, mergeChanges, reasonLine } from "@erf/contract/network.ts"
import { AppFolderPage, FoldersSection, MoreFolderPage } from "./AppFolders.tsx"
import { DevicesSection } from "./AppDevices.tsx"
import { InputsBefore, InputsSection } from "./AppInputs.tsx"
import { AppLog, Lines } from "./AppLog.tsx"
import { NetworkPage, NetworkSection } from "./AppNetwork.tsx"
import { TileSection } from "./AppTile.tsx"
import { VariablesSection } from "./AppVariables.tsx"
import { AppTraffic, Destinations } from "./AppTraffic.tsx"
import { AppBackupSection, Callout } from "./Backups.tsx"
import { Charts, RangeSwitch } from "./Chart.tsx"
import { Confirm } from "./Confirm.tsx"
import type { Send } from "./Devices.tsx"
import { BeforeInstalling, Installing } from "./Installing.tsx"
import { CopyField } from "./InviteLink.tsx"
import { Notices } from "./Notices.tsx"
import { AppIcon, Back, MenuContent, MenuItem, MenuLine, Section, StateLabel, Title, Waiting, WaitingRows } from "./parts.tsx"
import { SettingsFrame } from "./Settings.tsx"
import { Share } from "./Share.tsx"
import { DeleteData } from "./Space.tsx"
import { AppUpdates } from "./Updates.tsx"

/** Answers whether the box took it. */
export type Act = (id: string, action: Busy["action"], body?: Record<string, unknown>) => Promise<boolean>

/** What someone chose before installing. */
export type Before = NetworkChange & { folders?: Chosen }

type StateButtonProps = { app: AppInfo; box: BoxInfo; act: (action: "start" | "stop" | "restart") => void }

/** How the app is. When someone can do something about that now, it opens a menu with it. */
function StateButton({ app, box, act }: StateButtonProps) {
  const whole = useRef<HTMLDivElement>(null)
  const actions = actionsFor(app, box).filter(({ can }) => can === "now")
  return (
    <div ref={whole} role="group" aria-label={app.name} tabIndex={-1} className="flex min-w-0 rounded-md max-sm:flex-1">
      {/* Always here, or a change of it is not read out. */}
      <p role="status" className="sr-only">
        {t("home.wrong", { app: app.name, state: stateText(app) })}
      </p>
      {actions.length === 0 ? (
        <div aria-hidden className="flex h-(--control-height) items-center text-sm font-medium whitespace-nowrap sm:px-2">
          <StateLabel app={app} />
        </div>
      ) : (
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <Button variant="outline" className="aria-expanded:bg-accent max-sm:flex-1 max-sm:justify-between">
              <StateLabel app={app} />
              <ChevronDown aria-hidden />
            </Button>
          </DropdownMenu.Trigger>
          <MenuContent
            align="end"
            sideOffset={6}
            onCloseAutoFocus={(e) => {
              // The button is gone after most choices.
              e.preventDefault()
              const button = whole.current?.querySelector<HTMLElement>("[aria-haspopup]")
              ;(button ?? whole.current)?.focus()
            }}
          >
            {actions.map(({ action, Icon }) => (
              <MenuItem key={action} icon={Icon} text={t(`do.${action}`)} onSelect={() => act(action)} />
            ))}
          </MenuContent>
        </DropdownMenu.Root>
      )}
    </div>
  )
}

/** Its icon, which opens the app when it is there. */
function OpeningIcon({ app, className }: { app: AppInfo; className?: string }) {
  return (
    <div className={cn("relative shrink-0", className)}>
      <AppIcon app={app} isOff={app.enabled && !app.running && !app.busy} className="size-full" />
      {isReady(app) && (
        <a href={appUrl(app)} aria-label={t("app.openIt", { app: app.name })} className="group absolute inset-0 rounded-xl">
          <span className="grid size-full place-items-center bg-logo-dark/65 text-logo opacity-0 transition-opacity clip-squircle group-hover:opacity-100 group-focus-visible:opacity-100">
            <SquareArrowOutUpRight className="size-2/5" aria-hidden />
          </span>
          {/* Without hover, nothing else says that it opens. */}
          <span className="absolute -right-1.5 -bottom-1.5 rounded-full border border-input bg-background p-1 group-focus-visible:hidden [@media(hover:hover)]:hidden">
            <SquareArrowOutUpRight className="size-3" aria-hidden />
          </span>
        </a>
      )}
    </div>
  )
}

function MoreMenu({ id, app, box, remove }: { id: string; app: AppInfo; box: BoxInfo; remove: () => void }) {
  const dots = useRef<HTMLButtonElement>(null)
  const isRemoving = useRef(false)
  if (!hasSettings(app, box)) return null
  const text = t("home.menu", { app: app.name })
  return (
    <DropdownMenu.Root>
      <Tooltip text={text}>
        <DropdownMenu.Trigger asChild aria-label={text}>
          <Button ref={dots} variant="outline" size="icon" className="aria-expanded:bg-accent">
            <Ellipsis aria-hidden />
          </Button>
        </DropdownMenu.Trigger>
      </Tooltip>
      <MenuContent
        align="end"
        sideOffset={6}
        onCloseAutoFocus={() => {
          if (!isRemoving.current) return
          isRemoving.current = false
          // Asked only now: the question gives the focus back to what had it, and the menu is gone by then.
          dots.current?.focus()
          remove()
        }}
      >
        <MenuItem icon={SettingsIcon} text={t("tab.settings")} href={links.appTab(id, "settings")} />
        {may(box, "settings.manage") && <MenuItem icon={LookIcon} text={t("tile.change")} href={links.appSettings(id, "icon")} />}
        {may(box, "apps.remove") && (
          <>
            <MenuLine />
            <MenuItem icon={RemoveIcon} text={t("do.remove")} disabled={app.busy !== null} onSelect={() => void (isRemoving.current = true)} />
          </>
        )}
      </MenuContent>
    </DropdownMenu.Root>
  )
}

type ActionsProps = StateButtonProps & { id: string; install: () => void; remove: () => void }

function Actions({ id, app, box, act, install, remove }: ActionsProps) {
  if (!app.enabled && !app.busy && may(box, "apps.install") && !lacksHttps(app)) return <Button onClick={install}>{t("do.install")}</Button>
  return (
    <>
      <StateButton app={app} box={box} act={act} />
      <MoreMenu id={id} app={app} box={box} remove={remove} />
    </>
  )
}

function WaitsForFiles({ app, folders }: { app: AppInfo; folders?: SharedFolder[] }) {
  const ids = app.waitsFor ?? []
  const names = ids.map((id) => folders?.find((one) => one.id === id)?.name ?? t("app.waitsFor.unknown")).join(", ") || t("app.waitsFor.unknown")
  return (
    <Callout
      title={t("app.waitsFor.title", { app: app.name, folders: names })}
      text={`${t("app.waitsFor.text", { app: app.name })}${ids[0] ? "" : ` ${t("app.waitsFor.ask")}`}`}
      action={ids[0] && <a href={links.folder(ids[0])}>{t("app.waitsFor.look")}</a>}
    />
  )
}

/** Nothing is wrong, and nobody stopped it. */
function WaitsForDrive({ id, app }: { id: string; app: AppInfo }) {
  const [drives, names] = [app.waitsForDrives ?? [], { app: app.name }]
  return (
    <Callout
      isCalm
      title={drives[0] ? t("app.waitsForDrive.title", { ...names, drives: drives.map(({ name }) => name).join(", ") }) : t("app.waitsForDrive.unknown", names)}
      text={
        <>
          {t("app.waitsForDrive.text", names)}{" "}
          {drives[0] && rich("app.waitsForDrive.without", { ...names, folders: <a key="folders" className="underline" href={links.appSettings(id, "folders")}>{t("app.waitsForDrive.folders")}</a> })}
        </>
      }
      action={drives[0] && <a href={drives.length > 1 ? links.drives : links.drive(drives[0].id)}>{t("app.waitsForDrive.look")}</a>}
    />
  )
}

function NeedsAddress({ app, box }: { app: AppInfo; box: BoxInfo }) {
  const [reason, canSet] = [reasonLine(app.needsHttps?.reason), may(box, "network.manage")]
  return (
    <Callout
      title={t("app.needsHttps", { app: app.name })}
      text={[reason && sentence(reason), !canSet && t("app.needsHttps.ask")].filter(Boolean).join(" ")}
      action={canSet && <a href={links.https}>{t("app.needsHttps.set")}</a>}
    />
  )
}

const TABS = [
  { tab: "overview", icon: OverviewIcon, needs: ["status.read"] },
  { tab: "log", icon: LogIcon, needs: ["apps.logs"] },
  { tab: "access", icon: TrafficIcon, needs: ["apps.logs"] },
  { tab: "settings", icon: SettingsIcon, needs: SETTINGS_NEED },
] as const satisfies { tab: string; icon: LucideIcon; needs: readonly Permission[] }[]
type Tab = (typeof TABS)[number]["tab"]

function Tabs({ id, tabs, tab }: { id: string; tabs: (typeof TABS)[number][]; tab: Tab }) {
  if (tabs.length < 2) return null
  return (
    <nav aria-label={t("tab.label")} className="-mx-1 flex gap-1 overflow-x-auto border-b">
      {tabs.map(({ tab: one, icon: Icon }) => (
        <a
          key={one}
          href={links.appTab(id, one)}
          aria-current={one === tab ? "page" : undefined}
          className="-mb-px flex items-center gap-2 border-b-2 border-transparent px-2.5 py-2.5 text-sm font-medium whitespace-nowrap text-muted-foreground -outline-offset-2 hover:text-foreground aria-[current]:border-foreground aria-[current]:text-foreground sm:px-3"
        >
          <Icon className="size-4 max-sm:hidden" aria-hidden />
          {t(`tab.${one}`)}
        </a>
      ))}
    </nav>
  )
}

/** The newest of something, with all of it one click away. */
function Newest({ title, href, children }: { title: string; href: string; children: ReactNode }) {
  return (
    <section className="min-w-0 rounded-lg border bg-card p-4">
      <div className="mb-2 flex items-center justify-between gap-3">
        <h2 className="text-sm text-muted-foreground">{title}</h2>
        <a href={href} className="rounded-md text-sm underline decoration-input underline-offset-3 hover:decoration-current">
          {t("app.all")}
        </a>
      </div>
      {children}
    </section>
  )
}

function NewestLines({ id, page }: { id: string; page?: LogPage }) {
  return (
    <Newest title={t("tab.log")} href={links.appTab(id, "log")}>
      {/* As high as eight lines and a date, also when there are fewer. */}
      <div className="min-h-48">
        {!page ? <Waiting className="h-48" /> : page.lines.length > 0 ? <Lines lines={page.lines.slice(-8)} isShort /> : <p className="text-sm">{t("log.empty")}</p>}
      </div>
    </Newest>
  )
}

function LastDestinations({ id }: { id: string }) {
  const destinations = useDestinations(id)
  if (destinations === null) return null
  return (
    <Newest title={t("traffic.title")} href={links.appTab(id, "access")}>
      {!destinations ? (
        <Waiting className="h-48" />
      ) : destinations.length > 0 ? (
        <Destinations destinations={destinations.slice(0, 4)} />
      ) : (
        <p className="text-sm">{t("traffic.none")}</p>
      )}
    </Newest>
  )
}

/** `isWaiting`: for its name, which is still on its way. */
type AccountProps = { name?: string; isWaiting?: boolean }
function Account({ id, name: known, isWaiting }: { id: string } & AccountProps) {
  const [shown, setShown] = useState<AppAccount>()
  const [failure, setFailure] = useState<string>()
  const name = known || shown?.name
  const show = () =>
    post<AppAccount>(`apps/${id}/account`).then(
      (account) => {
        setShown(account)
        setFailure(undefined)
      },
      (cause: Error) => setFailure(cause.message),
    )
  const field = (label: string, value?: string) => (
    <div className="space-y-1.5">
      <p className="text-sm">{label}</p>
      {value ? <CopyField label={label} value={value} /> : <Waiting className="h-(--control-height)" />}
    </div>
  )
  return (
    <Section title={t("app.account")}>
      <div className="max-w-md space-y-4">
        {(name || isWaiting) && field(t("app.account.name"), name)}
        {shown ? (
          field(t("app.account.password"), shown.password)
        ) : (
          <div className="flex items-center justify-between gap-3">
            <p className="text-sm">{t("app.account.password")}</p>
            <Button variant="outline" onClick={() => void show()}>
              {t("app.account.show")}
            </Button>
          </div>
        )}
        {shown?.key && field(t("app.account.key"), shown.key)}
        {failure && (
          <p className="text-sm text-destructive" role="alert">
            {failure}
          </p>
        )}
      </div>
    </Section>
  )
}

type OverviewProps = {
  id: string
  detail?: AppDetail
  isLoading: boolean
  account?: AccountProps
  folders?: SharedFolder[]
  isLoadingFolders: boolean
  box: BoxInfo
  boxName: string
  range: MetricsRange
  setRange: (range: MetricsRange) => void
  update: (version: string) => void
}

/** What only `detail` knows of comes below what is there at once, and what is below that waits for it. */
function AppOverview({ id, detail, isLoading, account, folders, isLoadingFolders, box, boxName, range, setRange, update }: OverviewProps) {
  const { metrics, log } = useLive({ app: id, range, ...(may(box, "apps.logs") && { log: EVERYTHING }) })
  const app = box.apps[id]
  const zoom = useZoom(box, id)
  const all = { id, detail, isLoading, box, boxName, folders, zoom }
  // Zoomed in, there is a name below the bar for each folder.
  const isSpaceLoading = zoom.steps.length > 0 && (isLoading || isLoadingFolders)
  const disk = levelsOfApp({ ...all, what: "disk" })
  // A stopped app has none, so there is nothing to compare.
  const memory = app?.running ? levelsOfApp({ ...all, what: "memory" }) : null
  const forApps = detail?.network?.forApps
  // It comes first, and nobody knows how high it gets.
  if (app?.newer && isLoading) return <Waiting className="h-28" />
  return (
    <div className="space-y-8">
      {app && <AppUpdates app={app} detail={detail} box={box} boxName={boxName} install={update} />}
      {account && <Account id={id} {...account} />}
      {app?.ports && (
        <Section title={t("app.addresses")}>
          <div className="max-w-md space-y-4">
            {app.ports.map((port) => (
              <div key={port.port} className="space-y-1.5">
                <p className="text-sm break-words">{port.name}</p>
                <CopyField label={port.name} value={addressOf(port)} />
              </div>
            ))}
          </div>
        </Section>
      )}
      <div className="space-y-3">
        <RangeSwitch range={range} setRange={setRange} />
        <Charts metrics={metrics} range={range} icons={{ cpu: ProcessorIcon, memory: MemoryIcon, network: TrafficIcon, disk: DiskIcon }} />
      </div>
      {(disk || memory) && (
        <Section title={t("space.title")}>
          <div className="grid gap-x-10 gap-y-8 pt-1 sm:grid-cols-2">
            {isSpaceLoading ? (
              [disk, memory].map((levels, i) => levels && <Waiting key={i} className="h-22" />)
            ) : (
              <>
                {disk && <Share icon={DiskIcon} title={t("use.disk")} levels={disk} />}
                {memory && <Share icon={MemoryIcon} title={t("use.memory")} levels={memory} />}
              </>
            )}
          </div>
        </Section>
      )}
      {forApps && !isSpaceLoading && (
        <Section title={t("app.forApps")}>
          <div className="max-w-md space-y-4">
            {forApps.map((address) => (
              <CopyField key={address} label={t("app.forApps")} value={address} />
            ))}
          </div>
        </Section>
      )}
      {may(box, "apps.logs") && !isLoading && !isSpaceLoading && (
        <div className="grid gap-3 lg:grid-cols-2">
          <NewestLines id={id} page={log} />
          <LastDestinations id={id} />
        </div>
      )}
    </div>
  )
}

function Fact({ name, children }: { name: string; children: React.ReactNode }) {
  return (
    <div className="sm:grid sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-4">
      <dt className="text-muted-foreground">{name}</dt>
      <dd className="font-mono [overflow-wrap:anywhere]">{children}</dd>
    </div>
  )
}

/** `isOfInstalled`: only then it says what account the app has. */
type Loaded = { detail?: AppDetail; status: "loading" | "done" | "failed"; isOfInstalled?: boolean }

/** Again when the box is done with the app, which can have changed all of it, and when there is a newer version. */
function useDetail(id: string, mayLoad: boolean, { enabled: isInstalled, busy, newer }: AppInfo) {
  const isBusy = busy !== null
  const [loaded, setLoaded] = useState<Loaded>({ status: "loading" })
  const load = useCallback(
    () =>
      get<AppDetail>(`apps/${id}`).then(
        (detail) => setLoaded({ detail, status: "done", isOfInstalled: isInstalled }),
        // 404: a box that has no more to tell.
        (cause) =>
          setLoaded({ status: cause instanceof ApiError && cause.status === 404 ? "done" : "failed" }),
      ),
    [id, isInstalled],
  )
  useEffect(() => void (mayLoad && load()), [load, mayLoad, isBusy, newer])
  return { ...loaded, load }
}

function Facts({ app, boxName, detail }: { app: AppInfo; boxName: string; detail?: AppDetail }) {
  const { devices = {}, hostNetwork = null } = detail?.reasons ?? {}
  const because = (reason: string | null) => reason && <span className="block font-sans text-muted-foreground">{reasonLine(reason)}</span>
  return (
    <dl className="space-y-3 border-y py-4 text-sm">
      {hasPage(app) && !lacksHttps(app) && <Fact name={t("tech.address")}>{appUrl(app)}</Fact>}
      {detail && (
        <>
          {detail.version && <Fact name={t("tech.version")}>{detail.version}</Fact>}
          <Fact name={t("tech.data")}>{detail.dataDir}</Fact>
          <Fact name={t("tech.user")}>{detail.uid}</Fact>
          {detail.parts.map(({ name, image }) => (
            <Fact key={name} name={name}>
              {image}
            </Fact>
          ))}
          {Object.entries(devices).map(([device, reason]) => (
            <Fact key={device} name={t("tech.device")}>
              {device}
              {because(reason)}
            </Fact>
          ))}
          {hostNetwork && (
            <Fact name={t("tech.network")}>
              <span className="font-sans">{t("tech.network.text", { box: boxName })}</span>
              {because(hostNetwork.reason)}
            </Fact>
          )}
          {(["leftOut", "changed"] as const).map(
            (kind) =>
              detail[kind]?.length ? (
                <Fact key={kind} name={t(`tech.${kind}`)}>
                  {detail[kind].map((line) => (
                    <p key={line}>{line}</p>
                  ))}
                </Fact>
              ) : null,
          )}
        </>
      )}
    </dl>
  )
}

type Props = {
  id: string
  app: AppInfo
  notices: Notice[]
  box: BoxInfo
  boxName: string
  act: Act
  send: Send
  dismiss: (id: string) => void
  change: Before
  setChange: (change: Before) => void
  range: MetricsRange
  setRange: (range: MetricsRange) => void
  /** Of its address: a tab, and what in it. */
  tab?: string
  part?: string
  folder?: string
}

type SettingsProps = Pick<Props, "id" | "app" | "box" | "boxName" | "act" | "send" | "part"> &
  Loaded & {
    load: () => Promise<unknown>
    folders?: SharedFolder[]
    isLoadingFolders: boolean
    /** One level deeper than its page. */
    deeper?: ReactNode
  }

type RemoveProps = Pick<SettingsProps, "id" | "app" | "box" | "boxName" | "act" | "detail" | "folders">

/** Asks before removing the app, and whether its data goes too. */
function useRemove({ id, app, box, boxName, act, detail, folders }: RemoveProps) {
  const [isRemoving, setIsRemoving] = useState(false)
  const [withData, setWithData] = useState(false)
  const { backups } = useBackups(isRemoving)
  const names = { app: app.name, box: boxName }
  const given = [...new Set((detail?.sharing?.folders ?? []).flatMap(({ now }) => (now ? [nameOf(now, folders)] : [])))].join(", ")
  const remove = () => {
    setWithData(false)
    setIsRemoving(true)
  }
  const question = (
    <Confirm
      isOpen={isRemoving}
      onClose={() => setIsRemoving(false)}
      title={t("remove.title", names)}
      text={[
        withData ? goneText([id, app], boxName, backups) : app.disk === null ? t("remove.text", names) : t("remove.textSize", { ...names, size: formatBytes(app.disk) }),
        given && `${t("remove.folders", { folders: given })} ${takeText({ id, folder: given, folders: folders ?? [], box, boxName, isRemoving: true })}`,
      ]
        .filter(Boolean)
        .join(" ")}
      yes={t("remove.yes")}
      onYes={() => {
        void act(id, "remove", withData ? { deleteData: true } : {}).then((isTaken) => isTaken && go(links.home))
      }}
    >
      <label className="flex cursor-pointer items-center gap-3 text-sm">
        <input type="checkbox" className="size-4.5 shrink-0 accent-primary" checked={withData} onChange={(e) => setWithData(e.target.checked)} />
        {t("remove.data")}
      </label>
    </Confirm>
  )
  return { remove, question }
}

function AboutApp(props: RemoveProps) {
  const { app, box, boxName, detail } = props
  const { remove, question } = useRemove(props)
  return (
    <div className="space-y-8">
      <Section title={t("about.title")}>
        <Facts app={app} boxName={boxName} detail={detail} />
      </Section>
      {may(box, "apps.remove") && (
        <Button variant="outline" disabled={app.busy !== null} onClick={remove}>
          <RemoveIcon />
          {t("app.remove", { app: app.name })}
        </Button>
      )}
      {question}
    </div>
  )
}

function AppSettings({ id, app, box, boxName, act, send, part, detail, status, load, folders, isLoadingFolders, deeper }: SettingsProps) {
  const { backups, load: loadBackups } = useBackups(may(box, "backups.manage"))
  // Until then it is not known which pages there are, and the first one is what opens.
  if (status === "loading" && may(box, "apps.install")) {
    return (
      <div className="lg:grid lg:grid-cols-[13rem_minmax(0,1fr)] lg:gap-14">
        <div className="lg:hidden">
          <WaitingRows count={6} />
        </div>
        <div className="space-y-4.5 px-2.5 py-2 max-lg:hidden">
          {Array.from({ length: 6 }, (_, i) => (
            <Waiting key={i} className="h-4 w-2/3" />
          ))}
        </div>
        <div className="max-lg:hidden">
          <WaitingRows count={3} />
        </div>
      </div>
    )
  }
  const page = (one: string, title: string, icon: LucideIcon, isThere: unknown): Page[] => (isThere ? [{ id: one, link: links.appSettings(id, one), title, icon }] : [])
  const pages = [
    ...page("inputs", t("input.title"), InputsIcon, detail?.inputs),
    ...page("network", t("app.network"), NetworkIcon, detail?.network),
    ...page("folders", t("folders.section"), FolderIcon, detail?.sharing?.folders.length),
    ...page("devices", t("given.title"), UsbIcon, detail?.canHaveDevices),
    ...page("backup", t("backup.section"), BackupsIcon, may(box, "backups.manage") && (backups === undefined || backups?.apps[id])),
    ...page("variables", t("variables.title"), VariablesIcon, detail?.variables),
    ...page("icon", t("tile.title"), LookIcon, may(box, "settings.manage")),
    ...page("about", t("about.title"), AboutIcon, true),
  ]
  const content = (shown: string) => {
    switch (shown) {
      case "inputs":
        return detail?.inputs && <InputsSection id={id} app={app} inputs={detail.inputs} send={send} load={load} />
      case "network":
        return (
          detail?.network && (
            <div className="space-y-10">
              <NetworkSection id={id} app={app} info={detail.network} reasons={detail.reasons} change={{}} box={box} boxName={boxName} />
            </div>
          )
        )
      case "folders":
        return detail?.sharing && !isLoadingFolders && <FoldersSection id={id} app={app} sharing={detail.sharing} sizes={detail.folders} folders={folders} boxName={boxName} />
      case "devices":
        return <DevicesSection id={id} app={app} boxName={boxName} send={send} />
      case "backup":
        return <AppBackupSection id={id} name={app.name} boxName={boxName} backups={backups} load={loadBackups} sharing={detail?.sharing} sharedFolders={folders} send={send} />
      case "variables":
        return detail?.variables && <VariablesSection id={id} app={app} parts={detail.parts} variables={detail.variables} boxName={boxName} send={send} load={load} />
      case "icon":
        return <TileSection id={id} app={app} boxName={boxName} send={send} />
      default:
        return <AboutApp id={id} app={app} box={box} boxName={boxName} act={act} detail={detail} folders={folders} />
    }
  }
  return (
    <>
      {status === "failed" && (
        <p className="text-muted-foreground" role="status">
          {t("tech.failed")}
        </p>
      )}
      <SettingsFrame label={t("app.settings", { app: app.name })} pages={pages} current={part && isPart(part) ? "network" : part}>
        {(shown) => deeper ?? content(shown)}
      </SettingsFrame>
    </>
  )
}

export function AppPage({ id, app, notices, box, boxName, act, send, dismiss, change, setChange, range, setRange, tab, part, folder }: Props) {
  const { detail, status, isOfInstalled, load } = useDetail(id, may(box, "apps.install"), app)
  const { folders, isLoading: isLoadingFolders } = useFolders(box, may(box, "folders.manage"))
  const { drives, hasFailed: hasNoDrives } = useDrives(box, folder !== undefined && may(box, "folders.manage"))
  // In memory only, as there can be a password in it.
  const [values, setValues] = useState<InputValues>({})
  const [missing, setMissing] = useState<string[]>([])
  const [isDeleting, setIsDeleting] = useState(false)
  const isLoading = status === "loading" && may(box, "apps.install")
  const account = isOfInstalled ? detail?.account : app.account && { isWaiting: app.account.hasName && status !== "failed" }
  const { remove, question } = useRemove({ id, app, box, boxName, act, detail, folders })
  const isOnHome = isHere(app)
  const isChanging = (detail?.network?.isChanging || detail?.sharing?.isChanging) ?? false
  useEffect(() => {
    if (!isChanging) return
    const timer = setInterval(load, 1500)
    return () => clearInterval(timer)
  }, [isChanging, load])
  // Its state says that it doesn't answer.
  const own = notices.filter((notice) => "app" in notice && notice.app === id && (notice.kind !== "app-down" || notice.failing?.length))
  const names = { app: app.name, box: boxName }
  const install = () => {
    const empty = missingIn(detail?.inputs ?? [], values).map((input) => input.id)
    setMissing(empty)
    if (empty[0]) return document.getElementById(empty[0])?.focus()
    const { folders: chosen = {}, ...network } = change
    void act(id, "install", { network, inputs: toSend(values), ...(Object.keys(chosen).length > 0 && { folders: chosen }) }).then((isTaken) => {
      if (!isTaken) return
      setValues({})
      // Or it would be given again after removing the app, which ends its access.
      setChange(network)
    })
  }
  const isOnlyShown = detail?.network && !detail.network.canChange
  const deeperPage = () => {
    if (tab !== "settings" || !part) return undefined
    if (isPart(part) && may(box, "apps.network") && !isOnlyShown) {
      if (!detail?.network) return isLoading ? <WaitingRows count={3} /> : <p role="status">{t("tech.failed")}</p>
      const save = (changed: NetworkChange) => {
        if (isOnHome) return send(`apps/${id}/network`, changed, t("cant.network", names)).finally(load)
        setChange({ ...change, ...mergeChanges(change, changed) })
        return Promise.resolve(true)
      }
      return (
        <NetworkPage key={`${part}/${folder}`} id={id} app={app} info={detail.network} reasons={detail.reasons} change={isOnHome ? {} : change} box={box} boxName={boxName} part={part} only={folder?.startsWith("only") ? folder.slice("only:".length) : undefined} save={save} />
      )
    }
    if (part !== "folders" || !folder || !may(box, "folders.manage")) return undefined
    const all = detail?.sharing?.folders ?? []
    // A new one is not among them yet: see `appFolder` in lib/route.ts.
    const list = all.find(({ many, path }) => many && folder.startsWith(`${path}/`))
    const own = all.find(({ path }) => path === folder) ?? (list && { path: folder, name: null, now: null, share: list.share, writes: list.writes })
    if (!own || !folders) return isLoading || own ? <WaitingRows count={3} /> : <p role="status">{t("tech.failed")}</p>
    // What can be said of a folder on a drive depends on the drive.
    if (!drives && !hasNoDrives) return <WaitingRows count={3} />
    const props = {
      id,
      box,
      boxName,
      folder: own,
      folders,
      drives,
      chosen: app.enabled ? undefined : change.folders?.[folder],
      choose: (changes: Record<string, Access | null>) =>
        setChange({ ...change, folders: Object.fromEntries(Object.entries({ ...change.folders, ...changes }).filter((one): one is [string, Access] => one[1] !== null)) }),
      send: (...sent: Parameters<Send>) => send(...sent).finally(load),
    }
    return list ? <MoreFolderPage key={folder} {...props} list={list} given={app.enabled ? all.flatMap(({ now, path }) => (now ? [path] : [])) : Object.keys(change.folders ?? {})} /> : <AppFolderPage key={folder} {...props} />
  }
  const deeper = deeperPage()
  if (deeper && !app.enabled) return <div className="max-w-2xl">{deeper}</div>
  const tabs = TABS.filter(({ needs }) => needs.some((permission) => may(box, permission)))
  const current = tabs.find((one) => one.tab === tab)?.tab ?? "overview"
  const content = () => {
    switch (current) {
      case "log":
        return <AppLog id={id} parts={detail?.parts.map(({ name }) => name) ?? []} />
      case "access":
        return <AppTraffic id={id} box={box} network={detail?.network} send={(...sent) => send(...sent).finally(load)} />
      case "settings":
        return <AppSettings id={id} app={app} box={box} boxName={boxName} act={act} send={send} detail={detail} status={status} load={load} folders={folders} isLoadingFolders={isLoadingFolders} part={part} deeper={deeper} />
      default:
        return <AppOverview id={id} detail={detail} isLoading={isLoading} account={account} folders={folders} isLoadingFolders={isLoadingFolders} box={box} boxName={boxName} range={range} setRange={setRange} update={(version) => void act(id, "update", { version })} />
    }
  }
  // Then a phone shows that page, and only which app it is of.
  const isInside = app.enabled && current === "settings" && part !== undefined
  const notInside = isInside && "max-lg:hidden"
  return (
    <div>
      <div className={cn(notInside)}>
        <Back href={links.home}>{t("nav.home")}</Back>
      </div>
      {isInside && !deeper && (
        <div className="lg:hidden">
          <Back href={links.appTab(id, "settings")}>{t("tab.settings")}</Back>
        </div>
      )}
      <div className="space-y-6">
        <div className={cn("space-y-6", deeper && notInside)}>
          <div className="flex flex-wrap items-center justify-between gap-x-8 gap-y-5 sm:flex-nowrap">
            <div className="flex min-w-0 items-center gap-4">
              <OpeningIcon app={app} className={cn("size-16", isInside && "max-lg:size-10")} />
              <div className="min-w-0 space-y-0.5">
                <Title>{app.name}</Title>
                <p className={cn("text-muted-foreground", notInside)}>{app.description}</p>
                {/* With its room, also for an app that has none: what is below it would move. */}
                {may(box, "apps.install") && (
                  <p className={cn("flex min-h-[1lh] flex-wrap gap-x-4 text-sm text-muted-foreground", app.enabled && "max-sm:min-h-[2lh]", notInside)}>
                    {app.enabled && detail?.version && <span className="max-sm:w-full">{t("updates.version", { version: makersVersion(detail.version) })}</span>}
                    {(["website", "docs"] as const).map(
                      (kind) =>
                        detail?.links?.[kind] && (
                          <a key={kind} className="rounded-md underline decoration-input underline-offset-3 hover:text-foreground" href={detail.links[kind]} rel="noreferrer">
                            {t(`app.${kind}`)}
                          </a>
                        ),
                    )}
                  </p>
                )}
              </div>
            </div>
            <div className={cn("flex shrink-0 gap-2 max-sm:w-full", notInside)}>
              <Actions id={id} app={app} box={box} act={(action) => void act(id, action)} install={install} remove={remove} />
              {question}
            </div>
          </div>
          {lacksHttps(app) && !app.busy && <NeedsAddress app={app} box={box} />}
          {app.waitsFor && !app.busy && <WaitsForFiles app={app} folders={folders} />}
          {app.waitsForDrives && !app.waitsFor && !app.running && !app.busy && <WaitsForDrive id={id} app={app} />}
          {own.length > 0 && !app.busy && <Notices notices={own} box={box} boxName={boxName} dismiss={dismiss} isAppPage />}
        </div>
        {app.enabled ? (
          <>
            <div className={cn(notInside)}>
              <Tabs id={id} tabs={tabs} tab={current} />
            </div>
            {content()}
          </>
        ) : (
          <div className="max-w-2xl space-y-10">
            {app.busy?.action === "install" && (
              <Installing app={app} busy={app.busy} cancel={() => send(`apps/${id}/cancel`, {}, t("cant.cancel", names))} />
            )}
            {detail && app.busy?.action !== "install" && (
              <>
                <BeforeInstalling app={app} box={box} boxName={boxName} />
                {detail.inputs && <InputsBefore inputs={detail.inputs} values={values} setValues={setValues} missing={missing} />}
                {detail.network && <NetworkSection id={id} app={app} info={detail.network} reasons={detail.reasons} change={change} box={box} boxName={boxName} />}
                {detail.sharing && <FoldersSection id={id} app={app} sharing={detail.sharing} folders={folders} chosen={change.folders} boxName={boxName} />}
              </>
            )}
            {app.canDeleteData && !app.busy && !isLoading && (
              <Button variant="outline" onClick={() => setIsDeleting(true)}>
                <RemoveIcon />
                {t("space.deleteOne", names)}
              </Button>
            )}
            <DeleteData entry={isDeleting ? [id, app] : undefined} boxName={boxName} act={act} onClose={() => setIsDeleting(false)} />
          </div>
        )}
      </div>
    </div>
  )
}
