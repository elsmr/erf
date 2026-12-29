// Access from outside, as far as both root (box/remote.ts) and the dashboard (packages/box/remote.ts) know it.
import { generateKeyPairSync } from "node:crypto";
import { isIP } from "node:net";
import type { By } from "@erf/contract/request.ts";

/** Only there while it is on. */
export const ON = "/var/lib/erf/remote.json";
/** How it goes with Tailscale, for the dashboard. */
export const NOW = "/run/erf/remote.json";

/** What it knew last, for when it can't connect. `by`: who asked for it last. */
export type Kept = { by: By; account?: string; address?: string; ends?: number | null; own?: Own };
/** The address with HTTPS, and the way there that the box asks Tailscale for. */
export type Own = { address: string; route: string };

// --- WireGuard ---

/** Only there while it is on. Nothing in it is secret. */
export const TUNNEL = "/var/lib/erf/wireguard.json";
/** When each device was last there. */
export const SEEN = "/run/erf/wireguard";
export const { ERF_ADDRESS: ADDRESS = "", ERF_PORT: WG_PORT = "" } = process.env;

/** `number`: the last part of its address. `host`: where it looks for this home. */
export type TunnelDevice = { id: string; person: string; name: string; publicKey: string; number: number; host: string };
/** `host`: the home's address on the internet, or a name for it; "" if nobody knows. */
export type Tunnel = { publicKey: string; host: string; devices: TunnelDevice[] };

export const isHost = (host: unknown): host is string =>
  typeof host === "string" && host.length <= 253 && (isIP(host) !== 0 || /^([a-z0-9-]{1,63}\.)+[a-z][a-z0-9-]{0,62}$/i.test(host));
export const addressOf = (number: number) => ADDRESS.replace(/\d+$/, String(number));

export function newKeys() {
  const { publicKey, privateKey } = generateKeyPairSync("x25519");
  const last = (der: Buffer) => der.subarray(-32).toString("base64");
  return { publicKey: last(publicKey.export({ format: "der", type: "spki" })), privateKey: last(privateKey.export({ format: "der", type: "pkcs8" })) };
}
