// The contract between the dashboard's UI, its API, which queues requests, and erf-apply, which carries them out as root.
// Spool: write /run/erf/requests/.<id>.tmp, then rename it to <id>.json. Result: /var/lib/erf/apply/<id>.json.

export type AppPatch = {
  enabled?: boolean;
  /** Not kept in state.json, though 0.1.0 did: see STOPPED_APPS in lib.ts. */
  running?: boolean;
  /** Folder of the app's data -> whether to back it up, where that differs from what the catalog says. */
  backup?: Record<string, boolean>;
  /** Not of an app: see PLACE. null takes it away. */
  place?: PlaceSetting | null;
  /** Folder of the app's data -> the shared folder that takes its place; null gives it its own again. */
  folders?: Record<string, Access | null>;
  /** Not of an app either: see SHARED_FOLDER. null takes it away, with its files. */
  sharedFolder?: SharedFolderSetting | Required<Pick<SharedFolderSetting, "backup">> | null;
  /** Nor this: see DRIVE. null takes it away, and leaves its files. */
  drive?: DriveSetting | null;
  /** Only erf-apply writes it: people sign in with their account of the box. */
  signIn?: true;
  /** Not of an app: see OWN_ADDRESS. null takes it away. */
  address?: string | null;
  /** Not of an app: see HOME_DNS. null turns it off. */
  homeDns?: HomeDnsSetting | null;
  /** Names of what someone entered. Not kept in state.json, and the values nowhere but in the app's own secrets: see inputs.ts. */
  inputs?: string[];
  /** What people gave a part of the app in its environment, by `<part>/<NAME>`; null: as the app has it again. */
  variables?: Record<string, Variable | null>;
  /** For good, and only of an app that is not installed, or together with removing it: its files, passwords and settings. */
  deleteData?: true;
  /** The version of the app to go to, and nothing else beside it: only the newest, see AppUpdate. Not kept in state.json. */
  update?: string;
  /** What is plugged into the box and only this app gets: all of it, instead of what it had. For now only of a virtual machine. */
  devices?: Device[];
} & NetworkChange;
/**
 * `id`: what it is, as 10c4:ea60. `serial`: when it has one. `port`: when there was another one that says the same, so it has to
 * stay there. `name`: as it said itself.
 */
export type Device = { kind: "usb"; id: string; serial?: string; port?: string; name: string };
/**
 * What an app asks for that only its people know, by name: `inputs` in its app.toml. `options`: what the app gets, and what
 * people see. `default`: as the app gets it.
 */
export type InputSpec = {
  kind: "secret" | "text" | "choice" | "choices" | "yes-no";
  name: string;
  description: string | null;
  link: string | null;
  required: boolean;
  options: Record<string, string>;
  default: string | null;
};
/** As the app gets them: choices with a space in between, yes-no as true or false. null: nothing any more, or its default. */
export type InputValues = Record<string, string | null>;
/** As it is in state.json. The value of a secret one is only in the app's own secrets: see inputs.ts. */
export type Variable = string | { secret: true };
/** As someone asks for them. Secret, unless `secret` is false. */
export type VariableValues = Record<string, { value: string; secret?: boolean } | null>;
/**
 * One in AppDetail. `value`: what someone chose, missing when it is as the app has it. `own`: what the app has itself, missing when it
 * has none. `from`: what it has comes from the box (its address, signing in), is a password that the box made, is what
 * someone entered for the app, or the time zone of the home. Of the first two, people have to confirm a change: see warningFor.
 */
export type AppVariable = { part: string; name: string; value?: Variable; own?: OwnVariable };
export type OwnVariable = string | { from: "box" | "made" | "inputs" | "time-zone" };
/** One in AppDetail. `value`: what someone entered, never there for a secret. */
export type AppInput = InputSpec & { id: string; isSet: boolean; value?: string };
/** As in erf.backup.places.<name>, without its sign-in. `removed`: not to be used though host.nix has it. */
export type PlaceSetting = { repository: string } | { disk: string } | { removed: true };
/** With a name after it: what a request has as its `app` when it is about a backup place. */
export const PLACE = "backup:";
/** As the app of a request: the box's own address. Only address.ts asks for that, once it has a certificate. */
export const OWN_ADDRESS = "address:";
/** As the app of a request: whether the box answers DNS for the home. */
export const HOME_DNS = "home-dns:";
/** `ip`: where the box was when someone turned it on, so what they told the router. `app`: who answers in the place of the box. */
export type HomeDnsSetting = { ip: string; app?: string };

/** As folders have it in app.toml. */
export type FolderKind = "settings" | "data" | "media" | "cache";
/** What an app may do in a shared folder. `use`: its id, or a folder inside it: `k3f9/Kids`. */
export type Access = { use: string; can: "read" | "change" };
/**
 * `limit`: such as 500G, or 50% of the disk. `kind`: as folders have it in app.toml. Without one it is `data`, for documents
 * and photos. `backup`: where someone chose otherwise than by its kind; on for `data`, off for `media`.
 */
export type SharedFolderSetting = { name: string; kind?: "data" | "media"; limit: string; backup?: boolean } & OnDrive;
/**
 * Where its files are, when that is not the box's own disk: the id of one in `drives`, and the folder on it, or all of it.
 * `limit` is NO_LIMIT then: an erf from before drives takes that for a mistake, and doesn't give the app an empty folder.
 */
type OnDrive = { drive?: string; path?: string };
export const NO_LIMIT = "none";
/** With an id after it: what a request has as its `app` when it is about a shared folder itself. */
export const SHARED_FOLDER = "folder:";
/** One in `drives` of state.json. `uuid`: of its file system, so the same in each port. */
export type DriveSetting = { name: string; uuid: string };
/** With an id after it: what a request has as its `app` when it is about a drive. */
export const DRIVE = "drive:";
export type AppRequest = Omit<AppPatch, "inputs" | "variables"> & { app: string; inputs?: InputValues; variables?: VariableValues };

export type ApplyStatus = {
  id: string;
  /** Unix seconds. */
  time: number;
  /** `reverted`: undone, the app is as before. `failed`: unhealthy, but the request changed nothing to undo. */
  state: "applying" | "applied" | "reverted" | "failed" | "rejected";
  /** For the user. */
  reason?: string;
  code?: ReasonCode;
  /** The shared folders that a failed change took away all the same: `reason` doesn't name them, as everyone can read that. */
  taken?: string[];
  /** For the admin. */
  log?: string;
  /** Missing on rejected requests. */
  app?: string;
  patch?: AppPatch;
  by?: string;
  /** Of an update: where to. */
  version?: string;
  /** Of an update that was undone: the apps that have their data of then again, in Unix seconds. */
  dataFrom?: Record<string, number>;
};

/** Someone's name with only the letters that all apps take, also as part of a command. Can be empty. */
export const lettersForApps = (name: string) => name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9._-]/g, "").replace(/^[^a-z0-9]+/, "");
/** What to call someone in an app: some refuse a name that ends in a dot, or has two signs in a row. */
export const appNameOf = (name: string) => lettersForApps(name).replace(/[^a-z0-9]+$/, "").replace(/([._-])[._-]+/g, "$1");

/** `root`: at the command line. `box`: by itself. null: the dashboard did not say. */
export type By = { id: string; name: string; /** Only of who installs an app. */ username?: string; email?: string } | "root" | "box" | null;
/**
 * What the history can have in it. Lines stay for a year, so only add to this. The names of apps and people are as they were
 * then. `more` and `less`: what an app can reach since, and no longer; `*` as an id is all of it. `inputs`, `variables`: only their names.
 * `from`: who can open it since.
 * `folders`: what it could do in shared folders, and can since.
 */
export type Change =
  | {
      what: "install" | "remove" | "start" | "stop" | "network" | "inputs" | "variables" | "backup" | "folders";
      app: string;
      more?: Destination[];
      less?: Destination[];
      from?: Openness;
      /** The same of ports that differ; `name`: what they are for. */
      ports?: { name: string; from: PortExposure }[];
      /** What it can since, or no longer. */
      mdns?: Partial<Mdns>;
      inputs?: string[];
      variables?: string[];
      folders?: AccessChange[];
    }
  | { what: "folder-add" | "folder-remove"; folder: string }
  | { what: "drive-add" | "drive-remove"; drive: string }
  | { what: "device-add" | "device-remove"; app: string; device: string }
  | { what: "restart"; app: string }
  | { what: "restore" | "put-back"; app: string }
  | { what: "delete-data"; app: string }
  | { what: "place-add" | "place-change" | "place-remove"; name: string; place: BackupPlace | null }
  | { what: "update"; version: string }
  | { what: "app-update"; app: string; /** From one version to another. */ from: string; version: string }
  /** Someone put their own code on the box, from a computer. */
  | { what: "app-push"; app: string }
  /** `code`: the recovery code. */
  | { what: "restore-box"; /** Those of the backup came back too. */ hasPeople?: true }
  | { what: "deploy" | "help-on" | "help-off" | "help-ended" | "remote-off" | "code-show" | "code-replace" }
  | { what: "remote-on"; account: string }
  | { what: "wireguard-on" }
  | { what: "wireguard-add" | "wireguard-remove"; device: string }
  | { what: "address-on" | "address-off"; address: string }
  | { what: "home-dns-on" | "home-dns-off" }
  /** `isFirst`: the box had none, and took that of their browser. */
  | { what: "time-zone"; timeZone: string; isFirst?: true }
  /** Who answers since: null for the box. */
  | { what: "home-dns-app"; app: string | null }
  | { what: "sign-in" | "claim"; device: string }
  | { what: "person-add"; person: string; role: string }
  | { what: "person-invite" | "person-withdraw" | "person-remove"; person: string }
  /** `person`: whose it is; null for the installer's. */
  | { what: "ssh-add" | "ssh-remove"; key: string; person: string | null }
  | { what: "passkey-add" | "passkey-remove"; passkey: string }
  | { what: "person-change"; person: string; name?: string; role?: string; expiresAt?: number | null; isSupport?: boolean };
/** `folder`: as "Films/Kids". `of`: the app's folder that it takes the place of. null: nothing, so before or after it has its own. */
export type AccessChange = { folder: string; of: string; before: Access["can"] | null; after: Access["can"] | null };
/** `time`: Unix seconds, with a fraction. `failure`: missing when it worked. */
export type HistoryLine = Change & { time: number; by: By; failure?: { reason: string; reverted: boolean } };
/** `GET /api/history?before=<time>`, newest first: of who asks, or everyone's with `history.all`. */
export type HistoryPage = { lines: HistoryLine[]; hasOlder: boolean };

export const ACTIONS = {
  install: { enabled: true, running: true },
  remove: { enabled: false },
  start: { running: true },
  stop: { running: false },
} satisfies Record<string, AppPatch>;
export type Action = keyof typeof ACTIONS;

export type Category = "documents" | "food" | "home" | "media" | "money" | "photos" | "tools";

