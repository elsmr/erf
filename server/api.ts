// The dashboard's web server: the built UI, app icons and the API. Runs as `erf`, which can do two things to the box:
// queue a request for erf-apply and try-restart an app. Only people's own devices may use the API (see pairing.ts), and other
// websites open in their browsers may not (see `isAllowedHost` and `isFromDashboard`). Root gets in through a socket.

import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { isIP } from "node:net";
import { availableParallelism, networkInterfaces } from "node:os";
import { extname, join } from "node:path";
import { answers, exec, INFLIGHT, jsonFiles, readJson, REQUESTS, STATUS, wait } from "./lib.ts";
import {
  addPerson,
  answer,
  ask,
  type Caller,
  callerOf,
  changePerson,
  claim,
  isFromBox,
  joinRequests,
  joinStatus,
  listDevices,
  listPeople,
  meOf,
  newClaimCode,
  parseName,
  Refused,
  remove,
  removeAll,
  rename,
  sessionOf,
} from "./pairing.ts";
import {
  type Action,
  ACTIONS,
  type AppInfo,
  type AppPatch,
  type ApplyStatus,
  type BoxInfo,
  can,
  parseRequest,
  type Permission,
} from "./request.ts";

type App = Pick<AppInfo, "name" | "description" | "icon" | "port" | "path" | "enabled" | "running"> & {
  target: string;
  slice: string;
  uid: number;
};
type Box = { version: number; hostName: string; names: string[]; apps: Record<string, App> };

const [PORT, SITE] = [Number(process.argv[2]), process.argv[3]!];
const DISK_USAGE = "/run/erf/disk.csv";
const MAX_QUEUED = 20;
// Less than this on / and changes start to fail.
const MIN_FREE = 2 ** 30;

// Read on every request: switching to a new system replaces it, and must not have to restart this server.
const readBox = () => readJson<Box>("/etc/erf/apps.json");

// --- observed state ---

type Sample = { time: number; units: Map<string, Record<string, string>>; healthy: Map<string, boolean> };

async function takeSample(): Promise<Sample> {
  const apps = Object.entries(readBox().apps).filter(([, app]) => app.enabled);
  const [show, health] = await Promise.all([
    apps.length > 0
      ? exec("systemctl", ["show", "-p", "Id,MemoryCurrent,CPUUsageNSec", ...apps.map(([, app]) => app.slice)])
      : { stdout: "" },
    Promise.all(apps.map(async ([id, app]) => [id, app.running && (await answers(app.port, app.path, 2000))] as const)),
  ]);
  const units = show.stdout.split("\n\n").map((block): Record<string, string> =>
    Object.fromEntries(block.trim().split("\n").map((line) => line.split("=", 2))),
  );
  return {
    time: performance.now(),
    units: new Map(units.map((unit) => [unit.Id ?? "", unit])),
    healthy: new Map(health),
  };
}

// The newest two samples: CPU use is the difference between them. Shared by all clients, however often they ask.
const samples: { taken: number; sample: Promise<Sample> }[] = [];

function observe() {
  const last = samples.at(-1);
  // Or an app would show up as down right after erf-apply found it healthy.
  const outdated = !last || Date.now() - last.taken > 2000 || fs.statSync(STATUS).mtimeMs > last.taken;
  if (outdated) {
    const entry = { taken: Date.now(), sample: takeSample() };
    samples.push(entry);
    samples.splice(0, samples.length - 2);
    // Or it would fail the next request as well, as the older of the two.
    entry.sample.catch(() => samples.splice(0, samples.length, ...samples.filter((other) => other !== entry)));
  }
  return Promise.all(samples.map(({ sample }) => sample));
}

/** Written every minute by erf-disk-usage: reading quotas takes root. */
function diskUsage() {
  if (!fs.existsSync(DISK_USAGE)) return new Map<number, number>();
  const rows = fs.readFileSync(DISK_USAGE, "utf8").split("\n").map((line) => line.split(","));
  return new Map(rows.map(([project, , , kib]) => [Number(project?.slice(1)), Number(kib) * 1024]));
}

function isFull() {
  const { bavail, bsize } = fs.statfsSync("/");
  return bavail * bsize < MIN_FREE;
}

function isStuck() {
  try {
    return readJson<{ undoing?: unknown }>(INFLIGHT).undoing !== undefined;
  } catch {
    // Not there unless erf-apply is working on something.
    return false;
  }
}

const restarting = new Set<string>();

function pending(apps: Box["apps"]) {
  return new Map(
    jsonFiles(REQUESTS).flatMap((path) => {
      try {
        const { app, ...patch } = parseRequest(fs.readFileSync(path, "utf8"), (id) => Object.hasOwn(apps, id));
        return [[app, patch] as const];
      } catch {
        // Claimed by erf-apply in the meantime.
        return [];
      }
    }),
  );
}

