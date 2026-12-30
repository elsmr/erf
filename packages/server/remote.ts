// What the dashboard knows of the access from outside, and how it asks root for a change: see box/remote.ts.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createSocket } from "node:dgram";
import * as fs from "node:fs";
import { isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { isClockSet } from "@erf/common/backup-api.ts";
import { Refused } from "@erf/common/codes.ts";
import { askOver, readIfThere, readJson } from "@erf/common/lib.ts";
import { ADDRESS, addressOf, isHost, type Kept, newKeys, NOW, ON, SEEN, TUNNEL, type Tunnel, WG_PORT } from "@erf/common/remote.ts";
import type { By, Notice, PersonInfo, RemoteDeviceAdded, RemoteInfo } from "@erf/contract/request.ts";

const DAY = 86_400;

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
  const seen = await fetch("https://ipv4.icanhazip.com/cdn-cgi/trace", { signal: AbortSignal.timeout(5000) }).then((answer) => answer.text(), () => "");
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
