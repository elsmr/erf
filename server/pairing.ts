// Which devices may use the dashboard. A device gets in with a claim code, which takes the admin or someone standing at
// the box to make, or by asking: a device that is already in says yes after comparing the code both of them show.
//
// Its cookie is a random token, of which only the hash is kept. An app on this box sees that cookie when the device
// opens the app, and can set one of its own: cookies don't tell ports apart. So a device that is still asking has no
// cookie but a secret that only its page knows. The firewall keeps apps from using the cookie here, but not from passing
// it on, or from coming back in through the router as long as they can reach that. HTTPS with a name per app will end it.

import { createHash, randomBytes, randomInt } from "node:crypto";
import * as fs from "node:fs";
import { BlockList, isIPv6 } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { readJson, write } from "./lib.ts";
import type { DeviceInfo, JoinInfo, JoinStatus, Session } from "./request.ts";

type Device = {
  id: string;
  name: string;
  /** Hashes, newest first. The one before it still works, as the device may have missed the answer with the newest. */
  tokens: string[];
  /** Unix seconds; `used` is the first time on the last day it was here. */
  added: number;
  used: number;
  /** The first of those that let each other in, which got in by a code or by root. See `areIndependent`. */
  root: string;
};
type Stored = { devices: Device[]; claim: { hash: string; expires: number } | null };
/** `approvedBy`: the device's id, or null for root. */
type Join = JoinInfo & { hash: string; address: string; expires: number; approvedBy?: string | null };

/** For the person at the device. */
export class Refused extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const COOKIE = "erf-device";
// The longest browsers allow, since the last visit.
const COOKIE_DAYS = 400;
const DAY = 86_400;
const MINUTE = 60_000;
const JOIN_TIME = 10 * MINUTE;
const MAX_JOINS = 5;
// Per minute. The total is for a device that keeps taking new addresses: at that rate, guessing a code within the 30 days
// one can last has a chance of 1 in 400,000. Asking has its own total, so that it can't keep out who has a code.
const [MAX_TRIES, MAX_TRIES_TOTAL] = [5, 60];
// Without I, L, O and U.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

const FILE = join(process.env.STATE_DIRECTORY!, "devices.json");
const read = (): Stored => (fs.existsSync(FILE) ? readJson(FILE) : { devices: [], claim: null });

const hashOf = (secret: string) => createHash("sha256").update(secret).digest("hex");
const newToken = () => randomBytes(32).toString("base64url");
const seconds = () => Math.floor(Date.now() / 1000);

// --- limits; in memory, as only root can restart this ---

const tries: { address: string; kind: "claim" | "ask"; time: number }[] = [];
const logged = new Map<string, number>();
const denied = new Map<string, number>();
const joins = new Map<string, Join>();

function countTry(address: string, kind: "claim" | "ask") {
  const now = performance.now();
  const recent = tries.filter(({ time }) => now - time < MINUTE);
  tries.splice(0, tries.length, ...recent);
  const limited =
    recent.filter((other) => other.address === address).length >= MAX_TRIES
      ? address
      : recent.filter((other) => other.kind === kind).length >= MAX_TRIES_TOTAL && "all devices together";
  if (limited) {
    forgetExpired();
    if (!logged.has(limited)) {
      console.warn(`too many tries to get in, from ${limited}`);
      logged.set(limited, now + MINUTE);
    }
    throw new Refused(429, "Too many tries. Wait a minute, then try again");
  }
  tries.push({ address, kind, time: now });
}

function forgetExpired() {
  const now = performance.now();
  for (const [code, { expires }] of joins) if (expires < now) joins.delete(code);
  for (const until of [denied, logged]) for (const [key, time] of until) if (time < now) until.delete(key);
}

function forgetJoins(isGone: (join: Join) => boolean) {
  for (const [code, join] of joins) if (isGone(join)) joins.delete(code);
}

// --- who is asking ---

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

/** All of them: an app on another port can set one with the same name. */
const tokensOf = (request: Request) =>
  (request.headers.get("cookie") ?? "").split(";").flatMap((pair) => {
    const [name, value] = pair.trim().split("=", 2);
    return name === COOKIE && value ? [value] : [];
  });

const cookieFor = (token: string, secure: boolean) =>
  `${COOKIE}=${token}; Path=/api; Max-Age=${COOKIE_DAYS * DAY}; HttpOnly; SameSite=Strict${secure ? "; Secure" : ""}`;

/**
 * On its first request of a day a device gets a new cookie, to send along. A copy of the old one stops working within two
 * such days, or if the copy got the new one, the device itself does: then people notice.
 */
export function deviceOf(request: Request, secure: boolean): { device?: Device; cookie?: string } {
  const hashes = tokensOf(request).map(hashOf);
  if (hashes.length === 0) return {};
  const stored = read();
  const device = stored.devices.find(({ tokens }) => tokens.some((hash) => hashes.includes(hash)));
  const now = seconds();
  if (!device || now - device.used > COOKIE_DAYS * DAY) return {};
  if (Math.floor(now / DAY) <= Math.floor(device.used / DAY)) return { device };

  const token = newToken();
  const current = device.tokens.find((hash) => hashes.includes(hash))!;
  const renewed = { ...device, used: now, tokens: [hashOf(token), current] };
  const devices = stored.devices.map((other) => (other === device ? renewed : other));
  write(FILE, { ...stored, devices } satisfies Stored);
  return { device: renewed, cookie: cookieFor(token, secure) };
}

