// A made-up box for `pnpm dev`, answering as packages/contract/request.ts says. Changes last until the dev server stops.
// Another situation: open /?mock=<name of a scenario>; with anything after a dot, as in fine.2, it is a fresh one.

import {
  type AddressPage,
  type Access,
  accessProblem,
  type Action,
  ACTIONS,
  type AppConnection,
  type AppDevices,
  type AppAccount,
  type AppDetail,
  type AppInfo,
  type AppInput,
  type AppNetwork,
  type AppNetworkInfo,
  type AppSharing,
  type AppUpdate,
  type BackupDisk,
  type BackupInfo,
  type BackupPlace,
  type BoxInfo,
  type Busy,
  type By,
  type AppVariable,
  inputProblem,
  warningFor,
  type OwnVariable,
  readVariable,
  type Variable,
  type VariableValues,
  variablesAfter,
  variablesProblem,
  withoutValues,
  type InputSpec,
  type InputValues,
  type CodeInfo,
  type ConnectedApp,
  type ConsentRequest,
  type Device,
  type Drive,
  type DeviceInfo,
  type Openness,
  type HistoryLine,
  type HistoryPage,
  idIn,
  type Invite,
  type Look,
  type MetricsRange,
  type Me,
  type NetworkChange,
  isAway,
  isOneOfMany,
  networkAfter,
  NO_LIMIT,
  opennessOf,
  overlapping,
  type NetworkHint,
  type NewPerson,
  type Notice,
  MIN_PASSWORD,
  noticesOf,
  type Permission,
  type Passkey,
  type PersonInfo,
  type HomeDnsInfo,
  type RemoteInfo,
  type Proof,
  type RestoreInfo,
  type Reasons,
  permissionsOf,
  type SeenDevice,
  type Session,
  type SharedFolder,
  type SharedFolderSetting,
  takenAway,
  type TileChange,
  type Updates,
  type ErrorBody,
  type WifiInfo,
  type SshKey,
} from "@erf/contract/request.ts"
import { themeCss } from "@erf/contract/look.ts"
import { connections, destinations, eachOf, live, log, metrics, traffic } from "./history.ts"
import { connectingPage, pickPage } from "@erf/contract/wifi-setup-page.ts"

type Shared = Omit<SharedFolder, "uses">
/** `folders`: see `drivesOf`. */
type PluggedDrive = Omit<Drive, "folders">
type Scenario = { session: Session; box: BoxInfo; devices: DeviceInfo[]; connections: AppConnection[]; dismissed: string[]; backups: BackupInfo; wifi: WifiInfo | null; /** Apps that got theirs. */ updated?: string[]; /** Apps of which a newer one came out since the page was opened. */ cameOut?: string[]; people: PersonInfo[]; networks: Record<string, { now: AppNetwork; isChanging: boolean }>; entered?: Record<string, InputValues>; variables?: Record<string, Record<string, Variable>>; exposures: Openness[]; mayOnlyLook?: true; remote?: RemoteInfo; homeDns?: HomeDnsInfo; sshKeys: SshKey[]; shared: Shared[]; drives: PluggedDrive[]; access: Record<string, Record<string, Access>>; doing?: Record<string, "folders">; /** Of Home Assistant, and when someone first looked at what is plugged in. */ given?: Device[]; isGiving?: true; looked?: number; tries?: number; signedIn?: true; proof?: Proof & { until: number }; isDown?: true; isSlow?: true; isOld?: true; wifiFails?: ErrorBody & { status: number } }

const GB = 1024 ** 3
const MB = 1024 ** 2
const now = () => Math.floor(Date.now() / 1000)
const ago = (hours: number) => now() - hours * 3600

const app = (name: string, description: string, port: number, rest: Partial<AppInfo> = {}): AppInfo => ({
  name,
  description,
  icon: `apps/${name.toLowerCase()}/icon.svg`,
  port,
  path: "/",
  enabled: true,
  running: true,
  healthy: true,
  cpu: 0.004,
  memory: 0.2 * GB,
  disk: 1.1 * GB,
  busy: null,
  failure: null,
  ...rest,
})
const off = { running: false, healthy: null, cpu: null, memory: null }
const available = { ...off, enabled: false, disk: null }

const apps = {
  immich: app("Immich", "Photos and videos from your phones", 2283, { cpu: 0.03, memory: 1.2 * GB, disk: 214 * GB }),
  mealie: app("Mealie", "Recipes and shopping lists", 9925),
  paperless: app("Paperless", "Scanned letters and invoices", 8000, { cpu: 0.01, memory: 0.6 * GB, disk: 6.4 * GB }),
  audiobookshelf: app("Audiobookshelf", "Audiobooks and podcasts", 13378, { disk: 88 * GB }),
  actual: app("Actual", "The household budget", 5006, { memory: 0.09 * GB, disk: 0.04 * GB }),
  homeassistant: app("Home Assistant", "Runs your lights, sensors and everything else in a smart home.", 8123, { isMachine: true, icon: "apps/homeassistant/icon.svg", cpu: 0.02, memory: 2.1 * GB, disk: 5.2 * GB }),
  skoop: app("Skoop", "Movies and shows", 5700, { ...off, disk: 0.6 * GB }),
  jackett: app("Jackett", "Searches torrent sites for Skoop", 9117, { ...available, needs: { memory: 500 * MB, disk: 1 * GB }, icon: "apps/jackett/icon.png", category: "media" }),
  jellyfin: app("Jellyfin", "Your own films and series, on every screen", 8096, { ...available, needs: { memory: 2 * GB, disk: 3 * GB }, category: "media" }),
  navidrome: app("Navidrome", "Your music", 4533, { ...available, needs: { memory: 500 * MB, disk: 1 * GB }, disk: 2.1 * GB, category: "media", canDeleteData: true }),
  vaultwarden: app("Vaultwarden", "Passwords, on every phone and computer", 8222, { ...available, needsHttps: { reason: "Browsers only let it open your passwords over HTTPS." }, needs: { memory: 500 * MB, disk: 1 * GB }, category: "tools" }),
  nextcloud: app("Nextcloud", "Files, calendars and contacts", 8443, { ...available, needs: { memory: 2 * GB, disk: 5 * GB }, category: "documents" }),
  syncthing: app("Syncthing", "The same folders on all your computers", 8384, { ...available, needs: { memory: 500 * MB, disk: 1 * GB }, category: "documents" }),
  freshrss: app("FreshRSS", "News from sites you follow", 8081, { ...available, needs: { memory: 500 * MB, disk: 1 * GB }, category: "tools" }),
  hermes: app("Hermes", "An AI assistant that remembers and does things for you", 9120, { ...available, needs: { memory: 2 * GB, disk: 7 * GB }, category: "tools" }),
  karakeep: app("Karakeep", "Web pages, notes and pictures that you want to keep", 3400, { ...available, needs: { memory: 2 * GB, disk: 5 * GB }, category: "tools" }),
  grocy: app("Grocy", "What is in the house, and what is almost finished", 9283, { ...available, needs: { memory: 500 * MB, disk: 1 * GB }, category: "food" }),
  photoframe: app("Photo frame", "Shows our photos on the old tablet", 8090, { ...available, isOwn: true, category: "photos" }),
} satisfies Record<string, AppInfo>

const upToDate: Updates = { checked: ago(5), problem: null, isLooking: false, available: null, installing: null, last: { version: "0.4.1", time: ago(72), failure: null } }

const box: BoxInfo = {
  canConnect: true,
  version: 1,
  hostName: "maple",
  network: { address: "maple.local", ips: ["192.168.1.24"] },
  look: { name: null, color: null },
  timeZone: { name: "Europe/Brussels", isFixed: false },
  platform: { version: "0.4.1", updated: ago(72) },
  capacity: { disk: 930 * GB, diskFree: 613 * GB, memory: 16 * GB, memoryFree: 11 * GB },
  health: { bootedAt: ago(24 * 12), temperature: 48 },
  full: false,
  stuck: false,
  apps,
  updates: upToDate,
}
const newer: Updates = {
  ...upToDate,
  available: {
    version: "0.4.3",
    kind: "security",
    notes: ["Fixes a hole in Linux that let an app take over {box}.", "{box} finds its backup disk again after a restart.", "The graphs also show last week."],
    restart: true,
  },
}
const undone: Updates = { ...newer, last: { version: "0.4.3", time: ago(1), failure: { reason: "Mealie: the app keeps crashing", reverted: true, dataFrom: { mealie: ago(1.2) } } } }
const failed = { action: "install", code: "download-failed", reason: "couldn't download the app", reverted: true } as const

const night = (daysAgo: number) => Math.floor(new Date().setHours(3, 12, 0, 0) / 1000) - daysAgo * 24 * 3600
type AppBackup = BackupInfo["apps"][string]
const made = (size: number, daysAgo: number) =>
  Array.from({ length: 7 }, (_, i) => ({ place: "offsite", id: `${daysAgo + i}a7c`, time: night(daysAgo + i), size }))
const rest = (size: number) => ({ ".": { name: null, policy: "required", on: true, size } }) as const
const backedUp = (size: number, folders: AppBackup["folders"] = rest(size)): AppBackup => ({
  backups: made(size, 0),
  warning: null,
  folders,
  waiting: false,
  busy: false,
  shared: [],
})
type FolderBackup = BackupInfo["folders"][string]
const restored = (more: Partial<RestoreInfo>): RestoreInfo => ({ state: "done", time: ago(1), backup: night(1), share: 1, keptUntil: ago(-24 * 7), warning: null, ...more })
/** Of a shared folder: films are off, unless someone turned that on. */
const folderBackup = (name: string, kind: "data" | "media", size: number | null, more: Partial<FolderBackup> = {}): FolderBackup => {
  const on = more.on ?? kind === "data"
  return { name, policy: kind === "data" ? "required" : "optional", on, size, backups: on && size ? made(size, 0) : [], warning: null, waiting: false, busy: false, ...more }
}
const storageBox = { kind: "ssh", host: "u123456.your-storagebox.de", port: 23, user: "u123456-sub1", path: "backups/maple" } as const
const backups: BackupInfo = {
  canShowCode: true,
  running: false,
  next: night(-1),
  sheetShown: ago(24 * 20),
  places: {
    offsite: { kind: "ssh", place: storageBox, preset: true, warning: null, checked: night(3), used: 226 * GB },
  },
  setup: null,
  config: { backups: [{ place: "offsite", id: "c1", time: ago(5), size: 0.002 * GB }], warning: null },
  apps: {
    immich: backedUp(212 * GB, {
      library: { name: "Photos and videos", policy: "required", on: true, size: 212 * GB },
      database: { name: "Albums, people and accounts", policy: "required", on: true, size: 0.9 * GB },
      thumbs: { name: "Small previews", policy: "none", on: false, size: 1.8 * GB },
      ...rest(8192),
    }),
    mealie: backedUp(1.1 * GB, { data: { name: "Recipes, pictures and accounts", policy: "required", on: true, size: 1.1 * GB }, ...rest(8192) }),
    paperless: backedUp(6.4 * GB, {
      media: { name: "Documents", policy: "required", on: true, size: 6.2 * GB },
      data: { name: "Accounts, tags and the search index", policy: "required", on: true, size: 0.2 * GB },
      ...rest(8192),
    }),
    homeassistant: backedUp(5.2 * GB),
    audiobookshelf: backedUp(0.2 * GB, {
      audiobooks: { name: "Audiobooks", policy: "optional", on: false, size: 88 * GB },
      config: { name: "Accounts, settings and progress", policy: "required", on: true, size: 0.2 * GB },
      ...rest(8192),
    }),
    actual: backedUp(0.04 * GB),
    skoop: backedUp(0.01 * GB, {
      media: { name: "Movies and shows", policy: "optional", on: false, size: 96 * GB },
      ...rest(0.01 * GB),
    }),
  },
  folders: { k3f9: folderBackup("Films", "media", 96 * GB), p7q2: folderBackup("Family documents", "data", null) },
}
const noBackups: BackupInfo = {
  ...backups,
  sheetShown: null,
  places: {},
  config: { backups: [], warning: { code: "no-place", text: "not backed up: there is no backup place yet" } },
  apps: Object.fromEntries(
    Object.entries(backups.apps).map(([id, app]) => [id, { ...app, backups: [], warning: { code: "no-place", text: "" } }]),
  ),
  folders: { ...backups.folders, p7q2: folderBackup("Family documents", "data", 2.1 * GB, { backups: [], warning: { code: "no-place", text: "" } }) },
}
const lateBackups: BackupInfo = {
  ...backups,
  sheetShown: null,
  places: {
    offsite: { ...backups.places.offsite!, warning: { code: "sign-in-refused", text: "the sign-in to the backup place does not work" } },
  },
  apps: Object.fromEntries(
    Object.entries(backups.apps).map(([id, app]) => [
      id,
      { ...app, backups: made(app.backups[0]!.size, 3), warning: { code: "old", text: "last backed up 3 days ago" } },
    ]),
  ),
  folders: { ...backups.folders, p7q2: folderBackup("Family documents", "data", 2.1 * GB, { backups: made(2.1 * GB, 3), warning: { code: "old", text: "last backed up 3 days ago" } }) },
}

const near = { known: false, secured: true, refused: false }
const wifi: WifiInfo = {
  cable: true,
  connected: null,
  networks: [
    { ...near, name: "Janssens", known: true, signal: 4 },
    { ...near, name: "Janssens-Garden", known: true, signal: null },
    { ...near, name: "FRITZ!Box 7590", signal: 3 },
    { ...near, name: "Proximus-Home-8A21", signal: 2 },
    { ...near, name: "Café <b>Zwaan</b>", signal: 1, secured: false },
  ],
}