/** One app in `GET /api/apps`. */
export type AppInfo = {
  name: string;
  description: string;
  /** Its address: of the picture that someone chose, or else the app's own. Missing for an app without one. */
  icon?: string;
  /** What someone chose for its tile. */
  tile?: Tile;
  /** Its page, on whatever name or address the dashboard was opened with. Missing for an app without one, as `path` and `url`. */
  port?: number;
  path?: string;
  /** The others that people can reach, each at an address to copy. Missing when there are none. */
  ports?: AppPort[];
  /** Who can open it. */
  exposure?: Openness;
  /** It, or one of its ports, is open away from home. */
  isAway?: true;
  /** For finding it among many. */
  category?: Category;
  /** Bytes, about: in ordinary use, without people's own files. Without what its app.toml doesn't say. */
  needs?: { memory?: number; disk?: number };
  /** It only works at `url`: without an address the box doesn't install it. `reason`: as in Reasons. */
  needsHttps?: { reason: string | null };
  /** Put on the box by its owner, not from the catalog: nobody looked at it for them. */
  isOwn?: boolean;
  /** People sign in with their account of the box, or will once it is installed. */
  signIn?: true;
  /** The box makes the first account in it; AppDetail has the name, or none in an app from before that. Only with `apps.install`. */
  account?: { hasName: boolean };
  /** With HTTPS, on a box that has an address for that. */
  url?: string;
  /** A virtual machine. What it sends to devices at home, and gets from them, is only counted for the whole box. */
  isMachine?: true;
  /** The box's sign-in is in front of it there, and its port is closed. */
  hasDoor?: true;
  enabled: boolean;
  running: boolean;
  /**
   * It does not start before the files of these shared folders are back from the backups. Ids, and none for who doesn't get
   * to see those. Missing when it doesn't wait.
   */
  waitsFor?: string[];
  /**
   * It is off, and not `running`, until these drives are there again; then it starts by itself. None for who doesn't get to see
   * drives. Missing when it doesn't wait, or someone stopped it.
   */
  waitsForDrives?: { id: string; name: string }[];
  /** null while the app is not supposed to run, or when it can't be told yet. */
  healthy: boolean | null;
  /**
   * The parts that don't work, while its page still answers: `healthy` is false then, and people can open it all the same.
   * Names of compose.yml, and none for who doesn't get to see what an app writes.
   */
  failing?: string[];
  /** Share of the whole box, 0-1. */
  cpu: number | null;
  /** Bytes. Disk stays after a removal, which keeps the data. */
  memory: number | null;
  disk: number | null;
  /** `POST /api/apps/<id>/delete-data`, for good; or `POST /api/apps/<id>/remove` with `{ deleteData: true }`. Both take the password. */
  canDeleteData?: boolean;
  busy: Busy | null;
  /** The newest version, when it has an older one: see `update` in AppDetail. Only for who can install it. */
  newer?: string;
  /** The last change, if it did not work out. `reverted`: the app is as it was before. */
  failure: Failure | null;
};
/** `name`: what it is for. `type`: `api` is for programs, over http; missing: anything else, such as a game. */
export type AppPort = { name: string; port: number; type?: "api" };
/**
 * `POST /api/apps/<id>/tile` changes any of these, null for how the app came. `color`: the background, as "#0b5cad".
 * `picture`: "fills" the tile, or "fits" with room around it. "lines" fits too, and is one black drawing on nothing: shown in
 * white where the colour is dark. It is sent as TilePicture.
 */
export type Tile = { color?: string; picture?: TilePicture["shape"] };
/** `png`: in base64, a PNG of TILE_SIDE by TILE_SIDE. The page makes that of whatever someone chooses. */
export type TilePicture = { png: string; shape: (typeof TILE_SHAPES)[number] };
export const TILE_SHAPES = ["fits", "fills", "lines"] as const;
export type TileChange = { color?: string | null; picture?: TilePicture | null };
export const TILE_SIDE = 512;
export type Busy = {
  action: Action | "restart" | "delete-data" | "update";
  queued: boolean;
  /** While installing or updating. Bytes, `total` null as long as it is not known. */
  progress?: { step: "download"; done: number; total: number | null } | { step: "start" | "check" };
  /** `POST /api/apps/<id>/cancel`, not built yet: as if it was never asked for, so no `failure`. */
  canCancel?: boolean;
  /** Of an update that didn't work out: the app gets its version and data of before again. */
  isUndoing?: true;
};
/** `reason`: English, for clients that have no words of their own for `code`. */
export type Failure = {
  action: Action | "network" | "inputs" | "variables" | "folders" | "delete-data" | "update";
  code?: ReasonCode;
  reason: string;
  reverted: boolean;
  time: number;
  /** Of an update that was undone: it has its data of then again (Unix seconds). What was added since is kept aside for 7 days. */
  dataFrom?: number;
};
export type ReasonCode =
  | "app-crashes"
  | "app-doesnt-answer"
  | "app-doesnt-stop"
  | "box-full"
  | "box-trouble"
  /** The disk with the apps' data. */
  | "disk-missing"
  | "download-failed"
  /** It has to be downloaded again, by stopping and starting it. */
  | "download-missing"
  /** The same, and that is happening now. */
  | "downloading-again"
  /** Of an update: the version that someone saw is not the newest any more, so they have to look again. */
  | "newer"
  | "sign-in-missing"
  | "sign-in-refused";

/** `GET /api/apps`. Some of what is optional in here, and `code` in all of this file, packages/server/api.ts does not send yet. */
export type BoxInfo = {
  /** Whether apps can sign people in with the box. */
  canConnect?: true;
  /** Of state.json's format. */
  version: number;
  hostName: string;
  /** Of a release; a system made another way has no number. `updated`: Unix seconds, null if unknown. */
  platform?: { version: string; updated: number | null };
  updates?: Updates;
  /** `address`: normally <hostName>.local, unless another device has that. `ips`: for devices that can't find names. */
  network?: { address: string; ips: string[] };
  /** Bytes. `disk` is where the apps keep their data. */
  look?: Look;
  /**
   * `name`: as "Europe/Vienna", null until someone said one, which is UTC. `isFixed`: by host.nix. `POST /api/time-zone`
   * `{ timeZone }` changes it; with `isFirst` only when there is none.
   */
  timeZone?: { name: string | null; isFixed: boolean };
  /** Unix seconds, of the app that waits longest for one; null if not everything that should be is backed up. */
  lastBackup?: number | null;
  capacity?: { disk: number; diskFree: number; memory: number; memoryFree?: number };
  /** `bootedAt`: Unix seconds. `temperature`: of the processor, in °C; null if the box can't tell. */
  health?: { bootedAt: number; temperature: number | null };
  notices?: Notice[];
  full: boolean;
  /** Undoing a change keeps failing; until it works, no other change is made. */
  stuck: boolean;
  /** Who is looking, as in Session; here it follows changes. Missing for root. */
  me?: Me;
  /**
   * Of who is looking, on Home: ids. Missing until they choose one; what is not in it comes last. `POST /api/me/app-order`
   * `{ order }` replaces it, with only apps that the box has, each once.
   */
  appOrder?: string[];
  apps: Record<string, AppInfo>;
};

/**
 * `GET /api/remote`: access from outside, through the Tailscale of an Admin or with WireGuard. `POST /api/remote/connect`,
 * with the password typed just before, turns the first on, or signs in again; `POST /api/remote/wireguard` the second;
 * `POST /api/remote/off`. `link`: where someone has to sign the box in, once there is one. `address`: a name that only the
 * devices there find. `ends`: Unix seconds, null for never.
 *
 * With WireGuard: `port` (UDP) is to be forwarded to `lan`, the box at home. `host`: where devices look for this home, an
 * address or a name, "" if it isn't known; `POST /api/remote/address` `{ host }`. `outside`: the home's address right now, or
 * null; `isShared`: that one is not of this home alone, so nothing can come in.
 */
export type RemoteInfo =
  | { state: "off" }
  | { state: "waiting"; link: string | null }
  | {
      state: "on";
      account: string;
      address: string;
      isConnected: boolean;
      ends: number | null;
      link: string | null;
      /** The one with HTTPS, and whether Tailscale leads its devices there: an Admin allows that, once. */
      own?: { address: string; isLed: boolean };
    }
  | { state: "wireguard"; address: string; /** The one with HTTPS. */ own?: string; port: number; lan: string | null; host: string; outside: string | null; isShared: boolean; devices: RemoteDevice[] };
/** `person`: their id. `isOld`: it looks for the home at another `host`. `seen`: Unix seconds; null if never since it was turned on. */
export type RemoteDevice = { id: string; person: string; name: string; isOld: boolean; seen: number | null };
/**
 * `POST /api/remote/devices/add` `{ person, name }`: WireGuard's file for it, once, and the same as a QR code: lines with two
 * characters for each square, `##` for black. `POST /api/remote/devices/<id>/remove`.
 */
export type RemoteDeviceAdded = { config: string; code: string[] };

/**
 * `GET /api/address`: the box's own address with HTTPS. `POST /api/address/on` `{ domain, key }`, with the password typed just
 * before, looks at the key and sets it all up; `goOn: true` also with a key that can change other domains. `again` goes on
 * after a problem, with `goOn: true` whatever the router says; `off` removes it, or stops setting it up. `tunnel` `{ key }`
 * makes the way for what is open to everyone, with another key, that the box doesn't keep.
 */
export type AddressInfo =
  /** `left`: a domain whose records the box could not remove. */
  | { state: "off"; left?: string }
  | { state: "busy"; domain: string; step: AddressStep }
  | { state: "failed"; domain: string; problem: AddressProblem; about?: string }
  /** `zone`: what the key can change. `until`: Unix seconds, the end of the certificate. `problem`: with keeping it. */
  | { state: "on"; domain: string; zone: string; ip: string; until: number | null; problem?: AddressProblem; about?: string; /** Apps can open to everyone. */ hasTunnel?: true };
/**
 * `GET /api/address`. `restarts`: the apps that have to know their address, by name. `closes`: those that then only open there.
 * `breaks`: those that stop working without the one there is.
 */
export type AddressPage = AddressInfo & { restarts: string[]; closes: string[]; breaks: string[] };
/** Why the box doesn't install an app with `needsHttps`. */
export const NO_ADDRESS = "the app only works with HTTPS: first give the box an address, in Settings";
export type AddressStep = "names" | "certificate" | "router" | "switch" | "remove";
/** `others`: domains that the key can change as well. Neither: it has begun. */
export type AddressAnswer = { problem?: AddressProblem; about?: string; others?: string[] };
/** Some have an `about`: the name or domain, or for `switch` the reason. */
export type AddressProblem =
  | "certificate"
  | "certificate-limit"
  | "domain-not-active"
  | "domain-not-there"
  | "domain-wrong"
  | "key-cant-change"
  | "key-cant-tunnel"
  | "key-global"
  | "key-wrong"
  | "name-in-use"
  | "name-not-found"
  | "provider-unreachable"
  | "router-blocks"
  | "switch"
  | "unknown";
const newKey = (name: string, rights: { key: string; type: string }[]) =>
  `https://dash.cloudflare.com/profile/api-tokens?${new URLSearchParams({ permissionGroupKeys: JSON.stringify(rights), accountId: "*", zoneId: "all", name })}`;
/** Cloudflare's page for a new key, with what it has to be able to do filled in. It can't fill in the domain. */
export const CLOUDFLARE_KEY = newKey("erf", [
  { key: "dns", type: "edit" },
  { key: "zone", type: "read" },
]);
/** For a tunnel. People also read in words what it needs: the name of that right is not in Cloudflare's manual. */
export const CLOUDFLARE_TUNNEL_KEY = newKey("erf tunnel", [{ key: "argotunnel", type: "edit" }]);

/** For the box when the router has nobody else to ask, and the second one that people give their router. */
export const PUBLIC_DNS = ["9.9.9.9", "8.8.8.8"] as const;
/**
 * `GET /api/home-dns`: whether the box answers DNS for the home. `POST /api/home-dns/on` and `/off`. `app`: the one of `apps`,
 * those installed that can, which does it instead: `POST /api/home-dns/app` `{ app }`, null for the box; takes the password.
 * `isAway`: it doesn't answer, so the box does. `ip`: where the box is, for
 * the router; null without a network. `devices`: how many asked today, null if unknown. `circle`: everyone that the box could
 * ask asks the box. `down`: what answers for the box doesn't start.
 */
export type HomeDnsInfo = {
  isOn: boolean;
  ip: string | null;
  devices: number | null;
  app: string | null;
  apps: { id: string; name: string }[];
  isAway: boolean;
  problem: "circle" | "down" | null;
  busy: "on" | "off" | null;
  failure: string | null;
};

/** `notes`: what changes, in plain words; `{box}` in them is the box's name. `restart`: the box restarts for it. */
export type AvailableUpdate = { version: string; kind: "security" | "features" | "fixes"; notes: string[]; restart: boolean };
/**
 * New versions of the box itself. The box looks once a day, and with `POST /api/updates/look`. `POST /api/updates/install`
 * `{ version }` installs the newest, if that is the version that the page showed.
 */
export type Updates = {
  /** The last time that looking worked, in Unix seconds. */
  checked: number | null;
  /** Why it did not work since. `refused`: the list of versions is not one to trust; `old-list`: there was a newer one before. `newer`: looking worked, but what someone wanted to install is not the newest any more. */
  problem: "unreachable" | "clock-wrong" | "old-list" | "refused" | "newer" | null;
  isLooking: boolean;
  available: AvailableUpdate | null;
  /** `version`: null as long as the box is still looking which one is the newest. `isUndoing`: it did not work out. */
  installing: { version: string | null; isUndoing?: boolean } | null;
  /**
   * How the last one went. `reverted`: it was installed, and undone. `dataFrom`: the apps that have their data of then again
   * (Unix seconds); what was added since is kept aside for 7 days.
   */
  last: { version: string; time: number; failure: { reason: string; reverted: boolean; dataFrom?: Record<string, number> } | null } | null;
};