export const sessionOf = (device: Device | undefined, hostName: string): Session =>
  device ? { state: "paired", hostName } : { state: "new", hostName, canAsk: read().devices.length > 0 };

// --- getting in ---

export function parseName(value: unknown) {
  // Not only for looks: a name with control characters could make a request look like something else.
  const name = typeof value === "string" ? value.replace(/\p{C}/gu, "").trim() : "";
  if (!name || name.length > 40) throw new Refused(400, "Give the device a name of at most 40 characters");
  return name;
}

/** Resolves to the device's cookie. `letInBy`: undefined for root and codes, which only root can make. */
function add(name: string, letInBy: Device | undefined, stored: Stored, secure: boolean) {
  const [id, token, now] = [randomBytes(4).toString("hex"), newToken(), seconds()];
  const device = { id, name, tokens: [hashOf(token)], added: now, used: now, root: letInBy?.root ?? id };
  write(FILE, { ...stored, devices: [...stored.devices, device] } satisfies Stored);
  console.log(`paired ${id} (${name}), let in by ${letInBy?.id ?? "root"}`);
  return cookieFor(token, secure);
}

/** Replaces the previous code. */
export function newClaimCode(hours: number) {
  const code = [...randomBytes(8)].map((byte) => ALPHABET[byte % ALPHABET.length]).join("");
  write(FILE, { ...read(), claim: { hash: hashOf(code), expires: Date.now() + hours * 60 * MINUTE } } satisfies Stored);
  console.log(`new code to get in, for ${hours} h`);
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/** Resolves to the device's cookie. */
export function claim(address: string, typed: unknown, name: string, secure: boolean) {
  countTry(address, "claim");
  const code = String(typed).toUpperCase().replace(/[^0-9A-Z]/g, "").replaceAll("O", "0").replace(/[IL]/g, "1");
  const stored = read();
  if (!stored.claim || stored.claim.expires < Date.now() || stored.claim.hash !== hashOf(code)) {
    throw new Refused(403, "That code doesn’t work. A code works once, and only for a while");
  }
  // It may have asked before someone found it a code.
  forgetJoins((join) => join.address === address);
  return add(name, undefined, { ...stored, claim: null }, secure);
}

/** The secret is for `joinStatus`. */
export function ask(address: string, name: string): { code: string; secret: string } {
  countTry(address, "ask");
  forgetExpired();
  if (denied.has(address)) throw new Refused(403, "Someone said no to this device. It can ask again in 10 minutes");
  forgetJoins((join) => join.address === address);
  if (joins.size >= MAX_JOINS) throw new Refused(429, "Too many devices are asking at once. Try again in 10 minutes");
  const unused = (): string => {
    const code = String(randomInt(1_000_000)).padStart(6, "0");
    return joins.has(code) ? unused() : code;
  };
  const [code, secret] = [unused(), newToken()];
  joins.set(code, { code, name, hash: hashOf(secret), address, expires: performance.now() + JOIN_TIME });
  return { code, secret };
}

/** For the device that asked. The first time after a yes, it is let in and gets its cookie. */
export function joinStatus(secret: unknown, secure: boolean): { status: JoinStatus; cookie?: string } {
  forgetExpired();
  const hash = hashOf(String(secret));
  const join = [...joins.values()].find((other) => other.hash === hash);
  if (!join) return { status: { state: "refused" } };
  if (join.approvedBy === undefined) return { status: { state: "waiting" } };
  joins.delete(join.code);
  const stored = read();
  const letInBy = stored.devices.find(({ id }) => id === join.approvedBy);
  // Whoever removes a device doesn't want in what it just said yes to.
  if (join.approvedBy !== null && !letInBy) return { status: { state: "refused" } };
  return { status: { state: "paired" }, cookie: add(join.name, letInBy, stored, secure) };
}

export function joinRequests(): JoinInfo[] {
  forgetExpired();
  return [...joins.values()].flatMap(({ code, name, approvedBy }) => (approvedBy === undefined ? [{ code, name }] : []));
}

/** By the code that the person compared, so what they saw is what gets in. `by`: undefined for root. */
export function answer(code: string, yes: boolean, by: Device | undefined) {
  forgetExpired();
  const join = joins.get(code);
  if (!join || join.approvedBy !== undefined) throw new Refused(404, "That device is no longer asking. Ask again on it");
  const expires = performance.now() + JOIN_TIME;
  if (yes) joins.set(code, { ...join, approvedBy: by?.id ?? null, expires });
  else {
    joins.delete(code);
    denied.set(join.address, expires);
  }
  console.log(`${by?.id ?? "root"} said ${yes ? "yes" : "no"} to ${join.name} at ${join.address}`);
}

// --- devices that are in ---

/**
 * Whether one can agree to what the other must not do alone. Not if they let each other in, or were both let in by a
 * third, at any distance: one device in the wrong hands could have made all of those by itself.
 */
export const areIndependent = (a: Device, b: Device) => a.root !== b.root;

export const listDevices = (current: Device | undefined): DeviceInfo[] =>
  read().devices.map((device) => {
    const { id, name, added, used } = device;
    const canApprove = current !== undefined && areIndependent(device, current);
    return { id, name, added, used, current: id === current?.id, canApprove };
  });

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

/** Without reading the file first: this is also the way out when that is damaged. */
export function removeAll() {
  write(FILE, { devices: [], claim: null } satisfies Stored);
  for (const map of [joins, denied]) map.clear();
  console.log("removed all devices, the code and who was asking");
}
