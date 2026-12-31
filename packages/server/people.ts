// Who may use the dashboard. People sign in with a name and a password, and may do what their role allows (see ROLES).
// While there is nobody, the box shows a code in its log and on its screen, and whoever types it becomes the first Admin.
// After that, Admins add people, who choose a password by a one-time invite link. When no Admin can get in, root or someone
// standing at the box makes a claim code.
//
// Better Auth keeps people, passwords and sessions, in SQLite. Only our own code calls it: none of its paths are open. A
// signed-in device is one of its sessions, with fields of ours. For the dashboard those hold the cookie, of which only the
// hash is kept and which changes daily. An app on this box sees that cookie when the device opens the app, and can set one
// of its own: cookies don't tell ports apart. The firewall keeps apps from using it here, but not from passing it on, or
// from coming back in through the router as long as they can reach that. HTTPS with a name per app will end it.

import { Database } from "bun:sqlite";
import { createHmac, timingSafeEqual } from "node:crypto";
import * as fs from "node:fs";
import { join } from "node:path";
import { passkey } from "@better-auth/passkey";
import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { makeSignature } from "better-auth/crypto";
import { getMigrations } from "better-auth/db/migration";
import { username } from "better-auth/plugins/username";
import { addressInfo } from "./address.ts";
import {
  type Counted,
  countInMinute,
  countTry,
  forgetTries,
  hashOf,
  hashOfTyped,
  lastMinute,
  limitPerMinute,
  newCode,
  newToken,
  Refused,
  textOf,
} from "@erf/common/codes.ts";
import { endStreams } from "./address.ts";
import { note } from "@erf/common/changes.ts";
import { parseKey, sshKeys } from "@erf/common/ssh.ts";
import { askSsh, keepKeys } from "./ssh.ts";
import { oauthPlugins, provider, REFRESH_DAYS } from "./oauth-config.ts";
import {
  appNameOf,
  type By,
  type DeviceInfo,
  type Invite,
  lettersForApps,
  type Me,
  MIN_PASSWORD,
  type Notice,
  type Passkey,
  type PasskeyStart,
  type Permission,
  permissionsOf,
  type PersonInfo,
  type Proof,
  PROOF_HEADER,
  ROLES,
  type Session,
  type SshKey,
} from "@erf/contract/request.ts";

/** The id is for good: apps will know people by it. `expiresAt`: Unix seconds. `isSupport` and `has…`: 0 or 1. */
type Person = { id: string; name: string; role: string; expiresAt: number | null; isSupport: number; hasPassword: number; hasPasskey: number };
type Device = {
  id: string;
  person: string;
  name: string;
  /** Hashes of its cookies for apps, so of the hash of the dashboard's. The one before it still works, as the device may have missed the answer with the newest. */
  hash: string;
  previous: string | null;
  /** How many times in a row it got a new one, but came back with the one before it. */
  missed: number;
  /** Unix seconds; `used` is the first time on the last day it was here. */
  added: number;
  used: number;
};
/** Someone at one of their devices. */
export type Visitor = { person: Person; device: Device };
export type Caller = Visitor | "root";
/** What a page gets back for its cookies, and to show that it asked for the password. */
export type SignedIn = { cookies: string[]; proof: Proof };
/** Where someone signs in. */
type Place = { request: Request; address: string; secure: boolean };

const COOKIE = "erf-device";
/**
 * For signing in to apps: the hash of the other one. Browsers also send it when an app sends someone here, so it must not
 * open the dashboard to whoever gets hold of it.
 */
const APP_COOKIE = "erf-apps";
// Browsers send it to every port of the box: a path that no app has.
const APP_COOKIE_PATH = "/auth/oauth2";
/** Which person signed in on this browser before, for counting wrong tries. Only sent where it is needed. */
const KNOWN_COOKIE = "erf-known";
// The longest browsers allow, since the last visit.
const COOKIE_DAYS = 400;
const DAY = 86_400;
const MAX_MISSED = 2;
const INVITE_HOURS = 7 * 24;
/** As a last day: for who is being removed. */
const LONG_OVER = 1;
const PROOF_SECONDS = 300;
// Of one person. A device more than that signs out the oldest.
const MAX_DEVICES = 50;
const MAX_RIGHT_PER_MINUTE = 20;
const MAX_PASSWORD = 128;
const [LOG_KEY, MAX_LOG_LINES] = ["log", 10];
// Can't be anyone's: see `parseName`.
const NOBODY = "\0";

const seconds = () => Math.floor(Date.now() / 1000);
/** Once their time is over, their devices are as unknown as any. */
const isActive = ({ expiresAt }: { expiresAt: number | null }) => expiresAt === null || expiresAt > seconds();
/** Upper and lower case, and the ways to write é, are the same to people. Phones add a space after a word. */
const normalize = (name: string) =>
  // Better Auth does it once more, which must not change it again: a small letter can be one character where its capital
  // takes two.
  name.normalize("NFKC").trim().toLowerCase().normalize("NFKC");

// --- storage ---

const FILE = join(process.env.STATE_DIRECTORY!, "people.sqlite");
const COPY = join(process.env.STATE_DIRECTORY!, "people.before-update.sqlite");
const isNew = !fs.existsSync(FILE);
export const db = new Database(FILE, { create: true, strict: true });
fs.chmodSync(FILE, 0o600);
db.run("pragma foreign_keys = on");
// Or what was deleted stays readable in the file, for whoever gets the box next.
db.run("pragma secure_delete = on");
// The backup reads it, too.
db.run("pragma busy_timeout = 5000");
db.run("create table if not exists erf_setting (name text primary key, value text not null)");
const isNewSecret = db.query("insert or ignore into erf_setting values ('secret', ?)").run(newToken()).changes > 0;
const SECRET = db.query<{ value: string }, []>("select value from erf_setting where name = 'secret'").get()!.value;

function logSome(...details: unknown[]) {
  if (lastMinute(LOG_KEY).length >= MAX_LOG_LINES) return;
  countInMinute(LOG_KEY);
  console.error("Better Auth:", ...details);
}

// Names that apps heard, and whose they were. As hashes, so that removed people are not simply listed: they can be guessed.
db.run("create table if not exists erf_app_name (hash text primary key, person text not null)");
/** Many apps have an account like that themselves. */
const NOT_IN_APPS = ["admin", "administrator", "root"];
const IS_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Their own name, unless an app may know someone else by it; or their id, when nothing else is left. In the letters of the first
 *  account that the box makes in an app: some apps give that to who comes with its name. */
function usernameFor({ id, username }: { id: string; username: string }) {
  const isTheirs = (name: string) => db.query<{ person: string }, [string]>("select person from erf_app_name where hash = ?").get(hashOf(name))?.person === id;
  const claim = (name: string) => {
    db.query("insert or ignore into erf_app_name values (?, ?)").run(hashOf(name), id);
    return isTheirs(name);
  };
  const namesOf = (own: string) => [own, `${own}-${id.slice(0, 8)}`].filter((name) => own && !NOT_IN_APPS.includes(name) && !IS_ID.test(name));
  // Apps may know them by a name that nobody new gets, see `appNameOf`. With another one they would get a second account.
  return namesOf(lettersForApps(username)).find(isTheirs) ?? namesOf(appNameOf(username)).find(claim) ?? id;
}