/**
 * Something people should know. It is there for as long as its cause is. `bad` and `warn` need someone, `info` doesn't.
 * What to say and which step to offer follow from `kind`.
 */
export type Notice = {
  /** Another cause, or the same one again later, is another id. */
  id: string;
  level: "bad" | "warn" | "info";
  /** Unix seconds; null if unknown. */
  since: number | null;
  /** `POST /api/notices/<id>/dismiss` hides it on all devices, for as long as it is there. */
  canDismiss: boolean;
} & (
  | { kind: "undo-stuck" }
  | { kind: "box-full" }
  /** Someone changed these in the box's repo and didn't commit them, so what the box builds next is without that. */
  | { kind: "unsaved"; files: string[] }
  /** There is no backup place, and at least one app that has something to lose. */
  | { kind: "backup-none" }
  /** There are backups, and nobody was shown the recovery code that opens them. */
  | { kind: "backup-code-unseen" }
  /** `since`: the last one, of what waits longest; null if there never was one. `warn` after 2 days, `bad` after 7. */
  | { kind: "backup-late" }
  /** Another device has the name, so the box is at `address` for now. */
  | { kind: "address-taken"; address: string }
  /** The sign-in of the box to Tailscale ends, or did. */
  | { kind: "remote-ends" }
  /** Someone added one, in the last days. `person`: whose it is. */
  | { kind: "ssh-key"; person: string; key: string }
  /** The home has another address on the internet than the devices with WireGuard know. */
  | { kind: "remote-moved" }
  /** `moved`: the home asks where the box no longer is; `ip`: where it is. The others: see HomeDnsInfo. */
  | { kind: "home-dns"; problem: "moved"; ip: string }
  | { kind: "home-dns"; problem: "circle" | "down" }
  /** The app that answers the home doesn't, so the box does. */
  | { kind: "home-dns"; problem: "away"; app: string }
  /** The certificate ends within two weeks, and renewing it fails. */
  | { kind: "address-ends" }
  /** What is open to everyone can't be reached. */
  | { kind: "tunnel-down" }
  /** Strangers keep trying passwords of an app that is open to everyone. */
  | { kind: "guessing"; app: string }
  | { kind: "app-down"; app: string; /** As in AppInfo. */ failing?: string[] }
  | { kind: "update-available"; version: string }
  /** Those with `newer`. */
  | { kind: "app-updates"; apps: string[] }
  /** `hasOldData`: of some apps, see `dataFrom` in Updates. */
  | { kind: "update-failed"; version: string; reverted: boolean; hasOldData: boolean }
  | { kind: "updating" }
  | ({ kind: "change-failed"; app: string } & Failure)
);

/** Who can do something about it. Others only hear that an Admin is needed. */
export const NOTICE_NEEDS: Record<Notice["kind"], Permission> = {
  "address-ends": "network.manage",
  "address-taken": "network.manage",
  "tunnel-down": "network.manage",
  guessing: "apps.public",
  "app-down": "apps.restart",
  "app-updates": "settings.manage",
  "backup-code-unseen": "backups.code",
  "backup-late": "backups.manage",
  "backup-none": "backups.manage",
  "box-full": "apps.remove",
  "change-failed": "apps.run",
  "home-dns": "network.manage",
  "remote-ends": "network.manage",
  "ssh-key": "people.manage",
  "remote-moved": "network.manage",
  "undo-stuck": "settings.manage",
  unsaved: "settings.manage",
  "update-available": "settings.manage",
  "update-failed": "settings.manage",
  updating: "status.read",
};

function aboutUpdates({ installing, last, available }: Updates, stuck: boolean): Notice[] {
  // Then `undo-stuck` says it.
  if (installing && stuck) return [];
  if (installing) return [{ kind: "updating", id: "updating", level: "info", since: null, canDismiss: false }];
  if (last?.failure && (!available || available.version === last.version)) {
    const { version, time, failure } = last;
    return [{ kind: "update-failed", id: `update-failed-${time}`, level: "info", since: time, canDismiss: true, version, reverted: failure.reverted, hasOldData: failure.dataFrom !== undefined }];
  }
  if (!available) return [];
  const { version } = available;
  return [{ kind: "update-available", id: `update-available-${version}`, level: "info", since: null, canDismiss: true, version }];
}

/** One for all of them. Its id has each version, so it is back when there is another one. */
function aboutApps(apps: BoxInfo["apps"]): Notice[] {
  const ids = Object.keys(apps).filter((id) => apps[id]!.newer !== undefined && apps[id]!.busy?.action !== "update").sort();
  return ids.length > 0 ? [{ kind: "app-updates", id: `app-updates-${ids.map((id) => `${id}-${apps[id]!.newer}`).join("-")}`, level: "info", since: null, canDismiss: true, apps: ids }] : [];
}

/**
 * What follows from the rest of BoxInfo, with `others` in between. One notice per app: if a change broke it, that says more
 * than "it is down".
 */
export function noticesOf({ stuck, full, apps, updates }: Pick<BoxInfo, "stuck" | "full" | "apps" | "updates">, others: Notice[] = []): Notice[] {
  const ofApp = ([app, { healthy, busy, failure, failing }]: [string, AppInfo]): Notice[] => {
    if (busy) return [];
    // An update stops and starts them.
    const isDown = healthy === false && !(updates?.installing && !stuck);
    const down: Notice[] = isDown ? [{ kind: "app-down", id: `app-down-${app}`, level: "bad", since: null, canDismiss: false, app, ...(failing && { failing }) }] : [];
    // Of one part, it says nothing about the change.
    const works = failing ? true : healthy;
    // One that never began left the app as it was, so that it works says nothing.
    const hasNotBegun = (failure?.action === "update" || failure?.action === "folders") && !failure.reverted;
    if (failure && (hasNotBegun || (failure.reverted ? works !== false : works !== true))) {
      const level = works === false && failure.code !== "downloading-again" ? "bad" : "info";
      const id = `change-failed-${app}-${failure.time}`;
      return [{ kind: "change-failed", id, level, since: failure.time, canDismiss: level === "info", app, ...failure }, ...(failing ? down : [])];
    }
    return down;
  };
  const ofBox: Notice[] = [
    ...(stuck ? [{ kind: "undo-stuck", id: "undo-stuck", level: "warn", since: null, canDismiss: false } as const] : []),
    ...(full ? [{ kind: "box-full", id: "box-full", level: "bad", since: null, canDismiss: false } as const] : []),
  ];
  const urgency = ["bad", "warn", "info"];
  return [...ofBox, ...others, ...(updates ? aboutUpdates(updates, stuck) : []), ...Object.entries(apps).flatMap(ofApp), ...aboutApps(apps)].sort(
    (a, b) => urgency.indexOf(a.level) - urgency.indexOf(b.level),
  );
}

/** By id, only of the notices there are: one that was solved and comes back is a new one. */
export type NoticeMemory = Record<string, { since: number | null; isAway?: true }>;
/** `now`: null while the clock may be wrong. */
export const remember = (memory: NoticeMemory, notices: Notice[], now: number | null): NoticeMemory =>
  Object.fromEntries(notices.map(({ id, since }) => [id, { ...memory[id], since: memory[id]?.since ?? since ?? now }]));
export const recall = (memory: NoticeMemory, notices: Notice[]): Notice[] =>
  notices
    .filter(({ id, canDismiss }) => !(canDismiss && memory[id]?.isAway))
    .map((notice) => (notice.kind === "backup-late" ? notice : { ...notice, since: notice.since ?? memory[notice.id]?.since ?? null }));

/**
 * `GET /api/apps/<id>`, with `apps.install`: what only the app's own page shows, for people who want to know how it is put
 * together.
 */
/** The first account in an app, as the box made it. `name`: empty for an app that only asks for the password. `key`: for other apps. */
export type AppAccount = { name: string; password: string; key?: string };
export type AppDetail = {
  version?: string;
  /** Without it, the box does not limit what this app reaches, so the page promises nothing. */
  network?: AppNetworkInfo;
  reasons?: Reasons;
  /**
   * What takes its space, at most an hour old. `name`: for people, from the catalog; null for what has none. "." is the
   * rest, with the app itself.
   */
  folders?: { path: string; name: string | null; kind: FolderKind | null; size: number }[];
  /**
   * Missing for an app that asks for nothing. `POST /api/apps/<id>/inputs`, with InputValues of what changes, restarts the
   * app, and is undone when that doesn't work. An install takes the same as `{ inputs }`.
   */
  inputs?: AppInput[];
  /**
   * Missing for a virtual machine. `POST /api/apps/<id>/variables` with `{ variables: VariableValues }` restarts the app, and is
   * undone when that doesn't work; it takes the password. With `confirmed: true` when one is of the box, or the answer is a 409
   * with the code `of-box`. Also of an app that is not installed, for when it is.
   */
  variables?: AppVariable[];
  /** Missing when the box didn't make one. `POST /api/apps/<id>/account` answers all of it, as an AppAccount; it takes the password. */
  account?: Pick<AppAccount, "name">;
  /** Only with `folders.manage`. */
  sharing?: AppSharing;
  /** `GET /api/apps/<id>/devices` has which it was given, and what else is there. */
  canHaveDevices?: true;
  /** Its maker's, all https. */
  links?: { website?: string; docs?: string; /** What is new in each version. */ releases?: string };
  dataDir: string;
  /** Missing for an own app that has none yet. */
  uid?: number;
  /** The containers it consists of. `image` as in compose.yml, with its digest. */
  parts: { name: string; image: string; /** Another part waits until it is done. */ startsOnly?: true }[];
  /** What its compose.yml asks for and it doesn't get, and what is written in another way there; missing for most apps. */
  leftOut?: string[];
  changed?: string[];
  /** Missing when there is nothing newer, and for an app that only changes together with the box. */
  update?: AppUpdate;
};
/**
 * The newest version of an app, when that is not the one it has. `POST /api/apps/<id>/update` `{ version }`, with
 * `settings.manage`, installs it if that is still the newest; else `failure` has the code `newer`. Meanwhile `busy` is
 * `update`, and only this app stops. When it doesn't work the app gets its version and data of before again. `date`: as
 * 2027-01-31. `asks`: what it asks for and the one that the app has doesn't. What people chose for the app stays as it is.
 */
export type AppUpdate = { version: string; date: string; asks: Asked[] };
/**
 * One thing that an app asks for. `reason`: as in Reasons. `name` null: every website, or every device at home. `box-network`:
 * to use the network of the box as if it were the box. `folder`: to use a shared one there, which someone still has to choose.
 */
export type Asked = { reason: string | null } & (
  | { what: "internet"; name: string | null }
  /** `id`: its address there. */
  | { what: "lan"; name: string | null; id: string | null }
  | { what: "app"; app: string }
  | { what: "port"; port: number; protocol: "tcp" | "udp"; name: string | null }
  | { what: "device"; device: string }
  | { what: "box-network" }
  /** As in Mdns. */
  | { what: "mdns"; can: keyof Mdns }
  | { what: "folder"; folder: string; can: Access["can"] }
  /** What strangers can open since, below that path of its address, when someone opened the app to everyone. */
  | { what: "strangers"; path: string }
  /** The box's sign-in no longer stands in front of it at home: of that path, or of all of it (null). */
  | { what: "no-sign-in"; path: string | null }
);

// --- devices ---

/** `says`: what it is called by itself, or in the list of USB devices. */
type AboutDevice = { says: string; maker: string | null; sort: "sound" | "camera" | "bluetooth" | "input" | "printer" | "serial" | null };
/**
 * `GET /api/apps/<id>/devices`. `given`: `twins` when several fit, and the box doesn't guess. `free`: what else is plugged in, but
 * what the box needs itself; `usedBy` another app. `POST` there with `{ devices: Device[] }` changes `given`, while the app
 * runs; it takes the password.
 */
export type AppDevices = {
  canChange?: true;
  isChanging: boolean;
  given: (Device & AboutDevice & { state: "in-use" | "waiting" | "away" | "twins" })[];
  free: (Device & AboutDevice & { usedBy?: string })[];
};

