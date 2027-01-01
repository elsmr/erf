import { execFile } from "node:child_process";
import { hostname } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { addressNow } from "@erf/common/address.ts";
import { type AddressAnswer, type AddressPage, type AddressProblem, CLOUDFLARE_KEY, CLOUDFLARE_TUNNEL_KEY, DOMAIN } from "@erf/contract/request.ts";
import { formatDate, sentence, t } from "@erf/contract/text.ts";
import { ask, type Call, call, type Command, confirm, WrongUse } from "./command.ts";
import { boxName } from "./people.ts";

/** A new key helps. */
const OF_KEY: AddressProblem[] = ["domain-not-there", "key-cant-change", "key-global", "key-wrong"];
/** Only this box's router or lookups: other devices may find the name all the same. */
const MAY_GO_ON: AddressProblem[] = ["name-not-found", "router-blocks"];

const pageNow = () => call<AddressPage>("address");
const list = (apps: string[]) => apps.join(", ");
const atHome = () => `http://${hostname()}.local`;

async function wordsOf(problem: AddressProblem, about = "") {
  const routers = problem === "router-blocks" ? (["fritz", "opnsense", "openwrt", "google"] as const).map((router) => `\n  ${t(`https.router.${router}`)}`) : [];
  return [t(`https.problem.${problem}`, { about: problem === "switch" ? sentence(about) : about, box: await boxName() }), ...routers].join("");
}

/** What is wrong and what helps, or undefined. */
async function troubleOf(page: AddressPage) {
  if (page.state !== "failed" && page.state !== "on") return undefined;
  const { state, domain, problem, about } = page;
  if (!problem) return undefined;
  return [
    await wordsOf(problem, about),
    ...(state === "on" && page.until !== null ? [t("https.until", { date: formatDate(page.until) })] : []),
    OF_KEY.includes(problem) ? `To give it a new key: erf address on ${domain}` : "To try again: erf address again",
    ...(state === "failed" && MAY_GO_ON.includes(problem) ? ["To go on all the same, as other devices may find the name: erf address again --go-on"] : []),
    ...(state === "failed" ? ["To stop: erf address off"] : []),
  ].join("\n");
}

/** What a new address does to apps. */
const effects = ({ restarts, closes }: AddressPage, box: string) => [
  ...(restarts.length > 0 ? [t("https.restarts", { apps: list(restarts) })] : []),
  ...(closes.length > 0 ? [t("https.closes", { apps: list(closes), box })] : []),
  // The others have none, or one that takes a key.
  ...(closes.includes("qBittorrent") ? [t("https.closes.phone")] : []),
];

async function describe(page: AddressPage) {
  const trouble = await troubleOf(page);
  if (page.state === "off") {
    const box = await boxName();
    const all = effects(page, box);
    return [
      `Off. ${box} is at ${atHome()}.`,
      ...(page.left ? [`! ${t("https.left", { domain: page.left })}`] : []),
      `${t("https.off", { box })} To set that up: erf address on <domain>`,
      ...(all.length > 0 ? ["What that does:", ...all.map((line) => `  ${line}`)] : []),
    ].join("\n");
  }
  if (page.state === "busy") {
    return [`${page.domain}: ${t(`https.step.${page.step}`)}`, ...(page.step !== "remove" && page.breaks.length > 0 ? [t("https.cancel.breaks", { apps: list(page.breaks) })] : [])].join("\n");
  }
  if (page.state === "failed") return `${page.domain} is not set up.\n! ${trouble}`;
  return [
    `https://${page.domain}`,
    ...(trouble ? [`! ${trouble}`] : []),
    t("https.on.apps", { address: `https://immich.${page.domain}` }),
    t("https.on.local", { address: atHome() }),
    t("https.on.key", { zone: page.zone }),
    `${t("https.open")}: ${page.hasTunnel ? t("https.open.on") : `off. ${t("https.open.text")} To turn that on: erf address add-tunnel`}`,
  ].join("\n");
}

