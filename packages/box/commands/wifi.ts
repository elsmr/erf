// Not through the dashboard: this also has to work without it.
import { hostname } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { WIFI_ROOT_SOCKET } from "@erf/common/lib.ts";
import type { ErrorCode, WifiInfo } from "@erf/contract/request.ts";
import { ask, asTyped, type Call, type Command, confirm } from "./command.ts";

async function askWifi<T>(path: string, body?: unknown) {
  const init = { unix: WIFI_ROOT_SOCKET, ...(body ? { method: "POST", body: JSON.stringify(body) } : {}) };
  const response = await fetch(`http://localhost/${path}`, init as RequestInit).catch(() => {
    throw new Error("The Wi-Fi does not answer. Try again in a minute; if that does not help: journalctl -u erf-wifi");
  });
  return (await response.json()) as T;
}

async function wifiInfo() {
  const info = await askWifi<WifiInfo | { error: string } | null>("info");
  if (info && "error" in info) throw new Error(info.error);
  return info;
}

const ADVICE: Partial<Record<ErrorCode, string>> = {
  "wifi-password-missing": ". If it really has none, the box has to be in reach of it",
  "wifi-in-use": ". To forget it anyway, add --yes",
};

async function change(path: string, body: unknown) {
  // Seconds to wait: for its own network to close, and then until it has seen the ones around.
  const patience: Partial<Record<ErrorCode, number>> = { "wifi-setup-open": 60, "wifi-password-missing": 15 };
  for (;;) {
    const { error, code } = await askWifi<{ error?: string; code?: ErrorCode }>(path, body);
    if (!error) return;
    const left = (code && patience[code]) || 0;
    if (!code || left === 0) throw new Error(`${error}${(code && ADVICE[code]) ?? ""}`);
    patience[code] = left - 1;
    await sleep(1000);
  }
}

function describe(info: WifiInfo | null) {
  if (!info) return "This box has no Wi-Fi.";
  // As wifi-service.ts calls it.
  const own = `${hostname()}-setup`.slice(-32);
  const known = info.networks.filter(({ name, known }) => known && name !== own);
  const now = info.connected === own ? `not connected; ${own} is open, to connect it with a phone` : info.connected ? `on ${info.connected}` : "not connected";
  return [
    `Cable: ${info.cable ? "connected" : "not connected"}`,
    `Wi-Fi: ${now}`,
    known.length > 0 ? "Networks it knows:" : "It knows no networks.",
    ...known.map(({ name, refused }) => `  ${name}${refused ? " (turned it away: is the password right?)" : ""}`),
  ].join("\n");
}

async function list() {
  const info = await wifiInfo();
  return { text: describe(info), json: info };
}

async function networkNow(name: string) {
  const info = await wifiInfo();
  const network = info?.networks.find((other) => other.name === name);
  return { name, known: false, refused: false, ...network, connected: info?.connected === name };
}

/** How it went with a network that the box knows by now. */
async function untilOn(name: string) {
  // Not at the first refusal: WPA2 may still get in where WPA3 did not.
  const seen = { refusals: 0 };
  for (const end = Date.now() + 45_000; Date.now() < end && seen.refusals < 5; await sleep(3000)) {
    const info = await wifiInfo().catch(() => null);
    if (info?.connected === name) return `and is on it${info.cable ? ", next to its cable" : ""}`;
    if (info?.connected) return `and stays on ${info.connected} as long as that works`;
    if (info?.networks.some((network) => network.name === name && network.refused)) seen.refusals += 1;
  }
  if (seen.refusals > 0) throw new Error(`${name} turned ${hostname()} away: is the password right? To type it again: erf wifi add <name>`);
  return "but is not on it yet: is it in reach? It keeps trying; erf wifi shows how it is";
}

/** As the network writes it: a phone's own often has a ’ in it. Not in other capitals: that is another network. */
export const nameIn = (info: WifiInfo | null, asked: string) => {
  const names = info?.networks.map(({ name }) => name) ?? [];
  const same = names.filter((name) => asTyped(name) === asTyped(asked));
  return names.includes(asked) || same.length !== 1 ? asked : same[0]!;
};

async function add({ say }: Call, asked: string) {
  const info = await wifiInfo();
  const name = nameIn(info, asked);
  const wasOnIt = info?.connected === name;
  const password = await ask(`Password of ${name} (not shown while you type; just Enter if it has none): `, true);
  // Here as well: the box closes its own network before it looks at this.
  if (password && !/^[\x20-\x7e]{8,63}$/.test(password)) throw new Error("a Wi-Fi password has 8 to 63 letters, digits and signs");
  await change("add", { name, password: password || null });
  say(`${hostname()} knows ${name} now`);
  const text = wasOnIt ? "and is on it; if this was a new password, it counts from the next time it connects" : await untilOn(name);
  return { text, json: await networkNow(name) };
}

async function forget(call: Call, asked: string) {
  const info = await wifiInfo();
  const name = nameIn(info, asked);
  if (info && !info.networks.some((network) => network.name === name && network.known)) throw new Error("the box does not know that network. The ones it knows: erf wifi");
  const isOnlyWay = info?.connected === name && !info.cable;
  if (isOnlyWay) await confirm(call, `${hostname()} is only connected through ${name}; without it nobody can reach it over the network`, name);
  await change("forget", { name, evenIfConnected: isOnlyWay || call.flags.yes === true });
  return { text: `${hostname()} does not know ${name} any more`, json: await networkNow(name) };
}

const QUOTES = "A name with a space in it goes between quotes.";

export const WIFI: Command[] = [
  {
    name: "wifi",
    does: "show the Wi-Fi networks that the box knows, which one it is on, and whether it has a cable",
    examples: ["erf wifi"],
    needsRoot: true,
    routes: ["GET wifi"],
    run: list,
  },
  {
    name: "wifi add",
    args: ["<name>"],
    does: "connect the box to a Wi-Fi network, or give it the new password of one; asks for the password, also from a pipe",
    more: QUOTES,
    examples: ['erf wifi add "Our home"', 'erf wifi add "Our home" < password.txt'],
    asks: "the password; also from a pipe",
    needsRoot: true,
    routes: ["POST wifi/add"],
    run: add,
  },
  {
    name: "wifi forget",
    args: ["<name>"],
    options: { yes: "don't ask" },
    does: "forget a Wi-Fi network, after asking if the box has no other connection",
    more: QUOTES,
    examples: ['erf wifi forget "Our home"'],
    asks: "its name if the box has no other connection, without --yes",
    needsRoot: true,
    routes: ["POST wifi/forget"],
    run: forget,
  },
];
