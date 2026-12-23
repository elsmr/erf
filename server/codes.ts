// One-time codes, and limits on guessing them or a password. For people who sign in (people.ts); joining boxes needs the
// same.

import { createHash, randomBytes } from "node:crypto";
import { BlockList, isIPv6 } from "node:net";
import { networkInterfaces } from "node:os";
import type { ErrorCode } from "./request.ts";

/** For the person at the device. `code`: for a page with words of its own. */
export class Refused extends Error {
  readonly status: number;
  readonly code: ErrorCode | undefined;
  readonly seconds: number | undefined;
  constructor(status: number, message: string, code?: ErrorCode, seconds?: number) {
    super(message);
    this.status = status;
    this.code = code;
    this.seconds = seconds;
  }
}

export const hashOf = (secret: string) => createHash("sha256").update(secret).digest("hex");
export const newToken = () => randomBytes(32).toString("base64url");

// --- codes ---

// Without I, L, O and U.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** To type, or in a link. Only the hash is kept. */
export function newCode() {
  const code = [...randomBytes(8)].map((byte) => ALPHABET[byte % ALPHABET.length]).join("");
  return { code: `${code.slice(0, 4)}-${code.slice(4)}`, hash: hashOf(code) };
}

/** What someone sent. Anything but text counts as nothing: turning it into text can throw. */
export const textOf = (sent: unknown) => (typeof sent === "string" ? sent : "");

/** Of a code as people type it. */
export const hashOfTyped = (typed: unknown) =>
  hashOf(textOf(typed).toUpperCase().replace(/[^0-9A-Z]/g, "").replaceAll("O", "0").replace(/[IL]/g, "1"));

// --- limits; in memory, as only root can restart this ---

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const FREE_TRIES = 5;
const MAX_WAIT = 15 * MINUTE;
// A minute, for whoever keeps taking new addresses. At that rate, guessing a code within the 30 days one can last has a
// chance of 1 in 400,000.
const MAX_TOTAL = 60;

type Kind = "code" | "password";
/** What wrong tries count for. `label` is for the log: a name that someone typed can be their password. */
export type Counted = { key: string; label: string };

const wrong = new Map<string, { count: number; until: number; last: number; isLogged: boolean }>();
const recent = new Map<string, number[]>();
const loggedTotals = new Map<string, number>();

/** When it was counted. */
export function lastMinute(key: string) {
  const times = (recent.get(key) ?? []).filter((time) => performance.now() - time < MINUTE);
  if (times.length > 0) recent.set(key, times);
  else recent.delete(key);
  return times;
}

const refuse = (kind: Kind, until: number, now: number) => {
  const seconds = Math.ceil((until - now) / 1000);
  const time = seconds > 60 ? `${Math.ceil(seconds / 60)} minutes` : "a minute";
  const orElse = kind === "password" ? ". Or ask an Admin for an invite link" : "";
  return new Refused(429, `Too many tries. Wait ${time}, then try again${orElse}`, "wait", seconds);
};

/** Of all together with that key, whether right or wrong. For the log, `label` goes with it. */
export function limitPerMinute(kind: Kind, key: string, max: number, label: string) {
  const [now, times] = [performance.now(), lastMinute(key)];
  if (times.length < max) return;
  if (now - (loggedTotals.get(key) ?? -MINUTE) >= MINUTE) {
    console.warn(`too many tries with a ${kind}, ${label}`);
    loggedTotals.set(key, now);
  }
  throw refuse(kind, times[0]! + MINUTE, now);
}

export const countInMinute = (key: string) => void recent.set(key, [...lastMinute(key), performance.now()]);

/**
 * Counts a try as wrong before it is known to be, or many at once would all get through. The answer takes it back, for a
 * right one: `forget` as a whole, the others only for this try, as whoever guesses may have an account here as well.
 * `total`: whose tries count together. People who are known have their own, so that nobody else can use it up.
 */
export function countTry(kind: Kind, counted: Counted[], forget?: Counted, total: Counted = { key: kind, label: "from all devices together" }): () => void {
  const now = performance.now();
  for (const [key, { last }] of wrong) if (now - last > DAY) wrong.delete(key);
  for (const { key, label } of counted) {
    const before = wrong.get(key);
    if (!before || before.until <= now) continue;
    if (!before.isLogged) console.warn(`${before.count} wrong tries with a ${kind} ${label}; it has to wait`);
    wrong.set(key, { ...before, isLogged: true });
    throw refuse(kind, before.until, now);
  }

  limitPerMinute(kind, total.key, MAX_TOTAL, total.label);
  recent.set(total.key, [...lastMinute(total.key), now]);

  for (const { key } of counted) {
    const count = (wrong.get(key)?.count ?? 0) + 1;
    const wait = count < FREE_TRIES ? 0 : Math.min(MINUTE * 2 ** (count - FREE_TRIES), MAX_WAIT);
    wrong.set(key, { count, until: now + wait, last: now, isLogged: false });
  }
  return () => {
    recent.set(total.key, lastMinute(total.key).filter((time) => time !== now));
    for (const { key } of counted) {
      const after = wrong.get(key);
      if (!after || key === forget?.key || after.count <= 1) wrong.delete(key);
      // Another try may have made it wait in the meantime.
      else wrong.set(key, { ...after, count: after.count - 1, until: after.last === now ? 0 : after.until });
    }
  };
}

export function forgetTries() {
  for (const map of [wrong, recent, loggedTotals]) map.clear();
}

// --- where a request is from ---

/**
 * Whether it comes from this box: a container, or something that uses the box's own address on the network. The firewall
 * refuses those already, but not in the moment it reloads. Root has a socket, and localhost.
 */
export function isFromBox(address: string) {
  const own = new BlockList();
  for (const [name, addresses] of Object.entries(networkInterfaces())) {
    for (const { address, cidr, family, internal } of addresses ?? []) {
      const type = family === "IPv4" ? "ipv4" : "ipv6";
      if (name.startsWith("podman") && cidr) own.addSubnet(address, Number(cidr.split("/")[1]), type);
      else if (!internal) own.addAddress(address, type);
    }
  }
  const plain = address.replace(/^::ffff:(?=[\d.]+$)/i, "").replace(/%.*/, "");
  return own.check(plain, isIPv6(plain) ? "ipv6" : "ipv4");
}
