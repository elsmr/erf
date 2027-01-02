// The box's Wi-Fi, as root: the only one that talks to wpa_supplicant. It
// - does what the dashboard and `erf wifi` ask for, over a socket: GET /info, POST /add and /forget;
// - keeps wpa_supplicant trying;
// - lets a phone connect a box that is on no network, by cable or Wi-Fi. After a while it opens its own, <box>-setup, with
//   one page to pick a network. The code for it is on the box's screen and its sticker, so only someone in the house
//   can. Nothing else on the box can be reached that way.

import { type ChildProcess, spawn } from "node:child_process";
import { randomInt } from "node:crypto";
import * as fs from "node:fs";
import { networkInterfaces } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { exec, WIFI_ROOT_SOCKET, WIFI_SOCKET } from "@erf/common/lib.ts";
import type { WifiNetwork } from "@erf/contract/request.ts";
import { addNetwork, card, settlePasswords, forgetNetwork, hasCable, isRefused, setPassword, wifiInfo, type WifiAnswer, wpa } from "./wifi.ts";
import { connectingPage, pickPage } from "@erf/contract/wifi-setup-page.ts";

const HOST_NAME = process.argv[2]!;
const [ALONE, RETRY, JOIN_TIME] = process.argv.slice(3).map(Number) as [number, number, number];
const NAME = `${HOST_NAME}-setup`.slice(-32);
const CODE_FILE = "/var/lib/erf/setup-code";
/** Left by the install: the box's first network. */
const FIRST_FILE = "/var/lib/erf/first-wifi.json";
const RUN = "/run/erf-wifi";
/** Exists while its own network is open; name and code once a phone can connect. For the box's screen. */
const NOTE = `${RUN}/open`;
const ADDRESS = "10.42.0.1";
const PORT = 8099;

declare const Bun: {
  serve(options: ({ port: number; hostname: string } | { unix: string }) & { fetch(request: Request): Promise<Response> }): {
    stop(force: boolean): void;
  };
};
type Choice = { name: string; password: string | null };

/** Made once, so that a sticker stays right. Without letters and digits that look alike. */
function code(): string {
  if (fs.existsSync(CODE_FILE)) return fs.readFileSync(CODE_FILE, "utf8").trim();
  const letters = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
  const part = () => Array.from({ length: 5 }, () => letters[randomInt(letters.length)]).join("");
  const made = `${part()}-${part()}`;
  fs.writeFileSync(CODE_FILE, `${made}\n`, { mode: 0o600, flush: true });
  return made;
}

const hasAddress = (name: string) =>
  networkInterfaces()[name]?.some(({ family, address }) => family === "IPv4" && !address.startsWith("169.254.") && address !== ADDRESS) ?? false;
const isOnline = (name: string) => hasCable() || hasAddress(name);

// --- requests from the box itself ---

/** One at a time, and none while its own network opens: saving would then also save that the others are switched off. */
const queue = { last: Promise.resolve() as Promise<unknown> };
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const mine = queue.last.then(work, work);
  queue.last = mine.catch(() => null);
  return mine;
}

/** Its own network stays closed until then: someone at the box changes its networks, or it is trying the new one. */
const keyboard = { until: 0 };

async function answer(request: Request, isRoot: boolean): Promise<Response> {
  const { pathname } = new URL(request.url);
  if (request.method === "GET" && pathname === "/info") return Response.json(await wifiInfo());
  const change = { "/add": addNetwork, "/forget": forgetNetwork }[pathname];
  if (request.method !== "POST" || !change) return Response.json({ error: "not found" }, { status: 404 });
  // Not the error itself, which can quote a password.
  const asked = await request.json().catch(() => undefined);
  if (asked === undefined) return Response.json({ error: "not JSON" }, { status: 400 });
  // Root asks again until it is closed.
  if (isRoot) keyboard.until = performance.now() + JOIN_TIME * 1000;
  const result: WifiAnswer = await inTurn(async () =>
    fs.existsSync(NOTE) ? { status: 409, error: "someone is connecting the box with a phone right now", code: "wifi-setup-open" } : change(asked),
  );
  if (isRoot && pathname === "/add" && !("error" in result)) await tryNow(card()!);
  return Response.json("error" in result ? { error: result.error, code: result.code } : {}, { status: result.status });
}