// --- shared folders ---

/**
 * One in `GET /api/folders`, with `folders.manage`. `used`: bytes, null until an app uses it. `failure`: of adding or removing it.
 * `POST /api/folders/add` with `{ name, kind?, limit? }` answers its `id`. `POST /api/folders/<id>/remove` with
 * `{ understood: true }` deletes its files too, only when no app uses it; it takes the password again. One on a drive has
 * `{ name, kind?, drive, path? }`, and needs neither to be removed.
 */
export type SharedFolder = {
  id: string;
  /** Missing for one on the box's own disk. With it, `used` is null, and removing the folder leaves its files. Never in the backups. */
  on?: { drive: string; name: string; path: string | null; isHere: boolean };
  name: string;
  kind: SharedFolderSetting["kind"] | null;
  limit: string;
  used: number | null;
  /** `folder`: of the app, and `folderName` what that is called. `inside`: when it only has that part of it. */
  uses: { app: string; folder: string; folderName: string | null; inside: string | null; can: Access["can"] }[];
  /** Folders right inside it, those that apps use first; at most a minute old, not always all, and missing for none. */
  inside?: string[];
  /** Apps that can still use it until that is taken away, which is going on or waits. Missing for none. */
  leaving?: string[];
  busy: "add" | "remove" | null;
  failure: string | null;
  /** No app can use it: it could not be made, or it was deleted but not its files. The second can be removed once more. */
  gone?: "not-made" | "files-left";
};
/**
 * `POST /api/apps/<id>/folders` with a Record of only what changes: an Access, or null for its own folder. An install takes
 * the same as `{ folders }`. Anything but null takes the password again. The app stops for it. Taking away is
 * never undone: an app that doesn't work without it stays stopped.
 */
export type AppSharing = {
  isChanging: boolean;
  /** `now`: as chosen, also while that is still being applied; null for its own. The rest: what app.toml says. */
  folders: {
    path: string;
    name: string | null;
    now: Access | null;
    share: "useful" | "risky" | null;
    writes: boolean;
    /** It takes any number beside its own files, each under a name that someone makes up: `<path>/<name>`. Or one in its place. */
    many?: true;
    /** With `many`: the names of what the app has there itself, at most a minute old, and not more than 100. */
    taken?: string[];
  }[];
};

// --- drives ---

/** Why the box can't use one: it is a place for backups, only starts computers, or there are two with the same UUID. */
export const DRIVE_TROUBLES = ["format", "empty", "starts-computers", "not-usb", "backups", "twins"] as const;
export type DriveTrouble = (typeof DRIVE_TROUBLES)[number];
/**
 * One in `GET /api/drives`, with `folders.manage`: what is plugged in, and what was added. `POST /api/drives/add` with
 * `{ uuid, name }` answers its `id`, and gives nobody anything; `POST /api/drives/<id>/remove` erases nothing, and needs that no
 * shared folder is on it. `POST /api/drives/<uuid>/eject` stops the apps that use it, and answers once it can be unplugged;
 * `/back` undoes that. What is on a drive is never in the backups.
 */
export type Drive = {
  /** Missing until someone adds it, as `name`. */
  id?: string;
  name?: string;
  /** Null for one without a file system. */
  uuid: string | null;
  label: string | null;
  model: string | null;
  size: number | null;
  /** As `exfat`, `ntfs`, `hfsplus` or `apfs`. */
  format: string | null;
  /**
   * `plugged`: and nobody added it. `starting`: it is being checked, which can take long after it was pulled out. `failed`: its
   * files can't be read.
   */
  state: "plugged" | "starting" | "here" | "failed" | "ejected" | "away";
  /** Of one that was not added: why it can't be. */
  trouble?: DriveTrouble;
  /** The UUIDs of the others on the same disk, which are ejected with it. Missing for none. */
  with?: string[];
  /** The name of the place for backups that it is. */
  place?: string;
  /** Bytes; only while it is here. */
  free?: number;
  isReadOnly?: true;
  /** What is at its top, at most a minute old and not always all. */
  inside?: string[];
  folders: { id: string; name: string; path: string | null }[];
  busy: "add" | "remove" | null;
  failure: string | null;
};

export const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
/** `path` is `folder`, or in it. */
const isIn = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);

/** `folders` of an app in state.json, where people can write anything. */
export const foldersIn = (value: unknown) => (isObject(value) ? value : {});
/** Not only what can be asked for here: what compose.ts mounts is access. */
export const accessIn = (value: unknown): Access | null =>
  isObject(value) && typeof value.use === "string" && isCan(value.can) ? { use: value.use, can: value.can } : null;

type Installed = { enabled: boolean; folders: Record<string, unknown> };
/** Removing an app ends its access, also when it is installed again right after. */
export function accessAfter({ enabled, folders }: Installed, { enabled: isNext = enabled, folders: chosen = {} }: Pick<AppPatch, "enabled" | "folders">): Installed {
  const all = Object.entries({ ...(enabled && folders), ...chosen });
  return { enabled: isNext, folders: isNext ? Object.fromEntries(all.filter(([, access]) => access !== null)) : {} };
}

/** What both of them allow. */
function inBoth(one: Access | null, other: Access | null): Access | null {
  if (!one || !other || !(isIn(one.use, other.use) || isIn(other.use, one.use))) return null;
  return { use: isIn(one.use, other.use) ? one.use : other.use, can: one.can === "change" ? other.can : one.can };
}
export const foldersInBoth = (one: Record<string, unknown>, other: Record<string, unknown>): Record<string, Access> =>
  Object.fromEntries(
    Object.keys(one).flatMap((name) => {
      const access = inBoth(accessIn(one[name]), Object.hasOwn(other, name) ? accessIn(other[name]) : null);
      return access ? [[name, access]] : [];
    }),
  );
/** What `had` gives, and `has` doesn't or only in part. */
export function takenAway(had: Record<string, unknown>, has: Record<string, unknown>): Access[] {
  const left = foldersInBoth(had, has);
  return Object.entries(had).flatMap(([name, value]) => {
    const access = accessIn(value);
    return access && !(left[name]?.use === access.use && left[name].can === access.can) ? [access] : [];
  });
}

/** For a file system that doesn't know capitals, or a person. */
export const isSameName = (one: string, other: string) => one.normalize("NFC").toLowerCase() === other.normalize("NFC").toLowerCase();
/** The names in the folders that take any number. */
export const isOneOfMany = (name: string, many: string[]) => many.some((folder) => name.startsWith(`${folder}/`) && !name.slice(folder.length + 1).includes("/"));

/** Why an app can't get this, for the user. `own`: the folders of the app, null when that is not known. `many`: those that take any number. */
export function accessProblem(chosen: Record<string, Access | null>, now: Record<string, unknown>, own: string[] | null, shared: Record<string, unknown>, many: string[] = []): string | null {
  const names = Object.keys(accessAfter({ enabled: true, folders: now }, { folders: chosen }).folders);
  for (const [name, access] of Object.entries(chosen)) {
    if (!access) continue;
    if (own && !own.some((folder) => isIn(name, folder))) return `the app has no folder "${name}"`;
    const list = many.find((folder) => isIn(name, folder));
    if (list !== undefined && name !== list && !isOneOfMany(name, many)) return `a shared folder can only be right inside "${list}"`;
    if (names.some((one) => one !== name && isSameName(one, name))) return `there is a "${names.find((one) => one !== name && isSameName(one, name))}" already`;
    if (list !== undefined && names.some((one) => (one === list) !== (name === list) && isIn(one, list))) return `"${list}" can be one shared folder as a whole, or have some in it by name, but not both`;
    if (!Object.hasOwn(shared, idIn(access))) return "that shared folder is not there";
    const other = names.find((one) => one !== name && (isIn(one, name) || isIn(name, one)));
    if (other) return `"${other}" already uses a shared folder, and one of the two is inside the other`;
  }
  return null;
}
export const idIn = ({ use }: Access) => use.split("/")[0]!;
/** As "Films/Kids". */
export function nameIn(access: Access, shared: Record<string, unknown>) {
  const { name = idIn(access) } = foldersIn(Object.hasOwn(shared, idIn(access)) ? shared[idIn(access)] : null);
  return `${name}${access.use.slice(idIn(access).length)}`;
}

/** As the names of two folders on drives for people with another computer, which can take them for the same. */
const onDrive = ({ drive, path }: OnDrive) => [drive, ...(path ? [path] : [])].join("/").normalize("NFC").toLowerCase();
/** The shared folder that has some of the same files, if there is one. */
export function overlapping(wanted: OnDrive, shared: Record<string, unknown>): string | undefined {
  const places = Object.entries(shared).flatMap(([id, value]) => (isObject(value) && typeof value.drive === "string" ? [{ id, place: onDrive(value as OnDrive) }] : []));
  return places.find(({ place }) => isIn(place, onDrive(wanted)) || isIn(onDrive(wanted), place))?.id;
}

type Shares = { apps: Record<string, { enabled?: boolean; folders?: unknown }>; folders?: Record<string, unknown>; drives?: Record<string, unknown> };
/** `old`, a state.json from before, with the shared folders of `now`, and no more access than an app has now. */
export function foldersAsNow<S extends Shares>(old: S, now: Shares): { state: S; /** Such as "jellyfin: Films". */ leftOut: string[] } {
  const accessOf = ({ apps }: Shares, app: string) => foldersIn(apps[app]?.enabled ? apps[app].folders : undefined);
  const all = Object.entries(old.apps).map(([app, { folders: _, ...entry }]) => {
    const folders = foldersInBoth(accessOf(old, app), accessOf(now, app));
    const lost = takenAway(accessOf(old, app), folders).map((access) => `${app}: ${nameIn(access, { ...old.folders, ...now.folders })}`);
    return { app, entry: { ...entry, ...(Object.keys(folders).length > 0 && { folders }) }, lost };
  });
  return {
    state: { ...old, folders: now.folders, drives: now.drives, apps: Object.fromEntries(all.map(({ app, entry }) => [app, entry])) },
    leftOut: all.flatMap(({ lost }) => lost),
  };
}

export const staysStopped = (taken: string[] | null) =>
  `It stays stopped, without its access to ${taken ? taken.map((name) => `"${name}"`).join(" and ") : "a shared folder"}`;

// --- what happened ---

export const RANGES = ["hour", "day", "week"] as const;
export type MetricsRange = (typeof RANGES)[number];
/**
 * `GET /api/metrics?range=day` for the box, `GET /api/apps/<id>/metrics?range=day` for one app; live in Live below. Every list
 * has one value per `step` seconds, the first of them for `from` (Unix seconds), the last for now. A value is the average
 * over its step, and null where there is none: the box or the app was off.
 */
export type Metrics = {
  from: number;
  step: number;
  /** Share of the whole box, 0-1. */
  cpu: (number | null)[];
  /** Bytes. */
  memory: (number | null)[];
  /** Bytes per second. */
  received: (number | null)[];
  sent: (number | null)[];
  read: (number | null)[];
  written: (number | null)[];
  /**
   * Of the box, with `&each=received,sent`: those lists of each app as well, at the same times, by its id. Also of apps that
   * are gone since. They don't add up to the box, which does things itself.
   */
  apps?: Record<string, Partial<Record<MetricsKind, (number | null)[]>>>;
};
export const METRICS_KINDS = ["cpu", "memory", "received", "sent", "read", "written"] as const;
export type MetricsKind = (typeof METRICS_KINDS)[number];

export type LogLine = { id: string; time: number; part: string; text: string };
/**
 * `GET /api/apps/<id>/log`: at most 200 lines, oldest first. Without more it is the newest ones; `?before=`
 * and `?after=` an id give the lines around it. `&part=` and `&search=` leave out the rest. The lines can hold secrets.
 * To follow it: Live below. `isCut`: a search took too long, so there can be more.
 */
export type LogPage = { lines: LogLine[]; hasOlder: boolean; isCut?: true };

