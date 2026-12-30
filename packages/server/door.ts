// The box's sign-in in front of an app that asks for it, `door` in its app.toml. At the app's own name the proxy asks here
// about every request, see modules/address.nix. The dashboard's cookie doesn't go there, so each app has one of its own, which
// is good for nothing else: the proxy takes it out before the app.
import { timingSafeEqual } from "node:crypto";
import { Refused, textOf } from "@erf/common/codes.ts";
import { type Caller, mayDo, signature, visitorOn } from "./people.ts";

/** Reserved at the name of each app: only the proxy sends it here. */
const ENTER = "/.erf/door";
const COOKIE = "__Host-erf-door";
/** Milliseconds, for going from the dashboard to the app. */
const CODE_LASTS = 60_000;
const codes = new Map<string, { app: string; device: string; until: number }>();

export type Door = { id: string; name: string; url: string; hasAccount?: boolean };

/** With one account for everybody, it is for who may see its password. */
const mayEnter = (caller: Caller, { hasAccount }: Door) => !hasAccount || mayDo(caller, "apps.install");

const refuse = (status: number) => new Response(null, { status, headers: { "cache-control": "no-store" } });
const goTo = (location: string, headers = {}) => new Response(null, { status: 302, headers: { location, "cache-control": "no-store", ...headers } });

const tokenFor = ({ id }: Door, device: string) => `${device}.${signature(`door ${id} ${device}`)}`;

/** Whose it is, for as long as that device is signed in to the box. */
function visitorOf(request: Request, door: Door) {
  const [, token = ""] = new RegExp(`(?:^|; *)${COOKIE}=([^;]*)`).exec(request.headers.get("cookie") ?? "") ?? [];
  const device = token.split(".")[0]!;
  const [given, expected] = [Buffer.from(token), Buffer.from(tokenFor(door, device))];
  return given.length === expected.length && timingSafeEqual(given, expected) ? visitorOn(device) : undefined;
}

/** A path at the app, whatever was asked. */
function pathAt({ url }: Door, to: string) {
  const at = URL.canParse(to, url) ? new URL(to, url) : new URL(url);
  return at.origin === new URL(url).origin && at.pathname !== ENTER ? at.href : `${url}/`;
}

/** Where someone who is signed in to the box goes on to the app. */
export function openDoor(caller: Caller, door: Door | null, to: unknown): { to: string } {
  if (caller === "root" || !door) throw new Refused(404, "unknown app");
  if (!mayEnter(caller, door)) throw new Refused(403, `Only an Admin can open ${door.name}`, "app-for-admins");
  const now = performance.now();
  for (const [code, { until }] of codes) if (until < now) codes.delete(code);
  const code = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
  codes.set(code, { app: door.id, device: caller.device.id, until: now + CODE_LASTS });
  return { to: `${door.url}${ENTER}?${new URLSearchParams({ code, to: textOf(to) })}` };
}

/** `address`: the dashboard's. */
export function answerDoor(request: Request, door: Door, address: string): Response {
  const url = new URL(request.url);
  const toBox = (to: string) => goTo(`https://${address}/?${new URLSearchParams({ door: door.id, to })}`);
  if (url.pathname === ENTER) {
    const [code, to] = [url.searchParams.get("code") ?? "", pathAt(door, url.searchParams.get("to") ?? "")];
    const found = codes.get(code);
    codes.delete(code);
    if (!found || found.app !== door.id || found.until < performance.now()) return toBox(to.slice(door.url.length));
    // Lax, or the app would ask again whenever someone follows a link to it.
    return goTo(to, { "set-cookie": `${COOKIE}=${tokenFor(door, found.device)}; Path=/; Max-Age=${400 * 86_400}; HttpOnly; Secure; SameSite=Lax` });
  }
  const asked = (name: string) => request.headers.get(name);
  const isPage = asked("x-forwarded-method") === "GET" && (asked("sec-fetch-mode") ?? "navigate") === "navigate" && (asked("accept") ?? "").includes("text/html");
  // Browsers send the cookie along for the page of another app too, as that is under the same domain.
  const [from, origin] = [asked("sec-fetch-site"), asked("origin") ?? door.url];
  // `null` is also what a page of the app sends that hides its referrer. A sandboxed frame does too, but is cross-site then:
  // https://www.w3.org/TR/fetch-metadata/#sec-fetch-site-header
  const isOwn = origin === door.url || (origin === "null" && from === "same-origin");
  const isElsewhere = from === "same-site" || from === "cross-site" || !isOwn;
  if (isElsewhere && !isPage) return refuse(403);
  const visitor = visitorOf(request, door);
  if (visitor && mayEnter(visitor, door)) return refuse(200);
  return isPage ? toBox(asked("x-forwarded-uri") ?? "/") : refuse(401);
}