const CLAUDE: ConnectedApp = { name: "Claude Code", site: "claude.ai", address: "https://claude.ai/oauth/claude-code-client-metadata", isChecked: true }
const TOOL: ConnectedApp = { name: "Photos of Noor", site: null, address: null, isChecked: false }
const ASKING: Record<string, Omit<ConsentRequest, "query">> = {
  claude: { app: CLAUDE, goesTo: null, scopes: ["openid", "profile", "offline_access"] },
  tool: { app: TOOL, goesTo: "photos.example.com", scopes: ["openid", "profile", "email", "groups"] },
}

const [NOOR, MUM, SAM] = [["p1", "Noor"], ["p2", "Mum"], ["p3", "Sam"]].map(([id, name]) => ({ id: id!, name: name! })) as [By & object, By & object, By & object]
const HOME_DNS: HomeDnsInfo = { isOn: false, ip: "192.168.1.24", devices: null, app: null, apps: [], isAway: false, problem: null, busy: null, failure: null }
const BLOCKERS = [{ id: "adguard", name: "AdGuard Home" }]
const REMOTE: Extract<RemoteInfo, { state: "on" }> = { state: "on", account: "noor@example.com", address: "maple.tail1234.ts.net", isConnected: true, ends: ago(-24 * 180), link: null }
const TUNNEL: Extract<RemoteInfo, { state: "wireguard" }> = {
  state: "wireguard",
  address: "maple.internal",
  port: 51820,
  lan: "192.168.1.10",
  host: "203.0.113.7",
  outside: "203.0.113.7",
  isShared: false,
  devices: [
    { id: "w1", person: "p1", name: "Noor’s phone", isOld: false, seen: ago(0.1) },
    { id: "w2", person: "p2", name: "Mum’s iPad", isOld: false, seen: null },
  ],
}
/** Looks like one, says nothing. */
const CODE = Array.from({ length: 53 }, (_, y) =>
  Array.from({ length: 53 }, (_, x) => {
    const [cx, cy] = [x < 8 ? 3 : x > 44 ? 49 : NaN, y < 8 ? 3 : y > 44 ? 49 : NaN]
    const ring = cx === 49 && cy === 49 ? NaN : Math.max(Math.abs(x - cx), Math.abs(y - cy))
    return (Number.isNaN(ring) ? (x * 7 + y * 13 + x * y) % 5 < 2 : ring < 2 || ring === 3) ? "##" : "  "
  }).join(""),
)
const HISTORY: HistoryLine[] = [
  { time: ago(0.5), by: NOOR, what: "wireguard-add", device: "Mum’s iPad" },
  { time: ago(1), by: NOOR, what: "stop", app: "Jackett" },
  { time: ago(3), by: SAM, what: "network", app: "Forgejo", more: [{ to: "internet", id: "github.com", name: "github.com" }] },
  { time: ago(4), by: NOOR, what: "folders", app: "Jellyfin", folders: [{ folder: "Films", of: "Media", before: null, after: "read" }] },
  { time: ago(5), by: MUM, what: "restart", app: "Mealie" },
  { time: ago(20), by: NOOR, what: "install", app: "Jellyfin", more: [{ to: "lan", id: "192.168.1.20", name: "TV" }] },
  { time: ago(26), by: NOOR, what: "inputs", app: "Hermes", inputs: ["Password"], failure: { reason: "the app keeps crashing", reverted: true } },
  { time: ago(28), by: NOOR, what: "app-update", app: "Mealie", from: "1.4.1-1", version: "1.4.2-1" },
  { time: ago(29), by: "root", what: "app-push", app: "Photo frame" },
  { time: ago(30), by: NOOR, what: "update", version: "0.4.2", failure: { reason: "the box didn't start with this version", reverted: true } },
  { time: ago(50), by: NOOR, what: "network", app: "Skoop", more: [{ to: "app", id: "jackett", name: "Jackett" }], less: [{ to: "internet", id: "*", name: "" }] },
  { time: ago(94), by: NOOR, what: "remote-on", account: "noor@example.com" },
  { time: ago(100), by: NOOR, what: "code-show" },
  { time: ago(101), by: NOOR, what: "place-add", name: "server", place: { kind: "ssh", host: "u1234.your-storagebox.de", port: 23, user: "u1234", path: "maple" } },
  { time: ago(200), by: NOOR, what: "person-change", person: "Sam", role: "admin", expiresAt: ago(-24 * 5) },
  { time: ago(24 * 20), by: MUM, what: "sign-in", device: "Mum’s phone" },
  { time: ago(24 * 21), by: NOOR, what: "person-add", person: "Mum", role: "member" },
  { time: ago(24 * 22), by: { id: "gone", name: "Otto" }, what: "person-remove", person: "Ben" },
  { time: ago(24 * 23), by: "root", what: "deploy" },
]

const folder = (id: string, name: string, more: Partial<Shared> = {}): Shared => ({ id, name, kind: "media", limit: "90%", used: null, busy: null, failure: null, ...more })
const plugged = (uuid: string, format: string, more: Partial<PluggedDrive> = {}): PluggedDrive => ({ uuid, label: null, model: null, size: 931 * GB, format, state: "plugged", busy: null, failure: null, ...more })
const ARJAN = plugged("6FFF-B652", "exfat", { id: "d1a2b3c4", name: "Arjan extra", label: "Extra", model: "WD My Passport", size: 1863 * GB, free: 628 * GB, state: "here", inside: ["Films", "Music", "Series"] })
const STICK = plugged("1A2B-3C4D", "exfat", { label: "HOLIDAY", model: "SanDisk Ultra", size: 57 * GB })
const onDrive = ({ id, name, state }: PluggedDrive, path: string | null) => ({ limit: NO_LIMIT, on: { drive: id!, name: name!, path, isHere: state === "here" } })
const ON_ARJAN = folder("f1l2m3s4", "Arjan films", onDrive(ARJAN, "Films"))
const FILMS = folder("k3f9", "Films", { used: 96 * GB })

