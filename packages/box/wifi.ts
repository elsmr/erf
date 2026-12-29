// Talks to wpa_supplicant, which keeps the networks and their passwords. Only for wifi-service.ts: whoever can use its
// socket can also make it load other code, so the dashboard asks the service instead.

import { spawn } from "node:child_process";
import * as fs from "node:fs";
import { networkInterfaces } from "node:os";
import { CARD, exec, HOME_BRIDGE } from "@erf/common/lib.ts";
import type { ErrorCode, WifiInfo, WifiNetwork } from "@erf/contract/request.ts";

export type WifiAnswer = { status: number } & ({ error: string; code: ErrorCode } | { ids: string[] });

const RUN = "/run/wpa_supplicant";
const isWireless = (name: string) => fs.existsSync(`/sys/class/net/${name}/wireless`);
export const card = () => fs.readdirSync("/sys/class/net").find(isWireless);

const args = (name: string) => ["-p", `${RUN}/control`, "-s", `${RUN}/client`, "-i", name];

/** Not for passwords: anyone on the box can see another program's arguments. */
export async function wpa(name: string, ...command: string[]) {
  const { stdout } = await exec("wpa_cli", [...args(name), ...command], { timeout: 10_000 });
  const answer = stdout.trim();
  if (/^(FAIL|UNKNOWN COMMAND)/m.test(answer)) throw new Error(`wpa_supplicant refused ${command[0]}`);
  return answer;
}

/** Types the command in, so that the password shows up nowhere. */
export const setPassword = (name: string, id: string, password: string) =>
  new Promise<void>((resolve, reject) => {
    const child = spawn("wpa_cli", args(name), { stdio: ["pipe", "pipe", "ignore"], timeout: 10_000 });
    const chunks: string[] = [];
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      chunks.push(chunk);
      // The answer has to be there before it is told to leave.
      if (/^(> )?(OK|FAIL)$/m.test(chunks.join(""))) child.stdin.end("quit\n");
    });
    child.on("error", reject);
    child.on("close", () =>
      /^(> )?OK$/m.test(chunks.join("")) ? resolve() : reject(new Error("wpa_supplicant refused the password")),
    );
    child.stdin.write(`set_network ${id} psk "${password}"\n`);
  });

/** Names come with everything but plain characters as \xNN. */
function decodeName(text: string): string | null {
  const escapes: Record<string, number> = { n: 10, r: 13, t: 9, e: 27 };
  const bytes = [...text.matchAll(/\\x([0-9a-f]{2})|\\(.)|([^\\])/g)].flatMap(([, hex, escaped, plain]) => {
    if (hex) return [Number.parseInt(hex, 16)];
    if (escaped) return [escapes[escaped] ?? escaped.charCodeAt(0)];
    return [...Buffer.from(plain ?? "")];
  });
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(bytes));
  } catch {
    return null;
  }
}

const rows = (text: string) =>
  text
    .split("\n")
    .slice(1)
    .map((line) => line.split("\t"));

const bars = (dbm: number) => (dbm >= -55 ? 4 : dbm >= -65 ? 3 : dbm >= -75 ? 2 : 1);

type Saved = { id: string; name: string | null; refused: boolean };
const savedOn = async (name: string): Promise<Saved[]> =>
  rows(await wpa(name, "list_networks")).map(([id, ssid, , flags]) => ({
    id: id!,
    name: decodeName(ssid ?? ""),
    refused: flags?.includes("TEMP-DISABLED") ?? false,
  }));

/** The access point turned these entries down, most likely for the password. */
export const isRefused = async (name: string, ids: string[]) =>
  (await savedOn(name)).some(({ id, refused }) => refused && ids.includes(id));

/**
 * Our note on an entry. `made`: goes up; the entries for a new password come next to those for the old one. `worked`: the
 * box was on the network with it. `refused`: wpa_supplicant only says so for some seconds.
 */
