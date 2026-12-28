// Access from outside through Tailscale or WireGuard, see modules/remote.nix. As root: `remote.ts ask` does what the
// dashboard asks for, `remote.ts watch` signs the box in to Tailscale and writes down how that goes, and `remote.ts up` starts
// WireGuard. The dashboard only reads.
import { execFile, execFileSync } from "node:child_process";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { createSocket } from "node:dgram";
import * as fs from "node:fs";
import { isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { isClockSet } from "./backup-api.ts";
import { claimedBy, record } from "./changes.ts";
import { Refused } from "./codes.ts";
import { askOver, readJson, write } from "./lib.ts";
import type { AddressInfo, By, Notice, PersonInfo, RemoteDeviceAdded, RemoteInfo } from "./request.ts";

/** Only there while it is on. */
const ON = "/var/lib/erf/remote.json";
const STATE = "/var/lib/erf/remote";
const NOW = "/run/erf/remote.json";
const SOCKET = "/run/erf-remote/socket";
const DAY = 86_400;
const EVERY = 2000;
/**
 * Milliseconds without a link before asking for one, as when the sign-in has ended. Right after someone used it there is none
 * either, for about a second: asking then would undo that.
 */
const PATIENCE = 10_000;

/** What it knew last, for when it can't connect. `by`: who asked for it last. */
type Kept = { by: By; account?: string; address?: string; ends?: number | null; own?: Own };
/** The address with HTTPS, and the way there that the box asks Tailscale for. */
type Own = { address: string; route: string };
/** Of Tailscale's own, what is used here. */
type Status = {
  BackendState: string;
  AuthURL: string;
  Self?: { UserID: number; DNSName: string; Online: boolean; KeyExpiry?: string; TailscaleIPs?: string[]; AllowedIPs?: string[] };
  User?: Record<string, { LoginName: string }>;
  CurrentTailnet?: { MagicDNSEnabled: boolean };
};

const run = promisify(execFile);
const tailscale = (...args: string[]) => run("tailscale", [`--socket=${SOCKET}`, ...args], { timeout: 20_000 });

function readIfThere<T>(path: string): T | null {
  try {
    return readJson<T>(path);
  } catch {
    return null;
  }
}

/**
 * The box's address with HTTPS leads to where it is at home, so devices elsewhere need a way there: to the box alone. As it is
 * now when that isn't known, as just after a start.
 */
function ownNow(kept: Kept | null): Own | undefined {
  const info = readIfThere<AddressInfo>("/run/erf/address.json");
  if (info?.state === "on" && info.ip) return { address: info.domain, route: `${info.ip}/32` };
  return info || readJson<{ address?: string | null }>("/etc/erf/apps.json").address == null ? undefined : kept?.own;
}

/** Ends without waiting for someone to open the link: tailscaled does that. */
const signIn = (...more: string[]) =>
  // --reset: everything that is not here is off, such as routes and an exit node.
  tailscale("up", "--reset", "--netfilter-mode=off", "--accept-dns=false", "--accept-routes=false", "--timeout=5s", `--hostname=${process.env.ERF_NAME}`, `--login-server=${process.env.ERF_SERVER}`, `--advertise-routes=${ownNow(readIfThere<Kept>(ON))?.route ?? ""}`, ...more).catch(() => {});

export function infoOf({ BackendState, AuthURL, Self, User, CurrentTailnet }: Status, kept: Kept): { info: RemoteInfo; kept: Kept } {
  const link = AuthURL.startsWith("https://") ? AuthURL : null;
  if (BackendState === "NeedsLogin") return { info: { state: "waiting", link }, kept };
  // Someone with that setting in their account has to let each new device in.
  if (BackendState === "NeedsMachineAuth") return { info: { state: "waiting", link: "https://console.tailscale.com/admin/machines" }, kept };
  const account = Self && User?.[Self.UserID]?.LoginName;
  const isKnown = BackendState === "Running" && account !== undefined;
  const now: Kept = isKnown
    ? {
        ...kept,
        account,
        address: (CurrentTailnet?.MagicDNSEnabled && Self!.DNSName.replace(/\.$/, "")) || Self!.TailscaleIPs?.[0] || "",
        ends: Self!.KeyExpiry ? Math.floor(Date.parse(Self!.KeyExpiry) / 1000) : null,
      }
    : kept;
  if (!now.account || !now.address) return { info: { state: "waiting", link }, kept: now };
  return {
    info: {
      state: "on",
      account: now.account,
      address: now.address,
      isConnected: isKnown && Self!.Online,
      ends: now.ends ?? null,
      link,
      ...(now.own && { own: { address: now.own.address, isLed: Self?.AllowedIPs?.includes(now.own.route) ?? false } }),
    },
    kept: now,
  };
}

async function look(before: string, asked: { at: number }): Promise<string> {
  const answer = await fetch("http://local-tailscaled.sock/localapi/v0/status", { unix: SOCKET, signal: AbortSignal.timeout(5000) });
  const status = (await answer.json()) as Status;
  if (status.BackendState !== "NeedsLogin" || status.AuthURL) asked.at = performance.now();
  else if (performance.now() - asked.at > PATIENCE) {
    await signIn();
    asked.at = performance.now();
  }
  // Only now: someone may have asked to sign in again in the meantime.
  const kept = readIfThere<Kept>(ON);
  if (!kept) return before;
  const isRunning = status.BackendState === "Running";
  const own = isRunning ? ownNow(kept) : kept.own;
  if (own?.route !== kept.own?.route) await tailscale("set", `--advertise-routes=${own?.route ?? ""}`);
  const { info, kept: now } = infoOf(status, { ...kept, own });
  if (JSON.stringify(now) !== JSON.stringify(kept)) write(ON, now);
  if (now.account !== kept.account) record({ what: "remote-on", account: now.account!, by: now.by });
  const after = JSON.stringify(info);
  if (after !== before) write(NOW, info);
  return after;
}

async function watch() {
  const asked = { at: performance.now() };
  for (let last = ""; ; await sleep(EVERY)) {
    last = await look(last, asked).catch((error: unknown) => {
      console.error("asking tailscaled:", error);
      return last;
    });
  }
}

const forget = () => {
  for (const path of [STATE, NOW]) fs.rmSync(path, { recursive: true, force: true });
};

// --- WireGuard ---

/** Only there while it is on. Nothing in it is secret. */
const TUNNEL = "/var/lib/erf/wireguard.json";
/** For root only: the box's own key. */
const KEYS = "/var/lib/erf/wireguard";
const SEEN = "/run/erf/wireguard";
const { ERF_ADDRESS: ADDRESS = "", ERF_PORT: WG_PORT = "" } = process.env;

/** `number`: the last part of its address. `host`: where it looks for this home. */
type TunnelDevice = { id: string; person: string; name: string; publicKey: string; number: number; host: string };
/** `host`: the home's address on the internet, or a name for it; "" if nobody knows. */
type Tunnel = { publicKey: string; host: string; devices: TunnelDevice[] };

const isHost = (host: unknown): host is string =>
  typeof host === "string" && host.length <= 253 && (isIP(host) !== 0 || /^([a-z0-9-]{1,63}\.)+[a-z][a-z0-9-]{0,62}$/i.test(host));
const isText = (text: unknown): text is string => typeof text === "string" && text !== "" && text.length <= 64;
/** Of 32 bytes. */
const isKey = (key: unknown): key is string => typeof key === "string" && /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/.test(key);

const addressOf = (number: number) => ADDRESS.replace(/\d+$/, String(number));
/** Only what comes from its own address counts, so no device can pose as another. */
const peer = ({ publicKey, number }: TunnelDevice) => ["peer", publicKey, "allowed-ips", `${addressOf(number)}/32`];
const wg = (...args: string[]) => execFileSync("wg", ["set", "erf-remote", ...args]);

function newKeys() {
  const { publicKey, privateKey } = generateKeyPairSync("x25519");
  const last = (der: Buffer) => der.subarray(-32).toString("base64");
  return { publicKey: last(publicKey.export({ format: "der", type: "spki" })), privateKey: last(privateKey.export({ format: "der", type: "pkcs8" })) };
}

function up() {
  const { devices } = readJson<Tunnel>(TUNNEL);
  const ip = (...args: string[]) => execFileSync("ip", args);
  ip("link", "add", "erf-remote", "type", "wireguard");
  wg("listen-port", WG_PORT, "private-key", `${KEYS}/key`, ...devices.flatMap(peer));
  // Someone may have removed one since: see changeTunnel.
  const left = readJson<Tunnel>(TUNNEL).devices.map(({ id }) => id);
  for (const { id, publicKey } of devices) if (!left.includes(id)) wg("peer", publicKey, "remove");
  ip("address", "add", `${ADDRESS}/24`, "dev", "erf-remote");
  ip("link", "set", "erf-remote", "up");
}

async function turnOnTunnel(host: unknown, by: By) {
  const { publicKey, privateKey } = newKeys();
  fs.rmSync(KEYS, { recursive: true, force: true });
  fs.mkdirSync(KEYS, { mode: 0o700 });
  fs.writeFileSync(`${KEYS}/key`, `${privateKey}\n`, { mode: 0o600, flush: true });
  write(TUNNEL, { publicKey, host: isHost(host) ? host : "", devices: [] } satisfies Tunnel);
  await run("systemctl", ["start", "erf-wireguard.service"]);
  record({ what: "wireguard-on", by });
}

async function turnOffTunnel(by: By) {
  fs.rmSync(TUNNEL, { force: true });
  await run("systemctl", ["stop", "erf-wireguard.service"]);
  fs.rmSync(KEYS, { recursive: true, force: true });
  record({ what: "remote-off", by });
}

/** Resolves to whether it did that. */
function changeTunnel(asked: string, { by, ...more }: Record<string, unknown>, tunnel: Tunnel): boolean {
  if (asked === "address" && isHost(more.host)) {
    write(TUNNEL, { ...tunnel, host: more.host } satisfies Tunnel);
    return true;
  }
  if (asked === "device-add") {
    const { id, person, name, publicKey } = more;
    const number = Array.from({ length: 253 }, (_, index) => index + 2).find((one) => !tunnel.devices.some((device) => device.number === one));
    if (!isText(id) || !isText(person) || !isText(name) || !isKey(publicKey) || number === undefined || !tunnel.host) return false;
    if (tunnel.devices.some((device) => device.id === id || device.publicKey === publicKey)) return false;
    const device = { id, person, name, publicKey, number, host: tunnel.host };
    write(TUNNEL, { ...tunnel, devices: [...tunnel.devices, device] } satisfies Tunnel);
    wg(...peer(device));
    record({ what: "wireguard-add", device: name, by: claimedBy(by) });
    return true;
  }
  const device = asked === "device-remove" && tunnel.devices.find(({ id }) => id === more.id);
  if (!device) return false;
  // First: `up` looks at the list once more after it let everyone in, so one of the two removes it.
  write(TUNNEL, { ...tunnel, devices: tunnel.devices.filter((one) => one !== device) } satisfies Tunnel);
  if (fs.existsSync("/sys/class/net/erf-remote")) wg("peer", device.publicKey, "remove");
  record({ what: "wireguard-remove", device: device.name, by: claimedBy(by) });
  return true;
}

// --- what the dashboard asks for ---

async function answer(line: string) {
  const [, asked = "", said = ""] = /^(\S*) ?(.*)$/s.exec(line) ?? [];
  const more = ((said && JSON.parse(said)) ?? {}) as Record<string, unknown>;
  const by = claimedBy(more.by);
  const [kept, tunnel] = [readIfThere<Kept>(ON), readIfThere<Tunnel>(TUNNEL)];
  if (tunnel) {
    if (asked === "off") await turnOffTunnel(by);
    else if (!changeTunnel(asked, more, tunnel)) return;
  } else if (asked === "wireguard" && !kept) {
    await turnOnTunnel(more.host, by);
  } else if (asked === "connect" && kept) {
    write(ON, { ...kept, by } satisfies Kept);
    await signIn("--force-reauth");
  } else if (asked === "connect") {
    // Of one that a power cut kept from being removed.
    forget();
    write(ON, { by } satisfies Kept);
    await run("systemctl", ["start", "erf-remote.service"]);
    await signIn();
  } else if (asked === "off") {
    await run("systemctl", ["stop", "erf-remote-watch.service"]);
    // First, or it would start again after a power cut.
    fs.rmSync(ON, { force: true });
    // Without internet it stays in the account, but nothing has its key any more.
    await tailscale("logout").catch(() => {});
    await run("systemctl", ["stop", "erf-remote.service"]);
    forget();
    if (kept) record({ what: "remote-off", by });
  } else return;
  console.log("done");
}

// --- for the dashboard ---

type Outside = { address: string | null; isShared: boolean };
const found = { at: -Infinity, now: { address: null, isShared: false } as Outside };
const FIND_AGAIN = 10 * 60_000;

/** What the router says its address on the internet is (NAT-PMP, RFC 6886). Null from most: they don't answer. */
function routerAddress(): Promise<string | null> {
  const [, gateway] = /^\S+\s+00000000\s+([0-9A-F]{8})/m.exec(fs.readFileSync("/proc/net/route", "utf8")) ?? [];
  if (!gateway) return Promise.resolve(null);
  return new Promise((resolve) => {
    const socket = createSocket("udp4");
    const end = (address: string | null) => {
      clearTimeout(timer);
      socket.close();
      resolve(address);
    };
    const timer = setTimeout(() => end(null), 1000);
    socket.on("error", () => end(null));
    socket.on("message", (answer) => end(answer.length === 12 && answer.readUInt32BE(0) === 0x80_0000 ? answer.subarray(8).join(".") : null));
    socket.send(Buffer.from([0, 0]), 5351, Buffer.from(gateway, "hex").toReversed().join("."));
  });
}

/** Someone outside has to say where the box comes from. */
async function findOutside() {
  found.at = performance.now();
  const seen = await fetch("https://1.1.1.1/cdn-cgi/trace", { signal: AbortSignal.timeout(5000) }).then((answer) => answer.text(), () => "");
  const address = /^ip=(\S+)$/m.exec(seen)?.[1] ?? null;
  if (!address || isIP(address) !== 4) return found.now;
  const router = await routerAddress();
  found.now = { address, isShared: router !== null && router !== "0.0.0.0" && router !== address };
  return found.now;
}

function tunnelInfo(tunnel: Tunnel): RemoteInfo {
  if (performance.now() - found.at > FIND_AGAIN) void findOutside();
  const lines = fs.existsSync(SEEN) ? fs.readFileSync(SEEN, "utf8").split("\n") : [];
  const seen = new Map(lines.map((line) => line.split("\t") as [string, string]));
  const lan = Object.entries(networkInterfaces()).flatMap(([name, addresses]) =>
    name === "erf-remote" ? [] : (addresses ?? []).flatMap(({ family, internal, address }) => (family === "IPv4" && !internal ? [address] : [])),
  );
  const own = readJson<{ address?: string | null }>("/etc/erf/apps.json").address;
  return {
    state: "wireguard",
    address: `${process.env.ERF_NAME}.internal`,
    ...(own && { own }),
    port: Number(WG_PORT),
    lan: lan[0] ?? null,
    host: tunnel.host,
    outside: found.now.address,
    isShared: found.now.isShared,
    devices: tunnel.devices.map(({ id, person, name, host, publicKey }) => ({ id, person, name, isOld: host !== tunnel.host, seen: Number(seen.get(publicKey)) || null })),
  };
}

export function remoteInfo(): RemoteInfo {
  const tunnel = readIfThere<Tunnel>(TUNNEL);
  if (tunnel) return tunnelInfo(tunnel);
  return readIfThere<RemoteInfo>(NOW) ?? (fs.existsSync(ON) ? { state: "waiting", link: null } : { state: "off" });
}

/** Tailscale lets a device in for half a year, unless someone turned that off there. */
export function remoteNotices(): Notice[] {
  const [info, kept] = [remoteInfo(), readIfThere<Kept>(ON)];
  if (info.state === "wireguard") {
    const hasMoved = isIP(info.host) === 4 && info.outside !== null && info.outside !== info.host;
    return hasMoved ? [{ kind: "remote-moved", id: `remote-moved-${info.outside}`, level: "warn", since: null, canDismiss: false }] : [];
  }
  const isOver = info.state === "waiting" && kept?.account !== undefined;
  const isSoon = info.state === "on" && info.ends !== null && info.ends < Date.now() / 1000 + 14 * DAY;
  return isOver || isSoon ? [{ kind: "remote-ends", id: "remote-ends", level: "warn", since: null, canDismiss: false }] : [];
}

type Asked = "connect" | "off" | "wireguard" | "address" | "device-add" | "device-remove";
export const askRemote = (asked: Asked, by: By, more: Record<string, string> = {}) =>
  askOver("/run/erf-remote-ask.sock", `${asked} ${JSON.stringify({ by, ...more })}`);

export const turnOnWireguard = async (by: By) => askRemote("wireguard", by, { host: (await findOutside()).address ?? "" });

export async function changeAddress(host: unknown, by: By) {
  if (!isHost(host)) throw new Refused(400, "Give an address like 203.0.113.7, or a name like home.example.com");
  await askRemote("address", by, { host });
}

/** The device's own key is only in this answer. */
export async function addRemoteDevice(person: PersonInfo | undefined, name: string, by: By): Promise<RemoteDeviceAdded> {
  if (!person || isGone(person)) throw new Refused(404, "That person was already removed");
  const { publicKey, privateKey } = newKeys();
  const id = randomUUID();
  await askRemote("device-add", by, { id, person: person.id, name, publicKey });
  const tunnel = readJson<Tunnel>(TUNNEL);
  const { number, host } = tunnel.devices.find((device) => device.id === id)!;
  const config = `[Interface]
PrivateKey = ${privateKey}
Address = ${addressOf(number)}/32
DNS = ${ADDRESS}

[Peer]
PublicKey = ${tunnel.publicKey}
AllowedIPs = ${ADDRESS}/32
Endpoint = ${isIP(host) === 6 ? `[${host}]` : host}:${WG_PORT}
`;
  // Not as an argument: everyone on the box can read those.
  const code = execFileSync("qrencode", ["--type=ASCII", "--margin=0", "--output=-"], { input: config, encoding: "utf8" });
  return { config, code: code.trimEnd().split("\n") };
}

const isGone = ({ expiresAt }: PersonInfo) => expiresAt !== null && expiresAt <= Date.now() / 1000 && isClockSet();

/** Of people who were removed, or whose last day is over. */
export async function dropRemoteDevices(people: PersonInfo[]) {
  const there = new Set(people.filter((person) => !isGone(person)).map(({ id }) => id));
  const left = (readIfThere<Tunnel>(TUNNEL)?.devices ?? []).filter(({ person }) => !there.has(person));
  for (const { id } of left) await askRemote("device-remove", null, { id });
}

// Not import.meta.main: this is also in the dashboard's one file.
if (process.argv[2] === "watch") await watch();
if (process.argv[2] === "up") up();
if (process.argv[2] === "ask") await answer(process.argv[3] ?? "");