const fine: Scenario = {
  drives: [ARJAN, STICK],
  shared: [FILMS, folder("p7q2", "Family documents", { kind: "data", limit: "50G" })],
  access: { skoop: { media: { use: "k3f9", can: "change" } } },
  session: { state: "signed-in", hostName: "maple" },
  box,
  devices: [
    { id: "a1", name: "Noor’s phone", added: ago(24 * 20), used: now(), current: true, person: "p1", personName: "Noor", canChange: true },
    { id: "b2", name: "Mum’s phone", added: ago(24 * 20), used: ago(1), current: false, person: "p2", personName: "Mum", canChange: true },
    { id: "c3", name: "Windows computer", added: ago(24 * 12), used: ago(24 * 9), current: false, person: "p1", personName: "Noor", canChange: true },
  ],
  connections: [
    { id: "k1", app: CLAUDE, person: "p1", personName: "Noor", scopes: ASKING.claude!.scopes, since: ago(24 * 6), used: ago(2), canChange: true },
    { id: "k2", app: TOOL, person: "p2", personName: "Mum", scopes: ASKING.tool!.scopes, since: ago(24 * 40), used: ago(24 * 31), canChange: true },
  ],
  dismissed: [],
  backups,
  wifi,
  networks: {},
  sshKeys: [
    { id: "s1", person: null, name: "noor@laptop", added: null },
    { id: "s2", person: "p3", name: "sam@desk", added: ago(24 * 2) },
  ],
  exposures: ["apps", "lan", "private", "public", "whole"],
  people: [
    { id: "p1", name: "Noor", role: "admin", expiresAt: null, isSupport: false, isMe: true, hasPassword: true, hasPasskey: true, invite: null },
    { id: "p2", name: "Mum", role: "member", expiresAt: null, isSupport: false, isMe: false, hasPassword: true, hasPasskey: false, invite: null },
    { id: "p3", name: "Sam", role: "admin", expiresAt: ago(-24 * 5), isSupport: true, isMe: false, hasPassword: true, hasPasskey: false, invite: null },
    { id: "p4", name: "Lucas", role: "member", expiresAt: ago(24 * 12), isSupport: false, isMe: false, hasPassword: true, hasPasskey: false, invite: null },
    { id: "p5", name: "Zoë", role: "member", expiresAt: null, isSupport: false, isMe: false, hasPassword: false, hasPasskey: false, invite: ago(-24 * 6) },
  ],
}
const attention: Scenario = {
  ...fine,
  backups: lateBackups,
  box: {
    ...box,
    full: true,
    stuck: true,
    capacity: { disk: 930 * GB, diskFree: 3 * GB, memory: 16 * GB, memoryFree: 1 * GB },
    apps: {
      ...apps,
      paperless: { ...apps.paperless, healthy: false },
      mealie: {
        ...apps.mealie,
        healthy: false,
        failure: { action: "start", code: "app-crashes", reason: "the app keeps crashing", reverted: false, time: ago(1) },
      },
      actual: { ...apps.actual, busy: { action: "restart", queued: false } },
      jellyfin: { ...apps.jellyfin, failure: { ...failed, time: ago(2) } },
      vaultwarden: { ...apps.vaultwarden, busy: { action: "install", queued: false, progress: { step: "download", done: 0.2 * GB, total: 0.4 * GB }, canCancel: true } },
      long: app(
        "Grandma’s genealogy and family history archive",
        "Everything we know about the family since 1780, with letters, maps, church records and a tree to click through",
        8085,
      ),
    },
  },
}
const { platform: _platform, health: _health, network: _network, look: _look, timeZone: _timeZone, capacity: _capacity, updates: _updates, ...oldBox } = attention.box
const oldApp = ({ category: _category, needs: _needs, isOwn: _isOwn, canDeleteData: _canDeleteData, busy, ...rest }: AppInfo): AppInfo => ({
  ...rest,
  busy: busy && { action: busy.action, queued: busy.queued },
})
const oldApps = Object.fromEntries(Object.entries(oldBox.apps).map(([id, app]) => [id, oldApp(app)]))
const NOTHING: AppNetwork = {
  ingress: { from: "lan" },
  egress: { internet: { mode: "none", names: [] }, lan: { mode: "none", devices: [] }, apps: [] },
  mdns: { query: false, respond: false },
}
const listed = (...names: string[]) => ({ ...NOTHING.egress, internet: { mode: "listed" as const, names } })
const STANDARD: Record<string, AppNetwork> = {
  immich: { ...NOTHING, egress: listed("tiles.immich.cloud", "huggingface.co") },
  jellyfin: { ...NOTHING, egress: listed("themoviedb.org", "fanart.tv") },
  jackett: { ...NOTHING, egress: { ...NOTHING.egress, internet: { mode: "open", names: [] } } },
  hermes: { ...NOTHING, egress: { ...NOTHING.egress, internet: { mode: "open", names: [] } } },
  paperless: { ...NOTHING, egress: listed("raw.githubusercontent.com") },
  homeassistant: { ...NOTHING, mdns: { query: true, respond: false }, egress: { internet: { mode: "open", names: [] }, lan: { mode: "all", devices: [] }, apps: [] } },
  ollama: { ...NOTHING, ingress: { from: "apps" } },
  clickstack: { ...NOTHING, ingress: { from: "lan", ports: { telemetry: "apps" } } },
  skoop: { ...NOTHING, mdns: { query: true, respond: true }, egress: { internet: { mode: "open", names: [] }, lan: { mode: "all", devices: [] }, apps: ["jackett"] } },
}
/** Each app another choice, to see how that is shown. */
const CHOSEN: Scenario["networks"] = Object.fromEntries(
  Object.entries({
    immich: { ...NOTHING, ingress: { from: "public", whole: true }, egress: listed("tiles.immich.cloud") },
    mealie: { ...NOTHING, ingress: { from: "private" } },
    paperless: NOTHING,
    audiobookshelf: { ...NOTHING, ingress: { from: "public" }, egress: { internet: { mode: "listed", names: ["podcasts.a-broadcaster-with-a-long-name.example.com", "audible.com", "openlibrary.org"] }, lan: { mode: "listed", devices: [{ id: "tv", name: "Grandma’s old television in the guest room upstairs" }, { id: "printer", name: "Printer" }] }, apps: ["jellyfin", "immich"] } },
    skoop: { ...NOTHING, egress: { internet: { mode: "listed", names: ["themoviedb.org"] }, lan: { mode: "listed", devices: [{ id: "tv", name: "Living room TV" }] }, apps: ["jackett"] } },
  } satisfies Record<string, AppNetwork>).map(([id, now]) => [id, { now, isChanging: false }]),
)
const on = { enabled: true, running: true, healthy: true, cpu: 0.01, memory: 0.4 * GB, disk: 2.3 * GB }
const MANY: Record<string, AppInfo> = {
  immich: { ...apps.immich, exposure: "public", isAway: true },
  jackett: { ...apps.jackett, ...on },
  jellyfin: { ...apps.jellyfin, ...on, exposure: "whole", isAway: true },
  karakeep: { ...apps.karakeep, ...on },
  navidrome: { ...apps.navidrome, ...on },
  freshrss: { ...apps.freshrss, ...on },
  syncthing: { ...apps.syncthing, ...on },
  hermes: { ...apps.hermes, ...on },
  n8n: app("n8n", "Lets your apps and services do things by themselves", 5678),
  forgejo: app("Forgejo", "Your code and its history, as on GitHub", 3001),
  kavita: app("Kavita", "Books, comics and manga, to read in the browser", 5001, { healthy: false }),
  vikunja: app("Vikunja", "To-do lists, together", 3456, { ...off, busy: { action: "start", queued: false } }),
  uptimekuma: app("Uptime Kuma", "Tells you when a website is down", 3002),
  sonarr: app("Sonarr", "Keeps your series complete", 8989),
}
const manyApps = (count: number) => {
  const [all, others] = [true, false].map((enabled) => Object.entries<AppInfo>({ ...apps, ...MANY }).filter(([, one]) => one.enabled === enabled))
  const more = Array.from({ length: count }, (_, i) => [`extra${i}`, app(`Extra ${i + 1}`, "One more", 9000 + i)] as const)
  return Object.fromEntries([...[...all!, ...more].slice(0, count), ...others!])
}
const withUrls = (all: Record<string, AppInfo>) => Object.fromEntries(Object.entries(all).map(([id, one]) => [id, { ...one, url: `https://${id}.maple.example.com` }]))
const asMember = (people: PersonInfo[]) => people.map((person) => ({ ...person, isMe: person.role === "member" && person.name === "Mum" }))
const LAPTOP = plugged("01D9A4C2F0", "ntfs", { id: "d2a2b3c4", name: "Old laptop", model: "Seagate Expansion", free: 120 * GB, state: "here", isReadOnly: true, inside: ["Documents", "Photos"] })
const AWAY = plugged("5f0c1d2e-77aa", "ext4", { id: "d3a2b3c4", name: "Mum’s drive", size: null, format: null, state: "away" })
const DRIVES: PluggedDrive[] = [
  // Two parts of one disk.
  { ...ARJAN, with: ["6FFF-B653"] },
  plugged("6FFF-B653", "ext4", { id: "d4a2b3c4", name: "Arjan small", model: "WD My Passport", size: 120 * GB, free: 80 * GB, state: "here", with: [ARJAN.uuid!] }),
  LAPTOP,
  AWAY,
  plugged("77AA-0001", "vfat", { id: "d5a2b3c4", name: "Camera card", label: "EOS", size: 29 * GB, state: "ejected" }),
  plugged("77AA-0002", "exfat", { id: "d6a2b3c4", name: "Big one", model: "LaCie d2", size: 7452 * GB, state: "starting" }),
  plugged("77AA-0003", "ext4", { id: "d7a2b3c4", name: "From the shed", model: "TOSHIBA MQ01", size: 298 * GB, state: "failed" }),
  STICK,
  plugged("77AA-0004", "exfat", { id: "d8a2b3c4", name: "Tapes", model: "Intenso", size: 465 * GB, failure: "the box can't read what is on that drive. Does it still work on a computer?" }),
  plugged("8f1c-22", "ext4", { label: "Backup", model: "Samsung T7", trouble: "backups", place: "usb" }),
  plugged("mac-1", "apfs", { model: "Apple SSD", trouble: "format" }),
  { ...plugged("", "", { model: "Kingston DataTraveler", size: 14 * GB, trouble: "empty" }), uuid: null, format: null },
  plugged("67E3-17ED", "vfat", { label: "EFI", model: "Apple SSD", size: 200 * MB, trouble: "starts-computers" }),
  plugged("twin-1", "ntfs", { label: "Copy", trouble: "twins" }),
  plugged("inside-1", "ext4", { model: "Samsung 870 EVO", trouble: "not-usb" }),
]
const SCENARIOS: Record<string, Scenario> = {
  fine,
  attention,
  first: {
    ...fine,
    backups: { ...noBackups, apps: {} },
    box: { ...box, apps: Object.fromEntries(Object.entries(apps).map(([id, info]) => [id, { ...info, ...available }])) },
  },
  // With an address: Vaultwarden is there, which doesn't work without.
  https: { ...fine, box: { ...box, apps: { ...withUrls(apps), vaultwarden: { ...withUrls(apps).vaultwarden!, ...on } } } },
  // One without a page, and one whose other ports people use.
  nopage: { ...fine, box: { ...box, apps: { ...apps, ollama: { ...app("Ollama", "Runs AI models for your other apps", 11434, { ports: [{ name: "For apps and programs", port: 11434, type: "api" }] }), port: undefined, path: undefined }, forgejo: app("Forgejo", "Your code and its history, as on GitHub", 3300, { ports: [{ name: "Git over SSH", port: 2222 }] }) } } },
  // One that came only for other apps, and one of which one port did.
  forapps: { ...fine, box: { ...box, apps: { ...apps, ollama: { ...app("Ollama", "Runs AI models for your other apps", 11434, { exposure: "apps" }), port: undefined, path: undefined }, clickstack: app("ClickStack", "Logs and numbers of your apps", 8123) } } },
  // Immich still answers, but its face recognition is down.
  part: { ...fine, box: { ...box, apps: { ...apps, immich: { ...apps.immich, healthy: false, failing: ["immich-machine-learning"] } } } },
  // Two that look the same, and one that another app has. The Sonoff is plugged in a few seconds after someone looks.
  devices: { ...fine, given: [{ kind: "usb", id: "0403:6001", name: "Smart meter" }, { kind: "usb", id: "0bda:b85b", serial: "00e04c000001", name: "Bluetooth" }] },
  empty: { ...fine, box: { ...box, apps: {} } },
  // What the API sends as long as the contract is not built.
  old: { ...attention, box: { ...oldBox, apps: oldApps }, isOld: true },
  // The same on a box where nothing is installed.
  oldfirst: { ...fine, box: { ...oldBox, apps: Object.fromEntries(Object.entries(oldApps).map(([id, info]) => [id, { ...info, ...available, busy: null, failure: null }])), full: false, stuck: false }, isOld: true },
  // A drive in each state, and apps that use them.
  drives: {
    ...fine,
    drives: DRIVES,
    shared: [
      ...fine.shared,
      ON_ARJAN,
      folder("s1h2o3w4", "Arjan series", onDrive(ARJAN, "Series")),
      folder("p1h2o3t4", "Photos of 2012", onDrive(LAPTOP, null)),
      folder("b1o2o3k4", "Audiobooks of Mum", onDrive(AWAY, "Audio/Books")),
    ],
    access: {
      skoop: { "media/Arjan films": { use: ON_ARJAN.id, can: "change" }, "media/Arjan series": { use: "s1h2o3w4/Kids", can: "read" } },
      immich: { library: { use: "p1h2o3t4", can: "read" } },
      audiobookshelf: { audiobooks: { use: "b1o2o3k4", can: "read" } },
    },
    backups: { ...backups, places: { ...backups.places, usb: { kind: "disk", place: { kind: "disk", disk: "8f1c-22", label: "Backup", model: "Samsung T7" }, preset: false, warning: null, checked: night(2), used: 226 * GB } } },
    box: { ...box, apps: { ...apps, skoop: { ...apps.skoop, ...on, disk: 33.6 * GB }, audiobookshelf: { ...apps.audiobookshelf, ...off, waitsForDrives: [{ id: AWAY.id!, name: AWAY.name! }] } } },
  },
  nodrives: { ...fine, drives: [] },
  insidedrive: { ...fine, drives: DRIVES.filter(({ trouble }) => trouble === "not-usb") },
  macdrive: { ...fine, drives: DRIVES.filter(({ trouble }) => trouble === "format") },
  memberdrives: { ...fine, box: { ...box, apps: { ...apps, audiobookshelf: { ...apps.audiobookshelf, ...off, waitsForDrives: [] } } }, people: asMember(fine.people) },
  // Nobody made a shared folder yet.
  nofolders: { ...fine, shared: [], access: {}, backups: { ...backups, folders: {} } },
  // All that can be with one, at once. In this one, an app from which something is taken away doesn't work without.
  folders: {
    ...fine,
    shared: [
      { ...FILMS, leaving: ["audiobookshelf"] },
      folder("h2j4", "Letters", { kind: "data" }),
      folder("q4r6", "Photos", { kind: "data", used: 41 * GB }),
      folder("m5n6", "Music", { used: 31 * GB }),
      folder("a1b2", "Games", { busy: "add" }),
      folder("c3d4", "Old photos", { kind: "data", used: 12 * GB, busy: "remove" }),
      folder("e5f6", "Comics", { gone: "not-made", failure: "something went wrong on the box" }),
      folder("g7h8", "Holiday videos", { used: 8 * GB, gone: "files-left", failure: "its files could not be deleted; the person who set up the box can do that, in /data/folders/g7h8" }),
    ],
    access: {
      skoop: { media: { use: "k3f9", can: "change" } },
      audiobookshelf: { audiobooks: { use: "m5n6/Audiobooks", can: "read" }, podcasts: { use: "m5n6/Podcasts", can: "change" } },
      immich: { library: { use: "k3f9/Home videos", can: "read" } },
      paperless: { data: { use: "h2j4", can: "change" } },
      actual: { data: { use: "q4r6", can: "read" } },
    },
    backups: {
      ...backups,
      apps: { ...backups.apps, paperless: { ...backups.apps.paperless!, warning: { code: "waiting", text: "waits until the files of \"Letters\" are back from the backups" } } },
      folders: {
        k3f9: backups.folders.k3f9!,
        h2j4: folderBackup("Letters", "data", 3 * GB, { backups: made(3 * GB, 1), waiting: true, warning: { code: "waiting", text: "waiting for its files to be restored" } }),
        q4r6: folderBackup("Photos", "data", 41 * GB, { warning: { code: "app-stuck", text: "Actual Budget did not stand still for it" } }),
        m5n6: folderBackup("Music", "media", 31 * GB, { on: true }),
      },
      deleted: {
        d2e4: { name: "Old photos", last: made(12 * GB, 4)[0]! },
        d3f5: { name: "Recipes", last: made(0.3 * GB, 9)[0]!, restore: restored({ state: "failed", keptUntil: null, warning: { code: "unreachable", text: "" } }) },
      },
    },
    box: {
      ...box,
      apps: {
        ...apps,
        skoop: { ...apps.skoop, running: true, healthy: true },
        audiobookshelf: { ...apps.audiobookshelf, busy: { action: "restart", queued: true } },
        paperless: { ...apps.paperless, ...off, waitsFor: ["h2j4"] },
        mealie: { ...apps.mealie, ...off, failure: { action: "folders", reason: "the app keeps crashing. It stays stopped, without its access to \"Films\"", reverted: false, time: ago(1) } },
      },
    },
  },
  one: { ...fine, box: { ...box, apps: { ...apps, ...Object.fromEntries(Object.entries(apps).map(([id, info]) => [id, id === "immich" ? info : { ...info, ...available }])) } } },
  // One of each: open to everyone, only its links, starting, not answering, stopped.
  many: { ...fine, box: { ...box, apps: { ...apps, ...MANY } } },
  // More than one page of them.
  ...Object.fromEntries([12, 13, 24, 40].map((count) => [`apps${count}`, { ...fine, box: { ...box, apps: manyApps(count) } }])),
  update: { ...fine, box: { ...box, updates: newer } },
  "appupdate-bad": fine,
  "appupdate-newer": fine,
  "appupdate-many": fine,
  // Everything that an app can ask for, and a long name.
  "appupdate-long": { ...fine, box: { ...box, apps: { ...apps, mealie: { ...apps.mealie, hasDoor: true, url: "https://mealie-maple.example.com", name: "Mealie, with all the recipes and shopping lists of the whole family" } } } },
  // It is undone the first time, and works the second.
  badupdate: { ...fine, box: { ...box, updates: { ...newer, last: null } } },
  undone: { ...fine, box: { ...box, updates: undone } },
  // A newer one comes out while the page is open.
  newerupdate: { ...fine, box: { ...box, updates: newer } },
  memberupdate: { ...fine, box: { ...box, updates: newer }, people: asMember(fine.people) },
  noupdate: { ...fine, box: { ...box, updates: { ...upToDate, checked: ago(50), problem: "unreachable" } } },
  untrusted: { ...fine, box: { ...box, updates: { ...upToDate, problem: "refused" } } },
  nonumber: { ...fine, box: { ...box, platform: undefined, updates: { ...upToDate, last: null } } },
  remotewaiting: { ...fine, remote: { state: "waiting", link: "https://login.tailscale.com/a/1a2b3c" } },
  remoteon: { ...fine, remote: REMOTE },
  remoteends: { ...fine, remote: { ...REMOTE, ends: ago(-24 * 9) }, box: { ...box, notices: [{ kind: "remote-ends", id: "remote-ends", level: "warn", since: null, canDismiss: false }] } },
  names: { ...fine, homeDns: { ...HOME_DNS, isOn: true, devices: 12 } },
  namesapp: { ...fine, homeDns: { ...HOME_DNS, isOn: true, devices: 12, apps: BLOCKERS, app: "adguard" } },
  namespick: { ...fine, homeDns: { ...HOME_DNS, isOn: true, devices: 12, apps: BLOCKERS } },
  namesaway: { ...fine, homeDns: { ...HOME_DNS, isOn: true, devices: 12, apps: BLOCKERS, app: "adguard", isAway: true } },
  namesnobody: { ...fine, homeDns: { ...HOME_DNS, isOn: true, devices: 0 } },
  namescircle: {
    ...fine,
    homeDns: { ...HOME_DNS, isOn: true, devices: 12, problem: "circle" },
    box: { ...box, notices: [{ kind: "home-dns", id: "home-dns-circle", problem: "circle", level: "warn", since: null, canDismiss: false }] },
  },
  remoteoffline: { ...fine, remote: { ...REMOTE, isConnected: false } },
  wireguard: { ...fine, remote: TUNNEL },
  wireguardmoved: {
    ...fine,
    remote: { ...TUNNEL, outside: "198.51.100.24", devices: TUNNEL.devices.map((device) => ({ ...device, isOld: device.id === "w2" })) },
    box: { ...box, notices: [{ kind: "remote-moved", id: "remote-moved", level: "warn", since: null, canDismiss: false }] },
  },
  wireguardshared: { ...fine, remote: { ...TUNNEL, isShared: true, devices: [] } },
  timezonefixed: { ...fine, box: { ...box, timeZone: { name: "Europe/Brussels", isFixed: true } } },
  colour: { ...fine, box: { ...box, look: { name: "Casa Janssens", color: "#f2b705" } } },
  onwifi: {
    ...fine,
    box: { ...box, network: { address: "maple-2.local", ips: ["192.168.1.24"] } },
    wifi: {
      cable: false,
      connected: "Janssens",
      networks: wifi.networks.map((one) => (one.name === "Janssens-Garden" ? { ...one, signal: 2, refused: true } : one)),
    },
  },
  // What feat/backups sends today: everything but the code.
  oldbackups: {
    ...fine,
    backups: {
      ...lateBackups,
      canShowCode: undefined,
      setup: { name: "usb", time: ago(2), state: "failed", fingerprint: null, warning: { code: "unplugged", text: "the disk for backups is not plugged in" } },
    },
  },
  // The helper again, on a box where someone else opened an app to everyone.
  helperpublic: {
    ...fine,
    people: fine.people.map((person) => ({ ...person, isMe: person.name === "Sam" })),
    networks: { immich: { now: { ...(STANDARD.immich ?? NOTHING), ingress: { from: "public" } }, isChanging: false } },
  },
  reach: { ...fine, networks: CHOSEN },
  // The page only shows it, as for a version that can't change it.
  reachlook: { ...fine, networks: CHOSEN, mayOnlyLook: true },
  // Without a VPN or a tunnel: apps only answer at home.
  homeonly: { ...fine, exposures: ["apps", "lan"] },
  nowifi: { ...fine, wifi: null },
  wifisetup: { ...fine, wifiFails: { status: 409, error: "someone is connecting the box with a phone right now", code: "wifi-setup-open" } },
  wifisilent: { ...fine, wifiFails: { status: 503, error: "the Wi-Fi does not answer", code: "wifi-no-answer" } },
  unsafe: { ...fine, backups: noBackups },
  restores: {
    ...fine,
    backups: {
      ...backups,
      apps: {
        ...backups.apps,
        immich: { ...backups.apps.immich!, restore: restored({ state: "fetching", share: 0.42, keptUntil: null }) },
        mealie: { ...backups.apps.mealie!, restore: restored({}) },
        paperless: { ...backups.apps.paperless!, restore: restored({ state: "failed", keptUntil: null, warning: { code: "app-down", text: "" } }) },
      },
    },
  },
  down: { ...fine, isDown: true },
  // Each answer takes a while, see `waitOf`. Two more apps, that have an account.
  slow: {
    ...fine,
    shared: [...fine.shared, ON_ARJAN],
    access: { skoop: { "media/Arjan films": { use: ON_ARJAN.id, can: "change" } } },
    isSlow: true, box: { ...box, apps: { ...apps, jackett: { ...apps.jackett, ...on }, jellyfin: { ...apps.jellyfin, ...on } } } },
  // Nobody uses it yet: the code is 7K3M9-QTX4B.
  new: { ...fine, session: { state: "signed-out", hostName: "maple", isNew: true }, people: [] },
  // The password is "correct horse battery" for everyone; Zoë has an invite, ZOE2-4567.
  signedout: { ...fine, session: { state: "signed-out", hostName: "maple", isNew: false } },
  // The helper: an admin with an end date.
  helper: { ...fine, people: fine.people.map((person) => ({ ...person, isMe: person.name === "Sam" })) },
  // Seen by someone who may only use the apps; with trouble that takes an admin.
  member: { ...fine, people: asMember(fine.people) },
  membertrouble: { ...attention, people: asMember(attention.people) },
  memberfolders: { ...fine, box: { ...box, apps: { ...apps, paperless: { ...apps.paperless, ...off, waitsFor: [] } } }, people: asMember(fine.people) },
  memberfirst: { ...fine, box: { ...box, apps: {} }, people: asMember(fine.people) },
}