const field = (type: "string" | "number" | "boolean", required = false) => ({ type, required, input: false }) as const;
/** With HTTPS; only there can people use a passkey. */
const ADDRESS = process.env.ERF_OWN_ADDRESS;
/** `domain`: of the passkeys, for good. Only known a while after the start, and Better Auth reads its options once. */
const authFor = (domain?: string) => betterAuth({
  database: db,
  // By which of the box's names an app or a browser came; api.ts only lets those through. Else it doesn't matter.
  baseURL: { allowedHosts: ["*"], protocol: "auto", fallback: "http://localhost" },
  basePath: "/auth",
  secret: SECRET,
  telemetry: { enabled: false },
  // It warns about every wrong password. And anyone can cause its errors, so not all of them.
  logger: { level: "error", log: (_level, message, ...details) => logSome(message, ...details) },
  emailAndPassword: {
    enabled: true,
    disableSignUp: true,
    minPasswordLength: MIN_PASSWORD,
    maxPasswordLength: MAX_PASSWORD,
    password: {
      hash: (password) => Bun.password.hash(password.normalize("NFKC"), "argon2id"),
      verify: ({ hash, password }) => Bun.password.verify(password.normalize("NFKC"), hash),
    },
  },
  user: { additionalFields: { role: field("string", true), endsAt: field("number"), support: field("boolean"), appOrder: field("string") } },
  session: {
    expiresIn: COOKIE_DAYS * DAY,
    // With the cookie: see `callerOf`.
    disableSessionRefresh: true,
    // Adding a passkey takes the password here, not a session of today.
    freshAge: 0,
    additionalFields: {
      deviceName: field("string"),
      hash: field("string"),
      previous: field("string"),
      missed: field("number"),
      used: field("number"),
    },
  },
  advanced: {
    database: { generateId: "uuid" },
    // It never leaves the box, so one name will do.
    useSecureCookies: false,
    // Telling apps about a sign-out: nobody has to wait for that.
    backgroundTasks: { handler: (task) => void task.catch((error) => console.error("in the background:", error)) },
  },
  // oauth.ts has a list of what is open, and codes.ts the limits on passwords.
  rateLimit: { enabled: false },
  onAPIError: {
    errorURL: "/",
    // Of what it refuses, whoever asked hears about it.
    onError: (error) => (error instanceof APIError && error.statusCode < 500 ? undefined : logSome(error)),
  },
  plugins: [
    username({
      minUsernameLength: 1,
      maxUsernameLength: 40,
      usernameValidator: () => true,
      usernameNormalization: normalize,
    }),
    passkey({
      rpID: domain,
      rpName: ADDRESS,
      // Other sites of the domain, like those of apps, can ask for the same passkeys.
      origin: `https://${ADDRESS}`,
      authenticatorSelection: { residentKey: "required", userVerification: "required" },
    }),
    ...oauthPlugins(isActive, usernameFor),
  ],
});
const auth = authFor();

const migrations = await getMigrations(auth.options);
if (migrations.toBeCreated.length + migrations.toBeAdded.length > 0) {
  // An update of Better Auth changes its tables, and the box can go back to the version before it.
  fs.rmSync(COPY, { force: true });
  if (!isNew) {
    db.query("vacuum into ?").run(COPY);
    fs.chmodSync(COPY, 0o600);
    // From before it signed people in to apps: the cookies of those devices would work as the ones for apps, for good.
    if (migrations.toBeCreated.some(({ table }) => table === "oauthClient")) db.run("delete from session");
  }
  await migrations.runMigrations();
}
// They are encrypted with it. After a restore, which has no secret in it, nothing could open the old ones.
if (isNewSecret) db.run("delete from jwks");
db.run("create index if not exists erf_session_hash on session (hash)");
db.run("create index if not exists erf_session_previous on session (previous)");
// The box makes these addresses up, so nobody else can have one. Some apps let nobody in without this.
db.run("update user set emailVerified = 1 where emailVerified = 0");
// One key is one person's.
db.run("create unique index if not exists erf_passkey_credential on passkey (credentialID)");
// Left by a power cut in the middle of signing in.
db.run("delete from session where hash is null");
// `person`: null for a claim code.
db.run(`create table if not exists erf_code (
  hash text primary key, person text unique references user (id) on delete cascade, expires integer not null)`);
const { internalAdapter, password: hashing, authCookies } = await auth.$context;

// All of these are done before anything else gets a turn, so what was just checked still holds.
const PERSON = `select id, name, role, endsAt as expiresAt, coalesce(support, 0) as isSupport, exists(
  select 1 from account where userId = user.id and providerId = 'credential' and password is not null) as hasPassword,
  exists(select 1 from passkey where userId = user.id) as hasPasskey from user`;
const allPeople = () => db.query<Person, []>(`${PERSON} order by rowid`).all();
export const personById = (id: string) => db.query<Person, [string]>(`${PERSON} where id = ?`).get(id);
const personNamed = (name: string) => db.query<Person, [string]>(`${PERSON} where username = ?`).get(normalize(name));
/** A session without a hash is not done yet. */
const DEVICE = `select id, userId as person, deviceName as name, hash, previous, missed, unixepoch(createdAt) as added, used
  from session where hash is not null`;
/** Oldest first, as are the next ones. */
const allDevices = () => db.query<Device, []>(`${DEVICE} order by rowid`).all();
const devicesOf = (person: string) => db.query<Device, [string]>(`${DEVICE} and userId = ? order by rowid`).all(person);
const devicesWith = (hashes: string[]) =>
  db
    .query<Device, { hashes: string }>(
      `${DEVICE} and (hash in (select value from json_each($hashes)) or previous in (select value from json_each($hashes)))
       order by rowid`,
    )
    .all({ hashes: JSON.stringify(hashes) });
const deviceById = (id: string) => db.query<Device, [string]>(`${DEVICE} and id = ?`).get(id);

/**
 * One at a time, for what has to wait for Better Auth in the middle: a password can't be checked while it changes. It also
 * keeps many tries at once from taking all memory.
 */
const queue: { last: Promise<unknown> } = { last: Promise.resolve() };
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const result = queue.last.then(work);
  queue.last = result.catch(() => {});
  return result;
}

// --- who is asking ---

/** With this in front only the dashboard's own name can set it, not that of an app. Browsers want it for all paths then. */
const HOST_ONLY = "__Host-";

/** All of them: over http, an app on another port can set one with the same name. */
const cookiesOf = (request: Request, wanted: string) => {
  const known = request.url.startsWith("https:") ? `${HOST_ONLY}${wanted}` : wanted;
  return (request.headers.get("cookie") ?? "").split(";").flatMap((pair) => {
    const [name, value] = pair.trim().split("=", 2);
    return name === known && value ? [value] : [];
  });
};

const cookieFor = (name: string, value: string, path: string, secure: boolean, { days = COOKIE_DAYS, sameSite = "Strict" } = {}) =>
  `${secure ? HOST_ONLY : ""}${name}=${value}; Path=${secure ? "/" : path}; Max-Age=${days * DAY}; HttpOnly; SameSite=${sameSite}${secure ? "; Secure" : ""}`;

/** Lax, or browsers leave it out when an app sends someone here. */
const appCookie = (token: string, secure: boolean) => cookieFor(APP_COOKIE, hashOf(token), APP_COOKIE_PATH, secure, { sameSite: "Lax" });

/** Of a new token. */
const cookiesFor = (token: string, secure: boolean) => [
  cookieFor(COOKIE, token, "/api", secure),
  ...(provider() ? [appCookie(token, secure)] : []),
];
const noCookies = (secure: boolean) => [
  cookieFor(COOKIE, "", "/api", secure, { days: 0 }),
  cookieFor(APP_COOKIE, "", APP_COOKIE_PATH, secure, { days: 0, sameSite: "Lax" }),
];

/** For the log. */
export const nameOf = (caller: Caller) => (caller === "root" ? caller : `${caller.person.name} (device ${caller.device.id})`);

export const byOf = (caller: Caller): By => (caller === "root" ? caller : { id: caller.person.id, name: caller.person.name });

/** Also as the apps that sign people in with the box know them. */
export function installerOf(caller: Caller): By {
  if (caller === "root") return caller;
  const { id, name } = caller.person;
  const { username, email } = db.query<{ username: string; email: string }, [string]>("select username, email from user where id = ?").get(id)!;
  return { id, name, username: usernameFor({ id, username }), email };
}

const isForgotten = (device: Device) => seconds() - device.used > COOKIE_DAYS * DAY;