/** The numbers of the step that starts at `time`: a new one, or better numbers for the newest one there was. */
export type Point = { time: number; apps?: Record<string, Partial<Record<MetricsKind, number | null>>> } & Record<MetricsKind, number | null>;
/**
 * `GET /api/live?range=hour&app=<id>&each=&log=1&part=&search=&after=`, server-sent events: at most one per page, as a browser opens
 * only six connections to a box. `range`: numbers of the box, with `each` as in Metrics, or of `app`. `log` takes `apps.logs`. The events:
 * - `metrics`, all of the range, at the start. Then a `point` every ten seconds.
 * - `log`, with the id of its last line. With `isStart` it is the newest page; without, what comes after the lines before,
 *   and at the start what comes after `after`, or Last-Event-ID.
 * - `alive`, now and then: without it for LIVE_SILENCE seconds, the box is gone.
 * - `elsewhere`: this device has too many of these; this one, the oldest, ends.
 */
export type LiveEvents = {
  metrics: Metrics;
  point: Point;
  log: LogPage & { isStart: boolean };
  alive: Record<string, never>;
  elsewhere: Record<string, never>;
};
export const LIVE_SILENCE = 40;

/** Where an app connects to, or tried to. `name`: of a site, a device at home or another app; the address if it has none. */
export type Destination = { to: "internet" | "lan" | "app"; id: string; name: string };
/**
 * `GET /api/apps/<id>/destinations`, with `apps.logs`: of the last 30 days, the last used first. Names that an app looked
 * up, and what it was refused. A connection that is allowed and takes no name is not seen: to a device at home, another
 * app, or a bare address. `id` can be one of SOME_PLACES.
 */
export type Traffic = Destination & { isAllowed: boolean; times: number; last: number };
/** Without a `name`: looking around for devices at home; more places in one day than are counted. `box`: this box itself. */
export const SOME_PLACES = { discovery: "*discovery", others: "*others", box: "*box" } as const;
/**
 * `GET /api/apps/<id>/traffic`, and `GET /api/traffic` for all apps, with `apps.logs`: a line for each place and day, the last
 * used first. `?refused`, `?search=`, and `?before=` the `older` of the page before, which is null when there is no more; a page
 * can be short, or empty, all the same. `day`: since 1970. `port`: the last one it was refused on.
 */
export type TrafficLine = Traffic & { app: string; day: number; port: number | null };
/** `egress`: as chosen now, of the apps that whoever asks may change. */
export type TrafficPage = { lines: TrafficLine[]; older: number | null; egress: Record<string, Egress> };
/**
 * `GET /api/apps/<id>/connections`, with `apps.logs`: each time of one TrafficLine, by its `to`, `id`, `isAllowed` and `day`,
 * the newest first, paged with `?before=` a time. The box keeps them for less time than it counts when there are very many.
 */
export type Connection = { time: number; port: number | null };
export type ConnectionPage = { connections: Connection[]; hasOlder: boolean };

/** `apps`: only for other apps that may use it. `lan`: on the home network. `private`: also for the devices in the Tailscale that the box is in. `public`: for all. */
export type Exposure = "apps" | "lan" | "private" | "public";
/** Of a port that is not its page: only that can be open to everyone. */
export type PortExposure = Exclude<Exposure, "public">;
/** As people choose it. `public`: only the links that they share; `whole`: all of the app. */
export type Openness = Exposure | "whole";
export const opennessOf = ({ from, whole }: AppNetwork["ingress"]): Openness => (from === "public" && whole ? "whole" : from);
/** On the home network. `id`: what the box knows it by, or an IP address that someone typed. */
export type HomeDevice = { id: string; name: string };
/**
 * Who can open one app, and what it can reach; the box blocks the rest. The catalog only says what it starts with. In
 * state.json these are `ingress`, `egress` and `mdns` of the app, only where they differ from the catalog, so that the catalog
 * can still improve the rest. On screen they are "Who can open it" and "What it can reach", never by these names.
 */
export type AppNetwork = {
  /**
   * `ports`: those that differ from `from`, by their name in app.toml; its page never does. A change without it leaves them as
   * they are, but closes all of the app away from home when that is what `from` does. `whole`: `public` is all of the app, not
   * only links. `name`: where it is for everyone, then. The box chooses that.
   */
  ingress: { from: Exposure; ports?: Record<string, PortExposure>; whole?: true; name?: string };
  egress: Egress;
  mdns: Mdns;
};
/** Over mDNS, to all of the home at once; to one device only where `egress` lets it. `query`: look for devices. `respond`: be found, and pick a name that ends in .local; also what `query` does. */
export type Mdns = { query: boolean; respond: boolean };
export type Egress = {
  /** `names` also counts for what is below them: example.com for www.example.com. Kept when `mode` is another one. */
  internet: { mode: "none" | "listed" | "open"; names: string[] };
  /** Other devices at home, not the box itself. */
  lan: { mode: "none" | "listed" | "all"; devices: HomeDevice[] };
  /** Ids of apps it may use, each only on the port that app answers on. Not the other way around. */
  apps: string[];
};
/**
 * `POST /api/apps/<id>/network`: only what changes, each part as a whole; null puts one back to the catalog's. An install
 * takes the same as `{ network }`. Goes through erf-apply, and into the history. Whatever makes an app `public` that was not,
 * also putting back the catalog's or an install, needs `apps.public` as well.
 */
export type NetworkChange = {
  ingress?: AppNetwork["ingress"] | null;
  egress?: { [Part in keyof Egress]?: Egress[Part] | null };
  mdns?: Mdns | null;
};
/** Why the catalog lets it reach something, or offers to: "Subtitles". `isNeeded`: it does not work without. */
export type NetworkHint = { name: string; isNeeded: boolean } & (
  /** No names: anywhere, for an app that can't say beforehand. */
  | { to: "internet"; names: string[] }
  | { to: "lan" }
  | { to: "app"; app: string }
);
/**
 * What the app needs these for, as its app.toml says it, also when someone changed that part since; null when it doesn't
 * say. Anyone can have written that file: only to be shown as text.
 */
export type Reasons = {
  internet: string | null;
  lan: string | null;
  mdns: string | null;
  /** By the id of the other app. */
  apps: Record<string, string | null>;
  /** What it uses of the box itself. `devices`: by path. */
  devices: Record<string, string | null>;
  hostNetwork: { reason: string | null } | null;
};
/** What the box stopped in the last 30 days. `name`: an address on the internet, or of a device at home. */
export type Blocked = { to: "internet" | "lan"; name: string; id: string; times: number; last: number };
export type AppNetworkInfo = {
  /** As chosen, also while that is still being applied. */
  now: AppNetwork;
  /** As the app came. */
  standard: AppNetwork;
  /** Missing for who may not, and from versions that can't: then the page only shows it. */
  canChange?: true;
  isChanging: boolean;
  hints: NetworkHint[];
  /** Empty without `apps.logs`. */
  blocked: Blocked[];
  /** Websites it looked up and was allowed to, the last one first; missing where `blocked` is empty for the same reason. */
  used?: string[];
  /** What this box can do; `private` takes Tailscale, `public` a tunnel, and `apps` no virtual machine. */
  exposures: Openness[];
  /** On the home network itself: for any other app `mdns` does nothing. */
  hasMdns?: true;
  /** What the ports are called that differ, or did as the app came: by their name in app.toml. */
  ports?: Record<string, string>;
  /** What of it can be open to everyone, on a box that can do that. */
  opens: ("public" | "whole")[];
  /** The box made no account in it: whoever is first does. */
  isUnclaimed?: true;
  hasVideo?: true;
  /** What it takes before that: HTTPS, a tunnel, or a version of the app that says what strangers need. */
  publicNeeds?: "address" | "tunnel" | "links";
  /** Where it answers from outside, null when it does not. */
  link: string | null;
  /** Where other apps find it; missing when none may use it. */
  forApps?: string[];
};
/** Whether someone gets to any of it from away. */
export const isAway = ({ from, ports = {} }: AppNetwork["ingress"]) => [from, ...Object.values(ports)].some((one) => one === "private" || one === "public");
/** `ingress`, with what it doesn't say of ports. */
export function withPorts<I extends AppNetwork["ingress"]>(now: Partial<I> | null | undefined, ingress: I): I {
  if (!isObject(now?.ports)) return ingress;
  const isClosed = ingress.from === "apps" || ingress.from === "lan";
  const ports = Object.entries(now.ports).map(([port, one]) => [port, isClosed && one === "private" ? "lan" : one]);
  return { ports: Object.fromEntries(ports), ...ingress };
}
/** Who gets to a port that is not its page. */
export const openTo = ({ from, ports }: AppNetwork["ingress"], port: string): PortExposure => ports?.[port] ?? (from === "public" ? "private" : from);
/** What the box can't do for this app, whoever asks. `ports`: as in apps.json. */
export function ingressProblem({ from, ports = {} }: AppNetwork["ingress"], app: { ports?: Record<string, { type: string | null }>; isMachine: boolean }): string | null {
  const chosen = Object.keys(ports);
  if (app.isMachine && (from === "apps" || chosen.length > 0)) return "the app is a virtual machine: it has an address of its own at home, which the box can't close";
  if (chosen.some((name) => app.ports?.[name]?.type === "dns")) return "who asks an app for names is up to Names at home";
  if (chosen.some((name) => app.ports?.[name]?.type === "web")) return "the page of an app is as open as the app: say it in from";
  const unknown = chosen.find((name) => !Object.hasOwn(app.ports ?? {}, name));
  return unknown === undefined ? null : `the app has no port ${unknown}`;
}
/** What an app gets after a change, as far as is known before it is made. */
export function networkAfter(now: AppNetwork, standard: AppNetwork, { ingress, egress = {}, mdns }: NetworkChange): AppNetwork {
  const pick = <T>(chosen: T | null | undefined, before: T, catalog: T) => (chosen === null ? catalog : (chosen ?? before));
  return {
    ingress: pick(ingress && { ...withPorts(now.ingress, ingress), from: ingress.from ?? standard.ingress.from }, now.ingress, standard.ingress),
    egress: {
      internet: pick(egress.internet, now.egress.internet, standard.egress.internet),
      lan: pick(egress.lan, now.egress.lan, standard.egress.lan),
      apps: pick(egress.apps, now.egress.apps, standard.egress.apps),
    },
    mdns: pick(mdns, now.mdns, standard.mdns),
  };
}
const isIngress = (value: unknown) =>
  hasOnly(value, ["from", "ports", "whole"]) &&
  ["apps", "lan", "private", "public"].includes(value.from as string) &&
  (value.ports === undefined || (isObject(value.ports) && Object.entries(value.ports).length <= MOST && Object.entries(value.ports).every(([name, from]) => /^[a-z][a-z0-9-]{0,199}$/.test(name) && ["apps", "lan", "private"].includes(from as string)))) &&
  (value.whole === undefined || (value.whole === true && value.from === "public"));
/** What is left in state.json of one that was open to everyone. A port that someone closed stays closed. */
export const closedAgain = ({ ports }: { ports?: unknown }) => (ports === undefined ? null : ({ ports } as AppNetwork["ingress"]));
/** Of state.json: as after a restore, or without an address. */
export const withoutPublic = <T extends object>(apps: Record<string, T>): Record<string, T> =>
  Object.fromEntries(
    Object.entries(apps).map(([id, entry]) => {
      const { ingress, ...others } = entry as { ingress?: { from?: unknown; ports?: unknown } };
      const left = closedAgain(ingress ?? {});
      return [id, ingress?.from === "public" ? ({ ...others, ...(left && { ingress: left }) } as T) : entry];
    }),
  );
/** One level below the domain, as Cloudflare's own certificate goes no deeper: immich-lab.example.com. */
export function publicName(app: string, { domain, zone }: { domain: string; zone: string }) {
  const own = domain === zone ? "public" : domain.slice(0, -zone.length - 1).replaceAll(".", "-");
  return `${app}-${own}.${zone}`;
}
/** A name for `egress.internet.names`, in small letters. */
export const DOMAIN = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

