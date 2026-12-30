// DNS for the home; see modules/home-dns.nix. As root: `home-dns.ts write` tells Unbound where the names of the box lead and whom
// to ask for the rest, before it starts, and `home-dns.ts watch` keeps that right, and starts Unbound again when it hangs.
//
// Whom to ask is what the router says. But that can be the box, or someone who asks the box in turn, and then nobody gets an
// answer: so each has to show that it isn't, and there are others to go on with.
import { createHash } from "node:crypto";
import { Resolver } from "node:dns/promises";
import * as fs from "node:fs";
import { isIP } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { homeNow, NOW, type Now } from "@erf/common/home-dns.ts";
import { exec, readJson, run, write } from "@erf/common/lib.ts";
import { PUBLIC_DNS } from "@erf/contract/request.ts";

const CONF = "/run/erf-home-dns/now.conf";
const UNIT = "erf-home-dns.service";
const { ERF_DNS_PORT = "", ERF_DNS_SETTINGS = "" } = process.env;
/** Only this box knows this name: who can look it up asks the box. As dnsmasq does it, with .test. */
const OWN = `${createHash("sha256").update(`home-dns ${fs.readFileSync("/etc/machine-id", "utf8")}`).digest("hex").slice(0, 32)}.test`;
/** What routers call the network at home, and the names of its addresses: only the router knows those. */
const AT_HOME = [
  ..."lan home home.arpa internal localdomain intranet private corp fritz.box easy.box o2.box speedport.ip".split(" "),
  ...["10", "168.192", ...Array.from({ length: 16 }, (_, index) => `${16 + index}.172`)].map((part) => `${part}.in-addr.arpa`),
];
/** Milliseconds. */
const EVERY = 2000;
const LOOK_EVERY = 10_000;
/** Seconds since the router asked something. */
const RECENTLY = 600;

const resolvConf = () => (fs.existsSync("/etc/resolv.conf") ? fs.readFileSync("/etc/resolv.conf", "utf8") : "");
/** What the router says, without the box itself: see modules/home-dns.nix. */
const fromRouter = () => [...resolvConf().matchAll(/^nameserver (\S+)$/gm)].map((found) => found[1]!).filter((one) => isIP(one) !== 0);
const searched = () => (/^(?:search|domain) (.+)$/m.exec(resolvConf())?.[1] ?? "").split(/\s+/).filter((one) => /^[a-z0-9.-]+$/i.test(one));

/** Of the box and its apps. Read each time: a restart for a new app would leave the home without. */
function ownNames() {
  const { hostName, address, apps } = readJson<{ hostName: string; address?: string | null; apps: Record<string, { enabled: boolean }> }>("/etc/erf/apps.json");
  const installed = Object.entries(apps).flatMap(([id, { enabled }]) => (enabled ? [id] : []));
  return [`${hostName}.internal`, ...(address ? [address, ...installed.map((id) => `${id}.${address}`)] : [])];
}

type Home = Awaited<ReturnType<typeof homeNow>>;

function confOf(home: Home, asks: string[]) {
  const zones = [...new Set([...AT_HOME, ...searched()])];
  return `server:
${home ? ownNames().map((name) => `  local-zone: "${name}." static\n  local-data: "${name}. 60 A ${home.ip}"`).join("\n") : ""}
  local-zone: "${OWN}." redirect
  local-data: '${OWN}. 0 TXT "${OWN}"'
${home ? `  access-control-view: ${home.router}/32 router
# A router that doesn't know a name at home can ask the box in turn.
view:
  name: router
  view-first: yes
${zones.map((zone) => `  local-zone: "${zone}." static`).join("\n")}
${zones.map((zone) => `forward-zone:\n  name: "${zone}."\n  forward-addr: ${home.router}`).join("\n")}` : ""}
forward-zone:
  name: "."
${asks.map((one) => `  forward-addr: ${one}`).join("\n")}
`;
}