/** Of one that comes with one of these hashes. */
function findVisitor(hashes: string[]) {
  const now = seconds();
  // An app can plant the cookie of another device: the newest one that still counts is most likely this one's own.
  const found = devicesWith(hashes).flatMap((device) => {
    const current = [device.hash, device.previous].find((hash) => hash !== null && hashes.includes(hash));
    const person = personById(device.person);
    if (!current || !person || !isActive(person) || isForgotten(device)) return [];
    // Far ahead, if the clock was wrong for a while.
    const isDue = Math.floor(now / DAY) > Math.floor(device.used / DAY) || device.used > now + DAY;
    const missed = current === device.hash ? 0 : device.missed + 1;
    return isDue && missed > MAX_MISSED ? [] : [{ device, person, current, isDue, missed }];
  });
  return found.at(-1);
}

/**
 * On its first request of a day a device gets a new cookie, to send along. A copy of the old one stops working within two
 * such days; or if the copy came first, the device itself does within four, and people notice.
 */
export function callerOf(request: Request, secure: boolean): { caller?: Visitor; cookies: string[] } {
  const hashes = cookiesOf(request, COOKIE).map((token) => hashOf(hashOf(token)));
  const found = hashes.length > 0 ? findVisitor(hashes) : undefined;
  if (!found) return { cookies: [] };
  const { device, person, current, isDue, missed } = found;
  if (!isDue) return { caller: { person, device }, cookies: [] };

  const [token, now] = [newToken(), seconds()];
  db.query("update session set hash = ?, previous = ?, missed = ?, used = ?, expiresAt = ? where id = ?").run(
    hashOf(hashOf(token)),
    current,
    missed,
    now,
    new Date((now + COOKIE_DAYS * DAY) * 1000).toISOString(),
    device.id,
  );
  return { caller: { person, device: { ...device, used: now } }, cookies: cookiesFor(token, secure) };
}

/** Changes nothing, unlike `callerOf`. */
export const isSignedIn = (request: Request) => findVisitor(cookiesOf(request, COOKIE).map((token) => hashOf(hashOf(token)))) !== undefined;

/** For an answer that goes on: who it is by now, and nobody once they are signed out. */
export const stillThere = ({ device }: Visitor) => visitorOn(device.id);

export function visitorOn(device: string): Visitor | undefined {
  const now = deviceById(device);
  const person = now && personById(now.person);
  return now && person && isActive(person) && !isForgotten(now) ? { person, device: now } : undefined;
}

export const mayDo = (caller: Caller, permission: Permission) =>
  caller === "root" || permissionsOf(caller.person).includes(permission);

export const meOf = ({ person }: Visitor): Me => ({
  id: person.id,
  name: person.name,
  role: person.role,
  permissions: permissionsOf(person),
  ...(person.hasPasskey === 1 && { hasPasskey: true as const }),
});

export function sessionOf(caller: Caller | undefined, hostName: string): Session {
  const name = boxName();
  const box = { hostName, ...(name !== null && { name }) };
  if (caller) return { state: "signed-in", ...box, ...(caller !== "root" && { me: meOf(caller) }) };
  return { state: "signed-out", ...box, isNew: allPeople().length === 0 };
}

const BOX_NAME = "box-name";
/** What people chose to call it; null for its host name. */
export const boxName = () => db.query<{ value: string }, [string]>("select value from erf_setting where name = ?").get(BOX_NAME)?.value ?? null;
export function renameBox(value: unknown) {
  if (value !== null && typeof value !== "string") throw new Refused(400, "Say what to change");
  if (value?.trim()) db.query("insert or replace into erf_setting values (?, ?)").run(BOX_NAME, parseName(value));
  else db.query("delete from erf_setting where name = ?").run(BOX_NAME);
}

// --- signing in and out ---

export function parseName(value: unknown) {
  // Not only for looks: a name with control characters could make one look like another.
  const name = textOf(value).normalize().replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "").trim();
  if (!name || name.length > 40) throw new Refused(400, "Give a name of at most 40 characters", "name-invalid");
  return name;
}

function parsePassword(value: unknown) {
  const password = textOf(value);
  if (password.length < MIN_PASSWORD) {
    throw new Refused(400, `A password has at least ${MIN_PASSWORD} characters. A few words are fine`, "password-short");
  }
  if (password.length > MAX_PASSWORD) throw new Refused(400, `A password has at most ${MAX_PASSWORD} characters`, "password-long");
  return password;
}

export const signature = (text: string) => createHmac("sha256", SECRET).update(text).digest("base64url");

/** Resolves to the part that is different on each browser, if this person signed in on this one before. */
function knownAs(person: Person | null, request: Request) {
  return cookiesOf(request, KNOWN_COOKIE).flatMap((cookie) => {
    const [id = "", nonce = "", signed = ""] = cookie.split(".");
    // As bytes: an app can plant one with other letters in it.
    const [given, expected] = [Buffer.from(signed), Buffer.from(signature(`${id}.${nonce}`))];
    const isOurs = given.length === expected.length && timingSafeEqual(given, expected);
    return isOurs && id === person?.id ? [nonce] : [];
  })[0];
}

/** Resolves to the new session's token, or null when they don't belong together. */
async function check(name: string, password: string) {
  try {
    return (await auth.api.signInUsername({ body: { username: name, password } })).token;
  } catch (error) {
    if (error instanceof APIError && error.statusCode < 500) return null;
    throw error;
  }
}

/**
 * `token`: of a session that was just made. On a browser where this person is signed in already, that one goes on: apps
 * have theirs from it.
 */
async function finish(token: string, person: Person, deviceName: string, { request, address, secure }: Place, isTyped = true): Promise<SignedIn> {
  const [cookie, now] = [newToken(), seconds()];
  const old = cookiesOf(request, COOKIE).map((value) => hashOf(hashOf(value)));
  const same = devicesOf(person.id).find((device) => old.includes(device.hash));
  const id = db.transaction(() => {
    if (same) db.query("delete from session where token = ?").run(token);
    const done = same
      ? db.query<{ id: string }, [string, number, string, string]>(
          "update session set hash = ?, previous = null, missed = 0, used = ?, createdAt = ? where id = ? returning id",
        ).get(hashOf(hashOf(cookie)), now, new Date().toISOString(), same.id)
      : db.query<{ id: string }, [string, string, number, string]>(
          "update session set deviceName = ?, hash = ?, missed = 0, used = ? where token = ? returning id",
        ).get(deviceName, hashOf(hashOf(cookie)), now, token);
    return done!.id;
  })();
  await endSessions(devicesOf(person.id).filter((device) => device.id !== id).slice(0, -(MAX_DEVICES - 1)));
  console.log(`${person.name} (${person.role}) signed in on ${id} (${deviceName}) at ${address}`);
  const known = `${person.id}.${knownAs(person, request) ?? newToken()}`;
  return {
    proof: proofFor(id, isTyped),
    cookies: [
      ...cookiesFor(cookie, secure),
      cookieFor(KNOWN_COOKIE, `${known}.${signature(known)}`, "/api/sign-in", secure),
    ],
  };
}

/** With a password they just chose. */
async function signInWith(id: string, password: string, deviceName: string, place: Place) {
  const person = personById(id);
  const token = person && (await check(person.name, password));
  if (!token) throw new Error(`the new password of ${id} does not work`);
  return finish(token, person, deviceName, place);
}

