// DNS for the home; see modules/home-dns.nix. As root: `home-dns.ts write` tells Unbound where the names of the box lead and whom
// to ask for the rest, before it starts, and `home-dns.ts watch` keeps that right, and starts Unbound again when it hangs.
//
// Whom to ask is what the router says. But that can be the box, or someone who asks the box in turn, and then nobody gets an
// answer: so each has to show that it isn't, and there are others to go on with.
//
// People can have an app answer in the place of Unbound. The rules lead there only while `watch` says so, again and again: when
// it stops, or this does, Unbound answers.
import { createHash, randomBytes } from "node:crypto";
import { createSocket } from "node:dgram";
import * as fs from "node:fs";
import { isIP } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { homeNow, NOW, type Now } from "@erf/common/home-dns.ts";
import { exec, readJson, run, write } from "@erf/common/lib.ts";
import { type HomeDnsSetting, PUBLIC_DNS } from "@erf/contract/request.ts";

const CONF = "/run/erf-home-dns/now.conf";
const UNIT = "erf-home-dns.service";
/** What DHCP said, before modules/home-dns.nix takes the box out of it. */
const SAID = "/run/resolvconf/keys";
const { ERF_DNS_PORT = "", ERF_DNS_SETTINGS = "", ERF_DNS_APP_PORT = "" } = process.env;
/**
 * Only this box answers what is below it: who can look that up asks the box. Under a domain of erf's own without DNSSEC: routers
 * keep names such as .test to themselves, and those that check signatures would refuse an answer of ours in one that has them.
 * Another one after each restart: public servers get to see it, and could follow a box by it.
 */
const OWN = `${createHash("sha256").update(`home-dns ${fs.readFileSync("/proc/sys/kernel/random/boot_id", "utf8")}`).digest("hex").slice(0, 32)}.elsmr.github.io`;
/** What routers call the network at home, and the names of its addresses: only the router knows those. */
const AT_HOME = [
  ..."lan home home.arpa internal localdomain intranet private corp fritz.box easy.box o2.box speedport.ip".split(" "),
  ...["10", "168.192", ...Array.from({ length: 16 }, (_, index) => `${16 + index}.172`)].map((part) => `${part}.in-addr.arpa`),
];
/** Milliseconds. */
const EVERY = 2000;
const LOOK_EVERY = 10_000;
const CHOOSE_EVERY = 60_000;
/** Unbound is back within seconds, or not by itself. */
const DOWN_AFTER = 60_000;
/** Answers in a row, so 20 seconds: one that crashes time and again would take a few lookups along each time. */
const ENOUGH = 10;

type Home = Awaited<ReturnType<typeof homeNow>>;
type Box = { hostName: string; address?: string | null; homeDns?: HomeDnsSetting | null; apps: Record<string, { enabled: boolean }> };
/** Read each time: a restart for a new app would leave the home without. */
const box = () => readJson<Box>("/etc/erf/apps.json");
const linesOfSaid = () => (fs.existsSync(SAID) ? fs.readdirSync(SAID) : []).flatMap((name) => fs.readFileSync(join(SAID, name), "utf8").split("\n"));

/** Who to ask, in groups, the first ones first. */
function candidates(home: Home): string[][] {
  const own = [box().homeDns?.ip, ...Object.values(networkInterfaces()).flatMap((all) => (all ?? []).map(({ address }) => address))];
  const said = linesOfSaid().flatMap((line) => /^nameserver (\S+)$/.exec(line)?.[1] ?? []).filter((one) => isIP(one) !== 0);
  const isOwn = (one: string) => own.includes(one.split("%")[0]);
  const [router, others] = [home ? [home.router] : [], [...new Set(said.filter((one) => !isOwn(one)))]];
  // When someone gave it the box, what else it says is only for when the box is off, and who to ask the router knows itself.
  const groups = said.some(isOwn) ? [router, others] : [others, router];
  return [...groups, [...PUBLIC_DNS]].filter((group) => group.length > 0);
}

