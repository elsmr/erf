// The box's own address with HTTPS, under a domain of its people; see modules/address.nix. As root: `address.ts ask` does what
// the dashboard asks for, and `address.ts keep` the rest: the records, the certificate, and only then the change of address,
// so that nothing changes when one of those fails. Every hour it looks whether they are still right. The dashboard only reads.
import { randomUUID, X509Certificate } from "node:crypto";
import { Resolver } from "node:dns/promises";
import * as fs from "node:fs";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { setTimeout as sleep } from "node:timers/promises";
import { claimedBy } from "./changes.ts";
import { answerOver, exec, readJson, REQUESTS, run, STATUS, wait, write } from "./lib.ts";
import { OWN_ADDRESS, type AddressAnswer, type AddressInfo, type AddressProblem, type AddressStep, type ApplyStatus, type By, DOMAIN, type Notice } from "./request.ts";

/** Only there while there is an address, or one is being made. With the key, so with the other secrets, and in backups. */
const SETUP = "/var/lib/erf/secrets/address.json";
/** How it goes, for the dashboard. Also right after a start, before anything was looked at. */
const NOW = "/var/lib/erf/address-now.json";
/** Stays when the address is removed: the same certificate can be had only five times a week. */
const LEGO = "/var/lib/erf/address";
/** For the proxy: certificate and key in one file, so that they always belong together. */
const TLS = "/var/lib/erf/tls/box.pem";
const API = process.env.CLOUDFLARE_BASE_URL ?? "https://api.cloudflare.com/client/v4";
const DAY = 86_400;

/**
 * `id`: in the comment of its records, or a box would take those of another one of the same owner for its own. `ip`: what they say. `looked`: when all was right last. `isSwitching`: the change of address was asked for. `failure`:
 * it doesn't go on until someone asks again. `anyRouter`: also when the router doesn't know the name.
 */
type Setup = {
  id: string;
  domain: string;
  key: string;
  by: By;
  zone?: string;
  ip?: string;
  looked?: number;
  isSwitching?: true;
  isLeaving?: true;
  anyRouter?: true;
  failure?: { problem: AddressProblem; about?: string };
};

class Problem extends Error {
  readonly problem: AddressProblem;
  readonly about?: string;
  constructor(problem: AddressProblem, about?: string) {
    super(about ? `${problem}: ${about}` : problem);
    this.problem = problem;
    this.about = about;
  }
}

function readIfThere<T>(path: string): T | null {
  try {
    return readJson<T>(path);
  } catch {
    return null;
  }
}

const seconds = () => Math.floor(Date.now() / 1000);
const setupNow = () => readIfThere<Setup>(SETUP);
const addressNow = () => readJson<{ address?: string | null }>("/etc/erf/apps.json").address ?? null;
const tell = (info: AddressInfo) => write(NOW, info);

// --- Cloudflare ---

type Zone = { id: string; name: string; status: string };
type DnsRecord = { id: string; type: string; name: string; content: string; proxied?: boolean; comment?: string | null };

/** `refused`: what it means when Cloudflare says that this key may not. */
async function cloudflare<T>(key: string, refused: AddressProblem, path: string, method = "GET", body?: unknown): Promise<T> {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(20_000),
  }).catch(() => {
    throw new Problem("provider-unreachable");
  });
  const answer = (await response.json().catch(() => null)) as { success?: boolean; result?: T; errors?: unknown } | null;
  if (response.ok && answer?.success) return answer.result!;
  // Not to stdout, where the dashboard gets its answer.
  console.error(`Cloudflare answers ${response.status} to ${method} ${path.replace(/\?.*/, "")}: ${JSON.stringify(answer?.errors ?? null).slice(0, 500)}`);
  // 400 is for what isn't a key at all.
  throw new Problem([400, 401, 403].includes(response.status) ? refused : "provider-unreachable");
}