export async function signIn(body: Record<string, unknown>, place: Place): Promise<SignedIn> {
  const [typed, password, deviceName] = [textOf(body.name), textOf(body.password), parseName(body.device)];
  const person = personNamed(typed);
  const known = knownAs(person, place.request);
  // Or anyone on the network could keep someone from signing in, by typing their name.
  const byName: Counted = known
    ? { key: `known ${known}`, label: `for ${person!.name}, where they signed in before` }
    : { key: `name ${normalize(typed).slice(0, 40)}`, label: person ? `for ${person.name}` : "for an unknown name" };
  if (person) limitRight(person);
  const total = known ? totalOf(person!) : undefined;
  const wasRight = countTry("password", [{ key: `address ${place.address}`, label: `at ${place.address}` }, byName], byName, total);
  return inTurn(async () => {
    // Asks for a name that can't exist if there is no password: finding that out takes as long as a wrong one.
    const token = await check(personNamed(typed)?.hasPassword ? typed : NOBODY, password);
    const now = personNamed(typed);
    if (!token || !now) throw new Refused(403, "That name and password don’t belong together", "wrong-password");
    wasRight();
    countInMinute(`right ${now.id}`);
    return enter(token, now, deviceName, place);
  });
}

/** With a password or passkey that was right. */
async function enter(token: string, person: Person, deviceName: string, place: Place, isTyped = true) {
  if (!isActive(person)) {
    dropSession(token);
    throw new Refused(403, "Your access to this box has ended. Ask an Admin", "access-ended");
  }
  const done = await finish(token, person, deviceName, place, isTyped);
  if (!knownAs(person, place.request)) note({ id: person.id, name: person.name }, { what: "sign-in", device: deviceName });
  return done;
}

/** One that nobody got yet. */
const dropSession = (token: string) => void db.query("delete from session where token = ?").run(token);

/** Checking a password takes the box some work, one at a time. Nobody gets to keep it busy, also not with their own. */
const limitRight = ({ id, name }: Person) =>
  limitPerMinute("password", `right ${id}`, MAX_RIGHT_PER_MINUTE, `all right, for ${name}`);

const totalOf = ({ id, name }: Person): Counted => ({ key: `password ${id}`, label: `for ${name}, where they signed in` });

/** Better Auth has to do it, or it doesn't tell the apps they were signed in to from there. */
async function endSessions(devices: Pick<Device, "id">[]) {
  const ids = JSON.stringify(devices.map(({ id }) => id));
  if (devices.length === 0) return;
  const tokens = db.query<{ token: string }, [string]>("select token from session where id in (select value from json_each(?))").all(ids);
  try {
    // As the address that those apps know the box by.
    const request = new Request(new URL("/auth", provider()?.address ?? "http://localhost"));
    const end = auth.api.endSessions as unknown as (input: { body: { tokens: string[] }; request: Request }) => Promise<unknown>;
    await end({ body: { tokens: tokens.map(({ token }) => token) }, request });
  } finally {
    // Whatever goes wrong with that.
    db.query("delete from session where id in (select value from json_each(?))").run(ids);
    endStreams();
  }
}

/** What apps got to act for someone, also when they only have a code for it yet. Not what they did with it. */
function endTokens(person: string) {
  db.transaction(() => {
    for (const table of ["oauthAccessToken", "oauthRefreshToken", "oauthConsent"]) db.query(`delete from ${table} where userId = ?`).run(person);
    db.query("delete from verification where json_valid(value) and json_extract(value, '$.userId') = ?").run(person);
  })();
}

/** The one way to end what someone has open, on all devices and in apps. */
async function endAccess(person: string) {
  endInvite(person);
  try {
    await endSessions(devicesOf(person));
  } finally {
    endTokens(person);
  }
}

/** Someone else may have the link: it was for who they were, and with the password they had. */
const endInvite = (person: string) => db.query("delete from erf_code where person = ?").run(person);

// When a last day passes, requests are refused at once: `isActive`. Only once that lasted a while is it for good: a clock
// that is wrong when the box starts is soon put right.
const CHECK_EVERY = 15_000;
const FOR_GOOD_AFTER = 10 * 60_000;
const passed = new Map<string, number>();

async function endPassed() {
  const now = performance.now();
  const people = allPeople();
  for (const id of passed.keys()) if (!people.some((person) => person.id === id && !isActive(person))) passed.delete(id);
  const left = db.query<{ found: number }, { id: string }>(
    "select exists(select 1 from session where userId = $id) or exists(select 1 from erf_code where person = $id) as found",
  );
  for (const person of people) {
    if (isActive(person)) continue;
    const since = passed.get(person.id) ?? now;
    passed.set(person.id, since);
    if (now - since < FOR_GOOD_AFTER || !left.get({ id: person.id })!.found) continue;
    await endAccess(person.id);
    console.log(`the last day of ${describe(person)} is over: signed out`);
  }
  // Also what a restart came in between of.
  for (const id of new Set(sshKeys().flatMap(({ person }) => person ?? []))) {
    // Not from `people`: someone may have changed them since.
    await keepKeys(id, now - (passed.get(id) ?? now) < FOR_GOOD_AFTER ? keysUntil(personById(id)) : 0);
  }
}
// Caught: a full disk is one, and an error in a timer would end the server, which people need to make space.
setInterval(() => void inTurn(endPassed).catch((error) => console.error("ending access:", error)), CHECK_EVERY);

/** Of apps that nobody is connected to anymore. */
export function dropLooseTokens() {
  db.run(`delete from oauthRefreshToken where clientId in (select clientId from oauthClient where skipConsent is not 1)
    and not exists (select 1 from oauthConsent consent where consent.clientId = oauthRefreshToken.clientId and consent.userId = oauthRefreshToken.userId)`);
}

const MAX_UNUSED = 200;
/**
 * Apps that made themselves known, but that nobody ever connected: anyone can do that. One that was connected before stays:
 * it doesn't register again. A document is simply fetched again.
 */
function dropUnused(before: string) {
  const unused = `skipConsent is not 1 and (clientDiscoveryId is not null or updatedAt = createdAt)
    and not exists (select 1 from oauthConsent consent where consent.clientId = oauthClient.clientId)`;
  db.query(
    `delete from oauthClient where ${unused} and (createdAt < ? or rowid not in (select rowid from oauthClient where ${unused} order by rowid desc limit ${MAX_UNUSED}))`,
  ).run(before);
}

/**
 * Better Auth leaves these. The refresh tokens of an app that keeps using them would work forever. Of each app's access
 * tokens the last one of a session stays, and doesn't go along with a refresh token: Better Auth goes by them when it tells
 * apps that someone signed out.
 */
function cleanUp() {
  const at = (days: number) => new Date(Date.now() - days * DAY * 1000).toISOString();
  const [now, first] = [at(0), at(REFRESH_DAYS)];
  const ended = "expiresAt < $now or authTime < $first";
  db.transaction(() => {
    db.query(`update oauthAccessToken set refreshId = null where refreshId in (select id from oauthRefreshToken where ${ended})`).run({ now, first });
    db.query(`delete from oauthRefreshToken where ${ended}`).run({ now, first });
    db.query(
      `delete from oauthAccessToken where expiresAt < ? and rowid not in (
         select max(rowid) from oauthAccessToken where sessionId is not null group by clientId, sessionId)`,
    ).run(now);
    for (const table of ["verification", "oauthClientAssertion"]) db.query(`delete from ${table} where expiresAt < ?`).run(now);
    dropLooseTokens();
    dropUnused(at(1));
  })();
}
const cleanUpSafely = () => {
  try {
    cleanUp();
  } catch (error) {
    console.error("cleaning up:", error);
  }
};
cleanUpSafely();
setInterval(cleanUpSafely, 3_600_000);

export async function signOut(caller: Caller, secure: boolean): Promise<Pick<SignedIn, "cookies">> {
  if (caller !== "root") {
    await endSessions([caller.device]);
    console.log(`${nameOf(caller)} signed out`);
  }
  return { cookies: noCookies(secure) };
}

/** In turn. Resolves when `password` is theirs. */
async function checkOwn({ person }: Visitor, password: unknown, wasRight: () => void) {
  const account = await internalAdapter.findCredentialAccount(person.id);
  const isRight = account?.password && (await hashing.verify({ hash: account.password, password: textOf(password) }));
  if (!isRight) throw new Refused(403, "That is not your password", "wrong-password");
  wasRight();
  countInMinute(`right ${person.id}`);
}

