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

/** Of a code as people type it. */
export const hashOfTyped = (typed: unknown) =>
  hashOf(String(typed).toUpperCase().replace(/[^0-9A-Z]/g, "").replaceAll("O", "0").replace(/[IL]/g, "1"));

// --- limits; in memory, as only root can restart this ---

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const FREE_TRIES = 5;
const MAX_WAIT = 15 * MINUTE;
// A minute, for whoever keeps taking new addresses. At that rate, guessing a code within the 30 days one can last has a
// chance of 1 in 400,000. Each kind has its own, so that one can't keep out who uses the other.
const MAX_TOTAL = 60;

type Kind = "code" | "password";
/** What wrong tries count for. `label` is for the log: a name that someone typed can be their password. */
export type Counted = { key: string; label: string };

const wrong = new Map<string, { count: number; until: number; last: number; isLogged: boolean }>();
const recent: Record<Kind, number[]> = { code: [], password: [] };
const loggedTotal: Record<Kind, number> = { code: -MINUTE, password: -MINUTE };

const refuse = (until: number, now: number) => {
  const seconds = Math.ceil((until - now) / 1000);
  const time = seconds > 60 ? `${Math.ceil(seconds / 60)} minutes` : "a minute";
  return new Refused(429, `Too many tries. Wait ${time}, then try again`, "wait", seconds);
};

/**
 * Counts a try as wrong before it is known to be, or many at once would all get through. The answer takes it back, for a
 * right one: `forget` as a whole, the others only for this try, as whoever guesses may have an account here as well.
 */
export function countTry(kind: Kind, counted: Counted[], forget?: Counted): () => void {
  const now = performance.now();
  for (const [key, { last }] of wrong) if (now - last > DAY) wrong.delete(key);
  for (const { key, label } of counted) {
    const before = wrong.get(key);
    if (!before || before.until <= now) continue;
    if (!before.isLogged) console.warn(`${before.count} wrong tries with a ${kind} ${label}; it has to wait`);
    wrong.set(key, { ...before, isLogged: true });
    throw refuse(before.until, now);
  }

  recent[kind] = recent[kind].filter((time) => now - time < MINUTE);
  if (recent[kind].length >= MAX_TOTAL) {
    if (now - loggedTotal[kind] > MINUTE) console.warn(`too many tries with a ${kind}, from all devices together`);
    loggedTotal[kind] = now;
    throw refuse(recent[kind][0]! + MINUTE, now);
  }
  recent[kind].push(now);

  for (const { key } of counted) {
    const count = (wrong.get(key)?.count ?? 0) + 1;
    const wait = count < FREE_TRIES ? 0 : Math.min(MINUTE * 2 ** (count - FREE_TRIES), MAX_WAIT);
    wrong.set(key, { count, until: now + wait, last: now, isLogged: false });
  }
  return () => {
    for (const { key } of counted) {
      const after = wrong.get(key);
      if (!after || key === forget?.key || after.count <= 1) wrong.delete(key);
      // Another try may have made it wait in the meantime.
      else wrong.set(key, { ...after, count: after.count - 1, until: after.last === now ? 0 : after.until });
    }
  };
}

export const forgetTries = () => wrong.clear();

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
