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
  /** Devices asking to be let in. */
  joins: JoinInfo[];
  apps: Record<string, AppInfo>;
};

/** `GET /api/session`, the one thing a device that is not paired can see. */
export type Session = { hostName: string } & (
  | { state: "paired" }
  /** `canAsk`: there is another device that could say yes. */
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
 * One in `GET /api/devices`. `added` and `used`: Unix seconds; `used` is right to the day. `canApprove`: it may agree to
 * what the asking device must not do alone. If none can, only the box's console is left.
 */
export type DeviceInfo = {
  id: string;
  name: string;
  added: number;
  used: number;
  current: boolean;
  canApprove: boolean;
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