/** The domain at Cloudflare that this name is under: the longest one. */
async function zoneOf({ domain, key }: Setup): Promise<Zone> {
  const labels = domain.split(".");
  for (const at of labels.slice(0, -1).keys()) {
    const [zone] = await cloudflare<Zone[]>(key, "key-wrong", `/zones?name=${labels.slice(at).join(".")}`);
    if (!zone) continue;
    if (zone.status !== "active") throw new Problem("domain-not-active", zone.name);
    return zone;
  }
  throw new Problem("domain-not-there", domain);
}

const recordsAt = async ({ key }: Setup, { id }: Zone, name: string) =>
  (await cloudflare<DnsRecord[]>(key, "key-cant-change", `/zones/${id}/dns_records?per_page=100&name=${encodeURIComponent(name)}`)).filter(
    (one) => one.name === name && ["A", "AAAA", "CNAME"].includes(one.type),
  );

/** What the box's own records say about themselves at Cloudflare. */
const commentOf = ({ id }: Setup) => `Made by erf ${id}`;
const namesOf = ({ domain }: Setup) => [domain, `*.${domain}`];

/** The records there are of the box's names. Throws when someone else uses one. */
async function ownRecords(setup: Setup, zone: Zone, ip: string) {
  const found = await Promise.all(namesOf(setup).map(async (name) => ({ name, records: await recordsAt(setup, zone, name) })));
  const taken = found.find(({ records }) => records.some(({ comment, type, content }) => comment !== commentOf(setup) && !(type === "A" && content === ip)));
  if (taken) throw new Problem("name-in-use", taken.name);
  return found;
}

async function setRecords(setup: Setup, zone: Zone, ip: string) {
  for (const { name, records } of await ownRecords(setup, zone, ip)) {
    const [record] = records;
    if (record?.content === ip && !record.proxied) continue;
    const path = `/zones/${zone.id}/dns_records`;
    const wanted = { type: "A", name, content: ip, ttl: 300, proxied: false, comment: commentOf(setup) };
    await cloudflare(setup.key, "key-cant-change", record ? `${path}/${record.id}` : path, record ? "PUT" : "POST", wanted);
  }
}

async function removeRecords(setup: Setup) {
  const zone = await zoneOf(setup);
  for (const name of namesOf(setup)) {
    for (const { id, comment } of await recordsAt(setup, zone, name)) {
      if (comment === commentOf(setup)) await cloudflare(setup.key, "key-cant-change", `/zones/${zone.id}/dns_records/${id}`, "DELETE");
    }
  }
}

// --- the steps ---

/** At home. */
async function ownIp() {
  const { stdout } = await exec("ip", ["-4", "-json", "route", "get", "1.1.1.1"]).catch(() => {
    throw new Problem("provider-unreachable");
  });
  return (JSON.parse(stdout) as { prefsrc: string }[])[0]!.prefsrc;
}

const endOf = (pem: string) => Math.floor(Date.parse(new X509Certificate(pem).validTo) / 1000);
const certificateNow = () => {
  try {
    const pem = fs.readFileSync(TLS, "utf8");
    return { pem, until: endOf(pem) };
  } catch {
    return null;
  }
};

/** Gets one, or a new one when it is time for that. */
async function getCertificate({ domain, key }: Setup) {
  process.env.CLOUDFLARE_DNS_API_TOKEN = key;
  const names = ["-d", domain, "-d", `*.${domain}`];
  const { ok, log } = await run("lego", "run", "--accept-tos", "--path", LEGO, "--dns", "cloudflare", "--key-type", "ec256", "--no-random-sleep", ...names);
  if (!ok) throw new Problem(/rateLimited/.test(log) ? "certificate-limit" : "certificate");
  const pem = ["crt", "key"].map((kind) => fs.readFileSync(join(LEGO, "certificates", `${domain}.${kind}`), "utf8")).join("\n");
  if (pem === certificateNow()?.pem) return;
  // The folder gives them its group, which is the proxy's.
  fs.writeFileSync(`${TLS}.tmp`, pem, { mode: 0o640, flush: true });
  fs.renameSync(`${TLS}.tmp`, TLS);
  if (addressNow() === domain) await run("systemctl", "reload-or-restart", "caddy.service");
}