function statuses() {
  return jsonFiles(STATUS).flatMap((path) => {
    try {
      return [readJson<ApplyStatus>(path)];
    } catch {
      return [];
    }
  });
}

const actionOf = (patch: AppPatch): Action => {
  if (patch.enabled !== undefined) return patch.enabled ? "install" : "remove";
  return patch.running ? "start" : "stop";
};

function busy(id: string, queued: AppPatch | undefined, last: ApplyStatus | undefined): AppInfo["busy"] {
  if (last?.state === "applying") return { action: actionOf(last.patch ?? {}), queued: false };
  if (queued) return { action: actionOf(queued), queued: true };
  return restarting.has(id) ? { action: "restart", queued: false } : null;
}

const failure = (last: ApplyStatus | undefined): AppInfo["failure"] =>
  last?.state === "reverted" || last?.state === "failed"
    ? {
        action: actionOf(last.patch ?? {}),
        reason: last.reason ?? "unknown reason",
        reverted: last.state === "reverted",
        time: last.time,
      }
    : null;

async function boxInfo(caller: Caller): Promise<BoxInfo> {
  const observed = await observe();
  const now = observed.at(-1)!;
  const before = observed.length > 1 ? observed[0] : undefined;
  const { version, hostName, apps } = readBox();
  const disk = diskUsage();
  // In this order: a request moves from the queue to a status, so it is never in neither.
  const queued = pending(apps);
  const last = new Map(statuses().map((status) => [status.app, status]));

  // "[not set]" while nothing runs in the slice.
  const read = (sample: Sample | undefined, app: App, name: string) => {
    const value = Number(sample?.units.get(app.slice)?.[name]);
    return app.enabled && app.running && Number.isFinite(value) ? value : null;
  };
  const cpu = (app: App) => {
    const [from, to] = [read(before, app, "CPUUsageNSec"), read(now, app, "CPUUsageNSec")];
    // A smaller counter is a restarted slice; an old sample says nothing about now.
    if (!before || from === null || to === null || to < from || now.time - before.time > 60_000) return null;
    return (to - from) / 1e6 / (now.time - before.time) / availableParallelism();
  };

  const info = ([id, app]: [string, App]): [string, AppInfo] => [
    id,
    {
      name: app.name,
      description: app.description,
      icon: app.icon,
      port: app.port,
      path: app.path,
      enabled: app.enabled,
      running: app.running,
      healthy: app.enabled && app.running ? (now.healthy.get(id) ?? false) : null,
      cpu: cpu(app),
      memory: read(now, app, "MemoryCurrent"),
      disk: disk.get(app.uid) ?? null,
      busy: busy(id, queued.get(id), last.get(id)),
      failure: failure(last.get(id)),
    },
  ];
  return {
    version,
    hostName,
    full: isFull(),
    stuck: isStuck(),
    joins: mayDo(caller, "people.manage") ? joinRequests() : [],
    ...(caller !== "root" && { me: meOf(caller) }),
    apps: Object.fromEntries(Object.entries(apps).map(info)),
  };
}

// --- changes ---

async function restart(id: string, app: App) {
  restarting.add(id);
  try {
    await exec("systemctl", ["--no-ask-password", "try-restart", app.target]);
    await wait(async () => ((await answers(app.port, app.path)) ? null : "down"), 60);
  } catch (error) {
    console.error(`restarting ${id}:`, error);
  } finally {
    restarting.delete(id);
  }
}