/** The names of the accounts that the box made; Jackett only asks for a password. */
const ACCOUNTS: Record<string, string> = { jackett: "", jellyfin: "sam" }

const PASSWORD = "correct horse battery"
/** Always the same for a name, so that it can be typed in a test: ZOE2-4567. */
const inviteCode = (name: string) =>
  `${name.normalize("NFD").toUpperCase().replace(/[^A-Z]/g, "").padEnd(3, "X").slice(0, 3)}2-4567`

const states = new Map<string, Scenario>()
/** Which installation of an app is the last one asked for: an earlier, cancelled one must stop. */
const installs = new Map<string, symbol>()

const json = (body: unknown, status = 200) => Response.json(body, { status })
const HINTS: Record<string, NetworkHint[]> = {
  immich: [
    { to: "internet", name: "Maps for your photos", names: ["tiles.immich.cloud"], isNeeded: false },
    { to: "internet", name: "Recognising faces and things", names: ["huggingface.co"], isNeeded: false },
  ],
  jellyfin: [
    { to: "internet", name: "Film and series information", names: ["themoviedb.org", "fanart.tv"], isNeeded: true },
    { to: "internet", name: "Subtitles", names: ["opensubtitles.com"], isNeeded: false },
    { to: "lan", name: "Playing on TVs and speakers", isNeeded: false },
  ],
  jackett: [{ to: "internet", name: "Torrent sites", names: [], isNeeded: true }],
  skoop: [
    { to: "internet", name: "Downloading films and series", names: [], isNeeded: true },
    { to: "lan", name: "Playing on TVs", isNeeded: false },
    { to: "app", name: "Searching torrent sites", app: "jackett", isNeeded: true },
  ],
}
const SAYS_NOTHING: Reasons = { internet: null, lan: null, mdns: null, apps: {}, devices: {}, hostNetwork: null }
const REASONS: Record<string, Reasons> = {
  // As in apps/, the longest there is.
  hermes: {
    ...SAYS_NOTHING,
    internet:
      "For the AI model you choose, whose maker gets what you tell Hermes and often asks money for it, and to read any website. A website can trick it into sending away what is in it, so only give it keys and papers that you could do without.",
  },
  paperless: { ...SAYS_NOTHING, internet: "To download the languages of your papers. The papers stay on the box." },
  homeassistant: { ...SAYS_NOTHING, internet: "Its updates, and the services of the devices that you add.", lan: "To control the devices in your home.", mdns: "To find the devices in your home." },
  skoop: {
    internet: "Films and series can come from any website.",
    lan: "To play on the TVs in your home.",
    mdns: "So that the Skoop app on your TV finds it, and it finds your Chromecasts.",
    apps: { jackett: "To search torrent sites with it." },
    devices: { "/dev/dri": "To convert films on the graphics chip." },
    hostNetwork: { reason: "To find TVs, and to be found by them." },
  },
}
type Plugged = AppDevices["free"][number] & { away?: true; later?: true };
const PLUGGED: Plugged[] = [
  { kind: "usb", id: "10c4:ea60", serial: "0001", says: "Sonoff Zigbee 3.0 USB Dongle Plus", maker: "Silicon Labs", sort: "serial", later: true },
  { kind: "usb", id: "0403:6001", says: "FT232R USB UART", maker: "FTDI", sort: "serial", away: true },
  { kind: "usb", id: "0573:1573", says: "USB Audio and HID", maker: "CSCTEK", sort: "sound" },
  { kind: "usb", id: "0bda:b85b", serial: "00e04c000001", says: "Bluetooth Radio", maker: "Realtek", sort: "bluetooth" },
  { kind: "usb", id: "046d:c52b", port: "1-2", says: "USB Receiver", maker: "Logitech", sort: "input" },
  { kind: "usb", id: "046d:c52b", port: "1-4", says: "USB Receiver", maker: "Logitech", sort: "input" },
  { kind: "usb", id: "1a86:55d4", serial: "5A47012345", says: "Zigbee stick", maker: "SONOFF", sort: "serial", usedBy: "Zigbee2MQTT" } as const,
].map((one) => ({ ...one, name: one.says }) as Plugged);
const isDevice = (one: Device) => (other: Device) => one.id === other.id && one.port === other.port;
function devicesOf({ given = [], isGiving, looked = now() }: Scenario): AppDevices {
  return {
    canChange: true,
    isChanging: isGiving ?? false,
    given: given.map((one) => {
      const { says, maker, sort, away } = PLUGGED.find(isDevice(one))!;
      return { ...one, says, maker, sort, state: away ? "away" : isGiving ? "waiting" : "in-use" };
    }),
    free: PLUGGED.filter((one) => !one.away && !given.some(isDevice(one)) && (!one.later || now() - looked > 5)).map(({ away: _, later: __, ...one }) => one),
  };
}
const SEEN: SeenDevice[] = [
  { id: "tv", name: "Living room TV", ip: "192.168.1.31" },
  { id: "printer", name: "Printer", ip: "192.168.1.40" },
  { id: "router", name: "FRITZ!Box", ip: "192.168.1.1" },
]
const networkOf = (id: string, { networks, exposures, mayOnlyLook }: Scenario): AppNetworkInfo => {
  const standard = STANDARD[id] ?? NOTHING
  const { now: chosen = standard, isChanging = false } = networks[id] ?? {}
  return {
    now: chosen,
    standard,
    ...(!mayOnlyLook && { canChange: true as const }),
    isChanging,
    hints: HINTS[id] ?? [],
    blocked:
      id === "immich"
        ? [
            { to: "internet", name: "api.github.com", id: "api.github.com", times: 31, last: ago(3) },
            { to: "lan", name: "FRITZ!Box", id: "router", times: 1, last: ago(24 * 5) },
          ]
        : [],
    used: destinations(id).flatMap(({ to, id: place, isAllowed }) => (to === "internet" && isAllowed ? [place] : [])),
    exposures: exposures.filter((one) => one !== "apps" || id !== "homeassistant"),
    ...(["homeassistant", "skoop"].includes(id) && { hasMdns: true as const }),
    ...(id === "clickstack" && { ports: { telemetry: "What your apps send" } }),
    ...(chosen.ingress.from === "apps" && { forApps: [`http://${id}:11434`] }),
    opens: ["public", "whole"],
    ...(id === "jellyfin" && { hasVideo: true as const, isUnclaimed: true as const }),
    ...(!exposures.includes("public") && { publicNeeds: "tunnel" as const }),
    link: chosen.ingress.from === "public" ? `https://${id}-maple.example.com` : null,
  }
}
const UPDATES: Record<string, AppUpdate> = {
  mealie: { version: "1.5.0-1", date: "2026-12-28", asks: [] },
  immich: {
    version: "4.1.0-1",
    date: "2026-12-30",
    asks: [
      { what: "internet", name: "tiles.immich.cloud", reason: "To draw the map." },
      { what: "device", device: "/dev/dri", reason: "To convert videos on the graphics chip." },
      { what: "folder", folder: "Photos and videos", can: "read", reason: null },
    ],
  },
  // Only our own number changed.
  audiobookshelf: { version: "1.4.2-2", date: "2026-12-29", asks: [] },
}
const ASKS_ALL: AppUpdate["asks"] = [
  { what: "no-sign-in", path: null, reason: null },
  { what: "internet", name: null, reason: "To fetch recipes from any website that you give it, and the pictures that go with them." },
  { what: "lan", name: null, id: null, reason: null },
  { what: "lan", name: "Printer", id: "192.168.1.30", reason: "To print recipes." },
  { what: "app", app: "jackett", reason: "To search with it." },
  { what: "port", protocol: "tcp", port: 25565, name: "Recipes for other devices", reason: null },
  { what: "port", protocol: "udp", port: 25565, name: "Recipes for other devices", reason: null },
  { what: "device", device: "/dev/serial/by-id/usb-ITead_Sonoff_Zigbee_3.0_USB_Dongle_Plus-if00-port0", reason: "To read your kitchen scale." },
  { what: "box-network", reason: "To find printers." },
  { what: "mdns", can: "query", reason: "To find printers." },
  { what: "mdns", can: "respond", reason: "To find printers." },
  { what: "folder", folder: "Pictures", can: "change", reason: "To keep pictures where your other apps see them." },
  ...["/g/", "/api/explore/", "/icon.svg"].map((path) => ({ what: "strangers" as const, path, reason: null })),
]
const detail = (id: string, { access }: Scenario): AppDetail => ({
  version: "1.4.2-1",
  ...(id === "immich" && {
    folders: [
      { path: "library", name: "Photos and videos", kind: "data", size: 212 * GB },
      { path: "thumbs", name: "Small previews", kind: "cache", size: 1.8 * GB },
      { path: "database", name: "Albums, people and accounts", kind: "data", size: 0.9 * GB },
      { path: ".", name: null, kind: null, size: 0.2 * GB },
    ],
  }),
  ...(id === "skoop" && {
    folders: [
      // Not when all of it is a shared folder.
      ...(access.skoop?.media ? [] : [{ path: "media", name: "Movies and shows", kind: "media" as const, size: 33 * GB }]),
      { path: "config", name: "Lists, accounts and settings", kind: "settings", size: 0.05 * GB },
      { path: ".", name: null, kind: null, size: 0.55 * GB },
    ],
  }),
  links: { website: "https://example.org", docs: "https://example.org/docs", releases: "https://example.org/releases" },
  dataDir: `/data/apps/${id}`,
  uid: 32000 + Object.keys(apps).indexOf(id),
  parts: id === "skoop" ? ["folders", "skoop"].map((name) => ({ name, image: `ghcr.io/elsmr/skoop:0.7.0@sha256:${"77ab19c4".repeat(8)}`, ...(name === "folders" && { startsOnly: true as const }) })) : (id === "homeassistant" ? [] : ["server", "database"]).map((name) => ({ name, image: `ghcr.io/example/${id}-${name}:1.4.2@sha256:${"77ab19c4".repeat(8)}` })),
})
type OwnFolder = Omit<AppSharing["folders"][number], "now">
const own = (path: string, name: string | null, share: OwnFolder["share"] = null, writes = true): OwnFolder => ({ path, name, share, writes })
const OWN_FOLDERS: Record<string, OwnFolder[]> = {
  audiobookshelf: [own("audiobooks", "Audiobooks", "useful"), own("config", "Accounts, settings and progress", "risky"), own("metadata", "Covers and details of books"), own("podcasts", "Podcasts", "useful")],
  hermes: [],
  immich: [own("database", "Albums, people and accounts", "risky"), own("library", "Photos and videos")],
  jellyfin: [own("config", "Accounts and settings", "risky"), own("media", "Films and series", "useful", false)],
  skoop: [own("config", "Accounts, settings and what you watched", "risky"), { ...own("media", "Movies and shows", "useful"), many: true, taken: ["Movies", "Series"] }],
}
const ownFolders = (id: string) => OWN_FOLDERS[id] ?? [own("data", null)]
const manyIn = (id: string) => ownFolders(id).flatMap(({ path, many }) => (many ? [path] : []))
const nowOf = (id: string, access: Scenario["access"]): AppSharing["folders"] => {
  const more = Object.keys(access[id] ?? {}).flatMap((path) => {
    const list = ownFolders(id).find((one) => one.many && isOneOfMany(path, [one.path]))
    return list ? [own(path, null, list.share, list.writes)] : []
  })
  return [...ownFolders(id), ...more].map((one) => ({ ...one, now: access[id]?.[one.path] ?? null }))
}
const drivesOf = ({ drives, shared }: Scenario): Drive[] =>
  drives.map((drive) => ({ ...drive, folders: shared.flatMap(({ id, name, on, gone }) => (on && on.drive === drive.id && !gone ? [{ id, name, path: on.path }] : [])) }))
