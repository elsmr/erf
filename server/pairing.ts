// Who may use the dashboard, on which devices. Each device is someone's, and may do what their role allows (see ROLES).
// It gets in with a claim code, which takes root or someone standing at the box to make and is for an admin; or by asking:
// an admin says yes, after comparing the code both devices show, and says whose it is.
//
// Its cookie is a random token, of which only the hash is kept. An app on this box sees that cookie when the device
// opens the app, and can set one of its own: cookies don't tell ports apart. So a device that is still asking has no
// cookie but a secret that only its page knows. The firewall keeps apps from using the cookie here, but not from passing
// it on, or from coming back in through the router as long as they can reach that. HTTPS with a name per app will end it.

import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { BlockList, isIPv6 } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { readJson, write } from "./lib.ts";
import {
  type DeviceInfo,
  type JoinInfo,
  type JoinStatus,
  type Me,
  type Permission,
  permissionsOf,
  type PersonInfo,
  ROLES,
  type Session,
} from "./request.ts";

/** The id is for good, so that a sign-in from elsewhere can be tied to it later. `expiresAt`: Unix seconds. */
type Person = { id: string; name: string; role: string; expiresAt: number | null };
type Device = {
  id: string;
  person: string;
  name: string;
  /** Hashes, newest first. The one before it still works, as the device may have missed the answer with the newest. */
  tokens: string[];
  /** How many times in a row it got a new one, but came back with the one before it. */
  missed: number;
  /** Unix seconds; `used` is the first time on the last day it was here. */
  added: number;
  used: number;
};
/** Someone at one of their devices. */
type Visitor = { person: Person; device: Device };
export type Caller = Visitor | "root";
type Stored = { people: Person[]; devices: Device[]; claim: { hash: string; expires: number } | null };
/** `approved.by`: the device's id, or null for root. */
type Join = JoinInfo & { hash: string; address: string; expires: number; approved?: { by: string | null; person: string } };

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
const MAX_MISSED = 2;
const MINUTE = 60_000;
const JOIN_TIME = 10 * MINUTE;
const MAX_JOINS = 5;
// Per minute. The total is for a device that keeps taking new addresses: at that rate, guessing a code within the 30 days
// one can last has a chance of 1 in 400,000. Asking has its own total, so that it can't keep out who has a code.
const [MAX_TRIES, MAX_TRIES_TOTAL] = [5, 60];
// Without I, L, O and U.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

const FILE = join(process.env.STATE_DIRECTORY!, "devices.json");
const EMPTY: Stored = { people: [], devices: [], claim: null };
const read = (): Stored => ({ ...EMPTY, ...(fs.existsSync(FILE) ? readJson<Partial<Stored>>(FILE) : {}) });

const hashOf = (secret: string) => createHash("sha256").update(secret).digest("hex");
const newToken = () => randomBytes(32).toString("base64url");
const seconds = () => Math.floor(Date.now() / 1000);

/** For the log. */
const nameOf = (caller: Caller) => (caller === "root" ? caller : `${caller.person.name} (device ${caller.device.id})`);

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
 * such days; or if the copy came first, the device itself does within four, and people notice.
 */
export function callerOf(request: Request, secure: boolean): { caller?: Visitor; cookie?: string } {
  const hashes = tokensOf(request).map(hashOf);
  if (hashes.length === 0) return {};
  const stored = read();
  const now = seconds();
  // An app can plant the cookie of another device: the newest one that still counts is most likely this one's own.
  const found = stored.devices.flatMap((device) => {
    const current = device.tokens.find((hash) => hashes.includes(hash));
    const person = activePerson(stored, device.person);
    if (!current || !person || isForgotten(device)) return [];
    const isDue = Math.floor(now / DAY) > Math.floor(device.used / DAY);
    const missed = current === device.tokens[0] ? 0 : device.missed + 1;
    return isDue && missed > MAX_MISSED ? [] : [{ device, person, current, isDue, missed }];
  });
  const last = found.at(-1);
  if (!last) return {};
  const { device, person, current, isDue, missed } = last;
  if (!isDue) return { caller: { person, device } };

  const token = newToken();
  const renewed = { ...device, used: now, missed, tokens: [hashOf(token), current] };
  const devices = stored.devices.map((other) => (other === device ? renewed : other));
  write(FILE, { ...stored, devices } satisfies Stored);
  return { caller: { person, device: renewed }, cookie: cookieFor(token, secure) };
}

/** Not once their time is over: then their devices are as unknown as any. */
const activePerson = ({ people }: Stored, id: string) =>
  people.find((person) => person.id === id && (person.expiresAt === null || person.expiresAt > seconds()));

export const mayDo = (caller: Caller, permission: Permission) =>
  caller === "root" || permissionsOf(caller.person).includes(permission);

const isForgotten = (device: Device) => seconds() - device.used > COOKIE_DAYS * DAY;