type Note = { made: number; worked: boolean; refused: boolean };
async function noteOn(name: string, id: string): Promise<Note> {
  const [made = "", ...flags] = (await wpa(name, "get_network", id, "id_str").catch(() => "")).replaceAll('"', "").split("-");
  return { made: Number(made) || 0, worked: flags.includes("worked"), refused: flags.includes("refused") };
}
const setNote = (name: string, id: string, { made, worked, refused }: Note) =>
  wpa(name, "set_network", id, "id_str", `"${made}${worked ? "-worked" : ""}${refused ? "-refused" : ""}"`);

async function byAge(name: string, entries: Saved[]) {
  const noted = await Promise.all(entries.map(async (entry) => ({ ...entry, note: await noteOn(name, entry.id) })));
  const last = Math.max(...noted.map(({ note }) => note.made));
  return { newest: noted.filter(({ note }) => note.made === last), older: noted.filter(({ note }) => note.made !== last) };
}

/**
 * Every few seconds: notes which passwords were turned down, and drops the old one of a network once the new one has
 * worked. Until then the old one stays, in case the new one is wrong.
 */
export async function settlePasswords(name: string) {
  const saved = await savedOn(name);
  for (const { id } of saved.filter(({ refused }) => refused)) {
    const note = await noteOn(name, id);
    if (!note.refused) await setNote(name, id, { ...note, refused: true });
  }
  const status = await wpa(name, "status");
  const current = saved.find(({ id }) => status.split("\n").includes(`id=${id}`));
  if (!current || !/^wpa_state=COMPLETED$/m.test(status) || /^mode=AP$/m.test(status)) return;
  const { newest, older } = await byAge(name, saved.filter((other) => other.name === current.name));
  const { note } = [...newest, ...older].find(({ id }) => id === current.id)!;
  const replaced = newest.some(({ id }) => id === current.id) ? older : [];
  if (note.worked && !note.refused && replaced.length === 0) return;
  await setNote(name, current.id, { ...note, worked: true, refused: false });
  for (const { id } of replaced) await wpa(name, "remove_network", id);
  await wpa(name, "save_config");
}

const read = (path: string) => (fs.existsSync(path) ? fs.readFileSync(path, "utf8").trim() : null);
// A VPN or a container's network is not one. A bridge keeps its address without the cable, for as long as a machine is on it.
const isCable = (name: string) => (name === HOME_BRIDGE ? read(`/sys/class/net/${CARD}/operstate`) === "up" : fs.existsSync(`/sys/class/net/${name}/device`) && !isWireless(name));
export const hasCable = () =>
  Object.entries(networkInterfaces()).some(
    ([name, addresses]) =>
      isCable(name) &&
      addresses?.some(({ family, address, internal }) => family === "IPv4" && !internal && !address.startsWith("169.254.")),
  );

/** Null on a box without a Wi-Fi card. Also looks for networks, for the next time. */
export async function wifiInfo(): Promise<WifiInfo | null> {
  const name = card();
  if (!name) return null;
  // Refused while it is already looking.
  await wpa(name, "scan").catch(() => null);
  const [saved, status, scan] = await Promise.all([savedOn(name), wpa(name, "status"), wpa(name, "scan_results")]);
  // A network's name can have a "=" in it.
  const values = new Map(status.split("\n").map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]));
  const seen = rows(scan).flatMap(([, , signal, flags, ssid]) => {
    const network = decodeName(ssid ?? "");
    // Hidden networks have no name, or one of zeros.
    return network && !/^\0*$/.test(network) ? [{ name: network, signal: Number(signal), secured: /WPA|WEP|SAE/.test(flags ?? "") }] : [];
  });
  const names = [...new Set([...saved.map((network) => network.name), ...seen.map((network) => network.name)])];
  const networks = (await Promise.all(names.map(async (network): Promise<WifiNetwork[]> => {
    if (network === null) return [];
    const own = saved.filter((other) => other.name === network);
    const { newest } = await byAge(name, own);
    const near = seen.filter((other) => other.name === network);
    return [
      {
        name: network,
        known: own.length > 0,
        signal: near.length > 0 ? bars(Math.max(...near.map(({ signal }) => signal))) : null,
        secured: near.some(({ secured }) => secured),
        refused: newest.some(({ refused, note }) => refused || note.refused),
      },
    ];
  }))).flat();
  return {
    cable: hasCable(),
    connected: values.get("wpa_state") === "COMPLETED" ? decodeName(values.get("ssid") ?? "") : null,
    networks: networks.toSorted((a, b) => Number(b.known) - Number(a.known) || (b.signal ?? 0) - (a.signal ?? 0) || a.name.localeCompare(b.name)),
  };
}