const sharedOf = ({ shared, access, drives }: Scenario): SharedFolder[] =>
  shared.map((one) => ({
    ...one,
    ...(one.on && { on: { ...one.on, isHere: drives.some(({ id, state }) => id === one.on!.drive && state === "here") } }),
    inside: ["Films", "Kids", "Series"],
    uses: Object.keys(access).flatMap((id) =>
      nowOf(id, access).flatMap(({ path, name, now }) =>
        now && idIn(now) === one.id ? [{ app: id, folder: path, folderName: name, inside: now.use.split("/").slice(1).join("/") || null, can: now.can }] : [],
      ),
    ),
  }))
const input = (kind: InputSpec["kind"], name: string, description: string, more: Partial<InputSpec> = {}): InputSpec => ({
  ...{ kind, name, description, link: null, required: false, options: {}, default: null },
  ...more,
})
const INPUTS: Record<string, Record<string, InputSpec>> = {
  hermes: { PASSWORD: input("secret", "Password for Hermes", "You sign in to Hermes with the name hermes and this password.", { required: true }) },
  karakeep: {
    OPENAI_API_KEY: input("secret", "OpenAI key", "For tags that AI makes. Without it you add tags yourself.", { link: "https://platform.openai.com/api-keys" }),
    SIGNUPS: input("yes-no", "Others can make an account", "Turn it off once everyone at home has one.", { default: "true" }),
  },
  paperless: {
    LANGUAGES: input("choices", "Languages of your papers", "So that you can find them by what is in them.", {
      required: true,
      options: { deu: "German", eng: "English", fra: "French", ita: "Italian", nld: "Dutch", pol: "Polish", spa: "Spanish" },
      default: "eng nld",
    }),
  },
}
const OWN_VARIABLES: Record<string, Record<string, OwnVariable>> = {
  skoop: {
    "skoop/SKOOP_LIBRARY__MOVIES": "/media/Movies",
    "skoop/SKOOP_LIBRARY__SERIES": "/media/Series",
    "skoop/SKOOP_DAEMON__ORIGINS": { from: "box" },
    "skoop/SKOOP_AUTH__OIDC__CLIENT_SECRET": { from: "box" },
    "folders/BUN_BE_BUN": "1",
  },
}
const standardVariables = (id: string): Record<string, OwnVariable> =>
  OWN_VARIABLES[id] ?? { "server/LOG_LEVEL": "info", "server/PUBLIC_URL": { from: "box" }, "server/DB_PASSWORD": { from: "made" }, "database/POSTGRES_PASSWORD": { from: "made" }, "database/POSTGRES_INITDB_ARGS": "" }
const VARIABLES: Record<string, Record<string, Variable>> = {
  skoop: { "skoop/OTEL_EXPORTER_OTLP_ENDPOINT": "http://clickstack:4318", "skoop/OTEL_EXPORTER_OTLP_HEADERS": { secret: true }, "skoop/SKOOP_LIBRARY__MOVIES": "/media/Films" },
  immich: { "worker/LOG_LEVEL": "debug" },
}
const variablesNow = (id: string, { variables }: Scenario) => variables?.[id] ?? VARIABLES[id] ?? {}
function variablesOf(id: string, state: Scenario): AppVariable[] {
  const [now, own] = [variablesNow(id, state), standardVariables(id)]
  return Object.keys({ ...now, ...own }).map((key) => ({ ...readVariable(key)!, ...(now[key] !== undefined && { value: now[key] }), ...(own[key] !== undefined && { own: own[key] }) }))
}
const inputsOf = (id: string, { entered = {} }: Scenario): AppInput[] =>
  Object.entries(INPUTS[id] ?? {}).map(([one, spec]) => {
    const value = entered[id]?.[one] ?? null
    return { id: one, ...spec, isSet: value !== null, ...(value !== null && spec.kind !== "secret" && { value }) }
  })