/** Not when it is on a network already: it would let go of that. */
async function tryNow(name: string) {
  if (hasAddress(name)) return;
  // Or it keeps away for a while from an access point that turned down an earlier password.
  await wpa(name, "bssid_ignore", "clear").catch(() => null);
  await wpa(name, "reassociate").catch(() => null);
}

// --- the page for a phone ---

const html = (page: string) =>
  new Response(page, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });

/** Resolves when someone picked a network. */
function serve(networks: WifiNetwork[], problem: string | null) {
  const picked = Promise.withResolvers<Choice>();
  const visit = { last: -Infinity };
  const again = (text: string) => html(pickPage(HOST_NAME, networks, text));
  const server = Bun.serve({
    port: PORT,
    hostname: ADDRESS,
    async fetch(request) {
      const url = new URL(request.url);
      // Phones ask a well-known page whether there is internet; being sent here makes them show ours.
      if (url.hostname !== ADDRESS) return Response.redirect(`http://${ADDRESS}/`, 302);
      visit.last = performance.now();
      if (request.method !== "POST") return html(pickPage(HOST_NAME, networks, problem));
      const fields = new URLSearchParams((await request.text()).slice(0, 2000));
      const name = fields.get("name") || fields.get("other") || "";
      const password = fields.get("password") || null;
      if (!name) return again("Pick a network first.");
      // Forgetting it must not make the box connect to any open network with that name.
      if (password === null && !networks.some((network) => network.name === name && network.signal !== null && !network.secured)) {
        return again(`${name} needs its password.`);
      }
      if (password !== null && !/^[\x20-\x7e]{8,63}$/.test(password)) return again("A Wi-Fi password has at least 8 characters.");
      // The phone has to get the answer before the network it came through goes away.
      setTimeout(() => picked.resolve({ name, password }), 2000);
      return html(connectingPage(HOST_NAME, `${HOST_NAME}.local`, NAME, name));
    },
  });
  return { picked: picked.promise, stop: () => server.stop(true), lastVisit: () => visit.last };
}

// --- the box's own network ---

const quietly = (command: string, ...args: string[]) => exec(command, args).catch(() => null);

/** Its guests get an address, our page for every name and port 80, and nothing else. */
const rules = (name: string) => [
  ["filter", "INPUT", "-i", name, "-j", "DROP"],
  ["filter", "INPUT", "-i", name, "-p", "udp", "-m", "multiport", "--dports", "53,67", "-j", "ACCEPT"],
  ["filter", "INPUT", "-i", name, "-p", "tcp", "-m", "multiport", "--dports", `53,${PORT}`, "-j", "ACCEPT"],
  ["filter", "FORWARD", "-i", name, "-j", "DROP"],
  // Apps on the box's own network could choose its Wi-Fi without the code. Their uids: modules/apps.nix.
  ["filter", "OUTPUT", "-o", "lo", "-p", "tcp", "--dport", String(PORT), "-m", "owner", "--uid-owner", "31000-59999", "-j", "REJECT"],
  ["nat", "PREROUTING", "-i", name, "-p", "tcp", "--dport", "80", "-j", "REDIRECT", "--to-ports", String(PORT)],
];