/** Whether that is something new. */
function writeConf(home: Home, asks: string[]) {
  const text = confOf(home, asks);
  if (fs.existsSync(CONF) && fs.readFileSync(CONF, "utf8") === text) return false;
  fs.writeFileSync(`${CONF}.tmp`, text);
  fs.renameSync(`${CONF}.tmp`, CONF);
  return true;
}

function resolverOf(server: string) {
  const resolver = new Resolver({ timeout: 2000, tries: 1 });
  resolver.setServers([server]);
  return resolver;
}
/** Under a new name each time, which nobody can remember. */
const knowsOwn = (server: string) => resolverOf(server).resolveTxt(`${crypto.randomUUID().slice(0, 8)}.${OWN}`).then((found) => found.flat().includes(OWN), () => false);
const knowsOthers = (server: string) => resolverOf(server).resolveNs("com").then((found) => found.length > 0, () => false);

/** By address, how many seconds ago. */
async function askedLately(): Promise<Map<string, number>> {
  type Element = { elem: { val: string; timeout: number; expires: number } };
  const { stdout } = await exec("nft", ["--json", "list", "set", "inet", "erf_home_dns", "asked"]);
  const { nftables } = JSON.parse(stdout) as { nftables: { set?: { elem?: Element[] } }[] };
  return new Map(nftables.flatMap(({ set }) => (set?.elem ?? []).map(({ elem }) => [elem.val, elem.timeout - elem.expires] as const)));
}

type State = "works" | "circle" | "silent";

/** The first of these groups in which someone works. */
async function choose(home: Home, asked: Map<string, number>): Promise<{ asks: string[] | null; problem: Now["problem"] }> {
  const stateOf = async (server: string): Promise<State> => {
    // Some routers know that there is no .test, and don't ask on.
    if (server === home?.router && (asked.get(server) ?? Infinity) < RECENTLY) return "circle";
    if (await knowsOwn(server).catch(() => false)) return "circle";
    return (await knowsOthers(server).catch(() => false)) ? "works" : "silent";
  };
  const look = async ([group, ...others]: string[][], seen: State[]): Promise<{ asks: string[] | null; problem: Now["problem"] }> => {
    if (!group) return { asks: null, problem: seen.includes("circle") ? "circle" : null };
    const states = await Promise.all(group.map(stateOf));
    const asks = group.filter((_, index) => states[index] === "works");
    return asks.length > 0 ? { asks, problem: null } : look(others, [...seen, ...states]);
  };
  return look([fromRouter(), home ? [home.router] : [], [...PUBLIC_DNS]], []);
}

/** Before anyone was asked. */
const guess = (home: Home) => [fromRouter(), home ? [home.router] : [], [...PUBLIC_DNS]].find((group) => group.length > 0)!;

async function watch() {
  const state = { asks: guess(await homeNow()), missed: 0, looked: -Infinity, told: "" };
  for (;;) {
    const answers = await knowsOwn(`127.0.0.1:${ERF_DNS_PORT}`).catch(() => false);
    state.missed = answers ? 0 : state.missed + 1;
    if (state.missed >= 2) {
      console.log("Unbound doesn't answer: starting it again");
      await run("systemctl", "restart", UNIT);
      state.missed = 0;
    } else if (performance.now() - state.looked > LOOK_EVERY) {
      const [home, asked] = [await homeNow(), await askedLately()];
      const { asks, problem } = await choose(home, asked);
      // With nobody, the internet is down: then it goes on with who it had.
      state.asks = asks ?? state.asks;
      if (writeConf(home, state.asks)) {
        const { ok, log } = await run("unbound-control", "-c", ERF_DNS_SETTINGS, "reload_keep_cache");
        console.log(ok ? `asks ${state.asks.join(", ")}` : `Unbound doesn't take that: ${log}`);
      }
      const now: Now = { asks: state.asks, devices: asked.size, problem };
      if (JSON.stringify(now) !== state.told) write(NOW, now);
      state.told = JSON.stringify(now);
      state.looked = performance.now();
    }
    await sleep(EVERY);
  }
}

if (process.argv[2] === "write") {
  const home = await homeNow();
  writeConf(home, guess(home));
}
if (process.argv[2] === "watch") await watch();