const covers = (name: string, id: string) => id === name || id.endsWith(`.${name}`);
type Place = Pick<Destination, "to" | "id">;
/** Null for what can't be chosen by itself. */
export function isOpenTo({ internet, lan, apps }: Egress, { to, id }: Place): boolean | null {
  if (to === "app") return apps.includes(id);
  if (to === "lan") return !ADDRESS.test(id) || lan.mode === "all" ? null : lan.mode === "listed" && lan.devices.some((one) => one.id === id);
  if (!DOMAIN.test(id)) return null;
  return internet.mode === "open" || (internet.mode === "listed" && internet.names.some((name) => covers(name, id)));
}
/** Those of a list that go when `id` has to be closed: example.com for www.example.com. */
export const namesOver = (names: string[], id: string) => names.filter((name) => covers(name, id));
/** What is remembered from before someone closed a part stays closed. Not for closing one website while all are open: that takes a list. */
export function withPlace({ internet, lan, apps }: Egress, { to, id }: Place, isOpen: boolean): Partial<Egress> {
  if (to === "app") return { apps: isOpen ? [...apps, id] : apps.filter((one) => one !== id) };
  if (to === "lan") {
    const devices = lan.mode === "listed" ? lan.devices : [];
    return { lan: { mode: "listed", devices: isOpen ? [...devices, { id, name: id }] : devices.filter((one) => one.id !== id) } };
  }
  const names = internet.mode === "listed" ? internet.names : [];
  return { internet: { mode: "listed", names: isOpen ? [...names, id] : names.filter((name) => !covers(name, id)) } };
}

/** Without zeros in front: some programs read those as octal, so as another address. */
export const ADDRESS = /^((25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(?=\d)|$)){4}$/;

/** Every answer that is not 2xx. `seconds`: how long to wait, with `wait`. `error`: English, for clients that have no words of their own for `code`. */
export type ErrorBody = { error: string; code?: ErrorCode | BackupErrorCode | BackupTrouble; seconds?: number };
export type ErrorCode =
  | "access-ended"
  | "app-request-refused"
  | "address-in-use"
  | "address-invalid"
  | "app-not-installed"
  | "app-not-running"
  /** It has one account, which only Admins get to see. */
  | "app-for-admins"
  | "code-refused"
  | "device-gone"
  | "key-known"
  | "key-refused"
  | "key-stays"
  | "last-admin"
  | "name-invalid"
  | "name-taken"
  /** One of the variables to change is one that the box fills in: the same request with `confirmed: true` does it. */
  | "of-box"
  | "password-long"
  /** Changing people takes the password again: ask for it, `POST /api/password/confirm`, then the same request once more. */
  | "password-needed"
  | "password-short"
  /** The same as `password-needed`, but a passkey won't do. */
  | "password-typed"
  | "passkey-refused"
  | "too-many-changes"
  | "wait"
  /** The box is on it, without a cable: `evenIfConnected` forgets it all the same. */
  | "wifi-in-use"
  | "wifi-name-invalid"
  | "wifi-no-answer"
  | "wifi-no-card"
  | "wifi-password-invalid"
  /** The box sees no open network with that name. */
  | "wifi-password-missing"
  /** Its own network is open, for connecting it with a phone. */
  | "wifi-setup-open"
  | "wifi-unknown"
  | "wrong-password";

/**
 * `POST /api/look` changes any of these. `name`: what the box is called on screen, null for its host name. `color`: as
 * "#0b5cad", null for the theme's own, missing if the box can't have one. What it does to the page is in /theme.css; see
 * look.ts. Light or dark is up to each browser, and never sent.
 */
export type Look = { name: string | null; color?: string | null };

/**
 * `POST /api/network/rename` `{ hostName }`, not built yet: 202, or `address-in-use`. The old address stops working, and
 * people have to sign in again on every device: a browser knows the box by its address.
 */
export const HOST_NAME = /^[a-z0-9]([a-z0-9-]{0,30}[a-z0-9])?$/;

/** `GET /api/network/devices`, not built yet: what the box sees on the home network. */
export type SeenDevice = HomeDevice & { ip: string };

/** One in `GET /api/wifi`. */
export type WifiNetwork = {
  name: string;
  /** The box has its password, or it needs none. */
  known: boolean;
  /** 1 to 4 bars, null when out of reach. */
  signal: number | null;
  /** Needs a password. */
  secured: boolean;
  /** It turned the box away, most likely for a wrong password. */
  refused: boolean;
};
/**
 * `GET /api/wifi`; null on a box without a Wi-Fi card. `POST /api/wifi/add` `{ name, password }` saves a network, which
 * says nothing about whether it works; `POST /api/wifi/forget` `{ name, evenIfConnected? }`.
 */
export type WifiInfo = {
  /** Connected by cable, which goes before Wi-Fi. */
  cable: boolean;
  /** The name of the network the box is on, null while it is on none. */
  connected: string | null;
  /** Known ones first, then by signal. */
  networks: WifiNetwork[];
};

// --- people ---

/** Each API route needs one of these; see ROUTES in api.ts. */
export const PERMISSIONS = [
  "status.read",
  "apps.open",
  "apps.restart",
  /** Start and stop. */
  "apps.run",
  "apps.install",
  "apps.remove",
  /** What an app writes and where it connects to: that can hold secrets, and says what others do with it. */
  "apps.logs",
  /** Who can open an app, and what it can reach. */
  "apps.network",
  /** To open an app to anyone with the link. Closing it again only takes `apps.network`. */
  "apps.public",
  /** Shared folders, and which app can use them. */
  "folders.manage",
  "settings.manage",
  /** The box's own connection and address, and access from outside. */
  "network.manage",
  "backups.manage",
  /** To see or replace the recovery code. */
  "backups.code",
  /** To see, rename and sign out one's own devices. */
  "devices.own",
  /** The same for everyone's; needs `devices.own` too. */
  "devices.manage",
  /** Who changed what, of everyone; one's own takes `devices.own`. */
  "history.all",
  /** Includes a new password for anyone. So it is as good as all others. */
  "people.manage",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

/** Checks are for a permission, never for a role: another set only has to be added here. */
export const ROLES: Record<string, readonly Permission[]> = {
  admin: PERMISSIONS,
  member: ["status.read", "apps.open", "apps.restart", "devices.own"],
};
export const permissionsOf = ({ role }: { role: string }) => ROLES[role] ?? [];

export type Me = { id: string; name: string; role: string; permissions: readonly Permission[]; hasPasskey?: true };
/**
 * One in `GET /api/ssh-keys`, for SSH, which can do everything on the box. `person`: their id, null for the installer's. An
 * Admin adds one for an Admin with `POST /api/people/<id>/ssh-key` `{ key }`, and removes one with
 * `POST /api/ssh-keys/<id>/remove`.
 */
export type SshKey = { id: string; person: string | null; name: string; added: number | null };

/**
 * One in `GET /api/people`. `expiresAt`: the end of their last day, in Unix seconds; from then on none of their devices can
 * do anything. `invite`: until when their unused invite link works. `isSupport`: helps with the box; only a mark.
 */
export type PersonInfo = {
  id: string;
  name: string;
  role: string;
  expiresAt: number | null;
  isSupport: boolean;
  isMe: boolean;
  hasPassword: boolean;
  hasPasskey: boolean;
  invite: number | null;
};
/** `POST /api/people/add`, which answers an Invite and the `id`. `role`: member if missing. */
export type NewPerson = { name: string; role?: string; expiresAt?: number | null; isSupport?: boolean };
/** `POST /api/people/<id>/change`. The name is what they sign in with. */
export type PersonChange = Partial<NewPerson>;
/**
 * `POST /api/people/<id>/invite`, also for a forgotten password. Works once, until then (Unix seconds), or until their
 * password, role or access changes, or `POST /api/people/<id>/invite/withdraw`. As a link, with the
 * code after the # so that no server or log gets to see it: http://<hostName>.local/#/invite/<code>
 */
export type Invite = { code: string; until: number };

// --- signing in ---

/** `POST /api/sign-in`. `device`: what to call this one. */
export type SignIn = { name: string; password: string; device: string };
/** `POST /api/codes/look` with a `code`, which doesn't use it up. Whose invite it is, or null for one that makes an Admin. */
export type CodeInfo = { person: string | null };
/**
 * `POST /api/codes/use`: chooses a password and signs in. `name`: only with one that makes an Admin: what the box shows
 * while nobody is on it, or a claim code.
 */
export type UseCode = { code: string; password: string; device: string; name?: string };
/** `POST /api/password`. Signs out one's other devices. Answers a Proof, as this one is signed in anew. */
export type NewPassword = { current: string; password: string };
/** `POST /api/me/name`, also `password-needed`. The name is what they sign in with; nobody is signed out. */
export type NewName = { name: string };
/** `POST /api/password/confirm`, after `password-needed`. Answers a Proof. */
export type ConfirmPassword = { password: string };
/** One in `GET /api/passkeys`, one's own. `POST /api/passkeys/<id>/rename` with a `name`, and `/remove`. */
export type Passkey = { id: string; name: string; added: number };
/**
 * What a browser needs to use or make one, for its `parse…FromJSON`: from `POST /api/passkeys/ask`, for anyone, and
 * `POST /api/passkeys/start`. `challenge`: to send back within five minutes, works once. All of it only at the box's address
 * with HTTPS.
 */
export type PasskeyStart = { options: object; challenge: string };
/** `POST /api/passkeys/sign-in` with a `device` too, and `/confirm`, as another way to answer `password-needed`; both answer a Proof. `response`: the browser's `toJSON()`. */
export type PasskeyAnswer = { response: unknown; challenge: string };
/** `POST /api/passkeys/add`. */
export type NewPasskey = PasskeyAnswer & { name: string };
/**
 * That someone just typed their password, or used a passkey, for `seconds`. `POST /api/sign-in` and `/api/codes/use` answer one too. To be sent
 * back as PROOF_HEADER, and kept in memory only: apps get to see the cookie, but not what is in the page.
 */
export type Proof = { proof: string; seconds: number };
export const PROOF_HEADER = "x-erf-proof";
/**
 * `POST /api/continue`, for who is signed in and came to the page with an app's request in its address (`sig` is in it).
 * `query`: all after the ?. Answers where to go next, `to`; or what to ask first, `ask`; or `password-needed`: then sign
 * in, not just confirm.
 */
export type Continue = { query: string };
/** `POST /api/apps/<id>/open`, for one with the box's sign-in in front: answers `{ to }`, where the browser goes on to that path of it. */
export type OpenApp = { to: string };
/** `goesTo`: the site that gets the answer; null for a program on the device itself. `query`: to send back. */
export type ConsentRequest = { query: string; app: ConnectedApp; goesTo: string | null; scopes: string[] };
/** `POST /api/consent`. Answers where to go next, `to`, also after a no. */
export type Consent = { query: string; accept: boolean };
/**
 * Nobody checked the name when `isChecked` is false: the app chose it. `site`: it is from there for certain; `address`: of
 * what the site says about it, as some sites have files of anyone.
 */
export type ConnectedApp = { name: string; site: string | null; address: string | null; isChecked: boolean };
/**
 * `GET /api/connections`: apps that someone said yes to. One's own; who may sign out others' devices sees all. Unix
 * seconds. To end it: `POST /api/connections/<id>/remove`.
 */
export type AppConnection = {
  id: string;
  app: ConnectedApp;
  person: string;
  personName: string;
  scopes: string[];
  since: number;
  used: number;
  canChange: boolean;
};
/** `GET /api/session`, the one thing anyone can see. `name`: of Look. */
/** `address`: with HTTPS, if the box has one. `hasPasskeys`: someone on the box has one. */
export type Session = { hostName: string; name?: string | null; address?: string; hasPasskeys?: true } & (
  /** `me`: missing for root. */
  | { state: "signed-in"; me?: Me }
  /** `isNew`: nobody is on it yet, so it takes the code that the box shows. */
  | { state: "signed-out"; isNew: boolean }
);

export const MIN_PASSWORD = 12;

/**
 * One in `GET /api/devices`: one's own, or everyone's with `devices.manage`. `person`: the id. `added` and `used`: Unix
 * seconds; `used` is right to the day. `canChange`: rename and sign out.
 */
export type DeviceInfo = {
  id: string;
  name: string;
  person: string;
  personName: string;
  added: number;
  used: number;
  current: boolean;
  canChange: boolean;
};

export type BackupPolicy = "required" | "optional" | "none";
export type BackupTrouble =
  | "no-place"
  | "never"
  | "old"
  | "off"
  | "partly-off"
  | "waiting"
  | "shrunk"
  | "box-full"
  | "app-stuck"
  | "sign-in-missing"
  | "sign-in-refused"
  /** Kept for another address than the place has now. */
  | "sign-in-elsewhere"
  | "unreachable"
  | "unplugged"
  | "disk-broken"
  | "full"
  | "other-host"
  | "gone"
  | "wrong-code"
  | "damaged"
  | "busy"
  | "incomplete"
  /** Of a restore: the app didn't work with it, or the box stopped halfway. */
  | "app-down"
  | "cut-off"
  /** It didn't work, and what was there could not be put back either. */
  | "not-undone"
  | "unknown";
/** `text` is for the user, in English; `code` is for showing it another way. */
export type BackupWarning = { code: BackupTrouble; text: string };
/** One that can be restored. `time`: Unix seconds. `size`: bytes. */
export type Backup = { place: string; id: string; time: number; size: number };
/** Where a place is, without how to sign in. */
export type BackupPlace =
  | { kind: "ssh"; host: string; port: number; user: string; path: string }
  /** `endpoint`: https://<host>. */
  | { kind: "s3"; endpoint: string; bucket: string }
  /** `disk`: the UUID of a filesystem on it. The rest only in answers, once the box has seen the disk. */
  | { kind: "disk"; disk: string; label?: string | null; model?: string | null };
/** One in `GET /api/backups/disks`. */
export type BackupDisk = { disk: string; label: string | null; model: string | null; size: number };
/** `code` next to `error`, when a request about a backup place is refused. */
export type BackupErrorCode =
  | "place-name-invalid"
  | "place-address-invalid"
  | "place-bucket-invalid"
  | "place-disk-invalid"
  | "place-sign-in-empty"
  | "place-sign-in-too-long"
  /** A PuTTY key; it has to be exported as an OpenSSH key. */
  | "place-key-format"
  | "place-gone"
  | "place-busy"
  /** Replacing the recovery code has to wait for it. */
  | "backup-running"
  | "no-recovery-code"
  /** A backup or another restore has to end first. */
  | "restore-busy"
  | "restore-gone"
  | "no-place";
/** `time`: when it got to this state. Unix seconds, like `backup`, which is null when what was there before comes back. */
export type RestoreInfo = {
  state: "fetching" | "placing" | "done" | "failed";
  time: number;
  backup: number | null;
  /** 0 to 1, of fetching it. */
  share: number;
  /** Until when what the last one replaced can be put back. */
  keptUntil: number | null;
  warning: BackupWarning | null;
};
export type BackupState = {
  /** Newest first. */
  backups: Backup[];
  warning: BackupWarning | null;
  /** The last one, of an app or a shared folder. */
  restore?: RestoreInfo;
};
/** `GET /api/backups`. Times are Unix seconds, sizes bytes. */
export type BackupInfo = {
  /** The recovery code can be shown and replaced here: see RecoverySheet below. */
  canShowCode?: boolean;
  running: boolean;
  next: number | null;
  /** When the recovery sheet was last shown to someone; null if never with the recovery code there is now. */
  sheetShown: number | null;
  /** Only for `backups.manage`, like `setup`; else empty. `checked`: when the backups there were last read back and found intact. `used`: space taken there. */
  places: Record<
    string,
    {
      kind: "ssh" | "s3" | "disk";
      place: BackupPlace | null;
      /** From host.nix, not chosen on the box. */
      preset: boolean;
      warning: BackupWarning | null;
      checked: number | null;
      used: number | null;
    }
  >;
  /**
   * The last time someone added, changed or removed a place. `time`: when it got to this state. `fingerprint`: of
   * the SSH server that answered, also when that is not the one from before (`other-host`); its owner can say what it is.
   */
  setup: {
    name: string;
    time: number;
    state: "checking" | "saving" | "done" | "failed";
    fingerprint: string | null;
    warning: BackupWarning | null;
  } | null;
  /** The box itself: its settings, secrets and which apps it has. */
  config: BackupState;
  /** Apps that are installed or left data behind. */
  apps: Record<
    string,
    BackupState & {
      /** "." is everything that has no line of its own. `name`: null for that one. `size`: as of the last night. */
      folders: Record<string, { name: string | null; policy: BackupPolicy; on: boolean; size: number | null }>;
      /** The box was restored, but not this app's data yet. Starting the app means starting empty. */
      waiting: boolean;
      /** A changed choice of folders is being saved. */
      busy: boolean;
      /**
       * What is in a shared folder instead, so not in these backups: `id` is that of one in `folders` below, and `inside`
       * when it is only a folder in there. What of `folders` is backed up under this name is what the app had before.
       */
      shared: { folder: string; name: string | null; id: string; inside: string | null; /** So in no backup, nor in `folders`. */ isOnDrive?: true }[];
    }
  >;
  /**
   * The shared folders, by id; only with `folders.manage`, like `shared`. Each is backed up once, whichever apps use it.
   * `policy` is `optional` for films: not backed up is then no reason for a warning. `POST /api/backups/folders/<id>/on` or
   * `/off` changes `on`. `waiting`: its files are gone from the disk, or the box was restored and this folder not yet. Apps that use it don't
   * start before they are back.
   */
  folders: Record<string, BackupState & { name: string; policy: BackupPolicy; on: boolean; size: number | null; waiting: boolean; busy: boolean }>;
  /** Shared folders that someone deleted, with their newest backup. Restoring one makes it again, and no app has access to it. */
  deleted?: Record<string, { name: string; last: Backup; restore?: RestoreInfo }>;
};

/**
 * `POST /api/backup-code/show`, and `/replace`, which makes a new code first and can take minutes. Both need
 * `backups.code`, and the password typed just before, whatever was typed earlier. `places`: as restic writes them.
 */
export type RecoverySheet = { code: string; places: string[] };

export const REQUEST_ID = /^[A-Za-z0-9-]{1,64}$/;

/** Changes only how erf treats the app: nothing to start or download. */
export const isSetting = ({ enabled, running, inputs, variables, folders, deleteData, update }: AppPatch) =>
  update === undefined && enabled === undefined && running === undefined && inputs === undefined && variables === undefined && folders === undefined && deleteData === undefined;

export const mergePatch = (first: AppPatch, second: AppPatch): AppPatch => ({
  ...first,
  ...second,
  ...(second.backup && { backup: { ...first.backup, ...second.backup } }),
  ...(second.ingress && { ingress: withPorts(first.ingress, second.ingress) }),
  ...(second.egress && { egress: { ...first.egress, ...second.egress } }),
  ...(second.folders && { folders: { ...first.folders, ...second.folders } }),
  ...(second.inputs && { inputs: [...new Set([...(first.inputs ?? []), ...second.inputs])] }),
  ...(second.variables && { variables: { ...first.variables, ...second.variables } }),
  ...(first.sharedFolder && second.sharedFolder && { sharedFolder: { ...first.sharedFolder, ...second.sharedFolder } }),
});

export const isAboutNetwork = ({ ingress, egress, mdns }: NetworkChange) => ingress !== undefined || egress !== undefined || mdns !== undefined;

// They end up in firewall rules and in the settings of a DNS server, both of which root reads.
export const MOST = 100;
const APP_ID = /^[a-z0-9]{1,64}$/;
const DEVICE_NAME = /^\P{C}{0,64}$/u;
const hasOnly = (value: unknown, keys: string[]): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) && Object.keys(value).every((key) => keys.includes(key));
const isText = (value: unknown, form: RegExp) => typeof value === "string" && form.test(value);
const isListOf = (value: unknown, isRight: (one: unknown) => boolean) => Array.isArray(value) && value.length <= MOST && value.every(isRight);
const isDevice = (value: unknown) => hasOnly(value, ["id", "name"]) && isText(value.id, ADDRESS) && isText(value.name, DEVICE_NAME);
const isPartOf: Record<keyof Egress, (value: unknown) => boolean> = {
  internet: (value) =>
    hasOnly(value, ["mode", "names"]) && isText(value.mode, /^(none|listed|open)$/) && isListOf(value.names, (name) => isText(name, DOMAIN)),
  lan: (value) => hasOnly(value, ["mode", "devices"]) && isText(value.mode, /^(none|listed|all)$/) && isListOf(value.devices, isDevice),
  // Also one that is gone, which opens nothing.
  apps: (value) => isListOf(value, (app) => isText(app, APP_ID)),
};
const isEgress = (value: unknown) =>
  hasOnly(value, Object.keys(isPartOf)) &&
  Object.entries(value).every(([part, chosen]) => chosen === null || isPartOf[part as keyof Egress](chosen));