/** From the router, so it can be anything, and Unbound doesn't start with a name that isn't one. */
const searched = () =>
  linesOfSaid()
    .flatMap((line) => /^(?:search|domain) (.+)$/.exec(line)?.[1]!.toLowerCase().split(/\s+/) ?? [])
    .map((name) => name.replace(/\.$/, ""))
    .filter((name) => name.length <= 200 && /^[a-z0-9_-]{1,63}(\.[a-z0-9_-]{1,63})*$/.test(name));

function ownNames() {
  const { hostName, address, apps } = box();
  const installed = Object.entries(apps).flatMap(([id, { enabled }]) => (enabled ? [id] : []));
  return [`${hostName}.internal`, ...(address ? [address, ...installed.map((id) => `${id}.${address}`)] : [])];
}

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

// --- asking ---

/**
 * The answer to one question over UDP, or null. Not node:dns: when a server refuses, Bun keeps a processor busy until the time is
 * up, so all day for an app that someone stopped.
 */
function ask(host: string, name: string, type: 2 | 16, port = 53): Promise<Buffer | null> {
  const id = randomBytes(2);
  const labels = name.split(".").map((label) => Buffer.from([label.length, ...Buffer.from(label)]));
  const question = Buffer.concat([id, Buffer.from([1, 0, 0, 1, 0, 0, 0, 0, 0, 0]), ...labels, Buffer.from([0, 0, type, 0, 1])]);
  return new Promise((resolve) => {
    const socket = createSocket(isIP(host) === 6 ? "udp6" : "udp4");
    const end = (answer: Buffer | null) => {
      clearTimeout(timer);
      socket.close();
      resolve(answer);
    };
    const timer = setTimeout(() => end(null), 2000);
    socket.once("error", () => end(null));
    socket.on("message", (answer) => void (answer.length >= 12 && answer.subarray(0, 2).equals(id) && end(answer)));
    // Connected, it hears nobody else, and of a refusal. Without a way there, Bun says so here.
    socket.connect(port, host, (error?: unknown) => (error ? end(null) : socket.send(question)));
  });
}
/** 0: fine, 3: there is no such name. */
const codeOf = (answer: Buffer) => answer[3]! & 15;

type Said = "own" | "nothing" | "silent";
/** Under another name each time, or someone could answer from memory. Few of them until the box restarts, for an app that keeps each name for ever, as Pi-hole does. */
async function saysOfOwn(host: string, port?: number): Promise<Said> {
  const answer = await ask(host, `${randomBytes(2).toString("hex")}.${OWN}`, 16, port);
  if (!answer || ![0, 3].includes(codeOf(answer))) return "silent";
  // With dots it is only in our TXT record, not in the question.
  return answer.includes(OWN) ? "own" : "nothing";
}
async function knowsOthers(host: string) {
  const answer = await ask(host, "com", 2);
  return answer !== null && codeOf(answer) === 0 && answer.readUInt16BE(6) > 0;
}

const nft = (...lines: string[]) => run("nft", lines.join("; "));

/** How many devices asked today. */
async function countAsked() {
  const { stdout } = await exec("nft", ["--json", "list", "set", "inet", "erf_home_dns", "asked"]);
  const { nftables } = JSON.parse(stdout) as { nftables: { set?: { elem?: unknown[] } }[] };
  return nftables.reduce((sum, { set }) => sum + (set?.elem?.length ?? 0), 0);
}

type Chosen = { asks: string[] | null; problem: "circle" | null };
/** Those that work of the first group in which someone does. `asks`: null when nobody does. */
async function choose([group, ...others]: string[][], isCircle = false): Promise<Chosen> {
  if (!group) return { asks: null, problem: isCircle ? "circle" : null };
  const said = await Promise.all(group.map(async (server) => ((await saysOfOwn(server)) === "own" ? "circle" : (await knowsOthers(server)) ? "works" : "silent")));
  const asks = group.filter((_, index) => said[index] === "works");
  return asks.length > 0 ? { asks, problem: null } : choose(others, isCircle || said.includes("circle"));
}

// --- watching ---

type Turn = { good: number; missed: number; answers: boolean; since: number };
const seconds = () => Math.floor(Date.now() / 1000);