function countOwn({ person, device }: Visitor) {
  limitRight(person);
  const counted: Counted = { key: `device ${device.id}`, label: `for ${person.name}, who is signed in` };
  return countTry("password", [counted], counted, totalOf(person));
}

/** For after waiting: they may have been signed out in the meantime, or be someone who may do less. */
export function refuseIfEnded(caller: Caller, permission?: Permission) {
  if (caller === "root") return;
  const person = personById(caller.person.id);
  if (!deviceById(caller.device.id) || !person || !isActive(person)) throw new Refused(401, "this device is not signed in");
  if (permission && !permissionsOf(person).includes(permission)) throw new Refused(403, "You can’t do that here. Ask an Admin");
}

/** Signs this device in anew, too: someone may have a copy of its cookies, and be signed in to apps with them. */
export async function changePassword(caller: Visitor, body: Record<string, unknown>, place: Place): Promise<SignedIn> {
  const { person, device } = caller;
  const password = parsePassword(body.password);
  const wasRight = countOwn(caller);
  return inTurn(async () => {
    await checkOwn(caller, body.current, wasRight);
    const hash = await hashing.hash(password);
    refuseIfEnded(caller);
    await internalAdapter.updatePassword(person.id, hash);
    await endAccess(person.id);
    console.log(`${nameOf(caller)} changed their password`);
    return signInWith(person.id, password, device.name, place);
  });
}

// Whoever has a copy of someone's cookie could otherwise make themselves an Admin for good. The box keeps only hashes, and
// only as long as it runs. The page doesn't keep it in a cookie, as apps would see that as well.
const proofs = new Map<string, { hash: string; until: number; isTyped: boolean }>();

/** `isTyped`: with the password, not a passkey. */
function proofFor(device: string, isTyped = true): Proof {
  const [proof, now] = [newToken(), performance.now()];
  for (const [id, { until }] of proofs) if (until < now) proofs.delete(id);
  proofs.set(device, { hash: hashOf(proof), until: now + PROOF_SECONDS * 1000, isTyped });
  return { proof, seconds: PROOF_SECONDS };
}

export async function confirm(caller: Visitor, body: Record<string, unknown>): Promise<Proof> {
  const wasRight = countOwn(caller);
  return inTurn(async () => {
    await checkOwn(caller, body.password, wasRight);
    refuseIfEnded(caller);
    return proofFor(caller.device.id);
  });
}

/** Whether the page asked for the password or a passkey in the last minutes, or for some things in the last `seconds`. */
export function isConfirmed(caller: Caller, request: Request, seconds = PROOF_SECONDS, needsTyped = false) {
  if (caller === "root") return true;
  const known = proofs.get(caller.device.id);
  const isRecent = known !== undefined && known.until - (PROOF_SECONDS - seconds) * 1000 > performance.now();
  return isRecent && (known.isTyped || !needsTyped) && known.hash === hashOf(request.headers.get(PROOF_HEADER) ?? "");
}

// --- passkeys ---

const PASSKEY_DOMAIN = "passkey-domain";
const passkeyDomain = () => db.query<{ value: string }, [string]>("select value from erf_setting where name = ?").get(PASSKEY_DOMAIN)?.value;
const isIn = (address: string, domain: string) => address === domain || address.endsWith(`.${domain}`);
// They never work at another domain.
if (ADDRESS && passkeyDomain() && !isIn(ADDRESS, passkeyDomain()!)) {
  console.log(`the passkeys for ${passkeyDomain()} are gone: the address is ${ADDRESS}`);
  db.run("delete from passkey");
  db.query("delete from erf_setting where name = ?").run(PASSKEY_DOMAIN);
}

/** The whole domain, so that they also work at another name of the box in it. */
function domainNow() {
  const kept = passkeyDomain();
  if (kept) return kept;
  const info = addressInfo();
  // With a problem it can be a guess.
  if (info.state === "on" && info.domain === ADDRESS && (!info.problem || info.zone !== info.domain)) return info.zone;
  throw new Refused(503, "The box is still busy with its address. Try again in a few minutes");
}

const auths = new Map<string, typeof auth>();
function passkeyApi() {
  const domain = domainNow();
  const made = auths.get(domain) ?? authFor(domain);
  auths.set(domain, made);
  return made.api;
}

/** Better Auth wants it in a cookie; here the page keeps it, as apps at the same address could see or plant one. */
const CHALLENGE_COOKIE = `${authCookies.sessionToken.name.split(".")[0]}.better-auth-passkey`;
const MAX_CHALLENGES = 60;

async function passkeyHeaders(device: string | null, challenge?: unknown) {
  // Or another cookie could come after it.
  const kept = challenge === undefined ? [] : [`${CHALLENGE_COOKIE}=${textOf(challenge).replace(/[^\w.%-]/g, "")}`];
  const session = device && (await sessionCookieOf(device));
  return new Headers({ cookie: [...kept, ...(session ? [session] : [])].join("; ") });
}

const started = <T>({ headers, response }: { headers: Headers; response: T }) => {
  const cookie = headers.getSetCookie().find((one) => one.startsWith(`${CHALLENGE_COOKIE}=`))!;
  return { options: response, challenge: cookie.slice(CHALLENGE_COOKIE.length + 1).split(";")[0]! };
};

async function orRefused<T>(work: Promise<T>) {
  try {
    return await work;
  } catch (error) {
    if (error instanceof APIError && error.statusCode < 500) throw new Refused(403, "That passkey doesn’t work here", "passkey-refused");
    throw error;
  }
}

/** Each is kept for five minutes, so not as many as someone likes. */
function limitChallenges(address: string) {
  const key = `challenge ${address}`;
  limitPerMinute("passkey", key, MAX_CHALLENGES, `at ${address}`);
  countInMinute(key);
}

/** For signing in, or for `caller` to show that it is them. */
export async function askPasskey(caller: Caller | undefined, address: string): Promise<PasskeyStart> {
  limitChallenges(address);
  const headers = await passkeyHeaders(caller && caller !== "root" ? caller.device.id : null);
  return started(await passkeyApi().generatePasskeyAuthenticationOptions({ headers, returnHeaders: true }));
}

/** In turn. Resolves to who it is, and a new session of theirs. */
async function checkPasskey({ response, challenge }: Record<string, unknown>) {
  const answer = (response ?? {}) as Record<string, unknown>;
  if (textOf(answer.id) === "") throw new Refused(400, "That passkey doesn’t work here", "passkey-refused");
  const headers = await passkeyHeaders(null, challenge);
  const { session, user } = await orRefused(passkeyApi().verifyPasskeyAuthentication({ body: { response: answer as never }, headers }));
  return { token: session.token, person: personById(user.id)! };
}

/** Doesn't count as a try, and never has to wait for those of others: it can't be guessed. */
export async function signInWithPasskey(body: Record<string, unknown>, place: Place): Promise<SignedIn> {
  const deviceName = parseName(body.device);
  return inTurn(async () => {
    const { token, person } = await checkPasskey(body);
    return enter(token, person, deviceName, place, false);
  });
}

export const confirmWithPasskey = (caller: Visitor, body: Record<string, unknown>): Promise<Proof> =>
  inTurn(async () => {
    const { token, person } = await checkPasskey(body);
    dropSession(token);
    if (person.id !== caller.person.id) throw new Refused(403, "That is someone else’s passkey", "passkey-refused");
    refuseIfEnded(caller);
    return proofFor(caller.device.id, false);
  });

export async function startPasskey(caller: Visitor): Promise<PasskeyStart> {
  limitChallenges(`device ${caller.device.id}`);
  const { name } = caller.person;
  const headers = await passkeyHeaders(caller.device.id);
  const { options, challenge } = started(
    await orRefused(passkeyApi().generatePasskeyRegistrationOptions({ headers, query: { name }, returnHeaders: true })),
  );
  // Better Auth puts the address there that it made up.
  return { options: { ...options, user: { ...options.user, displayName: name } }, challenge };
}

