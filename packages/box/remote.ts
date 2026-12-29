// Access from outside through Tailscale or WireGuard, see modules/remote.nix. As root: `remote.ts ask` does what the
// dashboard asks for, `remote.ts watch` signs the box in to Tailscale and writes down how that goes, and `remote.ts up` starts
// WireGuard. The dashboard only reads.
import { execFile, execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { claimedBy, record } from "@erf/common/changes.ts";
import { readIfThere, readJson, write } from "@erf/common/lib.ts";
import { ADDRESS, addressOf, isHost, type Kept, newKeys, NOW, ON, type Own, TUNNEL, type Tunnel, type TunnelDevice, WG_PORT } from "@erf/common/remote.ts";
import type { AddressInfo, By, RemoteInfo } from "@erf/contract/request.ts";

const STATE = "/var/lib/erf/remote";
const SOCKET = "/run/erf-remote/socket";
const EVERY = 2000;
/**
 * Milliseconds without a link before asking for one, as when the sign-in has ended. Right after someone used it there is none
 * either, for about a second: asking then would undo that.
 */
const PATIENCE = 10_000;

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

/** The box's address with HTTPS leads to where it is at home, so devices elsewhere need a way there: to the box alone. */
function ownNow(): Own | undefined {
  const info = readIfThere<AddressInfo>("/var/lib/erf/address-now.json");
  return info?.state === "on" && info.ip ? { address: info.domain, route: `${info.ip}/32` } : undefined;
}

/** Ends without waiting for someone to open the link: tailscaled does that. */
const signIn = (...more: string[]) =>
  // --reset: everything that is not here is off, such as routes and an exit node.
  tailscale("up", "--reset", "--netfilter-mode=off", "--accept-dns=false", "--accept-routes=false", "--timeout=5s", `--hostname=${process.env.ERF_NAME}`, `--login-server=${process.env.ERF_SERVER}`, `--advertise-routes=${ownNow()?.route ?? ""}`, ...more).catch(() => {});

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
  const wanted = isRunning ? ownNow() : kept.own;
  const isSet = wanted?.route === kept.own?.route || (await tailscale("set", `--advertise-routes=${wanted?.route ?? ""}`).then(() => true, (error: unknown) => console.error("asking for the way to the box:", error)));
  // Otherwise it tries again.
  const own = isSet ? wanted : kept.own;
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

/** For root only: the box's own key. */
const KEYS = "/var/lib/erf/wireguard";

const isText = (text: unknown): text is string => typeof text === "string" && text !== "" && text.length <= 64;
/** Of 32 bytes. */
const isKey = (key: unknown): key is string => typeof key === "string" && /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/.test(key);

/** Only what comes from its own address counts, so no device can pose as another. */
const peer = ({ publicKey, number }: TunnelDevice) => ["peer", publicKey, "allowed-ips", `${addressOf(number)}/32`];
const wg = (...args: string[]) => execFileSync("wg", ["set", "erf-remote", ...args]);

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

if (process.argv[2] === "watch") await watch();
if (process.argv[2] === "up") up();
if (process.argv[2] === "ask") await answer(process.argv[3] ?? "");