const knows = async (servers: string[], domain: string, ip: string) => {
  const resolver = new Resolver({ timeout: 2000, tries: 1 });
  resolver.setServers(servers);
  const found = await resolver.resolve4(domain).catch((): string[] => []);
  return found.includes(ip);
};

/** Many routers leave out an answer that is an address at home. */
async function askRouter(domain: string, ip: string) {
  const publicly = process.env.LEGO_DNS_RESOLVERS!;
  // Before that the router could remember for half an hour that there is no such name.
  if (await wait(async () => ((await knows([publicly], domain, ip)) ? null : "not yet"), 60)) throw new Problem("name-not-found", domain);
  const routers = [...fs.readFileSync("/etc/resolv.conf", "utf8").matchAll(/^nameserver ([0-9.]+)$/gm)].map((found) => found[1]!);
  if (routers.length > 0 && (await wait(async () => ((await knows(routers, domain, ip)) ? null : "not yet"), 10))) throw new Problem("router-blocks", domain);
}

/** Through erf-apply, which undoes it when the box doesn't answer there. */
async function change(address: string | null, by: By) {
  const id = randomUUID();
  write(join(REQUESTS, `${id}.json`), { app: OWN_ADDRESS, address, by });
  for (;;) {
    const status = readIfThere<ApplyStatus>(join(STATUS, `${id}.json`));
    if (status?.state === "applied") return;
    if (status && status.state !== "applying") throw new Problem("switch", status.reason);
    await sleep(500);
  }
}

// --- as root ---

const asProblem = (error: unknown) => {
  if (error instanceof Problem) return error;
  console.error(error);
  return new Problem("unknown");
};

async function setUp(setup: Setup) {
  const { domain } = setup;
  const isOn = addressNow() === domain;
  const at = (step: AddressStep) => isOn || tell({ state: "busy", domain, step });
  const ip = await ownIp();
  if (isOn && ip === setup.ip && certificateNow() && seconds() - (setup.looked ?? 0) < DAY) return setup;
  at("names");
  const zone = await zoneOf(setup);
  await setRecords(setup, zone, ip);
  at("certificate");
  await getCertificate(setup);
  if (!isOn && !setup.anyRouter) {
    at("router");
    await askRouter(domain, ip);
  }
  const done: Setup = { ...setup, zone: zone.name, ip, looked: seconds() };
  if (!isOn) {
    write(SETUP, { ...done, isSwitching: true } satisfies Setup);
    at("switch");
    await change(domain, setup.by);
  }
  write(SETUP, done);
  return done;
}

async function takeDown(setup: Setup) {
  const { domain, by } = setup;
  tell({ state: "busy", domain, step: "remove" });
  if (addressNow() !== null || setup.isSwitching) await change(null, by);
  const isGone = await removeRecords(setup).then(() => true, asProblem);
  fs.rmSync(TLS, { force: true });
  fs.rmSync(SETUP);
  tell({ state: "off", ...(isGone !== true && { left: domain }) });
}

async function keep() {
  const setup = setupNow();
  if (!setup) return;
  const { domain, failure } = setup;
  if (failure) return tell({ state: "failed", domain, ...failure });
  try {
    if (setup.isLeaving) return await takeDown(setup);
    const { zone = domain, ip = "" } = await setUp(setup);
    tell({ state: "on", domain, zone, ip, until: certificateNow()?.until ?? null });
  } catch (error) {
    const { problem, about, message } = asProblem(error);
    console.log(`${domain}: ${message}`);
    const failure = { problem, ...(about && { about }) };
    // What works goes on, and it tries again in an hour. Not removing it: someone has to ask for that again.
    if (setup.isLeaving) write(SETUP, { ...setup, isLeaving: undefined } satisfies Setup);
    if (addressNow() === domain) return tell({ state: "on", domain, zone: setup.zone ?? domain, ip: setup.ip ?? "", until: certificateNow()?.until ?? null, ...failure });
    write(SETUP, { ...setupNow()!, isSwitching: undefined, failure } satisfies Setup);
    tell({ state: "failed", domain, ...failure });
  }
}