export const addPasskey = (caller: Visitor, body: Record<string, unknown>) =>
  inTurn(async () => {
    refuseIfEnded(caller);
    const [name, domain] = [parseName(body.name), domainNow()];
    const headers = await passkeyHeaders(caller.device.id, body.challenge);
    await orRefused(passkeyApi().verifyPasskeyRegistration({ body: { response: body.response, name }, headers }));
    db.query("insert or ignore into erf_setting values (?, ?)").run(PASSKEY_DOMAIN, domain);
    console.log(`${nameOf(caller)} added the passkey ${name}`);
    note(byOf(caller), { what: "passkey-add", passkey: name });
  });

/** Whether anyone can sign in with one here. */
export const hasPasskeys = () =>
  ADDRESS !== undefined && db.query<{ found: number }, []>("select exists(select 1 from passkey) as found").get()!.found === 1;

export const listPasskeys = (person: string) =>
  db.query<Passkey, [string]>("select id, name, unixepoch(createdAt) as added from passkey where userId = ? order by rowid").all(person);

export function renamePasskey(id: string, name: string, caller: Visitor) {
  const done = db.query("update passkey set name = ? where id = ? and userId = ?").run(name, id, caller.person.id);
  if (done.changes === 0) throw new Refused(404, "That passkey was already removed");
}

export function dropPasskey(person: string, id: string, by: By) {
  const gone = db.query<{ name: string }, [string, string]>("delete from passkey where id = ? and userId = ? returning name").get(id, person);
  if (!gone) throw new Refused(404, "That passkey was already removed");
  console.log(`the passkey ${gone.name} of ${personById(person)?.name} was removed`);
  note(by, { what: "passkey-remove", passkey: gone.name });
}

// --- signing in to apps; see oauth.ts ---

const SESSION_COOKIE = authCookies.sessionToken.name;

/** For a request to Better Auth, or null if that device was signed out. */
async function sessionCookieOf(device: string) {
  const session = db.query<{ token: string }, [string]>("select token from session where id = ?").get(device);
  return session && `${SESSION_COOKIE}=${encodeURIComponent(`${session.token}.${await makeSignature(session.token, SECRET)}`)}`;
}

/** Where Better Auth sends someone who is on the dashboard's page. `original`: the page's request. */
export async function answerAs({ device }: Visitor, path: string, original: Request, body?: unknown): Promise<{ url: string }> {
  const { origin } = new URL(original.url);
  const headers = { accept: "application/json", "content-type": "application/json", origin, cookie: (await sessionCookieOf(device.id)) ?? "" };
  const answer = await auth.handler(new Request(`${origin}${path}`, body === undefined ? { headers } : { method: "POST", headers, body: JSON.stringify(body) }));
  const { url } = (await answer.json().catch(() => ({}))) as { url?: unknown };
  if (!answer.ok || typeof url !== "string") throw new Refused(400, "That took too long, or the app asked in a wrong way. Start again in the app", "app-request-refused");
  return { url };
}

/** Whether someone is signed in on this browser, for apps. */
export const isVisitor = (request: Request) => findVisitor(cookiesOf(request, APP_COOKIE).map(hashOf)) !== undefined;

/**
 * Better Auth's answer to a request at /auth, from who is signed in on this browser. Its own cookie for that stays in the
 * box: it is readable in the database, and never changes. `isStrict`: not when today's new cookie is due, as only the
 * dashboard's page can get that.
 */
export async function askBetterAuth(request: Request, original: Request, isStrict: boolean, secure: boolean): Promise<Response> {
  const found = findVisitor(cookiesOf(original, APP_COOKIE).map(hashOf));
  const session = found && !(isStrict && found.isDue) ? await sessionCookieOf(found.device.id) : null;
  // The one that asks whether to sign out is its own as well.
  const cookies = (original.headers.get("cookie") ?? "").split(";").filter((pair) => pair.trim().startsWith(`${SESSION_COOKIE}.`));
  if (session) cookies.push(session);
  if (cookies.length > 0) request.headers.set("cookie", cookies.join("; "));

  const answered = await auth.handler(request);
  const response = new Response(answered.body, answered);
  response.headers.delete("set-cookie");
  for (const cookie of answered.headers.getSetCookie()) {
    if (cookie.startsWith(`${SESSION_COOKIE}.`)) response.headers.append("set-cookie", secure ? `${cookie}; Secure` : cookie);
  }
  if (session && !deviceById(found!.device.id)) {
    console.log(`${found!.person.name} (device ${found!.device.id}) signed out from an app`);
    endStreams();
    for (const cookie of noCookies(secure)) response.headers.append("set-cookie", cookie);
  }
  return response;
}

/**
 * What an app asked, for someone who is signed in now. `query` is as Better Auth sent them to the page with it. An app can
 * want the password again: then signing in has to come after that.
 */
export function continuing({ device }: Visitor, query: unknown) {
  const params = new URLSearchParams(textOf(query));
  const asked = Number(params.get("ba_iat"));
  // Not `added`: in whole seconds, one from just before would do.
  const signedIn = Date.parse(db.query<{ createdAt: string }, [string]>("select createdAt from session where id = ?").get(device.id)!.createdAt);
  const isFresh = asked > 0 && signedIn >= asked;
  const prompt = (params.get("prompt") ?? "").split(" ").filter((one) => one !== "");
  const maxAge = params.get("max_age");
  const wantsPassword = prompt.includes("login") || (maxAge !== null && seconds() - device.added > Number(maxAge));
  if (wantsPassword && !isFresh) throw new Refused(403, "Type your password first", "password-needed");

  for (const name of ["sig", "exp", ...[...params.keys()].filter((key) => key.startsWith("ba_"))]) params.delete(name);
  if (isFresh) {
    params.delete("max_age");
    const others = prompt.filter((one) => one !== "login");
    if (others.length > 0) params.set("prompt", others.join(" "));
    else params.delete("prompt");
  }
  return params;
}

/** For the next app, without coming to the page first. */
export function appCookieFor({ device }: Visitor, request: Request, secure: boolean) {
  const token = cookiesOf(request, COOKIE).find((value) => [device.hash, device.previous].includes(hashOf(hashOf(value))));
  return token ? [appCookie(token, secure)] : [];
}

// --- codes and invites ---

/** Replaces the previous one. `person`: null for a claim code. */
function addCode(person: string | null, hours: number): Invite {
  const { code, hash } = newCode();
  const until = seconds() + Math.round(hours * 3600);
  db.transaction(() => {
    db.query("delete from erf_code where person is ? or expires < ?").run(person, seconds());
    db.query("insert into erf_code values (?, ?, ?)").run(hash, person, until);
  })();
  return { code, until };
}

/** Makes one more Admin, for when all of them are locked out. */
export function claimCode(hours: number): Invite {
  console.log(`new claim code, for ${hours} h`);
  return addCode(null, hours);
}

/** Also for a forgotten password: the old one works until this is used. */
export function invite(id: string, by: Caller): Invite {
  const person = personById(id);
  if (!person) throw new Refused(404, "That person was already removed");
  console.log(`${nameOf(by)} made an invite link for ${describe(person)}`);
  note(byOf(by), { what: "person-invite", person: person.name });
  return addCode(id, INVITE_HOURS);
}

/** For one that got into the wrong hands. Without asking for the password: it only takes away. */
export function withdrawInvite(id: string, by: Caller) {
  const person = personById(id);
  if (!person || endInvite(id).changes === 0) throw new Refused(404, "There is no invite link to withdraw");
  console.log(`${nameOf(by)} withdrew the invite link of ${describe(person)}`);
  note(byOf(by), { what: "person-withdraw", person: person.name });
}

const FIRST_CODE = "first-code";

