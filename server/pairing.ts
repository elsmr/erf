// Which devices may use the dashboard. A device gets in with a claim code, which takes the admin or someone standing at
// the box to make, or by asking: a device that is already in says yes after comparing the code both of them show.
//
// Its cookie is a random token, of which only the hash is kept. An app on this box sees that cookie when the device
// opens the app: cookies don't tell ports apart. The app can't use it, as the firewall keeps apps from the dashboard, but
// it could pass it on. HTTPS with a name per app will end that.

import { createHash, randomBytes, randomInt } from "node:crypto";
import * as fs from "node:fs";
import { join } from "node:path";
import { readJson, write } from "./lib.ts";
import type { DeviceInfo, JoinInfo, Session } from "./request.ts";

type Device = { id: string; name: string; hash: string; /** Unix seconds. */ added: number };
type Stored = { devices: Device[]; claim: { hash: string; expires: number } | null };
type Join = JoinInfo & { hash: string; address: string; expires: number };

/** For the person at the device. */
export class Refused extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const COOKIE = "erf-device";
// The longest browsers allow; every visit starts it again.
const COOKIE_DAYS = 400;
const MINUTE = 60_000;
const JOIN_TIME = 10 * MINUTE;
const MAX_JOINS = 5;
// Per minute. The total is for a device that keeps taking new addresses: at that rate, guessing a code within the 30 days
// one can last has a chance of 1 in 400,000.
const [MAX_TRIES, MAX_TRIES_TOTAL] = [5, 60];
// Without I, L, O and U.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

const FILE = join(process.env.STATE_DIRECTORY!, "devices.json");
const read = (): Stored => (fs.existsSync(FILE) ? readJson(FILE) : { devices: [], claim: null });

const hashOf = (secret: string) => createHash("sha256").update(secret).digest("hex");

// --- limits; in memory, as only root can restart this ---

const tries: { address: string; time: number }[] = [];
const denied = new Map<string, number>();
const joins = new Map<string, Join>();

function countTry(address: string) {
  const now = performance.now();
  const recent = tries.filter(({ time }) => now - time < MINUTE);
  tries.splice(0, tries.length, ...recent);
  if (recent.length >= MAX_TRIES_TOTAL || recent.filter((other) => other.address === address).length >= MAX_TRIES) {
    throw new Refused(429, "Too many tries. Wait a minute, then try again");
  }
  tries.push({ address, time: now });
}

function forgetExpired() {
  const now = performance.now();
  for (const [code, { expires }] of joins) if (expires < now) joins.delete(code);
  for (const [address, until] of denied) if (until < now) denied.delete(address);
}

// --- who is asking ---

/** All of them: an app on another port can set one with the same name. */
const tokensOf = (request: Request) =>
  (request.headers.get("cookie") ?? "").split(";").flatMap((pair) => {
    const [name, value] = pair.trim().split("=", 2);
    return name === COOKIE && value ? [value] : [];
  });

const cookie = (token: string, secure: boolean) =>
  `${COOKIE}=${token}; Path=/api; Max-Age=${COOKIE_DAYS * 86_400}; HttpOnly; SameSite=Strict${secure ? "; Secure" : ""}`;

export function deviceOf(request: Request): Device | undefined {
  const hashes = tokensOf(request).map(hashOf);
  return hashes.length > 0 ? read().devices.find(({ hash }) => hashes.includes(hash)) : undefined;
}

/** With the cookie to send along, which restarts its lifetime. */
export function sessionOf(request: Request, hostName: string, secure: boolean): { session: Session; cookie?: string } {
  forgetExpired();
  const { devices } = read();
  for (const token of tokensOf(request)) {
    const hash = hashOf(token);
    if (devices.some((device) => device.hash === hash)) {
      return { session: { state: "paired", hostName }, cookie: cookie(token, secure) };
    }
    const waiting = [...joins.values()].find((join) => join.hash === hash);
    if (waiting) return { session: { state: "waiting", hostName, code: waiting.code } };
  }
  return { session: { state: "new", hostName, canAsk: devices.length > 0 } };
}