const NO_CARD: WifiAnswer = { status: 404, error: "this box has no Wi-Fi", code: "wifi-no-card" };

/** Adds a network, or gives one a new password. The box stays where it is, and moves when that network goes away. */
export async function addNetwork(body: unknown): Promise<WifiAnswer> {
  const { name: network, password } = (body ?? {}) as Record<string, unknown>;
  const bytes = typeof network === "string" ? Buffer.from(network) : Buffer.alloc(0);
  if (bytes.length === 0 || bytes.length > 32) return { status: 400, error: "that is not a Wi-Fi network's name", code: "wifi-name-invalid" };
  if (password !== null && (typeof password !== "string" || !/^[\x20-\x7e]{8,63}$/.test(password))) {
    return { status: 400, error: "a Wi-Fi password has 8 to 63 letters, digits and signs", code: "wifi-password-invalid" };
  }
  const name = card();
  if (!name) return NO_CARD;
  // Or the box would connect to anyone's open network with that name.
  if (password === null && !(await wifiInfo())?.networks.some((other) => other.name === network && other.signal !== null && !other.secured)) {
    return { status: 400, error: "that network needs its password", code: "wifi-password-missing" };
  }
  const old = await byAge(name, (await savedOn(name)).filter((other) => other.name === network));
  // As two entries: WPA3 where both sides can, and for the rest one that older cards do not choke on.
  const entries = password === null ? [{ keys: "NONE", priority: "0" }] : [{ keys: "SAE FT-SAE", priority: "1" }, { keys: "WPA-PSK FT-PSK", priority: "0" }];
  // Not the time: a clock can go back.
  const made = Math.max(0, ...old.newest.map(({ note }) => note.made)) + 1;
  const ids: string[] = [];
  try {
    for (const { keys, priority } of entries) {
      const id = await wpa(name, "add_network");
      ids.push(id);
      await wpa(name, "set_network", id, "ssid", bytes.toString("hex"));
      await wpa(name, "set_network", id, "scan_ssid", "1");
      await wpa(name, "set_network", id, "key_mgmt", keys);
      await wpa(name, "set_network", id, "priority", priority);
      await setNote(name, id, { made, worked: false, refused: false });
      if (password !== null) await setPassword(name, id, password as string);
      await wpa(name, "enable_network", id);
    }
  } catch (error) {
    for (const id of ids) await wpa(name, "remove_network", id);
    throw error;
  }
  // One that has worked stays until this one has (see settlePasswords), and is tried first: a higher priority for the new
  // one would make the box let go of the network it is on.
  const status = await wpa(name, "status");
  for (const { id, note } of [...old.newest, ...old.older]) {
    if (!note.worked && !status.split("\n").includes(`id=${id}`)) await wpa(name, "remove_network", id);
  }
  await wpa(name, "save_config");
  return { status: 202, ids };
}

export async function forgetNetwork(body: unknown): Promise<WifiAnswer> {
  const { name: network, evenIfConnected } = (body ?? {}) as Record<string, unknown>;
  const name = card();
  if (!name) return NO_CARD;
  const saved = (await savedOn(name)).filter((other) => other.name === network);
  if (typeof network !== "string" || saved.length === 0) return { status: 404, error: "the box does not know that network", code: "wifi-unknown" };
  const info = await wifiInfo();
  if (info?.connected === network && !info.cable && evenIfConnected !== true) {
    return { status: 409, error: "the box is connected through this network; without it nobody can reach it", code: "wifi-in-use" };
  }
  for (const { id } of saved) await wpa(name, "remove_network", id);
  await wpa(name, "save_config");
  return { status: 202, ids: [] };
}