type Asked = { action: string; by: unknown; domain?: string; key?: string; goOn?: boolean };

/** What can be wrong with a key, before anything is kept or changed. */
async function look(setup: Setup): Promise<string[]> {
  const { domain, key } = setup;
  if (!DOMAIN.test(domain)) throw new Problem("domain-wrong");
  if (!/^[\x21-\x7e]{20,200}$/.test(key)) throw new Problem("key-wrong");
  if (/^(cfk_|[0-9a-f]{37}$)/.test(key)) throw new Problem("key-global");
  const zone = await zoneOf(setup);
  await ownRecords(setup, zone, await ownIp());
  // Cloudflare has refused this list to keys for one domain: then there are no others.
  const all = await cloudflare<Zone[]>(key, "key-wrong", "/zones?per_page=50").catch((error: unknown) => {
    if (asProblem(error).problem !== "key-wrong") throw error;
    return [];
  });
  return all.map(({ name }) => name).filter((name) => name !== zone.name);
}

async function answer({ action, by: said, domain = "", key = "", goOn = false }: Asked): Promise<AddressAnswer> {
  const by = claimedBy(said);
  const [setup, now] = [setupNow(), addressNow()];
  const start = async (next: Setup, step: AddressStep) => {
    write(SETUP, next);
    if (now !== next.domain || next.isLeaving) tell({ state: "busy", domain: next.domain, step });
    // What it was doing is over.
    await exec("systemctl", ["restart", "--no-block", "erf-address.service"]);
    return {};
  };
  // Without a setup it has no key to remove the records with, but the address can go.
  const there = setup ?? (now === null ? null : { id: "", domain: now, key: "", by });
  if (action === "end-streams") {
    await exec("systemctl", ["reload", "caddy.service"]);
    return {};
  }
  if (action === "off" && there) return start({ ...there, by, failure: undefined, isLeaving: true }, "remove");
  if (action === "again" && setup) return start({ ...setup, by, failure: undefined, ...(goOn && { anyRouter: true as const }) }, "names");
  if (action !== "on" || (there && there.domain !== domain)) return { problem: "domain-wrong" };
  const next: Setup = { id: setup?.id ?? randomUUID().slice(0, 8), domain, key, by };
  try {
    const others = await look(next);
    return others.length > 0 && !goOn ? { others } : await start(next, "names");
  } catch (error) {
    const { problem, about } = asProblem(error);
    return { problem, ...(about && { about }) };
  }
}

// --- for the dashboard ---

export function addressInfo(): AddressInfo {
  const domain = addressNow();
  // With an address but without the rest, as when only state.json was put back, a new key helps.
  const unknown: AddressInfo = domain ? { state: "on", domain, zone: domain, ip: "", until: null, problem: "key-wrong" } : { state: "off" };
  return readIfThere<AddressInfo>(NOW) ?? unknown;
}

/** It is renewed a month before the end. */
export function addressNotices(): Notice[] {
  const info = addressInfo();
  const isLate = info.state === "on" && info.problem !== undefined && info.until !== null && info.until < Date.now() / 1000 + 14 * DAY;
  return isLate ? [{ kind: "address-ends", id: "address-ends", level: "warn", since: null, canDismiss: false }] : [];
}

export const askAddress = async (asked: Asked): Promise<AddressAnswer> => JSON.parse(await answerOver("/run/erf-address-ask.sock", JSON.stringify(asked)));

/**
 * The proxy asks who someone is when they open something, and that can stay open for days. Loading its settings again ends all
 * of it for apps with the box's sign-in in front; whoever may be there is back in a moment.
 */
export function endStreams() {
  if (process.env.ERF_OWN_ADDRESS) askAddress({ action: "end-streams", by: "box" }).catch((error: unknown) => console.error("ending what is open in apps:", error));
}

// Not import.meta.main: this is also in the dashboard's one file.
if (process.argv[2] === "keep") await keep();
if (process.argv[2] === "ask") console.log(JSON.stringify(await answer(JSON.parse(await text(process.stdin)))));