// --- getting in ---

export function parseName(value: unknown) {
  // Not only for looks: a name with control characters could make a request look like something else.
  const name = typeof value === "string" ? value.replace(/\p{C}/gu, "").trim() : "";
  if (!name || name.length > 40) throw new Refused(400, "Give the device a name of at most 40 characters");
  return name;
}

function add(name: string, hash: string, how: "claim" | "approval") {
  const { devices, claim } = read();
  const device = { id: randomBytes(4).toString("hex"), name, hash, added: Math.floor(Date.now() / 1000) };
  write(FILE, { devices: [...devices, device], claim: how === "claim" ? null : claim } satisfies Stored);
  console.log(`paired ${device.id} (${name}) by ${how}`);
}

/** Replaces the previous code. */
export function newClaimCode(hours: number) {
  const code = [...randomBytes(8)].map((byte) => ALPHABET[byte % ALPHABET.length]).join("");
  write(FILE, { ...read(), claim: { hash: hashOf(code), expires: Date.now() + hours * 60 * MINUTE } } satisfies Stored);
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/** Resolves to the device's cookie. */
export function claim(address: string, typed: unknown, name: string, secure: boolean) {
  countTry(address);
  const code = String(typed).toUpperCase().replace(/[^0-9A-Z]/g, "").replaceAll("O", "0").replace(/[IL]/g, "1");
  const { claim } = read();
  if (!claim || claim.expires < Date.now() || claim.hash !== hashOf(code)) {
    throw new Refused(403, "That code doesn’t work. A code works once, and only for a while");
  }
  const token = randomBytes(32).toString("base64url");
  add(name, hashOf(token), "claim");
  return cookie(token, secure);
}

/** Resolves to the device's cookie, which is worth nothing until another device says yes. */
export function ask(address: string, name: string, secure: boolean) {
  countTry(address);
  forgetExpired();
  if (denied.has(address)) throw new Refused(403, "Someone said no to this device. It can ask again in 10 minutes");
  for (const [code, join] of joins) if (join.address === address) joins.delete(code);
  if (joins.size >= MAX_JOINS) throw new Refused(429, "Too many devices are asking at once. Try again in 10 minutes");
  const token = randomBytes(32).toString("base64url");
  const unused = (): string => {
    const code = String(randomInt(1_000_000)).padStart(6, "0");
    return joins.has(code) ? unused() : code;
  };
  const code = unused();
  joins.set(code, { code, name, hash: hashOf(token), address, expires: performance.now() + JOIN_TIME });
  return cookie(token, secure);
}

export function joinRequests(): JoinInfo[] {
  forgetExpired();
  return [...joins.values()].map(({ code, name }) => ({ code, name }));
}

/** By the code that the person compared, so what they saw is what gets in. */
export function answer(code: string, yes: boolean) {
  forgetExpired();
  const join = joins.get(code);
  if (!join) throw new Refused(404, "That device is no longer asking. Ask again on it");
  joins.delete(code);
  if (yes) add(join.name, join.hash, "approval");
  else denied.set(join.address, performance.now() + JOIN_TIME);
}

// --- devices that are in ---

export const listDevices = (current: Device | undefined): DeviceInfo[] =>
  read().devices.map(({ id, name, added }) => ({ id, name, added, current: id === current?.id }));

function change(id: string, update: (device: Device) => Device[]) {
  const stored = read();
  if (!stored.devices.some((device) => device.id === id)) throw new Refused(404, "That device was already removed");
  write(FILE, { ...stored, devices: stored.devices.flatMap((device) => (device.id === id ? update(device) : [device])) });
}

export const rename = (id: string, name: string) => change(id, (device) => [{ ...device, name }]);

export function remove(id: string) {
  change(id, () => []);
  console.log(`removed ${id}`);
}