const isMdns = (value: unknown) => hasOnly(value, ["query", "respond"]) && typeof value.query === "boolean" && typeof value.respond === "boolean";

const isGivenDevice = (value: unknown) =>
  hasOnly(value, ["kind", "id", "serial", "port", "name"]) &&
  value.kind === "usb" &&
  isText(value.id, /^[0-9a-f]{4}:[0-9a-f]{4}$/) &&
  isText(value.name, DEVICE_NAME) &&
  (value.serial === undefined || isText(value.serial, DEVICE_NAME)) &&
  (value.port === undefined || isText(value.port, /^\d+-\d+(\.\d+)*$/));
export const isDevices = (value: unknown): value is Device[] => isListOf(value, isGivenDevice);

/** For everything that is kept, logged or shown. */
export const withoutValues = ({ app: _, inputs, variables, ...patch }: AppRequest): AppPatch => ({
  ...patch,
  ...(inputs && { inputs: Object.keys(inputs) }),
  ...(variables && { variables: Object.fromEntries(Object.entries(variables).map(([key, one]) => [key, one && (one.secret === false ? one.value : { secret: true })])) }),
});

// It becomes a line in a file that systemd reads.
const ONE_LINE = /^[^\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Noncharacter_Code_Point}]{1,2000}$/u;
const INPUT_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,99}$/;
const isInputs = (value: unknown): value is InputValues =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.entries(value).every(([name, one]) => INPUT_NAME.test(name) && (one === null || (typeof one === "string" && ONE_LINE.test(one))));

/** As in compose.ts, which uses no other file. Compose takes any name; these are in each log line and on a page. */
const VARIABLE = /^([a-zA-Z0-9][a-zA-Z0-9._-]{0,99})\/([A-Za-z_][A-Za-z0-9_.-]{0,199})$/;
/** A page full, and less than one argument of a program can have in Linux, where compose.ts gets them. */
const MOST_VARIABLES = 60_000;
export function readVariable(key: string): { part: string; name: string } | null {
  const [, part, name] = VARIABLE.exec(key) ?? [];
  return part && name ? { part, name } : null;
}
const isVariables = (value: unknown): value is VariableValues =>
  isObject(value) &&
  Object.keys(value).length <= MOST &&
  Object.entries(value).every(
    ([key, one]) =>
      readVariable(key) !== null &&
      (one === null || (hasOnly(one, ["value", "secret"]) && [undefined, true, false].includes(one.secret as boolean) && (one.value === "" || isText(one.value, ONE_LINE)))),
  );
/** Where the value of a secret one is, in the file with the app's secrets: a name that no app has, and that means nothing to a shell. */
export const secretLineOf = (key: string) => `ERF_VAR_${[...key].map((letter) => letter.charCodeAt(0).toString(16)).join("")}`;
/** What goes in that file, and what leaves it: also of one that is no longer secret. */
export const secretsIn = (variables: VariableValues = {}): InputValues =>
  Object.fromEntries(Object.entries(variables).map(([key, one]) => [secretLineOf(key), one && one.secret !== false ? one.value : null]));
/** What people have to know first: that they replace what the box fills in, or go back to a password that the app may have saved nothing with. */
export const warningFor = (own: OwnVariable | undefined, wanted: VariableValues[string]): "box" | "made" | "back" | null => {
  if (typeof own !== "object" || own.from === "inputs" || own.from === "time-zone") return null;
  return wanted ? own.from : own.from === "made" ? "back" : null;
};
/** With what someone changed. Nothing in state.json for what is as the app has it. */
export const variablesAfter = (before: AppPatch["variables"], chosen: AppPatch["variables"]): Record<string, Variable> =>
  Object.fromEntries(Object.entries({ ...before, ...chosen }).filter((entry): entry is [string, Variable] => entry[1] !== null));

/** For the user, and never with a value in it. `before`: those that there are. */
export function variablesProblem(parts: string[], variables: VariableValues, before: AppPatch["variables"] = {}): string | null {
  for (const [key, one] of Object.entries(variables)) {
    const { part, name } = readVariable(key)!;
    if (!one) continue;
    if (!parts.includes(part)) return `the app has no part "${part}". ${parts.length > 0 ? `Its parts are ${parts.join(", ")}` : "The box can't tell which it has"}`;
    if (one.value === "" && one.secret !== false) return `${name} is secret, so it needs a value`;
    if (one.value.trim() !== one.value) return `the value of ${name} has a space at its start or end`;
  }
  const all = variablesAfter(before, withoutValues({ app: "", variables }).variables);
  if (Object.keys(all).length > MOST || new TextEncoder().encode(JSON.stringify(all)).length > MOST_VARIABLES) return `an app can have ${MOST} variables, and together they can't be longer than ${MOST_VARIABLES / 1000} kB`;
  return null;
}