async function show() {
  const page = await pageNow();
  return { text: await describe(page), json: page };
}

async function refuse({ problem, about }: AddressAnswer, help: string) {
  if (!problem) return;
  throw new Error([await wordsOf(problem, about), ...(OF_KEY.includes(problem) || problem === "key-cant-tunnel" ? [`The link to make one: erf ${help} --help`] : [])].join("\n"));
}

/** The page can say "on" before this: while the box looks at it again, and while erf-apply can still undo the switch. */
async function isWorking() {
  const { stdout } = await promisify(execFile)("systemctl", ["show", "--property=ActiveState,Job", "erf-address.service", "erf-apply.service"]);
  return /^(ActiveState=(activating|deactivating)|Job=[1-9])/m.test(stdout);
}

/** How it is once the box is done with what was asked. */
async function untilSettled({ say }: Call) {
  const seen = { step: "", answered: Date.now() };
  for (;; await sleep(1000)) {
    const now = await (async () => ({ isOver: !(await isWorking()), page: await pageNow() }))().catch((error: Error) => {
      // The dashboard restarts at another address.
      if (Date.now() - seen.answered > 180_000) throw error;
      return undefined;
    });
    if (!now) continue;
    seen.answered = Date.now();
    const { isOver, page } = now;
    if (page.state === "busy" && page.step !== seen.step) {
      say(t(`https.step.${page.step}`));
      seen.step = page.step;
    }
    if (!isOver) continue;
    if (page.state === "busy") throw new Error("It stopped halfway: journalctl -u erf-address says why. To go on: erf address again");
    return page;
  }
}

async function result(given: Call) {
  const page = await untilSettled(given);
  const trouble = await troubleOf(page);
  if (trouble) throw new Error(trouble);
  if (page.state === "on" && addressNow() !== page.domain) throw new Error("It was undone: journalctl -u erf-apply says why. To try again: erf address again");
  return { text: await describe(page), json: page };
}

const KEY = `The key comes from Cloudflare, where the domain has to be. Make one here, and pick your domain there, under Zone Resources:

    ${CLOUDFLARE_KEY}

It needs Zone, DNS, Edit and Zone, Zone, Read. It can change everything of that domain, and the box keeps it.`;
const TUNNEL_KEY = `It takes another key, with Account, Cloudflare Tunnel, Edit. Make one here:

    ${CLOUDFLARE_TUNNEL_KEY}

It can change all tunnels of your account. The box uses it once and doesn't keep it.`;

async function askKey(about: string) {
  // Not console.error: Bun makes that red.
  if (process.stdin.isTTY) process.stderr.write(`${about}\n\n`);
  const key = (await ask("Key (not shown while you type): ", true)).trim();
  if (!key) throw new WrongUse("It needs a key");
  return key;
}

async function turnOn(given: Call, asked: string) {
  const domain = asked.trim().toLowerCase();
  if (!DOMAIN.test(domain)) throw new WrongUse(t("https.problem.domain-wrong"));
  const before = await pageNow();
  if (before.state !== "off" && before.domain !== domain) throw new Error(`The address is ${before.domain} now, and there can be only one. First: erf address off`);
  if (before.state === "busy" && (await isWorking())) throw new Error(`The box is busy with ${domain} now. To wait until that is done: erf address again`);
  if (before.state === "off") for (const line of effects(before, await boxName())) given.say(line);
  const key = await askKey(KEY);
  const send = async (goOn: boolean) => {
    const answer = await call<AddressAnswer>("address/on", { domain, key, goOn });
    await refuse(answer, "address on");
    return answer;
  };
  const { others } = await send(false);
  if (others) {
    await confirm(given, t("https.others", { domains: list(others) }));
    await send(true);
  }
  const done = await result(given);
  if (done.json.state !== "on") throw new Error(`Someone stopped it: ${domain} is not set up.`);
  return done;
}