/**
 * For the first visit, while there is nobody. Readable, as the box shows it at each start; without an end, so longer than
 * the others.
 */
export function firstCode() {
  if (allPeople().length > 0) return null;
  db.query("insert or ignore into erf_setting values (?, ?)").run(FIRST_CODE, newCode(5).code);
  return db.query<{ value: string }, [string]>("select value from erf_setting where name = ?").get(FIRST_CODE)!.value;
}

function logFirstCode() {
  const code = firstCode();
  if (code !== null) console.log(`Nobody uses this box yet. Code for the first visit: ${code}`);
}
logFirstCode();

function findCode(typed: unknown) {
  const first = firstCode();
  if (first !== null && hashOfTyped(typed) === hashOfTyped(first)) return { hash: hashOfTyped(first), person: null };
  const code = db
    .query<{ hash: string; person: string | null }, [string, number]>("select hash, person from erf_code where hash = ? and expires >= ?")
    .get(hashOfTyped(typed), seconds());
  if (!code) throw new Refused(403, "That code doesn’t work. A code works once, and only for a while", "code-refused");
  const person = code.person === null ? null : personById(code.person);
  return { ...code, person };
}

const countCode = (address: string) => countTry("code", [{ key: `address ${address}`, label: `at ${address}` }]);

/** Whose invite it is, or null for one that makes an Admin. Doesn't use it up. */
export function lookAtCode(typed: unknown, address: string) {
  const wasRight = countCode(address);
  const { person } = findCode(typed);
  wasRight();
  return { person: person?.name ?? null };
}

/** In one go, also for a power cut: a box with someone on it who has no password lets nobody in. */
const addAdmin = db.transaction((name: string, password: string) => {
  const [id, now] = [crypto.randomUUID(), new Date().toISOString()];
  db.query(
    `insert into user (id, name, displayUsername, username, email, emailVerified, role, createdAt, updatedAt)
     values (?, ?, ?, ?, ?, 1, 'admin', ?, ?)`,
  ).run(id, name, name, normalize(name), newEmail(), now, now);
  db.query(
    `insert into account (id, accountId, providerId, userId, password, createdAt, updatedAt)
     values (?, ?, 'credential', ?, ?, ?, ?)`,
  ).run(crypto.randomUUID(), id, id, password, now, now);
  db.run("delete from erf_code where person is null");
  db.query("delete from erf_setting where name = ?").run(FIRST_CODE);
  return id;
});

/** Sets the password and signs them in. */
export async function useCode(body: Record<string, unknown>, place: Place): Promise<SignedIn> {
  const wasRight = countCode(place.address);
  findCode(body.code);
  wasRight();
  const [password, deviceName] = [parsePassword(body.password), parseName(body.device)];
  return inTurn(async () => {
    const hash = await hashing.hash(password);
    // Another request may have used it while this waited.
    const { person, hash: code } = findCode(body.code);
    if (person && !isActive(person)) throw new Refused(403, "Your access to this box has ended. Ask an Admin", "access-ended");
    const name = person?.name ?? parseName(body.name);
    if (!person) refuseIfTaken(name);
    const id = person?.id ?? addAdmin(name, hash);
    db.query("delete from erf_code where hash = ?").run(code);
    if (person?.hasPassword) await internalAdapter.updatePassword(id, hash);
    else if (person) await internalAdapter.linkAccount({ userId: id, providerId: "credential", accountId: id, password: hash });
    // Whoever knew the old one is out as well, also with a passkey that they added.
    for (const { id: key } of listPasskeys(id)) dropPasskey(id, key, { id, name });
    await endAccess(id);
    console.log(`${name} chose a password with a code`);
    note({ id, name }, { what: person ? "sign-in" : "claim", device: deviceName });
    return signInWith(id, password, deviceName, place);
  });
}

// --- people ---

type Details = Pick<Person, "name" | "role" | "expiresAt" | "isSupport">;

const describe = ({ name, role, expiresAt, isSupport }: Details) =>
  `${name} (${role}${isSupport ? ", support" : ""}${expiresAt === null ? "" : `, until ${new Date(expiresAt * 1000).toISOString()}`})`;

/** By name is how people sign in, and tell who someone is. */
function refuseIfTaken(name: string, except?: string) {
  const other = personNamed(name);
  if (other && other.id !== except) throw new Refused(409, `There is already someone called ${other.name}`, "name-taken");
}

function parseDetails({ name, role, expiresAt, isSupport }: Record<string, unknown>, before: Omit<Details, "name">): Details {
  const parsed = {
    name: parseName(name),
    role: role === undefined ? before.role : textOf(role),
    expiresAt: expiresAt === undefined ? before.expiresAt : (expiresAt as number | null),
    isSupport: isSupport === undefined ? before.isSupport : Number(isSupport === true),
  };
  if (!Object.hasOwn(ROLES, parsed.role)) throw new Refused(400, `A role is one of ${Object.keys(ROLES).join(", ")}`);
  const isDate = Number.isSafeInteger(parsed.expiresAt) && !Number.isNaN(new Date(parsed.expiresAt! * 1000).getTime());
  if (parsed.expiresAt !== null && !isDate) throw new Refused(400, "That is not a day");
  return parsed;
}

/** Better Auth wants an address, and apps will ask for one. This one can't exist. */
const newEmail = () => `${crypto.randomUUID()}@people.invalid`;

/** Resolves to the id. */
async function create({ name, role, expiresAt, isSupport }: Details) {
  return (await internalAdapter.createUser(
    { name, email: newEmail(), emailVerified: true, username: name, role, endsAt: expiresAt, support: isSupport === 1 },
    { method: "admin" },
  )).id;
}

export function listPeople(caller: Caller): PersonInfo[] {
  const invites = new Map(
    db.query<{ person: string; expires: number }, [number]>("select person, expires from erf_code where expires >= ?").all(seconds()).map((code) => [code.person, code.expires]),
  );
  return allPeople().map((person) => ({
    ...person,
    isSupport: person.isSupport === 1,
    hasPassword: person.hasPassword === 1,
    hasPasskey: person.hasPasskey === 1,
    invite: invites.get(person.id) ?? null,
    isMe: caller !== "root" && person.id === caller.person.id,
  }));
}

export const addPerson = (body: Record<string, unknown>, by: Caller): Promise<Invite & { id: string }> =>
  inTurn(async () => {
    refuseIfEnded(by, "people.manage");
    const details = parseDetails(body, { role: "member", expiresAt: null, isSupport: 0 });
    if (details.expiresAt !== null && details.expiresAt <= seconds()) throw new Refused(400, "That day is over");
    refuseIfTaken(details.name);
    const id = await create(details);
    console.log(`${nameOf(by)} added ${describe(details)}`);
    note(byOf(by), { what: "person-add", person: details.name, role: details.role });
    return { id, ...addCode(id, INVITE_HOURS) };
  });

function checkChange(id: string, body: Record<string, unknown> | null, by: Caller) {
  const person = personById(id);
  if (!person) throw new Refused(404, "That person was already removed");
  const changed: Person | null = body && { ...person, ...parseDetails({ name: person.name, ...body }, person) };
  if (changed) refuseIfTaken(changed.name, id);
  const after = allPeople().flatMap((other) => (other.id !== id ? [other] : changed ? [changed] : []));
  const isKeeper = (other: Person) => other.hasPassword === 1 && other.expiresAt === null && permissionsOf(other).includes("people.manage");
  // Root can leave a box without one. Then people can still change their own name.
  if (by !== "root" && allPeople().some(isKeeper) && !after.some(isKeeper)) {
    throw new Refused(409, "Someone else has to be an Admin first, without a last day and with a password", "last-admin");
  }
  return { person, changed };
}

/**
 * `body`: null to remove them. All that counts is done before anything else gets a turn; what comes after that only tidies
 * up and tells apps.
 */