function fits({ kind, options }: InputSpec, value: string) {
  const chosen = kind === "choices" ? value.split(" ") : [value];
  if (kind === "yes-no") return value === "true" || value === "false";
  if (kind === "secret" || kind === "text") return ONE_LINE.test(value) && value.trim() === value;
  return new Set(chosen).size === chosen.length && chosen.every((one) => Object.hasOwn(options, one));
}

/** For the user, and never with a value in it. `isThere`: whether the app has it from before. */
export function inputProblem(specs: Record<string, InputSpec>, values: InputValues, isThere: (name: string) => boolean): string | null {
  for (const [name, value] of Object.entries(values)) {
    if (!Object.hasOwn(specs, name)) return "the app does not ask for that";
    if (value !== null && !fits(specs[name]!, value)) return `the app can't use what you entered for "${specs[name]!.name}"${value.trim() === value ? "" : ": there is a space at its start or end"}`;
  }
  const has = (name: string) => (Object.hasOwn(values, name) ? values[name] !== null : isThere(name));
  const missing = Object.entries(specs).find(([name, spec]) => spec.required && spec.default === null && !has(name));
  return missing ? `the app needs "${missing[1].name}"` : null;
}

// Only one from the catalog has any effect; this keeps odd things out of state.json.
const FOLDER = /^[A-Za-z0-9._ /-]{1,200}$/;
const isChoice = (value: unknown): value is Record<string, boolean> =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.entries(value).every(([folder, on]) => FOLDER.test(folder) && typeof on === "boolean");

/** As modules/folders.nix can mount it. Root opens each part, in folders that apps write in. */
const FOLDER_ID = /^[a-z0-9]{4,32}$/;
const isPlain = (part: string) => /^[^\p{C}/]{1,60}$/u.test(part) && part.trim() === part && part !== "." && part !== "..";
const isCan = (value: unknown): value is Access["can"] => value === "read" || value === "change";
export function isUse(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const [id, ...inside] = value.split("/");
  return FOLDER_ID.test(id!) && inside.length <= 10 && inside.every(isPlain);
}
export const isAccess = (value: unknown) => hasOnly(value, ["use", "can"]) && isUse(value.use) && isCan(value.can);
const isFolders = (value: unknown): value is Record<string, Access | null> =>
  isObject(value) &&
  Object.keys(value).length <= MOST &&
  Object.entries(value).every(([name, access]) => FOLDER.test(name) && name.split("/").every(isPlain) && (access === null || isAccess(access)));
const isOnDrive = ({ drive, path, limit, backup }: Record<string, unknown>) =>
  typeof drive === "string" &&
  FOLDER_ID.test(drive) &&
  limit === NO_LIMIT &&
  backup === undefined &&
  (path === undefined || (typeof path === "string" && path.split("/").length <= 10 && path.split("/").every(isPlain)));
const isOnBox = ({ path, limit, backup }: Record<string, unknown>) =>
  path === undefined && ["undefined", "boolean"].includes(typeof backup) && isText(limit, /^([1-9]\d{0,3}[MGT]|[1-9]\d?%|100%)$/);
const isSharedFolder = (value: unknown): value is SharedFolderSetting =>
  hasOnly(value, ["name", "kind", "limit", "backup", "drive", "path"]) &&
  typeof value.name === "string" &&
  isPlain(value.name) &&
  [undefined, "data", "media"].includes(value.kind as SharedFolderSetting["kind"]) &&
  (value.drive === undefined ? isOnBox(value) : isOnDrive(value));
const isDrive = (value: unknown): value is DriveSetting => hasOnly(value, ["name", "uuid"]) && typeof value.name === "string" && isPlain(value.name) && isText(value.uuid, DISK);

export const PLACE_NAME = /^[a-z0-9](-?[a-z0-9]){0,30}$/;
// They end up in a command that root runs, and in a URL.
const HOST = "[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?";
const PATH = "[A-Za-z0-9_][A-Za-z0-9._-]*(/[A-Za-z0-9_][A-Za-z0-9._-]*)*";
const SFTP = new RegExp(`^sftp://(?<user>[A-Za-z0-9_][A-Za-z0-9._-]*)@(?<host>${HOST}):(?<port>\\d{1,5})/(?<path>${PATH})$`);
const BUCKET = /^[a-z0-9][a-z0-9.-]+$/;
const S3 = new RegExp(`^s3:(?<endpoint>https?://${HOST}(:\\d{1,5})?)/(?<bucket>${BUCKET.source.slice(1, -1)})$`);
const DISK = /^[A-Za-z0-9-]{4,40}$/;

export class PlaceRefused extends Error {
  readonly code: BackupErrorCode;
  constructor(code: BackupErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

/** Throws PlaceRefused on anything that is not a place the box can use. */
export function settingOf(place: unknown, hostName: string): PlaceSetting {
  const { kind, host = "", port, user = "", path, endpoint = "", bucket = "", disk } = (place ?? {}) as Record<string, unknown>;
  if (kind === "disk") {
    if (typeof disk !== "string" || !DISK.test(disk)) throw new PlaceRefused("place-disk-invalid", "choose a disk");
    return { disk };
  }
  if (kind !== "ssh" && kind !== "s3") throw new PlaceRefused("place-address-invalid", "kind must be ssh, s3 or disk");
  // Storage Boxes take restic's SFTP on another port than usual.
  const usual = String(host).endsWith(".your-storagebox.de") ? 23 : 22;
  const repository =
    kind === "s3"
      ? `s3:${String(endpoint).replace(/\/$/, "").replace(/^(?!https?:)/, "https://")}/${bucket}`
      : `sftp://${user}@${host}:${port ?? usual}/${path || `backups/${hostName}`}`;
  if (kind === "s3" && !BUCKET.test(String(bucket))) throw new PlaceRefused("place-bucket-invalid", "check the name of the bucket");
  if (!(kind === "s3" ? S3 : SFTP).test(repository)) {
    throw new PlaceRefused("place-address-invalid", "check the address, the user name and the folder");
  }
  return { repository };
}

/** For showing it. null: one from host.nix that is written in another way. */
export function placeOf(setting: PlaceSetting): BackupPlace | null {
  if ("removed" in setting) return null;
  if ("disk" in setting) return { kind: "disk", disk: setting.disk };
  const ssh = SFTP.exec(setting.repository)?.groups;
  if (ssh) return { kind: "ssh", host: ssh.host!, port: Number(ssh.port), user: ssh.user!, path: ssh.path! };
  const s3 = S3.exec(setting.repository)?.groups;
  return s3 ? { kind: "s3", endpoint: s3.endpoint!, bucket: s3.bucket! } : null;
}

export const isPlaceSetting = (value: unknown): value is PlaceSetting => {
  if (typeof value !== "object" || value === null || Object.keys(value).length !== 1) return false;
  const { repository, disk, removed } = value as Record<string, unknown>;
  if (removed !== undefined) return removed === true;
  if (disk !== undefined) return typeof disk === "string" && DISK.test(disk);
  return typeof repository === "string" && (SFTP.test(repository) || S3.test(repository));
};

const isHomeDns = (value: unknown): value is HomeDnsSetting => hasOnly(value, ["ip", "app"]) && isText(value.ip, ADDRESS) && (value.app === undefined || isText(value.app, APP_ID));

/** Throws on anything but a known app plus at least one change to it, or a backup place. */
export function parseRequest(raw: string, isKnownApp: (app: string) => boolean): AppRequest {
  const body: unknown = JSON.parse(raw);
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new Error("not an object");
  // Who asked for it is for the history: see readRequest in apply.ts.
  const { app, by: _, ...patch } = body as Record<string, unknown>;
  const keys = Object.keys(patch);
  if (typeof app === "string" && app.startsWith(PLACE)) {
    const { place } = patch;
    if (!PLACE_NAME.test(app.slice(PLACE.length)) || keys.length !== 1) throw new Error("not a backup place");
    if (place !== null && !isPlaceSetting(place)) throw new Error("not a backup place");
    return { app, place };
  }
  if (app === OWN_ADDRESS) {
    const { address } = patch;
    if (keys.length !== 1 || !(address === null || (typeof address === "string" && DOMAIN.test(address)))) throw new Error("not an address");
    return { app, address };
  }
  if (app === HOME_DNS) {
    const { homeDns } = patch;
    if (keys.length !== 1 || !(homeDns === null || isHomeDns(homeDns))) throw new Error("not for DNS at home");
    return { app, homeDns };
  }
  if (typeof app === "string" && app.startsWith(SHARED_FOLDER)) {
    const { sharedFolder } = patch;
    if (!FOLDER_ID.test(app.slice(SHARED_FOLDER.length)) || keys.length !== 1) throw new Error("not a shared folder");
    if (hasOnly(sharedFolder, ["backup"]) && typeof sharedFolder.backup === "boolean") return { app, sharedFolder: { backup: sharedFolder.backup } };
    if (sharedFolder !== null && !isSharedFolder(sharedFolder)) {
      throw new Error("a shared folder needs a name of at most 60 characters without /, and a limit such as 500G or 50%, or a drive and maybe a path on it");
    }
    return { app, sharedFolder };
  }
  if (typeof app === "string" && app.startsWith(DRIVE)) {
    const { drive } = patch;
    if (!FOLDER_ID.test(app.slice(DRIVE.length)) || keys.length !== 1) throw new Error("not a drive");
    if (drive !== null && !isDrive(drive)) throw new Error("a drive needs a name of at most 60 characters without /, and its uuid");
    return { app, drive };
  }
  if (typeof app !== "string" || !isKnownApp(app)) throw new Error("unknown app");
  if (patch.update !== undefined) {
    if (keys.length !== 1 || typeof patch.update !== "string" || !/^[\w.+-]{1,100}$/.test(patch.update)) throw new Error("not a version to update to");
    return { app, update: patch.update };
  }
  if (keys.length === 0 || !keys.every((key) => ["enabled", "running", "backup", "inputs", "variables", "folders", "ingress", "egress", "mdns", "deleteData", "devices"].includes(key))) {
    throw new Error("expected app plus enabled, running, backup, inputs, variables, folders, ingress, egress, mdns, devices and/or deleteData");
  }
  const { deleteData, enabled = false, ...others } = patch;
  if (deleteData !== undefined && (deleteData !== true || enabled !== false || Object.keys(others).length > 0)) {
    throw new Error("deleteData must be true, and goes only with removing the app");
  }
  const { backup, inputs, variables, folders, ingress, egress, mdns, devices, ...switches } = patch;
  if (!Object.values(switches).every((value) => typeof value === "boolean")) {
    throw new Error("enabled and running must be booleans");
  }
  if (backup !== undefined && !isChoice(backup)) throw new Error("backup must be folders with booleans");
  if (ingress !== undefined && ingress !== null && !isIngress(ingress)) {
    throw new Error("ingress must be apps, lan, private or public, whole only goes with public, and ports are names with apps, lan or private");
  }
  if (egress !== undefined && !isEgress(egress)) throw new Error("egress must be websites, devices at home and apps");
  if (mdns !== undefined && mdns !== null && !isMdns(mdns)) throw new Error("mdns must be query and respond, both true or false");
  if (devices !== undefined && !isDevices(devices)) {
    const isOther = Array.isArray(devices) && devices.some((one) => isObject(one) && one.kind !== "usb");
    throw new Error(isOther ? "an app can only be given devices of the kind usb" : "devices must be a list, each with kind, id and name, and maybe serial and port");
  }
  if (folders !== undefined && !isFolders(folders)) throw new Error("folders must be folders of the app, each with a shared folder and read or change, or null");
  if (inputs !== undefined && !isInputs(inputs)) throw new Error("inputs must be names with one line of text, of at most 2000 characters");
  if (variables !== undefined && !isVariables(variables)) {
    throw new Error("variables must be <part>/<NAME>, each with a value of one line of at most 2000 characters and maybe secret: false, or null");
  }
  return { app, ...patch };
}
