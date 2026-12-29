// An app that is open to everyone as a whole: the proxy asks here before a stranger can send it a password, see
// modules/address.nix. Counted for each address and never for a name, or strangers could keep someone from signing in.
import { isIPv6 } from "node:net";
import { hashOf } from "@erf/common/codes.ts";
import type { Notice } from "@erf/contract/request.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const MOST = { person: { minute: 10, hour: 50 }, bot: { minute: 2, hour: 10 } };
/** In an hour, at one app. No home does that by itself. */
const MANY = 100;

type Try = { time: number; sent: string | null };
const tries = new Map<string, Try[]>();
/** Who asked for what only bots want. Neighbours can share an address, so it still gets some tries. */
const bots = new Map<string, number>();
/** The last ones, by app. */
const lately = new Map<string, number[]>();
let cleaned = 0;

/** What one line at home has: with IPv6 that is a whole network. */
export function placeOf(address: string) {
  if (!isIPv6(address)) return address;
  const [left = [], right = []] = address.split("::").map((part) => part.split(":").filter(Boolean));
  const groups = address.includes("::") ? [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill("0"), ...right] : left;
  return `${groups.slice(0, 4).map((group) => parseInt(group, 16).toString(16)).join(":")}::/64`;
}

function clean(now: number) {
  if (now - cleaned < MINUTE) return;
  cleaned = now;
  for (const [place, all] of tries) if (now - all.at(-1)!.time > HOUR) tries.delete(place);
  for (const [place, time] of bots) if (now - time > 24 * HOUR) bots.delete(place);
}

const answer = (status: number, headers = {}, text: string | null = null) => new Response(text, { status, headers: { "cache-control": "no-store", ...headers } });

/** `/trap`, `/try` for a password that is sent, or `/basic` for one that goes along with every request. */
export function answerStranger(request: Request, app: string, now = performance.now()): Response {
  clean(now);
  const place = placeOf(request.headers.get("x-forwarded-for") ?? "");
  const { pathname } = new URL(request.url);
  if (pathname === "/trap") {
    bots.set(place, now);
    return answer(404);
  }
  const before = (tries.get(place) ?? []).filter(({ time }) => now - time < HOUR);
  const sent = pathname === "/basic" ? hashOf(request.headers.get("authorization") ?? "") : null;
  // The same one again is no guess.
  if (sent && before.some((one) => one.sent === sent)) return answer(200);
  lately.set(app, [...(lately.get(app) ?? []), now].slice(-MANY));
  const { minute, hour } = MOST[bots.has(place) ? "bot" : "person"];
  const until = Math.max((before.at(-minute)?.time ?? -Infinity) + MINUTE, (before.at(-hour)?.time ?? -Infinity) + HOUR);
  if (until > now) {
    const seconds = Math.ceil((until - now) / 1000);
    return answer(429, { "retry-after": `${seconds}`, "content-type": "text/plain" }, `Too many tries. Wait ${Math.ceil(seconds / 60)} min.\n`);
  }
  tries.set(place, [...before, { time: now, sent }]);
  return answer(200);
}

export const strangerNotices = (now = performance.now()): Notice[] =>
  [...lately].flatMap(([app, times]): Notice[] =>
    times.length === MANY && now - times[0]! < HOUR ? [{ kind: "guessing", id: `guessing-${app}`, level: "warn", since: null, canDismiss: true, app }] : [],
  );