export async function changePerson(id: string, body: Record<string, unknown> | null, by: Caller, needs: Permission = "people.manage") {
  await keepKeys(id, keysUntil(checkChange(id, body, by).changed));
  // Again: that took a while.
  refuseIfEnded(by, needs);
  const { person, changed } = checkChange(id, body, by);
  const { name, role, expiresAt, isSupport } = changed ?? { ...person, expiresAt: LONG_OVER };
  db.query("update user set name = ?, displayUsername = ?, username = ?, role = ?, endsAt = ?, support = ?, updatedAt = ? where id = ?").run(
    name,
    name,
    normalize(name),
    role,
    expiresAt,
    isSupport,
    new Date().toISOString(),
    id,
  );
  console.log(`${nameOf(by)} ${changed ? "changed" : "removed"} ${describe(person)}${changed ? ` to ${describe(changed)}` : ""}`);
  if (!changed) note(byOf(by), { what: "person-remove", person: person.name });
  else if (name !== person.name || role !== person.role || expiresAt !== person.expiresAt || isSupport !== person.isSupport) {
    note(byOf(by), {
      what: "person-change",
      person: person.name,
      ...(name !== person.name && { name }),
      ...(role !== person.role && { role }),
      ...(expiresAt !== person.expiresAt && { expiresAt }),
      ...(isSupport !== person.isSupport && { isSupport: isSupport === 1 }),
    });
  }
  // Also when their time was over until now, and `endPassed` didn't get to it.
  const isOver = !changed || !isActive(changed) || !isActive(person);
  // Apps only hear about another role when people sign in again.
  if (isOver || changed.role !== person.role) await endAccess(id);
  if (!changed) db.query("delete from user where id = ?").run(id);
}

/** On Home: ids, as BoxInfo has them. In their own row, so it goes when they do. */
export function appOrderOf({ person }: Visitor): string[] | undefined {
  const kept = db.query<{ appOrder: string | null }, [string]>("select appOrder from user where id = ?").get(person.id)?.appOrder;
  return kept ? JSON.parse(kept) : undefined;
}

/** `known`: the apps that the box has. */
export function changeAppOrder({ person }: Visitor, order: unknown, known: string[]) {
  const isOrder = Array.isArray(order) && order.length <= known.length && new Set(order).size === order.length && order.every((id) => known.includes(id));
  if (!isOrder) throw new Refused(400, "That is not an order of the apps here");
  db.query("update user set appOrder = ? where id = ?").run(JSON.stringify(order), person.id);
}

/** Everything stays as it is: who they are is their id. */
export const changeOwnName = (caller: Visitor, body: Record<string, unknown>) =>
  changePerson(caller.person.id, { name: parseName(body.name) }, caller, "devices.own");

export async function removeAll() {
  for (const { person } of sshKeys()) if (person !== null) await keepKeys(person, 0);
  db.query("update user set endsAt = ?").run(LONG_OVER);
  for (const { id } of allPeople()) await endAccess(id);
  // For whoever gets the box next: no key that still signs, and no apps that know it. Apps need the old keys to believe that
  // people signed out. And the names that apps heard stay, like what is in those apps: a new Ann would see it, or be refused.
  db.transaction(() => {
    for (const table of ["erf_code", "user", "oauthClient", "verification"]) db.run(`delete from ${table}`);
    db.query("update jwks set expiresAt = $now where expiresAt is null or expiresAt > $now").run({ now: new Date().toISOString() });
    db.query("delete from erf_setting where name in (?, ?, ?)").run(FIRST_CODE, PASSKEY_DOMAIN, BOX_NAME);
  })();
  fs.rmSync(COPY, { force: true });
  forgetTries();
  console.log("removed all people, their devices and codes");
  logFirstCode();
}

// --- SSH keys ---

const mayHaveKeys = (person: Person | null | undefined): person is Person => !!person && permissionsOf(person).includes("people.manage");
/** 0: they can't have any. */
const keysUntil = (person: Person | null | undefined) => (mayHaveKeys(person) ? person.expiresAt : 0);

export const listSshKeys = (): SshKey[] => sshKeys().map(({ id, person, name, added }) => ({ id, person, name, added }));

export const addSshKey = (id: string, body: Record<string, unknown>, by: Caller) =>
  inTurn(async () => {
    refuseIfEnded(by, "people.manage");
    const person = personById(id);
    if (!mayHaveKeys(person) || !isActive(person)) throw new Refused(409, "Only an Admin can have an SSH key");
    const key = parseKey(textOf(body.key));
    if (!key) throw new Refused(400, "That is not one public SSH key", "key-refused");
    if (sshKeys().some((one) => one.id === key.id)) throw new Refused(409, "That key is already on the box", "key-known");
    const { name } = person;
    const isDone = await askSsh({ do: "add", person: { id, name }, until: person.expiresAt, key: `${key.type} ${key.blob} ${key.name}`, by: byOf(by) });
    if (!isDone) throw new Refused(400, "The box does not take that key. Use another one", "key-refused");
    console.log(`${nameOf(by)} added the SSH key ${key.name} for ${name}`);
    // They may have been removed meanwhile.
    await keepKeys(id, keysUntil(personById(id)));
  });

export async function removeSshKey(id: string, by: Caller) {
  const key = sshKeys().find((one) => one.id === id);
  const person = key?.person ? (personById(key.person)?.name ?? "") : "";
  if (!key) throw new Refused(404, "That key was already removed");
  if (!(await askSsh({ do: "remove", id, person, by: byOf(by) }))) throw new Refused(500, "The box did not remove that key", "key-stays");
  console.log(`${nameOf(by)} removed the SSH key ${key.name}`);
}

const NEWS_DAYS = 3;
/** Nobody can put it away: whoever added it could do that before the others saw it. */
export function sshNotices(): Notice[] {
  try {
    return sshKeys()
      .filter(({ added }) => added !== null && added > seconds() - NEWS_DAYS * DAY)
      .map(({ id, person, name, added }) => ({ kind: "ssh-key", id: `ssh-${id}`, level: "info", since: added, canDismiss: false, person: personById(person!)?.name ?? "", key: name }));
  } catch (error) {
    console.error("reading the SSH keys:", error);
    return [];
  }
}

// --- signed-in devices ---

type Owned = Pick<Device, "person">;

export const maySee = (caller: Caller, device: Owned) =>
  mayDo(caller, "devices.manage") || (caller !== "root" && device.person === caller.person.id);

/** Who manages devices but not people can't sign out those who do. */
export function mayChange(caller: Caller, device: Owned) {
  if (mayDo(caller, "people.manage") || (caller !== "root" && device.person === caller.person.id)) return true;
  const role = personById(device.person)?.role ?? "";
  return mayDo(caller, "devices.manage") && !ROLES[role]?.includes("people.manage");
}

export const listDevices = (caller: Caller): DeviceInfo[] =>
  allDevices()
    .filter((device) => maySee(caller, device))
    .map((device) => {
      const { id, name, person, added, used } = device;
      const current = caller !== "root" && id === caller.device.id;
      return { id, name, person, personName: personById(person)?.name ?? "", added, used, current, canChange: mayChange(caller, device) };
    });

function findDevice(id: string, by: Caller) {
  const device = deviceById(id);
  if (!device || !maySee(by, device)) throw new Refused(404, "That device was already signed out");
  if (!mayChange(by, device)) throw new Refused(403, "Only an Admin can change that device");
  return device;
}

export function renameDevice(id: string, name: string, by: Caller) {
  const before = findDevice(id, by).name;
  db.query("update session set deviceName = ? where id = ?").run(name, id);
  console.log(`${nameOf(by)} renamed device ${id} from ${before} to ${name}`);
}

export async function removeDevice(id: string, by: Caller) {
  const device = findDevice(id, by);
  const { name, person } = device;
  await endSessions([device]);
  console.log(`${nameOf(by)} signed out device ${id} (${name}) of ${personById(person)?.name}`);
}
