// The contract between the dashboard's UI, its API, which queues requests, and erf-apply, which carries them out as root.
// Spool: write /run/erf/requests/.<id>.tmp, then rename it to <id>.json. Result: /var/lib/erf/apply/<id>.json.

export type AppPatch = { enabled?: boolean; running?: boolean };
export type AppRequest = AppPatch & { app: string };

export type ApplyStatus = {
  id: string;
  /** Unix seconds. */
  time: number;
  /** `reverted`: undone, the app is as before. `failed`: unhealthy, but the request changed nothing to undo. */
  state: "applying" | "applied" | "reverted" | "failed" | "rejected";
  /** For the user. */
  reason?: string;
  /** For the admin. */
  log?: string;
  /** Missing on rejected requests. */
  app?: string;
  patch?: AppPatch;
  by?: string;
};

export const ACTIONS = {
  install: { enabled: true, running: true },
  remove: { enabled: false },
  start: { running: true },
  stop: { running: false },
} satisfies Record<string, AppPatch>;
export type Action = keyof typeof ACTIONS;

/** One app in `GET /api/apps`. */
export type AppInfo = {
  name: string;
  description: string;
  icon: string;
  /** Where it answers, on whatever name or address the dashboard was opened with. */
  port: number;
  path: string;
  enabled: boolean;
  running: boolean;
  /** null while the app is not supposed to run. */
  healthy: boolean | null;
  /** Share of the whole box, 0-1. */
  cpu: number | null;
  /** Bytes. Disk stays after a removal, which keeps the data. */
  memory: number | null;
  disk: number | null;
  busy: { action: Action | "restart"; queued: boolean } | null;
  /** The last change, if it did not work out. `reverted`: the app is as it was before. */
  failure: { action: Action; reason: string; reverted: boolean; time: number } | null;
};
export type BoxInfo = {
  version: number;
  hostName: string;
  full: boolean;
  /** Undoing a change keeps failing; until it works, no other change is made. */
  stuck: boolean;
  /** Devices asking to be let in; empty for who can't answer them (`people.manage`). */
  joins: JoinInfo[];
  /** Who is looking, as in Session; here it follows changes. Missing for root. */
  me?: Me;
  apps: Record<string, AppInfo>;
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
  "settings.manage",
  "network.manage",
  /** To open an app to everyone on the internet. Closing it again only takes `network.manage`. */
  "network.public",
  "backups.manage",
  /** To see or replace the recovery code. */
  "backups.code",
  /** To see, rename and remove one's own devices. */
  "devices.own",
  /** The same for everyone's; needs `devices.own` too. */
  "devices.manage",
  /** Includes letting devices in, as those can be anyone's. So it is as good as all others; see `permissionsOf`. */
  "people.manage",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

/** Checks are for a permission, never for a role: another set only has to be added here. */
export const ROLES: Record<string, readonly Permission[]> = {
  admin: PERMISSIONS,
  member: ["status.read", "apps.open", "apps.restart", "devices.own"],
};
/**
 * Not for who has an end date. With `people.manage` they could move the date, or let themselves in as someone else; what
 * they open to everyone would stay open after they are gone, and they would still have the recovery code.
 */
const LASTING: readonly Permission[] = ["people.manage", "network.public", "backups.code"];
export const permissionsOf = ({ role, expiresAt }: { role: string; expiresAt: number | null }) =>
  (ROLES[role] ?? []).filter((permission) => expiresAt === null || !LASTING.includes(permission));

export type Me = { id: string; name: string; role: string; permissions: readonly Permission[] };
/** One in `GET /api/people`. `expiresAt`: Unix seconds; from then on none of their devices can do anything. */
export type PersonInfo = { id: string; name: string; role: string; expiresAt: number | null; isMe: boolean };
/** `POST /api/people/add`, which answers `{ id }`. `role`: member if missing. */
export type NewPerson = { name: string; role?: string; expiresAt?: number | null };
/** `POST /api/people/<id>/change`. */
export type PersonChange = Partial<NewPerson>;
/** `POST /api/joins/<code>/approve`: whose device it is, by id or someone new. */
export type Approval = { person: string } | { newPerson: NewPerson };
/** `POST /api/claim`. Gets in as `person`, by name: an admin, new or known. */
export type Claim = { code: string; name: string; person: string };

/** `GET /api/session`, the one thing a device that is not paired can see. */
export type Session = { hostName: string } & (
  /** `me`: missing for root. */
  | { state: "paired"; me?: Me }
  /** `canAsk`: there is a device of someone who could say yes. */
  | { state: "new"; canAsk: boolean }
);
/**
 * `POST /api/join` with a `name`. The page must show this code and keep the secret, both out of cookies: apps on other
 * ports can set those, and so make it show the code of someone else.
 */
export type JoinAnswer = { code: string; secret: string };
/** `POST /api/join/status` with the `secret`. `paired` comes with the cookie, once. `refused`: or it took too long. */
export type JoinStatus = { state: "waiting" | "paired" | "refused" };
/** The device shows the same code. */
export type JoinInfo = { code: string; name: string };
/**
 * One in `GET /api/devices`: one's own, or everyone's with `devices.manage`. `person`: the id. `added` and `used`: Unix
 * seconds; `used` is right to the day. `isLast`: without it, nobody is left who can let devices in. `canChange`: rename
 * and remove; not an admin's device by someone with an end date.
 */
export type DeviceInfo = {
  id: string;
  name: string;
  person: string;
  personName: string;
  added: number;
  used: number;
  current: boolean;
  isLast: boolean;
  canChange: boolean;
};

export const REQUEST_ID = /^[A-Za-z0-9-]{1,64}$/;

/** Throws on anything but a known app plus at least one of the two booleans. */
export function parseRequest(raw: string, isKnownApp: (app: string) => boolean): AppRequest {
  const body: unknown = JSON.parse(raw);
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new Error("not an object");
  const { app, ...patch } = body as Record<string, unknown>;
  if (typeof app !== "string" || !isKnownApp(app)) throw new Error("unknown app");
  const keys = Object.keys(patch);
  if (keys.length === 0 || !keys.every((key) => key === "enabled" || key === "running")) {
    throw new Error("expected app plus enabled and/or running");
  }
  if (!Object.values(patch).every((value) => typeof value === "boolean")) {
    throw new Error("enabled and running must be booleans");
  }
  return { app, ...patch };
}
