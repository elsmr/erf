// Which versions of erf this box can get, for root: `erf update`, see erf.ts. Only the list that the release workflow signed
// says so, and where a version is and what has to be in it. Nobody can bring an address or a hash of their own.
import * as fs from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { INFLIGHT, jsonFiles, readJson, STATUS, UPDATE, write } from "./lib.ts";
import { type Index, INDEX_URL, openIndex, type Published, Refused, REPO, type Version } from "./release.ts";
import type { ApplyStatus } from "./request.ts";

/** The highest serial so far, just the number. Without it, whoever can hold back a new list could bring back an old one. */
const SEEN = "/var/lib/erf/seen-serial";
const MAX_BYTES = 4 * 1024 * 1024;
const DAY = 86_400_000;
/** No fixed rhythm for releases, so this is worth a line and no reason to stop. */
const OLD_DAYS = 45;

const wrongClock = () => new Error(`this box's clock is wrong: it says ${new Date().toUTCString()}. Versions can only be checked when it is right`);

/** Only what makes no sense at all is `Refused`; the rest passes by itself. */
function unreachable(error: unknown): never {
  if (error instanceof Refused) throw error;
  const { code } = error as { code?: string };
  if (code === "CERT_NOT_YET_VALID" || code === "CERT_HAS_EXPIRED") throw wrongClock();
  throw new Error("can't reach GitHub to see which versions there are. Is the internet working? Otherwise try again later", { cause: error });
}

async function read(body: AsyncIterable<Uint8Array>) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new Refused("the list of versions is far too long to be one");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString();
}

async function fetchList() {
  // Not compressed: a few bytes can become a lot. The time limit is for all of it.
  const init = { redirect: "manual", decompress: false, headers: { "Accept-Encoding": "identity" }, signal: AbortSignal.timeout(30_000) } as const;
  const response = await fetch(INDEX_URL, init).catch(unreachable);
  if (response.status >= 300 && response.status < 400) throw new Refused("the list of versions is not where it should be: GitHub points somewhere else");
  if (!response.ok) throw new Error(`GitHub doesn't have the list of versions right now (${response.status}); try again later`);
  const time = Date.parse(response.headers.get("Date") ?? "");
  // Sigstore's keys would seem too old or too new, and cosign can't tell that from having no internet.
  if (Math.abs(time - Date.now()) > DAY) throw wrongClock();
  return read(response.body!).catch(unreachable);
}

const highestSeen = () => (fs.existsSync(SEEN) ? readJson<number>(SEEN) : 0);

export async function findVersions(): Promise<Index> {
  const text = await fetchList();
  const index = openIndex(text, highestSeen());
  // Versions are never taken out of the list. Without this, a box that never saw one would say that there is nothing newer.
  const current = currentVersion();
  if (current !== null && !index.erf.versions.some(({ version }) => version === current))
    throw new Refused(`this list of versions is an old one: it doesn't have ${current}, which this box runs`);
  // Read again: checking takes seconds, and another look can have seen a newer one meanwhile.
  write(SEEN, Math.max(index.serial, highestSeen()));
  return index;
}

export const isOld = ({ signed }: Index) => Date.now() - Date.parse(signed) > OLD_DAYS * DAY;

/** Of what runs, which is not always what git has. Null for a system that is not made from a release. */
export const currentVersion = () => readJson<{ version?: string | null }>("/run/current-system/etc/erf/apply.json").version ?? null;

export const isNewer = (version: string, current: string | null) => current === null || Bun.semver.order(version, current) > 0;

export function pick({ versions }: Published, wanted: string, current: string | null): Version {
  const found = versions.find(({ version }) => version === wanted);
  if (!found) throw new Refused(`there is no version ${wanted}`);
  if (found.withdrawn) throw new Refused(`version ${wanted} was withdrawn`);
  if (wanted === current) throw new Refused(`this box already runs version ${wanted}`);
  if (!isNewer(wanted, current)) throw new Refused(`version ${wanted} is older than ${current}, which this box runs`);
  if (found.url !== `${REPO}/releases/download/v${wanted}/erf.tar.gz`) throw new Refused(`version ${wanted} is not where erf's versions are`);
  return found;
}

/** Hands it to erf-apply, which checks the hash. `ended` is how that went; not waiting for it doesn't stop it. */
export function install(index: Index, wanted: string): { ended: Promise<ApplyStatus | undefined> } {
  // What it goes to could be newer than `wanted`.
  if (fs.existsSync(UPDATE) || (fs.existsSync(INFLIGHT) && readJson<{ update?: object }>(INFLIGHT).update))
    throw new Error("this box is being updated right now; try again when that is done");
  const { version, url, narHash } = pick(index.erf, wanted, currentVersion());
  const since = Math.floor(Date.now() / 1000);
  write(UPDATE, { version, url, narHash });
  const wait = async () => {
    while (fs.existsSync(UPDATE) || fs.existsSync(INFLIGHT)) await sleep(1000);
    const results = jsonFiles(STATUS).map((path) => readJson<ApplyStatus>(path));
    return results.findLast((status) => status.version === version && status.time >= since);
  };
  return { ended: wait() };
}