/** Can be done twice, and after a crash. Saves nothing: until the end, the others count as switched off. */
async function close(name: string, dnsmasq: ChildProcess | null) {
  dnsmasq?.kill();
  await wpa(name, "disconnect").catch(() => null);
  const list = await wpa(name, "list_networks").catch(() => "");
  for (const line of list.split("\n")) {
    const [id, ssid] = line.split("\t");
    if (ssid === NAME) await wpa(name, "remove_network", id!).catch(() => null);
  }
  await wpa(name, "enable_network", "all").catch(() => null);
  await quietly("ip", "address", "del", `${ADDRESS}/24`, "dev", name);
  for (const [table, ...rule] of rules(name)) await quietly("iptables", "-w", "-t", table!, "-D", ...rule);
  await quietly("ip6tables", "-w", "-D", "INPUT", "-i", name, "-j", "DROP");
  await quietly("dhcpcd", "-n", name);
  await wpa(name, "reassociate").catch(() => null);
  fs.rmSync(NOTE, { force: true });
}

const isOpen = async (name: string) => {
  const status = await wpa(name, "status").catch(() => "");
  return /^mode=AP$/m.test(status) && /^wpa_state=COMPLETED$/m.test(status);
};

type End = { choice: Choice } | { reason: "cable" | "again" | "broken" };

/** Open until someone picked a network, a cable is in, it is time to look around again, or it broke down. */
async function setupNetwork(name: string, problem: string | null): Promise<End> {
  // First, as the card cannot look around while it is an access point itself.
  await wifiInfo();
  await sleep(5000);
  const networks = (await wifiInfo())?.networks ?? [];
  if (performance.now() < keyboard.until) return { reason: "again" };
  // Before anything that has to be undone. Only root may read it: it gets the code.
  await inTurn(async () => fs.writeFileSync(NOTE, "", { mode: 0o600 }));
  await quietly("dhcpcd", "-x", name);
  const stack = { dnsmasq: null as ChildProcess | null, stop: () => {} };
  try {
    const network = await wpa(name, "add_network");
    const settings = { ssid: Buffer.from(NAME).toString("hex"), mode: "2", frequency: "2437", proto: "RSN", pairwise: "CCMP", key_mgmt: "WPA-PSK" };
    for (const [key, value] of Object.entries(settings)) await wpa(name, "set_network", network, key, value);
    await setPassword(name, network, code());
    for (const [table, ...rule] of rules(name)) {
      const [chain, ...rest] = rule;
      await exec("iptables", ["-w", "-t", table!, "-I", chain!, ...rest]);
    }
    await exec("ip6tables", ["-w", "-I", "INPUT", "-i", name, "-j", "DROP"]);
    await wpa(name, "select_network", network);
    await exec("ip", ["address", "add", `${ADDRESS}/24`, "dev", name]);
    for (let tries = 0; !(await isOpen(name)); tries += 1) {
      if (tries >= 15) return { reason: "broken" };
      await sleep(1000);
    }
    const served = serve(networks, problem);
    stack.stop = served.stop;
    const dnsmasq = spawn(
      "dnsmasq",
      ["--keep-in-foreground", "--conf-file=/dev/null", "--no-resolv", "--no-hosts", `--interface=${name}`, "--except-interface=lo", "--bind-interfaces",
        "--dhcp-range=10.42.0.10,10.42.0.200,10m", `--address=/#/${ADDRESS}`, `--dhcp-leasefile=${RUN}/leases`, "--pid-file"],
      { stdio: ["ignore", "ignore", "inherit"] },
    );
    stack.dnsmasq = dnsmasq;
    fs.writeFileSync(NOTE, `${NAME}\n${code()}\n`);
    console.log(`opened ${NAME}`);
    const end = performance.now() + RETRY * 1000;
    const over = async (): Promise<End> => {
      for (let down = 0; ; ) {
        await sleep(2000);
        if (hasCable()) return { reason: "cable" };
        if (performance.now() < keyboard.until) return { reason: "again" };
        down = dnsmasq.exitCode === null && dnsmasq.signalCode === null && (await isOpen(name)) ? 0 : down + 1;
        if (down >= 3) return { reason: "broken" };
        // Not while someone is on the page. A phone that just comes back by itself must not keep the box away from home.
        if (performance.now() > Math.max(end, served.lastVisit() + RETRY * 1000)) return { reason: "again" };
      }
    };
    return await Promise.race([served.picked.then((choice) => ({ choice })), over()]);
  } finally {
    stack.stop();
    await close(name, stack.dnsmasq);
    console.log(`closed ${NAME}`);
  }
}