/** One look at the app that people picked. */
async function lookAtApp({ good, missed, answers, since }: Turn): Promise<Turn> {
  const element = (timeout = "") => `element inet erf_home_dns app { 53 ${timeout} : ${ERF_DNS_APP_PORT} }`;
  // People can have it ask someone else than the box, who then says that there is no such name.
  const isRight = (await saysOfOwn("127.0.0.1", Number(ERF_DNS_APP_PORT))) !== "silent";
  const next = { good: isRight ? good + 1 : 0, missed: isRight ? 0 : missed + 1 };
  const isIn = answers ? next.missed < 2 : next.good >= ENOUGH;
  // Adding one that is there doesn't give it more time.
  if (isIn && isRight) await nft(`add ${element("timeout 5s")}`, "delete element inet erf_home_dns app { 53 }", `add ${element("timeout 5s")}`);
  if (isIn === answers) return { ...next, answers, since };
  if (!isIn) await nft("flush map inet erf_home_dns app");
  // A device that asks again from the same port would still be led to the other one. Fails when there are none.
  await run("conntrack", "-D", "-p", "udp", "--orig-port-dst", "53");
  console.log(isIn ? "the app answers the home" : "the app doesn't answer: Unbound does");
  return { ...next, answers: isIn, since: seconds() };
}

const app: { now: Turn } = { now: { good: 0, missed: 0, answers: false, since: seconds() } };
/** Apart from the rest, which can wait long for a server that is silent: the app would drop out meanwhile. */
async function watchApp() {
  for (;; await sleep(EVERY)) app.now = await lookAtApp(app.now);
}

async function watchUnbound() {
  const state = { asks: [] as string[], problem: null as Chosen["problem"], from: "", chosen: -Infinity, looked: -Infinity, answered: performance.now(), missed: 0, told: "" };
  const look = async () => {
    const home = await homeNow();
    await nft("flush set inet erf_home_dns router", ...(home ? [`add element inet erf_home_dns router { ${home.router} }`] : []));
    const groups = candidates(home);
    const from = JSON.stringify(groups);
    const isDue = from !== state.from || performance.now() - state.chosen > CHOOSE_EVERY || !(await Promise.all(state.asks.map(knowsOthers))).every(Boolean);
    if (isDue) {
      const { asks, problem } = await choose(groups);
      // With nobody, the internet is down: then it goes on with who it had.
      Object.assign(state, { asks: asks ?? (from === state.from ? state.asks : groups[0]), problem, from, chosen: performance.now() });
    }
    if (!writeConf(home, state.asks)) return;
    const { ok, log } = await run("unbound-control", "-c", ERF_DNS_SETTINGS, "reload_keep_cache");
    console.log(ok ? `asks ${state.asks.join(", ")}` : `Unbound doesn't take that: ${log}`);
  };
  const tell = async () => {
    const { answers, since } = app.now;
    const isDown = performance.now() - state.answered > DOWN_AFTER;
    const now: Now = { asks: state.asks, devices: await countAsked(), problem: isDown ? "down" : state.problem, app: ERF_DNS_APP_PORT ? { answers, since } : null };
    if (JSON.stringify(now) !== state.told) write(NOW, now);
    state.told = JSON.stringify(now);
  };
  for (;; await sleep(EVERY)) {
    const answers = (await saysOfOwn("127.0.0.1", Number(ERF_DNS_PORT))) === "own";
    state.missed = answers ? 0 : state.missed + 1;
    if (answers) state.answered = performance.now();
    if (state.missed >= 2) {
      console.log("Unbound doesn't answer: starting it again");
      await run("systemctl", "restart", UNIT);
      state.missed = 0;
    } else if (answers && performance.now() - state.looked > LOOK_EVERY) {
      await look();
      state.looked = performance.now();
    }
    await tell();
  }
}

if (process.argv[2] === "write") {
  const home = await homeNow();
  writeConf(home, candidates(home)[0]!);
}
if (process.argv[2] === "watch") await Promise.all([watchUnbound(), ...(ERF_DNS_APP_PORT ? [watchApp()] : [])]);