function queue(app: string, patch: AppPatch) {
  const id = randomUUID();
  const tmp = join(REQUESTS, `.${id}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify({ app, ...patch }));
  fs.renameSync(tmp, join(REQUESTS, `${id}.json`));
}

function change(id: string, action: Action | "restart"): Response {
  const { apps } = readBox();
  if (!Object.hasOwn(apps, id)) return json({ error: "unknown app" }, 404);
  const app = apps[id]!;
  if (action === "restart") {
    if (!app.enabled || !app.running) return json({ error: "the app is not running" }, 409);
    if (!restarting.has(id)) void restart(id, app);
    return json({}, 202);
  }
  if (!app.enabled && (action === "start" || action === "stop")) return json({ error: "the app is not installed" }, 409);
  if (jsonFiles(REQUESTS).length >= MAX_QUEUED) return json({ error: "too many changes are waiting" }, 503);
  queue(id, ACTIONS[action]);
  return json({}, 202);
}

// --- http ---

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } });

const TYPES: Record<string, string> = {
  ".css": "text/css",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};
// Inline styles: menus and dialogs add a <style> that locks scrolling.
const PAGE_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
// Icons come with the apps. Opened on its own, an SVG is a document that could run scripts as the dashboard.
const ICON_CSP = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

// Small, so all in memory; a request can then never name a path outside of it.
const site = new Map(
  fs
    .readdirSync(SITE, { recursive: true, encoding: "utf8" })
    .filter((name) => fs.statSync(join(SITE, name)).isFile())
    .map((name) => {
      const headers = {
        "content-type": TYPES[extname(name)] ?? "application/octet-stream",
        "content-security-policy": name.startsWith("apps/") ? ICON_CSP : PAGE_CSP,
        "x-content-type-options": "nosniff",
        "cache-control": name.startsWith("assets/") ? "public, max-age=31536000, immutable" : "no-cache",
      };
      return [name === "index.html" ? "/" : `/${name}`, { body: fs.readFileSync(join(SITE, name)), headers }];
    }),
);

/** Against DNS rebinding: a foreign site can point its own name at this box, but not the box's name or its address. */
const isAllowedHost = (hostname: string) =>
  hostname === "localhost" || readBox().names.includes(hostname) || isIP(hostname.replace(/^\[|\]$/g, "")) !== 0;

/** For people who got here by a name we can't trust, like the one their router made up. */
function otherName() {
  const { hostName, names } = readBox();
  const addresses = Object.entries(networkInterfaces())
    .filter(([name]) => !name.startsWith("podman"))
    .flatMap(([, addresses]) => addresses ?? [])
    .filter(({ family, internal }) => family === "IPv4" && !internal)
    .map(({ address }) => address);
  // No redirect: a device that can't find .local names would end up on an error, without the address.
  const links = [names[1], ...addresses].map((name) => `<p><a href="http://${name}/">http://${name}/</a></p>`);
  return new Response(
    `<!doctype html><meta name="viewport" content="width=device-width"><title>${hostName}</title>
<p>Open ${hostName} here; if the first link doesn't work, use the next:</p>${links.join("")}`,
    { status: 403, headers: { "content-type": TYPES[".html"]!, "cache-control": "no-store" } },
  );
}

/** Against CSRF: browsers don't let other sites send these headers without asking us first, and we never agree. */
const isFromDashboard = (request: Request, url: URL) =>
  request.headers.get("origin") === url.origin &&
  request.headers.get("x-erf") === "1" &&
  request.headers.get("content-type") === "application/json";

type Client = { isAdmin: true } | { isAdmin: false; address: string };

/** The first one wins: a device that got in just now needs that cookie, not a new one for who it was. */
const withCookie = (response: Response, cookie: string | undefined) => {
  if (cookie && !response.headers.has("set-cookie")) response.headers.set("set-cookie", cookie);
  return response;
};

type Call = { caller: Caller; id: string; body: Record<string, unknown> };
type Route = { needs: Permission; run: (call: Call) => unknown };

/** Anything here answers with JSON: a Response, or what goes in one. */
const ROUTES: Record<string, Route> = {
  "GET apps": { needs: "status.read", run: ({ caller }) => boxInfo(caller) },
  "POST apps/:id/restart": { needs: "apps.restart", run: ({ id }) => change(id, "restart") },
  "POST apps/:id/start": { needs: "apps.run", run: ({ id }) => change(id, "start") },
  "POST apps/:id/stop": { needs: "apps.run", run: ({ id }) => change(id, "stop") },
  "POST apps/:id/install": { needs: "apps.install", run: ({ id }) => change(id, "install") },
  "POST apps/:id/remove": { needs: "apps.remove", run: ({ id }) => change(id, "remove") },
  "GET joins": { needs: "people.manage", run: joinRequests },
  "POST joins/:id/approve": { needs: "people.manage", run: ({ id, body, caller }) => answer(id, true, body, caller) },
  "POST joins/:id/deny": { needs: "people.manage", run: ({ id, body, caller }) => answer(id, false, body, caller) },
  "GET people": { needs: "people.manage", run: ({ caller }) => listPeople(caller) },
  "POST people/add": { needs: "people.manage", run: ({ body, caller }) => ({ id: addPerson(body, caller) }) },
  "POST people/:id/change": { needs: "people.manage", run: ({ id, body, caller }) => changePerson(id, body, caller) },
  "POST people/:id/remove": { needs: "people.manage", run: ({ id, caller }) => changePerson(id, null, caller) },
  "GET devices": { needs: "devices.manage", run: ({ caller }) => listDevices(caller) },
  "POST devices/:id/rename": { needs: "devices.manage", run: ({ id, body }) => rename(id, parseName(body.name)) },
  "POST devices/:id/remove": { needs: "devices.manage", run: ({ id, caller }) => remove(id, caller) },
};

const mayDo = (caller: Caller, permission: Permission) => caller === "root" || can(caller.person.role, permission);

function findRoute(method: string, segments: string[]) {
  for (const [key, route] of Object.entries(ROUTES)) {
    const [wanted, path] = key.split(" ") as [string, string];
    const parts = path.split("/");
    const matches = parts.length === segments.length && parts.every((part, i) => (part === ":id" ? segments[i] : part === segments[i]));
    if (wanted === method && matches) return { route, id: segments[parts.indexOf(":id")] ?? "" };
  }
  return undefined;
}

async function api(request: Request, url: URL, client: Client): Promise<Response> {
  if (!client.isAdmin && isFromBox(client.address)) return json({ error: "not allowed" }, 403);
  // Before looking at who is asking: a device could otherwise send its last bytes after it was removed.
  const sent: unknown = request.method === "POST" ? await request.json().catch(() => null) : null;
  const body = (typeof sent === "object" && sent !== null ? sent : {}) as Record<string, unknown>;

  const secure = url.protocol === "https:";
  const { caller, cookie } = client.isAdmin ? { caller: "root" as const } : callerOf(request, secure);
  const isPublic = ["/api/session", "/api/claim", "/api/join", "/api/join/status"].includes(url.pathname);
  if (!caller && !isPublic) return json({ error: "this device is not connected" }, 401);
  return withCookie(await answerTo(request, url, body, client, caller, secure), cookie);
}

async function answerTo(
  request: Request,
  url: URL,
  body: Record<string, unknown>,
  client: Client,
  caller: Caller | undefined,
  secure: boolean,
): Promise<Response> {
  const method = request.method === "HEAD" ? "GET" : request.method;
  if (method !== "GET" && method !== "POST") return json({ error: "method not allowed" }, 405);
  if (method === "POST" && !client.isAdmin && !isFromDashboard(request, url)) return json({ error: "not allowed" }, 403);

  const name = `${method} ${url.pathname}`;
  if (name === "GET /api/session") return json(sessionOf(caller, readBox().hostName));
  if (client.isAdmin) {
    const hours = Number(body.hours);
    if (name === "POST /api/claim-code" && hours > 0) return json({ code: newClaimCode(hours) });
    if (name === "POST /api/reset-devices") {
      removeAll();
      return json({});
    }
  } else {
    if (name === "POST /api/claim") {
      return withCookie(json({}), claim(client.address, body.code, parseName(body.name), parseName(body.person), secure));
    }
    if (name === "POST /api/join") return json(ask(client.address, parseName(body.name)));
    if (name === "POST /api/join/status") {
      const { status, cookie } = joinStatus(body.secret, secure);
      return withCookie(json(status), cookie);
    }
  }
  // The public ones, by the wrong method.
  if (!caller) return json({ error: "not found" }, 404);

  const found = findRoute(method, url.pathname.split("/").slice(2));
  if (!found) return json({ error: "not found" }, 404);
  if (!mayDo(caller, found.route.needs)) return json({ error: "You can’t do that here, but an admin can" }, 403);
  const result = await found.route.run({ caller, id: found.id, body });
  return result instanceof Response ? result : json(result ?? {});
}

async function handle(request: Request, client: Client): Promise<Response> {
  // Without a log line: anyone could fill the log with them.
  if (!URL.canParse(request.url)) return json({ error: "bad request" }, 400);
  const url = new URL(request.url);
  const isApi = url.pathname.startsWith("/api/");
  if (!isAllowedHost(url.hostname)) return isApi ? json({ error: "not allowed" }, 403) : otherName();
  if (isApi) {
    return api(request, url, client).catch((error: unknown) => {
      if (error instanceof Refused) return json({ error: error.message }, error.status);
      throw error;
    });
  }
  if (request.method !== "GET" && request.method !== "HEAD") return json({ error: "method not allowed" }, 405);
  const file = site.get(url.pathname);
  return file ? new Response(file.body, { headers: file.headers }) : json({ error: "not found" }, 404);
}

type Server = { requestIP(request: Request): { address: string } | null };
declare const Bun: {
  serve(
    options: ({ port: number } | { unix: string }) & {
      development: false;
      maxRequestBodySize: number;
      fetch(request: Request, server: Server): Promise<Response>;
      error(error: Error): Response;
    },
  ): Server;
};

const options = {
  development: false,
  maxRequestBodySize: 16_384,
  error(error: Error) {
    console.error(error);
    return json({ error: "internal error" }, 500);
  },
} as const;
Bun.serve({ ...options, unix: join(process.env.RUNTIME_DIRECTORY!, "admin.sock"), fetch: (request) => handle(request, { isAdmin: true }) });
Bun.serve({
  ...options,
  port: PORT,
  fetch: (request, server) => handle(request, { isAdmin: false, address: server.requestIP(request)?.address ?? "unknown" }),
});