/** What went wrong, for the page, or null. */
async function connect(name: string, choice: Choice): Promise<string | null> {
  console.log(`trying ${choice.name}`);
  const added = await inTurn(() => addNetwork(choice));
  if ("error" in added) return added.error;
  await tryNow(name);
  for (let end = performance.now() + JOIN_TIME * 1000, refused = false; performance.now() < end; await sleep(1000)) {
    if (isOnline(name)) {
      console.log(`connected to ${choice.name}`);
      return null;
    }
    // Also what a bad connection looks like, and WPA2 may still get in where WPA3 did not. So it stays saved, and is
    // replaced when someone types another one.
    if (!refused && (await isRefused(name, added.ids))) {
      refused = true;
      end = Math.min(end, performance.now() + 15_000);
    }
    if (refused && performance.now() + 1000 >= end) {
      console.log(`${choice.name} refused the box`);
      return `${choice.name} did not let ${HOST_NAME} in. Is the password right?`;
    }
  }
  // It may still be starting, like after a power cut.
  console.log(`no connection to ${choice.name} yet`);
  return `${HOST_NAME} knows ${choice.name} now, but cannot reach it yet. It keeps trying; check that the Wi-Fi is on.`;
}

// --- start ---

code();
const first = card();
if (first && fs.existsSync(NOTE)) await close(first, null);
fs.rmSync(NOTE, { force: true });
for (const unix of [WIFI_SOCKET, WIFI_ROOT_SOCKET]) {
  fs.rmSync(unix, { force: true });
  Bun.serve({ unix, fetch: (request) => answer(request, unix === WIFI_ROOT_SOCKET).catch((error: unknown) => {
    console.error(error);
    return Response.json({ error: "the Wi-Fi did not answer", code: "wifi-no-answer" }, { status: 500 });
  }) });
}
fs.chmodSync(WIFI_ROOT_SOCKET, 0o600);
// The dashboard's group may use it.
await exec("chown", ["root:erf", WIFI_SOCKET]);
fs.chmodSync(WIFI_SOCKET, 0o660);

for (let alone = 0, idle = 0, problem: string | null = null; ; ) {
  const name = card();
  if (fs.existsSync(FIRST_FILE)) {
    const read = async () => addNetwork(JSON.parse(fs.readFileSync(FIRST_FILE, "utf8")));
    const added = name ? await inTurn(read).catch(() => null) : null;
    // A password for a card that is not there, or a file nobody can read, does not have to stay.
    if (added || performance.now() > 10 * 60_000) fs.rmSync(FIRST_FILE);
  }
  // After an access point turned it away, as one that restarts may, wpa_supplicant sometimes stops trying for good.
  const status = name ? await wpa(name, "status").catch(() => "") : "";
  idle = /^wpa_state=DISCONNECTED$/m.test(status) ? idle + 1 : 0;
  if (name && idle >= 3) {
    idle = 0;
    await wpa(name, "reassociate").catch(() => null);
  }
  if (name) await inTurn(() => settlePasswords(name)).catch(() => null);
  if (!name || isOnline(name)) {
    alone = 0;
    problem = null;
  } else if (alone >= ALONE && performance.now() >= keyboard.until) {
    const end: End = await setupNetwork(name, problem).catch((error: unknown): End => {
      console.error(error);
      return { reason: "broken" };
    });
    problem = "choice" in end ? await connect(name, end.choice).catch(() => "That did not work. Try it once more.") : null;
    const isKnown = (await wifiInfo().catch(() => null))?.networks.some(({ known }) => known) ?? false;
    // At once when someone is waiting at their phone, or there is nothing else to try. Otherwise the networks it knows
    // get the same time again first.
    alone = problem || ("reason" in end && end.reason === "again" && !isKnown) ? ALONE : 0;
  }
  await sleep(5000);
  alone += 5;
}