function canLetIn(stored: Stored, device: Device) {
  const person = activePerson(stored, device.person);
  return person !== undefined && !isForgotten(device) && permissionsOf(person).includes("people.manage");
}

export function sessionOf(caller: Caller | undefined, hostName: string): Session {
  if (caller) return { state: "paired", hostName, ...(caller !== "root" && { me: meOf(caller) }) };
  const stored = read();
  return { state: "new", hostName, canAsk: stored.devices.some((device) => canLetIn(stored, device)) };
}

export const meOf = ({ person }: Visitor): Me => ({
  id: person.id,
  name: person.name,
  role: person.role,
  permissions: permissionsOf(person),
});

// --- getting in ---

export function parseName(value: unknown) {
  // Not only for looks: a name with control characters could make a request look like something else.
  const name = typeof value === "string" ? value.normalize().replace(/\p{C}/gu, "").trim() : "";
  if (!name || name.length > 40) throw new Refused(400, "Give a name of at most 40 characters");
  return name;
}

/** Resolves to the device's cookie. */
function add(name: string, person: Person, by: string, stored: Stored, secure: boolean) {
  const [id, token, now] = [randomBytes(4).toString("hex"), newToken(), seconds()];
  const device = { id, person: person.id, name, tokens: [hashOf(token)], missed: 0, added: now, used: now };
  write(FILE, { ...stored, devices: [...stored.devices, device] } satisfies Stored);
  console.log(`paired ${id} (${name}) for ${person.name} (${person.role}), let in by ${by}`);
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
export function claim(address: string, typed: unknown, name: string, personName: string, secure: boolean) {
  countTry(address, "claim");
  const code = String(typed).toUpperCase().replace(/[^0-9A-Z]/g, "").replaceAll("O", "0").replace(/[IL]/g, "1");
  const stored = read();
  if (!stored.claim || stored.claim.expires < Date.now() || stored.claim.hash !== hashOf(code)) {
    throw new Refused(403, "That code doesn’t work. A code works once, and only for a while");
  }
  const known = stored.people.find((person) => isSameName(person.name, personName));
  // Whoever has a code gets in to manage the box; there may be nobody else left who can.
  if (known && !permissionsOf(known).includes("people.manage")) {
    throw new Refused(409, `There is already someone called ${known.name} here, who can’t let devices in. Use another name`);
  }
  const person = known ?? { id: randomUUID(), name: personName, role: "admin", expiresAt: null };
  // It may have asked before someone found it a code.
  forgetJoins((join) => join.address === address);
  const people = known ? stored.people : [...stored.people, person];
  return add(name, person, "a code", { ...stored, people, claim: null }, secure);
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
  if (!join.approved) return { status: { state: "waiting" } };
  joins.delete(join.code);
  const stored = read();
  const { by, person: id } = join.approved;
  const person = activePerson(stored, id);
  const letInBy = stored.devices.find((device) => device.id === by);
  // Whoever removes a device or a person doesn't want in what those just said yes to.
  if (!person || (by !== null && !(letInBy && canLetIn(stored, letInBy)))) return { status: { state: "refused" } };
  return { status: { state: "paired" }, cookie: add(join.name, person, by ?? "root", stored, secure) };
}

export function joinRequests(): JoinInfo[] {
  forgetExpired();
  return [...joins.values()].flatMap(({ code, name, approved }) => (approved ? [] : [{ code, name }]));
}

/** By the code that the person compared, so what they saw is what gets in. `body`: see Approval in request.ts. */
export function answer(code: string, yes: boolean, body: Record<string, unknown>, by: Caller) {
  forgetExpired();
  const join = joins.get(code);
  if (!join || join.approved) throw new Refused(404, "That device is no longer asking. Ask again on it");
  const expires = performance.now() + JOIN_TIME;
  if (yes) {
    const { newPerson } = body;
    const isNew = typeof newPerson === "object" && newPerson !== null;
    const person = isNew ? addPerson(newPerson as Record<string, unknown>, by) : String(body.person);
    if (!activePerson(read(), person)) throw new Refused(400, "Say whose device it is");
    joins.set(code, { ...join, approved: { by: by === "root" ? null : by.device.id, person }, expires });
  } else {
    joins.delete(code);
    denied.set(join.address, expires);
  }
  console.log(`${nameOf(by)} said ${yes ? "yes" : "no"} to ${join.name} at ${join.address}`);
}

// --- people ---

const isSameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

function parsePerson({ name, role, expiresAt }: Record<string, unknown>, before: Omit<Person, "id" | "name">, others: Person[]) {
  const parsed = {
    name: parseName(name),
    role: role === undefined ? before.role : String(role),
    expiresAt: expiresAt === undefined ? before.expiresAt : (expiresAt as number | null),
  };
  // By name is how people tell who someone is.
  if (others.some((other) => isSameName(other.name, parsed.name))) throw new Refused(409, `There is already someone called ${parsed.name}`);
  if (!Object.hasOwn(ROLES, parsed.role)) throw new Refused(400, `A role is one of ${Object.keys(ROLES).join(", ")}`);
  if (parsed.expiresAt !== null && !Number.isSafeInteger(parsed.expiresAt)) throw new Refused(400, "That is not a date");
  if (parsed.expiresAt !== null && Number.isNaN(new Date(parsed.expiresAt * 1000).getTime())) throw new Refused(400, "That is not a date");
  return parsed;
}

const describe = ({ name, role, expiresAt }: Person) =>
  `${name} (${role}${expiresAt === null ? "" : `, until ${new Date(expiresAt * 1000).toISOString()}`})`;

export const listPeople = (caller: Caller): PersonInfo[] =>
  read().people.map((person) => ({ ...person, isMe: caller !== "root" && person.id === caller.person.id }));

/** Resolves to the id. */
export function addPerson(body: Record<string, unknown>, by: Caller) {
  const stored = read();
  const person = { id: randomUUID(), ...parsePerson(body, { role: "member", expiresAt: null }, stored.people) };
  if (person.expiresAt !== null && person.expiresAt <= seconds()) throw new Refused(400, "That date is over");
  write(FILE, { ...stored, people: [...stored.people, person] } satisfies Stored);
  console.log(`${nameOf(by)} added ${describe(person)}`);
  return person.id;
}

/** `body`: null to remove them, with their devices. */
export function changePerson(id: string, body: Record<string, unknown> | null, by: Caller) {
  const stored = read();
  const person = stored.people.find((other) => other.id === id);
  if (!person) throw new Refused(404, "That person was already removed");
  const others = stored.people.filter((other) => other !== person);
  const changed = body && { ...person, ...parsePerson({ name: person.name, ...body }, person, others) };
  const people = stored.people.flatMap((other) => (other !== person ? [other] : changed ? [changed] : []));
  const devices = changed ? stored.devices : stored.devices.filter((device) => device.person !== id);
  const after: Stored = { ...stored, people, devices };
  if (by !== "root" && !devices.some((device) => canLetIn(after, device))) {
    throw new Refused(409, "Someone else has to be an admin first, without an end date and with a device that is connected");
  }
  write(FILE, after);
  console.log(`${nameOf(by)} ${changed ? "changed" : "removed"} ${describe(person)}${changed ? ` to ${describe(changed)}` : ""}`);
}

// --- devices that are in ---

const maySee = (caller: Caller, device: Device) =>
  mayDo(caller, "devices.manage") || (caller !== "root" && device.person === caller.person.id);

/** Who has an end date can't shut out those who could end it sooner. */
function mayChange(stored: Stored, caller: Caller, device: Device) {
  if (mayDo(caller, "people.manage") || (caller !== "root" && device.person === caller.person.id)) return true;
  const role = stored.people.find(({ id }) => id === device.person)?.role ?? "";
  return mayDo(caller, "devices.manage") && !ROLES[role]?.includes("people.manage");
}

export function listDevices(caller: Caller): DeviceInfo[] {
  const stored = read();
  const lettingIn = stored.devices.filter((device) => canLetIn(stored, device));
  return stored.devices
    .filter((device) => maySee(caller, device))
    .map((device) => {
      const { id, name, person, added, used } = device;
      const personName = stored.people.find((other) => other.id === person)?.name ?? "";
      const current = caller !== "root" && id === caller.device.id;
      const isLast = lettingIn.length === 1 && lettingIn[0] === device;
      return { id, name, person, personName, added, used, current, isLast, canChange: mayChange(stored, caller, device) };
    });
}

function change(id: string, by: Caller, update: (device: Device) => Device[]) {
  const stored = read();
  const device = stored.devices.find((other) => other.id === id);
  if (!device || !maySee(by, device)) throw new Refused(404, "That device was already removed");
  if (!mayChange(stored, by, device)) throw new Refused(403, "Only an admin without an end date can change that device");
  write(FILE, { ...stored, devices: stored.devices.flatMap((other) => (other === device ? update(device) : [other])) });
}

export function rename(id: string, name: string, by: Caller) {
  const before = read().devices.find((device) => device.id === id)?.name;
  change(id, by, (device) => [{ ...device, name }]);
  console.log(`${nameOf(by)} renamed device ${id} from ${before} to ${name}`);
}

export function remove(id: string, by: Caller) {
  change(id, by, () => []);
  console.log(`${nameOf(by)} removed device ${id}`);
}

/** Without reading the file first: this is also the way out when that is damaged. */
export function removeAll() {
  write(FILE, EMPTY);
  for (const map of [joins, denied]) map.clear();
  console.log("removed all people and devices, the code and who was asking");
}