async function again(given: Call) {
  const { state } = await pageNow();
  if (state === "off") throw new Error("There is no address to try again with. To set one up: erf address on <domain>");
  // While it is busy this would begin from the start.
  if (state !== "busy" || !(await isWorking())) await refuse(await call<AddressAnswer>("address/again", { goOn: given.flags["go-on"] === true }), "address on");
  return result(given);
}

async function turnOff(given: Call) {
  const before = await pageNow();
  if (before.state === "off") return show();
  const { domain, breaks } = before;
  const box = await boxName();
  if (before.state === "busy" && before.step === "switch") throw new Error(`The box is moving to ${domain} now, which takes a few minutes. Once erf address says that it is there: erf address off`);
  const hasTunnel = before.state === "on" && before.hasTunnel === true;
  const restarts = before.restarts.filter((app) => !breaks.includes(app));
  const why = [
    ...(breaks.length > 0 ? [t("https.breaks", { apps: list(breaks) })] : []),
    ...(before.state === "on" ? [t("https.remove.text", { box, address: atHome() })] : []),
    ...(before.state === "on" && restarts.length > 0 ? [t("https.restarts", { apps: list(restarts) })] : []),
  ];
  const isLeaving = before.state === "busy" && before.step === "remove";
  if (!isLeaving) {
    if (why.length > 0) await confirm(given, why.join(" "));
    await refuse(await call<AddressAnswer>("address/off", {}), "address on");
  }
  const page = await untilSettled(given);
  if (page.state !== "off") {
    const { problem = "unknown", about } = page;
    throw new Error(`${domain} is not removed. ${await wordsOf(problem, about)} To try again: erf address off`);
  }
  const text = [
    `${domain} is removed. ${box} is at ${atHome()}.`,
    ...(page.left ? [`! ${t("https.left", { domain: page.left })}`] : []),
    ...(hasTunnel ? [t("https.open.left")] : []),
  ].join("\n");
  return { text, json: page };
}

async function addTunnel(given: Call) {
  const before = await pageNow();
  if (before.state !== "on") throw new Error("That needs an address. First: erf address on <domain>");
  if (!before.hasTunnel) {
    await refuse(await call<AddressAnswer>("address/tunnel", { key: await askKey(TUNNEL_KEY) }), "address add-tunnel");
    await result(given);
  }
  return { text: `${t("https.open")}: ${t("https.open.on")}`, json: await pageNow() };
}

export const ADDRESS: Command[] = [
  { name: "address", does: "show your own domain with HTTPS, for the box and each app, and whether it works", examples: ["erf address"], routes: ["GET address"], run: show },
  {
    name: "address on",
    args: ["<domain>"],
    options: { yes: "don't ask" },
    does: "set up your own domain, or give the one there is a new key; takes some minutes",
    more: `${KEY}\n\nFrom a script, with the key in a file: erf address on lab.example.com < key.txt`,
    examples: ["erf address on lab.example.com", "erf address on lab.example.com < key.txt"],
    asks: "the key, also from a pipe; and yes if it can change other domains as well, without --yes",
    routes: ["POST address/on"],
    run: turnOn,
  },
  {
    name: "address again",
    options: { "go-on": "also when the box can't find the name, as when your router blocks it" },
    does: "try again to set up your own domain, after a problem",
    examples: ["erf address again", "erf address again --go-on"],
    routes: ["POST address/again"],
    run: again,
  },
  {
    name: "address off",
    options: { yes: "don't ask" },
    does: "remove your own domain, or stop setting it up; the box stays at its address at home",
    examples: ["erf address off"],
    asks: "yes when the address is on, without --yes",
    routes: ["POST address/off"],
    run: turnOff,
  },
  {
    name: "address add-tunnel",
    does: "make a tunnel of Cloudflare, so that you can open links of an app to everyone; by itself it opens nothing",
    more: TUNNEL_KEY,
    examples: ["erf address add-tunnel", "erf address add-tunnel < key.txt"],
    asks: "the key, also from a pipe",
    routes: ["POST address/tunnel"],
    run: addTunnel,
  },
];
