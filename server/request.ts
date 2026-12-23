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
  /** Who can open an app, and what it can reach. */
  "apps.network",
  /** To open an app to anyone with the link. Closing it again only takes `apps.network`. */
  "apps.public",
  "settings.manage",
  /** The box's own connection and address. */
  "network.manage",
  "backups.manage",
  /** To see or replace the recovery code. */
  "backups.code",
  /** To see, rename and sign out one's own devices. */
  "devices.own",
  /** The same for everyone's; needs `devices.own` too. */
  "devices.manage",
  /** Includes a new password for anyone. So it is as good as all others; see `permissionsOf`. */
  "people.manage",
] as const;
export type Permission = (typeof PERMISSIONS)[number];

/** Checks are for a permission, never for a role: another set only has to be added here. */
export const ROLES: Record<string, readonly Permission[]> = {
  admin: PERMISSIONS,
  member: ["status.read", "apps.open", "apps.restart", "devices.own"],
};
/**
 * Not for who has a last day. With `people.manage` they could move that day, or sign in as someone else; what they open to
 * everyone would stay open after they are gone, and they would still have the recovery code.
 */
const LASTING: readonly Permission[] = ["people.manage", "apps.public", "backups.code"];
export const permissionsOf = ({ role, expiresAt }: { role: string; expiresAt: number | null }) =>
  (ROLES[role] ?? []).filter((permission) => expiresAt === null || !LASTING.includes(permission));

export type Me = { id: string; name: string; role: string; permissions: readonly Permission[] };
/**
 * One in `GET /api/people`. `expiresAt`: the end of their last day, in Unix seconds; from then on none of their devices can
 * do anything. `invite`: until when their unused invite link works.
 */
export type PersonInfo = {
  id: string;
  name: string;
  role: string;
  expiresAt: number | null;
  isMe: boolean;
  hasPassword: boolean;
  invite: number | null;
};
/** `POST /api/people/add`, which answers an Invite and the `id`. `role`: member if missing. */
export type NewPerson = { name: string; role?: string; expiresAt?: number | null };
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
/** `POST /api/codes/look` with a `code`, which doesn't use it up. Whose invite it is, or null for a claim code. */
export type CodeInfo = { person: string | null };
/** `POST /api/codes/use`: chooses a password and signs in. `name`: only with a claim code, which makes a new Admin. */
export type UseCode = { code: string; password: string; device: string; name?: string };
/** `POST /api/password`. Signs out one's other devices. */
export type NewPassword = { current: string; password: string };
/** `POST /api/password/confirm`, after `password-needed`. Answers a Proof. */
export type ConfirmPassword = { password: string };
/**
 * That someone just typed their password, for `seconds`. `POST /api/sign-in` and `/api/codes/use` answer one too. To be sent
 * back as PROOF_HEADER, and kept in memory only: apps get to see the cookie, but not what is in the page.
 */
export type Proof = { proof: string; seconds: number };
export const PROOF_HEADER = "x-erf-proof";
/** For a page with words of its own. `wait` comes with `seconds`. */
export type ErrorCode =
  | "access-ended"
  | "code-refused"
  | "last-admin"
  | "name-invalid"
  | "name-taken"
  | "password-long"
  | "password-needed"
  | "password-short"
  | "wait"
  | "wrong-password";

/** `GET /api/session`, the one thing anyone can see. */
export type Session = { hostName: string } & (
  /** `me`: missing for root. */
  | { state: "signed-in"; me?: Me }
  /** `isNew`: nobody is on it yet, so it takes a claim code. */
  | { state: "signed-out"; isNew: boolean }
);

export const MIN_PASSWORD = 12;

/**
 * One in `GET /api/devices`: one's own, or everyone's with `devices.manage`. `person`: the id. `added` and `used`: Unix
 * seconds; `used` is right to the day. `canChange`: rename and sign out; not an Admin's by someone with a last day.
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