const drawnIcon = (id: string) =>
  new Response(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><circle cx="16" cy="16" r="16" fill="hsl(${(id.charCodeAt(0) * 47 + id.length * 31) % 360} 60% 40%)"/><text x="16" y="22" font-family="sans-serif" font-weight="600" font-size="17" text-anchor="middle" fill="#fff">${id[0]!.toUpperCase()}</text></svg>`,
    { headers: { "content-type": "image/svg+xml" } },
  )

/** As ROUTES in packages/server/api.ts has them, and as the contract proposes for what is not there yet. */
function needs(method: string, resource?: string, id?: string, action?: string): Permission | null {
  if (resource === "apps" && !id) return "status.read"
  if (resource?.startsWith("live") || resource?.startsWith("metrics") || (resource === "apps" && action?.startsWith("metrics"))) return "status.read"
  if (resource?.startsWith("traffic")) return "apps.logs"
  if (resource === "apps" && action && /^(log|destinations|traffic|connections)/.test(action)) return "apps.logs"
  if (resource === "apps" && method === "GET") return "apps.install"
  if (resource === "folders" || resource === "drives" || (resource === "apps" && action === "folders")) return "folders.manage"
  if (resource === "apps" && (action === "update" || action === "tile")) return "settings.manage"
  if (resource === "apps") {
    if (action === "network" || action === "devices") return "apps.network"
    if (action === "restart") return "apps.restart"
    if (action === "start" || action === "stop") return "apps.run"
    return action === "install" || action === "cancel" || action === "inputs" || action === "variables" || action === "account" ? "apps.install" : "apps.remove"
  }
  const others: Record<string, Permission> = {
    backups: "backups.manage",
    "backup-code": "backups.code",
    connections: "devices.own",
    devices: "devices.own",
    passkeys: "devices.own",
    history: "devices.own",
    look: "settings.manage",
    "time-zone": "settings.manage",
    network: "network.manage",
    notices: "settings.manage",
    people: "people.manage",
    remote: "network.manage",
    "ssh-keys": "people.manage",
    updates: "settings.manage",
    wifi: "network.manage",
  }
  return others[resource ?? ""] ?? null
}

const nameIn = (referer: string) => (URL.canParse(referer) && new URL(referer).searchParams.get("mock")) || "fine"
const scenarioOf = (name: string) => states.get(name) ?? SCENARIOS[name.split(".")[0]!] ?? fine

/** Of `slow`, in milliseconds. `app`: one of them. */
const WAITS: Record<string, number> = { session: 150, apps: 300, app: 700, devices: 900, traffic: 1000, folders: 1100, backups: 1300, destinations: 1600, live: 2000 }
export function waitOf(url: string, referer = "") {
  const [area, resource = "", id, action = "app"] = url.slice(1).split(/[/?]/)
  if (area !== "api" || !scenarioOf(nameIn(referer)).isSlow) return 0
  return WAITS[resource === "apps" && id ? action : resource] ?? 500
}

export function handle(method: string, url: string, referer = "", body: Record<string, unknown> = {}, proof?: unknown): Response | undefined {
  const [area, resource, id, action] = url.slice(1).split("/")
  if (area === "apps" && resource && !["skoop", "jackett"].includes(resource)) return drawnIcon(resource)
  // The box's own Wi-Fi has these at "/".
  const isSetup = area === "wifi-setup" || area === "wifi-setup-done"
  if (isSetup) {
    const setup = "maple-setup"
    const text =
      area === "wifi-setup"
        ? pickPage("Maple", wifi.networks, resource === "problem" ? "Maple couldn’t connect to Janssens. Is the password right?" : null)
        : connectingPage("Maple", "http://maple.local", setup, "Café <b>Zwaan</b>")
    return new Response(text, { headers: { "content-type": "text/html; charset=utf-8" } })
  }
  const isTheme = /^theme\.css(\?|$)/.test(area ?? "")
  if (area !== "api" && !isTheme) return undefined

  const name = nameIn(referer)
  const state = scenarioOf(name)
  const save = (change: Partial<Scenario>) => void states.set(name, { ...(states.get(name) ?? state), ...change })
  const saveApp = (app: string, change: Partial<AppInfo>) => {
    const { box } = states.get(name) ?? state
    save({ box: { ...box, apps: { ...box.apps, [app]: { ...box.apps[app]!, ...change } } } })
  }
  if (isTheme) {
    if (!state.box.look) return json({ error: "not found" }, 404)
    return new Response(themeCss(state.box.look), { headers: { "content-type": "text/css", "cache-control": "no-store" } })
  }
  if (state.isDown) return json({ error: "not there" }, 502)

  const person = state.people.find(({ isMe }) => isMe)
  const me: Me = person
    ? { id: person.id, name: person.name, role: person.role, permissions: permissionsOf(person) }
    : { id: "", name: "", role: "", permissions: [] }
  const needed = needs(method, resource, id, action)
  if (needed && !me.permissions.includes(needed)) return json({ error: "You can’t do that here, but an admin can" }, 403)

  const isMany = name.startsWith("appupdate-many")
  const updateOf = (app: string): AppUpdate => ({
    ...(UPDATES[app] ?? { version: "1.5.0-1", date: "2026-12-28", asks: [] }),
    ...(state.cameOut?.includes(app) && { version: "1.6.0-1", date: "2026-12-31" }),
    ...(name.startsWith("appupdate-long") && app === "mealie" && { asks: ASKS_ALL }),
  })
  const hasUpdate = (app: string) => (isMany || UPDATES[app] !== undefined) && state.box.apps[app]?.enabled && !state.updated?.includes(app)
  if (method === "GET") {
    const { box, isOld, dismissed } = state
    if (resource === "session") return json({ ...state.session, name: box.look?.name, ...(state.session.state === "signed-in" && { me }) })
    if (resource === "passkeys") return json([{ id: "k1", name: "iPhone", added: ago(24 * 3) }] satisfies Passkey[])
    if (resource === "devices") {
      const all = state.devices.map((device) => ({ ...device, personName: state.people.find(({ id }) => id === device.person)?.name ?? "", current: me.id === "p1" ? device.current : device.person === me.id }))
      const isAdmins = (id: string) => state.people.find((one) => one.id === id)?.role === "admin"
      const canChange = (id: string) => id === me.id || me.permissions.includes("people.manage") || !isAdmins(id)
      const listed = all.map((device) => ({ ...device, canChange: canChange(device.person) }))
      return json(listed.filter((device) => me.permissions.includes("devices.manage") || device.person === me.id) satisfies DeviceInfo[])
    }
    if (resource === "people") return json(state.people)
    if (resource === "ssh-keys") return json(state.sshKeys)
    if (resource?.startsWith("history") && !isOld) {
      const isMine = ({ by }: HistoryLine) => typeof by === "object" && by?.id === me.id
      return json({ lines: HISTORY.filter((line) => me.permissions.includes("history.all") || isMine(line)), hasOlder: false } satisfies HistoryPage)
    }
    if (resource === "connections") {
      const all = state.connections.map((one) => ({ ...one, canChange: one.person === me.id || me.permissions.includes("people.manage") }))
      return json(all.filter((one) => me.permissions.includes("devices.manage") || one.person === me.id) satisfies AppConnection[])
    }
    if (resource === "network" && id === "devices" && !isOld) return json(SEEN)
    if (resource === "folders" && !isOld) return json(sharedOf(state))
    if (resource === "drives" && !isOld) return json(drivesOf(state))
    if (resource === "wifi" && !isOld) return json(state.wifi)
    if (resource === "remote" && !isOld) return json(state.remote ?? { state: "off" })
    if (resource === "home-dns" && !isOld) return json(state.homeDns ?? HOME_DNS)
    if (resource === "address" && !isOld) return json({ state: "on", domain: "maple.example.com", zone: "example.com", ip: "192.168.1.24", until: ago(-24 * 60), restarts: ["Immich"], closes: [], breaks: Object.values(state.box.apps).flatMap((one) => (one.needsHttps && one.enabled ? [one.name] : [])), ...(state.exposures.includes("public") && { hasTunnel: true }) } satisfies AddressPage)
    if (resource === "backups" && id === "disks" && !isOld) {
      return json([{ disk: "8f1c-22", label: "Photos", model: "Samsung T7", size: 1000 * GB }] satisfies BackupDisk[])
    }
    if (resource === "backups" && !isOld) return json(state.backups)
    const asked = new URL(url, "http://maple").searchParams
    const range = (asked.get("range") ?? "day") as MetricsRange
    if (resource?.startsWith("live")) {
      if (asked.has("log") && !me.permissions.includes("apps.logs")) return json({ error: "not allowed" }, 403)
      return live(asked.get("app"), asked, () => (states.get(name) ?? state).box)
    }
    if (resource?.startsWith("traffic") && !isOld) {
      const ids = Object.keys(state.box.apps).filter((one) => state.box.apps[one]!.enabled)
      return json({ ...traffic(ids, asked), egress: Object.fromEntries(ids.map((one) => [one, networkOf(one, state).now.egress])) })
    }
    if (resource?.startsWith("metrics") && !isOld) return json(metrics(null, range, box, eachOf(asked)))
    if (resource === "apps" && id && action && !isOld) {
      const [what] = action.split("?")
      if (what === "devices") {
        if (!state.looked) save({ looked: now() })
        return json(devicesOf(states.get(name) ?? state))
      }
      if (what === "metrics") return json(metrics(id, range, box))
      if (what === "log") return json(log(id, asked))
      if (what === "destinations") return json(destinations(id))
      if (what === "connections") return json(connections(id, asked))
      if (what === "traffic") return json({ ...traffic([id], asked), egress: { [id]: networkOf(id, state).now.egress } })
      return json({ error: "not found" }, 404)
    }
    if (resource === "apps" && id && !isOld) return json({ ...detail(id, state), ...(INPUTS[id] && { inputs: inputsOf(id, state) }), ...(state.box.apps[id]?.enabled && ACCOUNTS[id] !== undefined && { account: { name: ACCOUNTS[id] } }), ...(id === "homeassistant" ? { canHaveDevices: true } : { variables: variablesOf(id, state) }), network: networkOf(id, state), reasons: REASONS[id] ?? SAYS_NOTHING, ...(me.permissions.includes("folders.manage") && id !== "homeassistant" && { sharing: { folders: nowOf(id, state.access), isChanging: state.doing?.[id] === "folders" } satisfies AppSharing }), ...(state.updated?.includes(id) ? { version: updateOf(id).version } : hasUpdate(id) && { update: updateOf(id) }) })
    if (resource !== "apps" || id) return json({ error: "not found" }, 404)
    const hasPlace = Object.keys(state.backups.places).length > 0
    const last = Math.min(...Object.values(state.backups.apps).map(({ backups }) => backups[0]?.time ?? 0))
    const lastBackup = hasPlace && last > 0 && Number.isFinite(last) ? last : null
    const isLate = lastBackup !== null && lastBackup < ago(48)
    const backupNotices: Notice[] = [
      ...(hasPlace || Object.keys(state.backups.apps).length === 0 ? [] : [{ kind: "backup-none", id: "backup-none", level: "warn", since: null, canDismiss: true } as const]),
      ...(hasPlace && state.backups.canShowCode && state.backups.sheetShown === null ? [{ kind: "backup-code-unseen", id: "backup-code-unseen", level: "warn", since: null, canDismiss: false } as const] : []),
      ...(isLate ? [{ kind: "backup-late", id: "backup-late", level: "warn", since: lastBackup, canDismiss: false } as const] : []),
    ]
    const address = box.network?.address ?? ""
    const isTaken = !isOld && address !== `${box.hostName}.local`
    const addressNotices: Notice[] = isTaken
      ? [{ kind: "address-taken", id: "address-taken", level: "warn", since: null, canDismiss: false, address }]
      : []
    const running = Object.entries(box.apps).map(([key, app]) => {
      const { cpu } = metrics(key, "hour", box, [], 1)
      const account = app.enabled && ACCOUNTS[key] !== undefined && me.permissions.includes("apps.install") && { account: { hasName: ACCOUNTS[key] !== "" } }
      return [key, { ...app, ...account, ...(me.permissions.includes("settings.manage") && hasUpdate(key) && { newer: updateOf(key).version }), cpu: app.cpu === null ? null : (cpu.at(-1) ?? null) }] as const
    })
    const notices = noticesOf({ ...box, apps: Object.fromEntries(running) }, [...addressNotices, ...backupNotices]).filter(({ id }) => !dismissed.includes(id))
    return json(isOld ? { ...box, me } : { ...box, apps: Object.fromEntries(running), notices, lastBackup, me })
  }

  const isProven = state.proof !== undefined && state.proof.proof === proof && state.proof.until > now()
  const saveBackups = (change: Partial<BackupInfo>) =>
    save({ backups: { ...(states.get(name) ?? state).backups, ...change } })
  if (resource === "backups" && !id) {
    saveBackups({ running: true })
    const done = (app: AppBackup): AppBackup => ({ ...app, warning: null, backups: [{ place: "offsite", id: "new", time: now(), size: app.backups[0]?.size ?? 0.1 * GB }, ...app.backups] })
    const finish = () =>
      saveBackups({ running: false, apps: Object.fromEntries(Object.entries(state.backups.apps).map(([app, backup]) => [app, done(backup)])) })
    setTimeout(finish, 3000)
  }
  const [, , , target, verb] = url.slice(1).split("/")
  if (resource === "backups" && (id === "apps" || id === "folders") && target && (verb === "restore" || verb === "put-back" || verb === "start-empty")) {
    if (!isProven) return json({ error: "type your password again", code: "password-needed" }, 403)
    const gone = state.backups.deleted?.[target]
    if (gone) {
      const { [target]: _, ...deleted } = state.backups.deleted!
      const restore = restored({ state: "fetching", time: now(), backup: gone.last.time, share: 0.3, keptUntil: null })
      saveBackups({ deleted: { ...deleted, [target]: { ...gone, restore } } })
      setTimeout(() => save({ shared: [...(states.get(name) ?? state).shared, folder(target, gone.name, { kind: "data" })] }), 4000)
      return json({}, 202)
    }
    const change = (more: Partial<FolderBackup>) => {
      const all = (states.get(name) ?? state).backups
      saveBackups({ [id]: { ...all[id], [target]: { ...all[id][target]!, ...more } } })
    }
    const backup = verb === "restore" ? (state.backups[id][target]!.backups.find((one) => one.id === body.backup)?.time ?? null) : null
    const tell = (more: Partial<RestoreInfo>) => change({ restore: { state: "fetching", time: now(), backup, share: 0, keptUntil: null, warning: null, ...more } })
    if (verb === "start-empty") {
      change({ waiting: false, warning: null })
      return json({}, 202)
    }
    tell({})
    for (const step of [1, 2, 3]) setTimeout(() => tell({ share: step / 4 }), step * 1500)
    setTimeout(() => tell({ state: "placing", share: 1 }), 6000)
    setTimeout(() => {
      change({ waiting: false, warning: null })
      tell({ state: "done", share: 1, keptUntil: now() + 7 * 86_400 })
    }, 9000)
    return json({}, 202)
  }
  if (resource === "backups" && id === "apps" && target && state.backups.apps[target]) {
    const backup = state.backups.apps[target]
    const folder = String(body.folder)
    if (verb === "off" && backup.folders[folder]?.policy === "required" && !body.understood) return json({ warning: "" }, 409)
    const folders = { ...backup.folders, [folder]: { ...backup.folders[folder]!, on: verb === "on" } }
    saveBackups({ apps: { ...state.backups.apps, [target]: { ...backup, folders } } })
  }
  if (resource === "backups" && id === "folders" && target && state.backups.folders[target]) {
    const backup = state.backups.folders[target]
    if (verb === "off" && backup.policy === "required" && !body.understood) return json({ warning: "" }, 409)
    const on = verb === "on"
    saveBackups({ folders: { ...state.backups.folders, [target]: { ...backup, on, warning: on || backup.policy !== "required" ? null : { code: "off", text: "" } } } })
  }
  if (resource === "backups" && id === "places" && target) {
    const { places, apps } = state.backups
    if (verb === "remove") {
      if (!body.understood) return json({ warning: "" }, 409)
      saveBackups({ places: Object.fromEntries(Object.entries(places).filter(([other]) => other !== target)), setup: { name: target, state: "done", time: now(), fingerprint: null, warning: null } })
      return json({}, 202)
    }
    const sent = body.place as BackupPlace | undefined
    if (sent?.kind === "s3" && !/^[a-z0-9][a-z0-9.-]+$/.test(sent.bucket)) {
      return json({ error: "check the name of the bucket", code: "place-bucket-invalid" }, 400)
    }
    const disk = { label: "Photos", model: "Samsung T7" }
    const place = sent?.kind === "disk" ? { ...sent, ...disk } : (sent ?? places[target]?.place ?? null)
    if (!place) return json({ error: "there is no such backup place", code: "place-gone" }, 404)
    const step = (state: "checking" | "saving" | "done") => saveBackups({ setup: { name: target, time: now(), state, fingerprint: null, warning: null } })
    const fail = (code: "sign-in-refused" | "other-host") => saveBackups({ setup: { name: target, time: now(), state: "failed", fingerprint: code === "other-host" ? "SHA256:XqpGJ9Yb1cH0r6zTgXo3v8N2mQeLkWfUuSdRtBaPyIw" : null, warning: { code, text: "" } } })
    if (body.trustNewHost && !body.secret) return json({ error: "fill in the sign-in", code: "place-sign-in-empty" }, 400)
    if (String(body.secret ?? "").startsWith("PuTTY-User-Key-File")) return json({ error: "PuTTY keys don't work here", code: "place-key-format" }, 400)
    step("checking")
    setTimeout(() => {
      if (body.secret === "wrong") return fail("sign-in-refused")
      if (place.kind === "ssh" && place.host === "replaced.example" && !body.trustNewHost) return fail("other-host")
      step("saving")
      setTimeout(() => {
        const added = { kind: place.kind, place, preset: false, warning: null, checked: null, used: places[target]?.used ?? null }
        saveBackups({
          places: { ...places, [target]: added },
          config: { backups: [{ place: target, id: "c2", time: now(), size: 0.002 * GB }], warning: null },
          apps: Object.fromEntries(
            Object.entries(apps).map(([app, backup]) => [app, { ...backup, warning: backup.backups.length > 0 ? null : { code: "never" as const, text: "not backed up yet" } }]),
          ),
        })
        step("done")
      }, 2500)
    }, 2500)
  }
  if (resource === "backup-code") {
    if (!isProven) return json({ error: "type your password again", code: "password-needed" }, 403)
    saveBackups({ sheetShown: now() })
    const code = id === "replace" ? "W4VN-2HD8-TQ6K-X0ZB-9MFR-3GEA" : "7K3M-9QTX-0F4B-HW2E-RC8N-5YJD"
    return json({ code, places: ["offsite: sftp://u123456-sub1@u123456.your-storagebox.de:23/backups"] })
  }
  if (resource === "remote" && state.remote?.state === "wireguard" && id !== "off") {
    const tunnel = state.remote
    if (id === "address") {
      const { host } = body as { host: string }
      if (!host.includes(".")) return json({ error: "Give an address like 203.0.113.7, or a name like home.example.com" }, 400)
      save({ remote: { ...tunnel, host, devices: tunnel.devices.map((device) => ({ ...device, isOld: true })) } })
      return json({})
    }
    if (action === "add") {
      if (!isProven) return json({ error: "type your password again", code: "password-needed" }, 403)
      const { person, name } = body as { person: string; name: string }
      save({ remote: { ...tunnel, devices: [...tunnel.devices, { id: `w${now()}`, person, name, isOld: false, seen: null }] } })
      return json({ config: "[Interface]\n", code: CODE })
    }
    save({ remote: { ...tunnel, devices: tunnel.devices.filter((device) => device.id !== action) } })
    return json({})
  }
  if (resource === "remote" && id === "wireguard") {
    if (!isProven) return json({ error: "type your password again", code: "password-needed" }, 403)
    save({ remote: { ...TUNNEL, devices: [] } })
    return json({})
  }
  if (resource === "home-dns") {
    const homeDns = state.homeDns ?? HOME_DNS
    if (id !== "on" && !isProven) return json({ error: "type your password again", code: "password-needed" }, 403)
    save({ homeDns: { ...homeDns, busy: id === "off" ? "off" : "on" } })
    const after = id === "app" ? { ...homeDns, app: body.app as string | null, isAway: false } : id === "on" ? { ...homeDns, isOn: true, devices: 0 } : { ...HOME_DNS, apps: homeDns.apps }
    setTimeout(() => save({ homeDns: after }), 3000)
    return json({}, 202)
  }
  if (resource === "remote") {
    if (id === "connect" && !isProven) return json({ error: "type your password again", code: "password-needed" }, 403)
    save({ remote: id === "off" ? { state: "off" } : { state: "waiting", link: null } })
    const next = (after: number, remote: RemoteInfo) => setTimeout(() => (states.get(name) ?? state).remote?.state === "waiting" && save({ remote }), after)
    if (id === "connect") {
      next(2000, { state: "waiting", link: "https://login.tailscale.com/a/1a2b3c" })
      next(12_000, REMOTE)
    }
    return json({})
  }
  const saveShared = (id: string, change: Partial<Shared> | null) =>
    save({ shared: (states.get(name) ?? state).shared.flatMap((one) => (one.id !== id ? [one] : change ? [{ ...one, ...change }] : [])) })
  const saveDrives = (uuids: unknown[], change: Partial<PluggedDrive> | null) =>
    save({ drives: (states.get(name) ?? state).drives.flatMap((one) => (!uuids.includes(one.uuid) ? [one] : change ? [{ ...one, ...change }] : [])) })
  if (resource === "drives" && id === "add") {
    const found = state.drives.find(({ uuid }) => uuid === body.uuid)
    if (!found) return json({ error: "that drive is not plugged in" }, 404)
    const added = { id: Math.random().toString(36).slice(2, 10).padEnd(8, "x"), name: String(body.name) }
    saveDrives([found.uuid], { ...added, busy: "add", failure: null })
    // Call it "wrong" to see it fail.
    const isWrong = body.name === "wrong"
    setTimeout(() => saveDrives([found.uuid], isWrong ? { busy: null, failure: "the box can't read what is on that drive. Does it still work on a computer?" } : { busy: null, state: "here", free: found.size! / 2, inside: ["Films", "Photos"] }), 3000)
    return json({ id: added.id }, 202)
  }
  if (resource === "drives" && id) {
    const found = drivesOf(state).find((one) => (action === "remove" ? one.id : one.uuid) === id)
    if (!found) return json({ error: "that drive is not there" }, 404)
    if (action === "remove") {
      if (found.folders.length > 0) return json({ error: "first remove the shared folders on it" }, 409)
      saveDrives([found.uuid], { busy: "remove" })
      setTimeout(() => saveDrives([found.uuid], found.state === "away" ? null : { id: undefined, name: undefined, free: undefined, inside: undefined, isReadOnly: undefined, busy: null, state: "plugged" }), 3000)
      return json({}, 202)
    }
    if (action === "eject" && state.backups.running && found.place) return json({ error: "the box is busy with the backups; try again when that is done" }, 409)
    const gone = [found, ...state.drives.filter(({ uuid }) => found.with?.includes(uuid!))]
    const users = [...new Set(sharedOf(state).flatMap(({ on, uses }) => (gone.some((one) => one.id === on?.drive) ? uses.map(({ app }) => app) : [])))]
    saveDrives(gone.map(({ uuid }) => uuid), { state: action === "eject" ? "ejected" : found.id ? "here" : "plugged" })
    // One that was stopped by hand stays so.
    for (const app of users.filter((one) => (action === "eject" ? state.box.apps[one]?.running : state.box.apps[one]?.waitsForDrives))) saveApp(app, action === "eject" ? { ...off, waitsForDrives: gone.map((one) => ({ id: one.id!, name: one.name! })).slice(0, 1) } : { running: true, healthy: true, waitsForDrives: undefined })
    return json({})
  }
  if (resource === "folders" && id === "add") {
    const { name: called, kind = "data", drive, path = null } = body as Partial<SharedFolderSetting>
    const isOn = state.drives.find((one) => one.id === drive && drive !== undefined)
    const other = isOn && overlapping({ drive, ...(path && { path }) }, Object.fromEntries(state.shared.map(({ id, on }) => [id, on && { drive: on.drive, ...(on.path && { path: on.path }) }])))
    if (other) return json({ error: `"${state.shared.find((one) => one.id === other)!.name}" has files there already` }, 409)
    // Call it "wrong" to see it fail.
    const made = folder(Math.random().toString(36).slice(2, 10).padEnd(8, "x"), String(called), { ...(isOn ? { kind: null, ...onDrive(isOn, path) } : { kind }), busy: "add" })
    save({ shared: [...state.shared, made], ...(!isOn && { backups: { ...state.backups, folders: { ...state.backups.folders, [made.id]: folderBackup(made.name, kind, null) } } }) })
    setTimeout(() => saveShared(made.id, { busy: null, ...(called === "wrong" && { gone: "not-made", failure: "something went wrong on the box" }) }), 3000)
    return json({ id: made.id }, 202)
  }
  if (resource === "folders" && id && action === "remove") {
    const one = sharedOf(state).find((one) => one.id === id)
    if (!one || one.gone === "not-made") return json({ error: "that shared folder is not there" }, 404)
    if (one.uses.length > 0) return json({ error: "first take it away from every app" }, 409)
    if (!one.on && !body.understood) return json({ warning: "" }, 409)
    if (!one.on && !isProven) return json({ error: "type your password again", code: "password-needed" }, 403)
    saveShared(id, { busy: "remove", failure: null, gone: undefined })
    setTimeout(() => saveShared(id, null), 4000)
    return json({}, 202)
  }
  /** Why the box refuses it, or else done. */
  const share = (id: string, asked: Record<string, Access | null>) => {
    const had = state.access[id] ?? {}
    const usable = Object.fromEntries(state.shared.filter(({ gone, busy }) => !gone && busy !== "remove").map((one) => [one.id, one]))
    const problem = accessProblem(asked, had, ownFolders(id).map(({ path }) => path), usable, manyIn(id))
    if (problem) return json({ error: problem }, 400)
    const away = Object.entries(asked).flatMap(([path, access]) => sharedOf(state).filter((one) => access && one.id === idIn(access) && had[path]?.use !== access.use)).find(({ on }) => on && !on.isHere)
    if (away) return json({ error: `first plug in the drive "${away.on!.name}"` }, 409)
    if (Object.values(asked).some((access) => access !== null) && !isProven) return json({ error: "type your password again", code: "password-needed" }, 403)
    const has = Object.fromEntries(Object.entries({ ...had, ...asked }).filter((one): one is [string, Access] => one[1] !== null))
    const { access } = states.get(name) ?? state
    save({ access: { ...access, [id]: has } })
    return { had, has }
  }
  const prove = () => {
    const proof: Proof = { proof: crypto.randomUUID(), seconds: 300 }
    save({ proof: { ...proof, until: now() + proof.seconds } })
    return json(proof)
  }
  const signIn = (id: string, people = state.people) =>
    save({
      session: fine.session,
      signedIn: true,
      tries: 0,
      people: people.map((person) => ({ ...person, isMe: person.id === id })),
    })
  const codeOf = (typed: unknown) => String(typed).toUpperCase().replace(/[^0-9A-Z]/g, "")
  const invited = (code: string) => state.people.find((person) => person.invite !== null && codeOf(inviteCode(person.name)) === code)
  const isFirst = (code: string) => state.people.length === 0 && code === "7K3M9QTX4B"
  if (resource === "sign-in") {
    const tries = (state.tries ?? 0) + 1
    if (tries > 5) return json({ error: "too many tries", code: "wait", seconds: 5 }, 429)
    const person = state.people.find((one) => one.name.toLowerCase() === String(body.name).toLowerCase() && one.hasPassword)
    // Four waits, the fifth is right again, so that someone can see both.
    if (!person || body.password !== PASSWORD) {
      save({ tries })
      if (tries === 5) setTimeout(() => save({ tries: 0 }), 5000)
      return json({ error: "the name or the password is wrong", code: "wrong-password" }, 403)
    }
    if (person.expiresAt !== null && person.expiresAt < now()) return json({ error: "their time is over", code: "access-ended" }, 403)
    signIn(person.id)
    return prove()
  }
  if (resource === "codes") {
    const code = codeOf(body.code)
    const person = invited(code)
    if (!person && !isFirst(code)) return json({ error: "that code doesn't work", code: "code-refused" }, 403)
    if (id === "look") return json({ person: person?.name ?? null } satisfies CodeInfo)
    if (String(body.password).length < MIN_PASSWORD) return json({ error: "too short", code: "password-short" }, 400)
    const first: PersonInfo = { id: "p1", name: String(body.name), role: "admin", expiresAt: null, isSupport: false, isMe: true, hasPassword: true, hasPasskey: false, invite: null }
    if (person) signIn(person.id, state.people.map((one) => (one === person ? { ...one, hasPassword: true, hasPasskey: false, invite: null } : one)))
    else signIn("p1", [first])
    return prove()
  }
  // An app asks with /?mock=fine&sig=x; with &prompt=login it wants the password again, with &client_id=tool or claude to
  // be connected.
  if (resource === "continue") {
    const asked = new URLSearchParams(String(body.query))
    if (asked.get("client_id") === "gone") return json({ error: "not found" }, 404)
    if (asked.get("prompt") === "login" && !state.signedIn) return json({ error: "Type your password first", code: "password-needed" }, 403)
    const app = ASKING[asked.get("client_id") ?? ""]
    if (app) return json({ ask: { ...app, query: String(body.query) } satisfies ConsentRequest })
    return json({ to: "/wifi-setup?back-in-the-app" })
  }
  if (resource === "consent") return json({ to: `/wifi-setup?${body.accept ? "connected" : "not-connected"}` })
  if (resource === "sign-out") {
    save({ session: { state: "signed-out", hostName: "maple", isNew: false } })
    return json({})
  }
  if (resource === "password" && id === "confirm") {
    if (body.password !== PASSWORD) return json({ error: "wrong", code: "wrong-password" }, 403)
    return prove()
  }
  if (resource === "password") {
    if (body.current !== PASSWORD) return json({ error: "wrong", code: "wrong-password" }, 403)
    save({ devices: state.devices.filter((device) => device.current || device.person !== me.id) })
    return prove()
  }
  const addPerson = ({ name: called, role = "member", expiresAt = null, isSupport = false }: NewPerson) => {
    const added = { id: `p${Date.now()}`, name: called, role, expiresAt, isSupport, isMe: false, hasPassword: false, hasPasskey: false, invite: ago(-24 * 7) }
    save({ people: [...state.people, added] })
    return added.id
  }
  const isTaken = (called: unknown, id?: string) =>
    state.people.some((person) => person.id !== id && person.name.toLowerCase() === String(called).toLowerCase())
  if (resource === "people" && action !== "remove" && !url.endsWith("/invite/withdraw") && !isProven) {
    return json({ error: "type your password again", code: "password-needed" }, 403)
  }
  if (resource === "me" && id === "name") {
    if (!isProven) return json({ error: "type your password again", code: "password-needed" }, 403)
    if (isTaken(body.name, me.id)) return json({ error: "taken", code: "name-taken" }, 409)
    save({ people: state.people.map((person) => (person.id === me.id ? { ...person, name: String(body.name) } : person)) })
    return json({})
  }
  if (resource === "me" && id === "app-order") {
    save({ box: { ...state.box, appOrder: body.order as string[] } })
    return json({})
  }
  if (resource === "people" && id === "add") {
    if (isTaken(body.name)) return json({ error: `There is already someone called ${String(body.name)}`, code: "name-taken" }, 409)
    return json({ id: addPerson(body as NewPerson), code: inviteCode(String(body.name)), until: ago(-24 * 7) })
  }
  if (resource === "people" && url.endsWith("/invite/withdraw")) {
    if (!state.people.some((person) => person.id === id && person.invite !== null)) return json({ error: "there is no open invite" }, 404)
    save({ people: state.people.map((person) => (person.id === id ? { ...person, invite: null } : person)) })
    return json({})
  }
  if (resource === "ssh-keys") {
    if (!isProven) return json({ error: "type your password again", code: "password-needed" }, 403)
    save({ sshKeys: state.sshKeys.filter((key) => key.id !== id) })
    return json({})
  }
  if (resource === "people" && id && action === "ssh-key") {
    const [, name] = /^ssh-\S+ \S+ ?(.*)$/.exec(String(body.key).trim()) ?? []
    if (name === undefined) return json({ error: "That is not one public SSH key", code: "key-refused" }, 400)
    save({ sshKeys: [...state.sshKeys, { id: `s${Date.now()}`, person: id, name: name || "SHA256:AbCdEfGhIjKl", added: now() }] })
    return json({})
  }
  if (resource === "people" && id && action === "invite") {
    save({ people: state.people.map((person) => (person.id === id ? { ...person, invite: ago(-24 * 7) } : person)) })
    return json({ code: inviteCode(state.people.find((person) => person.id === id)?.name ?? ""), until: ago(-24 * 7) } satisfies Invite)
  }
  if (resource === "people" && id) {
    if (action === "change" && isTaken(body.name, id)) return json({ error: `There is already someone called ${String(body.name)}`, code: "name-taken" }, 409)
    const people = state.people.flatMap((person) =>
      person.id !== id ? [person] : action === "remove" ? [] : [{ ...person, ...(body as Partial<PersonInfo>), ...((body.role ?? person.role) !== person.role && { invite: null }) }],
    )
    if (!people.some(({ role, expiresAt }) => role === "admin" && expiresAt === null)) {
      return json({ error: "Someone has to be an admin without an end date. Make someone else one first", code: "last-admin" }, 409)
    }
    save({ people, ...(action === "remove" && { devices: state.devices.filter(({ person }) => person !== id) }) })
  }
  if (resource === "wifi") {
    if (state.wifiFails) return json(state.wifiFails, state.wifiFails.status)
    if (!state.wifi) return json({ error: "this box has no Wi-Fi", code: "wifi-no-card" }, 404)
    const { networks, connected, cable } = state.wifi
    const target = String(body.name)
    if (id === "forget") {
      if (target === connected && !cable && !body.evenIfConnected) return json({ error: "the box is connected through this network", code: "wifi-in-use" }, 409)
      if (!networks.some((one) => one.known && one.name === target)) return json({ error: "the box does not know that network", code: "wifi-unknown" }, 404)
      const rest = networks.flatMap((one) => (one.name !== target ? [one] : one.signal === null ? [] : [{ ...one, known: false, refused: false }]))
      save({ wifi: { ...state.wifi, networks: rest } })
    }
    if (id === "add") {
      if (new TextEncoder().encode(target).length > 32) return json({ error: "that is not a Wi-Fi network's name", code: "wifi-name-invalid" }, 400)
      if (body.password === null && !networks.some((one) => one.name === target && one.signal !== null && !one.secured)) {
        return json({ error: "that network needs its password", code: "wifi-password-missing" }, 400)
      }
      if (typeof body.password === "string" && !/^[\x20-\x7e]{8,63}$/.test(body.password)) {
        return json({ error: "a Wi-Fi password has 8 to 63 letters, digits and signs", code: "wifi-password-invalid" }, 400)
      }
      const old = networks.find((one) => one.name === target)
      const added = { name: target, signal: old?.signal ?? null, secured: body.password !== null, known: true, refused: body.password === "wrong password" }
      save({ wifi: { ...state.wifi, networks: [added, ...networks.filter((one) => one.name !== target)].toSorted((a, b) => Number(b.known) - Number(a.known)) } })
    }
  }
  if (resource === "network" && id === "rename") {
    if (body.hostName === "printer") return json({ error: "another device has that name", code: "address-in-use" }, 409)
    return json({}, 202)
  }
  if (resource === "updates" && state.box.updates) {
    const { updates } = state.box
    const saveUpdates = (change: Partial<Updates>, rest: Partial<BoxInfo> = {}) => {
      const { box } = states.get(name) ?? state
      save({ box: { ...box, ...rest, updates: { ...box.updates!, ...change } } })
    }
    if (id === "look") {
      saveUpdates({ isLooking: true })
      setTimeout(() => saveUpdates({ isLooking: false, ...(updates.problem ? {} : { checked: now() }) }), 1500)
    }
    if (id === "install" && updates.available && name.startsWith("newerupdate") && body.version === "0.4.3") {
      saveUpdates({ problem: "newer", available: { ...updates.available, version: "0.4.4" } })
    } else if (id === "install" && updates.available) {
      const { version } = updates.available
      const isBad = name.startsWith("badupdate") && !updates.last
      saveUpdates({ installing: { version: null } })
      setTimeout(() => saveUpdates({ installing: { version } }), 1500)
      setTimeout(() => {
        const last = { version, time: now(), failure: isBad ? { reason: "Mealie: the app keeps crashing", reverted: true, dataFrom: { mealie: now() - 8 } } : null }
        if (isBad) saveUpdates({ installing: null, last })
        else saveUpdates({ installing: null, last, available: null }, { platform: { version, updated: now() } })
      }, 8000)
    }
  }
  if (resource === "time-zone") save({ box: { ...state.box, timeZone: { name: (body as { timeZone: string }).timeZone, isFixed: false } } })
  if (resource === "look") save({ box: { ...state.box, look: { ...state.box.look!, ...(body as Partial<Look>) } } })
  if (resource === "notices" && id) save({ dismissed: [...state.dismissed, id] })
  if (resource === "connections" && action === "remove") save({ connections: state.connections.filter((one) => one.id !== id) })
  if (resource === "devices" && action === "remove") save({ devices: state.devices.filter((device) => device.id !== id) })
  if (resource === "apps" && id && action && state.box.apps[id]) {
    const applyNetwork = (change: NetworkChange) => {
      const { now: before, standard } = networkOf(id, state)
      const chosen = networkAfter(before, standard, change)
      const set = (now: AppNetwork, isChanging: boolean) => save({ networks: { ...(states.get(name) ?? state).networks, [id]: { now, isChanging } } })
      set(chosen, true)
      saveApp(id, { exposure: opennessOf(chosen.ingress), isAway: isAway(chosen.ingress) || undefined })
      // By then there can be a newer choice.
      setTimeout(() => set(networkOf(id, states.get(name) ?? state).now, false), 3000)
    }
    const change = (action === "network" ? body : (body.network ?? {})) as NetworkChange
    const { now: current, standard: catalog } = networkOf(id, state)
    const from = change.ingress === null ? catalog.ingress.from : change.ingress?.from
    if (from === "public" && current.ingress.from !== "public" && !me.permissions.includes("apps.public")) {
      return json({ error: "You can’t do that here, but an admin can" }, 403)
    }
    if (action === "account") {
      if (!isProven) return json({ error: "type your password again", code: "password-needed" }, 403)
      return json({ name: ACCOUNTS[id] ?? "", password: "mK4tRw8ZpQ2vLx7NbC3d", key: "4f1d8a0c96be4c5b8b0a7a3f5e2d1c90" } satisfies AppAccount)
    }
    const asItCame = { icon: (SCENARIOS[name.split(".")[0]!] ?? fine).box.apps[id]?.icon, tile: undefined }
    if (action === "tile") {
      const { color, picture } = body as TileChange
      const { icon, tile } = state.box.apps[id]
      const after = {
        color: color === undefined ? tile?.color : (color ?? undefined),
        picture: picture === undefined ? tile?.picture : picture?.shape,
      }
      saveApp(id, {
        icon: picture === undefined ? icon : picture ? `data:image/png;base64,${picture.png}` : asItCame.icon,
        tile: after.color || after.picture ? after : undefined,
      })
      return json({})
    }
    if (action === "update") {
      if (typeof body.version !== "string") return json({ error: "say which version you saw" }, 400)
      // `appupdate-bad` is undone, and in `appupdate-newer` another one came out.
      const isNewer = !hasUpdate(id) || (name.startsWith("appupdate-newer") && !state.cameOut?.includes(id)) || body.version !== updateOf(id).version
      const failure = { action, reason: "the app keeps crashing", code: "app-crashes", reverted: true, time: now() + 8, dataFrom: now() + 2 } as const
      saveApp(id, { busy: { action, queued: true }, failure: null })
      if (isNewer) {
        if (name.startsWith("appupdate-newer")) save({ cameOut: [...(state.cameOut ?? []), id] })
        setTimeout(() => saveApp(id, { busy: null, failure: { action, reason: "there is a newer version by now", code: "newer", reverted: false, time: now() } }), 1500)
        return json({}, 202)
      }
      const isBad = name.startsWith("appupdate-bad")
      const tell = (more: Partial<Busy>) => saveApp(id, { busy: { action, queued: false, ...more }, healthy: null })
      setTimeout(() => tell({ progress: { step: "download", done: 0.1 * GB, total: 0.4 * GB } }), 1500)
      setTimeout(() => tell({ progress: { step: "start" } }), 3500)
      setTimeout(() => tell(isBad ? { isUndoing: true } : { progress: { step: "check" } }), 5500)
      setTimeout(() => {
        if (!isBad) save({ updated: [...((states.get(name) ?? state).updated ?? []), id] })
        saveApp(id, { busy: null, healthy: true, failure: isBad ? failure : null })
      }, 8000)
      return json({}, 202)
    }
    if (action === "folders") {
      const shared = share(id, body as Record<string, Access | null>)
      if (shared instanceof Response) return shared
      const { had, has } = shared
      const taken = takenAway(had, has)
      const ids = [...new Set(taken.map(idIn))].filter((one) => !Object.values(has).some((access) => idIn(access) === one))
      const nameOf = (id: string) => state.shared.find((one) => one.id === id)?.name ?? id
      // A folder inside it called "wrong" doesn't work, and is undone.
      const isWrong = Object.values(has).some(({ use }) => use.endsWith("/wrong"))
      // One that it made within the last minute, so it is not in `taken` yet.
      const inTheWay = id === "skoop" && ["Downloads"].find((one) => Object.keys(has).some((path) => !had[path] && path.toLowerCase() === `media/${one}`.toLowerCase()))
      if (inTheWay) {
        save({ access: { ...state.access, [id]: had } })
        setTimeout(() => saveApp(id, { failure: { action, reason: `the app has a "${inTheWay}" of its own there; choose another name`, reverted: false, time: now() } }), 1500)
        return json({}, 202)
      }
      const before = state.box.apps[id].running
      const setDoing = (doing: Scenario["doing"], leaving?: string[]) => {
        const { shared } = states.get(name) ?? state
        save({ doing, shared: shared.map((one) => ({ ...one, leaving: ids.includes(one.id) ? leaving : undefined })) })
      }
      setDoing({ [id]: "folders" }, [id])
      saveApp(id, { busy: { action: "restart", queued: true } })
      setTimeout(() => saveApp(id, { busy: { action: "restart", queued: false } }), 2500)
      setTimeout(() => {
        const isStopped = taken.length > 0 && name.startsWith("folders")
        const failure = { action, reason: "the app keeps crashing", time: now() } as const
        setDoing({})
        if (isStopped) return saveApp(id, { ...off, busy: null, failure: { ...failure, reason: `${failure.reason}. It stays stopped, without its access to ${taken.map((access) => `"${nameOf(idIn(access))}"`).join(" and ")}`, reverted: false } })
        if (isWrong) save({ access: { ...(states.get(name) ?? state).access, [id]: had } })
        saveApp(id, { running: before, busy: null, failure: isWrong ? { ...failure, reverted: true } : null })
      }, 6000)
      return json({}, 202)
    }
    if (action === "devices") {
      if (!isProven) return json({ error: "type your password again", code: "password-needed" }, 403)
      save({ given: body.devices as Device[], isGiving: true })
      setTimeout(() => save({ isGiving: undefined }), 3000)
      return json({}, 202)
    }
    if (action === "network") {
      applyNetwork(body as NetworkChange)
      return json({}, 202)
    }
    if (action === "variables") {
      const { variables, confirmed } = body as { variables: VariableValues; confirmed?: boolean }
      const problem = variablesProblem(detail(id, state).parts.map((part) => part.name), variables, variablesNow(id, state))
      if (problem) return json({ error: problem }, 400)
      if (!confirmed && Object.entries(variables).some(([key, wanted]) => warningFor(standardVariables(id)[key], wanted))) return json({ error: "the box fills that in itself", code: "of-box" }, 409)
      // Type "wrong" to see it being undone.
      const isWrong = Object.values(variables).some((one) => one?.value === "wrong")
      const failure = { action, code: "app-crashes", reason: "the app keeps crashing", reverted: true, time: now() } as const
      if (!isWrong) save({ variables: { ...state.variables, [id]: variablesAfter(variablesNow(id, state), withoutValues({ app: id, variables }).variables) } })
      saveApp(id, { busy: { action: "restart", queued: false } })
      setTimeout(() => saveApp(id, { busy: null, failure: isWrong ? failure : null }), 3000)
      return json({}, 202)
    }
    if (action === "install" || action === "inputs") {
      const values = (action === "install" ? (body.inputs ?? {}) : body) as InputValues
      const had = state.entered?.[id] ?? {}
      const problem = inputProblem(INPUTS[id] ?? {}, values, (one) => action === "inputs" || typeof had[one] === "string")
      if (problem) return json({ error: problem }, 400)
      const enter = (entered: InputValues) => save({ entered: { ...(states.get(name) ?? state).entered, [id]: entered } })
      // Type "wrong" to see it being undone.
      const isWrong = action === "inputs" && Object.values(values).includes("wrong")
      if (!isWrong) enter({ ...had, ...values })
      if (action === "inputs") {
        const failure = { action, code: "app-crashes", reason: "the app keeps crashing", reverted: true, time: now() } as const
        saveApp(id, { busy: { action: "restart", queued: false } })
        setTimeout(() => saveApp(id, { busy: null, failure: isWrong ? failure : null }), 3000)
        return json({}, 202)
      }
    }
    if (action === "install" && body.folders) {
      const shared = share(id, body.folders as Record<string, Access | null>)
      if (shared instanceof Response) return shared
    }
    if ((action === "delete-data" || body.deleteData) && !isProven) return json({ error: "type your password again", code: "password-needed" }, 403)
    if (action === "remove") save({ access: { ...(states.get(name) ?? state).access, [id]: {} } })
    if (action === "install" && body.network) applyNetwork(body.network as NetworkChange)
    if (action === "cancel") {
      installs.delete(`${name}/${id}`)
      saveApp(id, { busy: null })
      return json({}, 202)
    }
    const patch = action === "restart" ? {} : ACTIONS[action as Action]
    if (action === "delete-data") {
      saveApp(id, { busy: { action, queued: false } })
      setTimeout(() => saveApp(id, { busy: null, disk: null, canDeleteData: false, ...asItCame }), 2000)
      return json({}, 202)
    }
    const finish = () => {
      const after = { ...(states.get(name) ?? state).box.apps[id]!, ...patch }
      const isOn = after.enabled && after.running
      const isGone = body.deleteData === true
      const use = action === "remove" ? { ...off, disk: isGone ? null : after.disk, canDeleteData: !isGone } : isOn ? { healthy: true, cpu: 0.02, memory: 0.3 * GB, disk: after.disk ?? 0.02 * GB } : off
      saveApp(id, { ...after, ...use, ...(isGone && asItCame), running: after.running, busy: null, failure: null })
    }
    if (action !== "install") {
      saveApp(id, { busy: { action: action as Action, queued: false } })
      setTimeout(finish, 3000)
      return json({}, 202)
    }
    const TICKS = 20
    const install = Symbol()
    installs.set(`${name}/${id}`, install)
    const tick = (n: number) => {
      if (installs.get(`${name}/${id}`) !== install) return
      if (n === TICKS + 6) return finish()
      const total = 0.4 * GB
      const progress =
        n < TICKS
          ? { step: "download" as const, done: (total * n) / TICKS, total: n < 2 ? null : total }
          : { step: n < TICKS + 3 ? ("start" as const) : ("check" as const) }
      saveApp(id, { busy: { action: "install", queued: false, progress, canCancel: n < TICKS } })
      setTimeout(tick, 500, n + 1)
    }
    tick(0)
  }
  return json({}, 202)
}
