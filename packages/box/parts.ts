// Which parts of the apps don't work, by what their own Docker says, for the dashboard: that has no way to any Docker. Only asks;
// see erf-parts in modules/realms.nix. Docker tells when something changes, so nothing runs while nothing happens.
//
// Usage: bun parts.ts <a file with Apps, as JSON>

import * as fs from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { exec, FAILING, readJson, write } from "@erf/common/lib.ts";

/** Those with containers that are installed. `compose`: the folder with what compose.ts made. */
type Apps = Record<string, { uid: number; compose: string }>;
type Service = { restart?: string; profiles?: string[] };
type Services = Record<string, Service>;
type Container = { State: string; Status: string; Labels: Record<string, string> };

/** What starts again at once is no news. */
const SETTLES = 3000;
const RETRY = 5000;
const LOOK_AGAIN = 600_000;
const TIMEOUT = 10_000;
/** The dashboard doesn't believe an old file; see failingNow in packages/server/api.ts. */
const STILL_HERE = 60_000;
/** An app can have broken into its own Docker. */
const MAX_ANSWER = 2 ** 20;

const EVENTS = encodeURIComponent(JSON.stringify({ type: ["container"], event: ["start", "die", "destroy", "health_status"] }));

/** By app. Not there: unknown. */
const known = new Map<string, string[]>();
const tell = () => write(FAILING, Object.fromEntries(known));
function learn(id: string, failing: string[] | null) {
  if (JSON.stringify(known.get(id) ?? null) === JSON.stringify(failing)) return;
  if (failing) known.set(id, failing);
  else known.delete(id);
  tell();
}

const ask = (uid: number, path: string, signal: AbortSignal) =>
  // Without a limit of its own, or Bun ends a connection on which nothing comes for 5 minutes.
  fetch(`http://docker${path}`, { unix: `/run/user/${uid}/docker.sock`, signal, timeout: false } as RequestInit);

async function containersOf(uid: number, signal: AbortSignal): Promise<Container[]> {
  const response = await ask(uid, "/containers/json?all=1", signal);
  const pieces: Uint8Array[] = [];
  for await (const piece of response.body!) {
    pieces.push(piece);
    if (pieces.reduce((sum, { length }) => sum + length, 0) > MAX_ANSWER) throw new Error("too much");
  }
  return JSON.parse(Buffer.concat(pieces).toString()) as Container[];
}

/** Null while its health check has not said anything yet. */
function works({ State, Status }: Container, { restart = "no" }: Service) {
  // Done, if nobody said that it has to go on.
  if (State === "exited") return Status.startsWith("Exited (0)") && !["always", "unless-stopped"].includes(restart);
  if (State !== "running") return false;
  if (Status.endsWith("(health: starting)")) return null;
  return !Status.endsWith("(unhealthy)");
}

/** Null when it can't be told yet. One that starts is as it was. */
export function failingIn(services: Services, containers: Container[], before: string[] | undefined): string[] | null {
  const parts = Object.entries(services).map(([part, service]) => {
    const own = containers.filter(({ Labels }) => Labels["com.docker.compose.service"] === part && Labels["com.docker.compose.oneoff"] !== "True");
    const each = own.map((one) => works(one, service));
    return { part, works: own.length === 0 || each.includes(false) ? false : each.includes(null) ? null : true };
  });
  const failing = parts.filter(({ part, works }) => works === false || (works === null && before?.includes(part))).map(({ part }) => part);
  return !before && failing.length === 0 && parts.some(({ works }) => works === null) ? null : failing;
}

/** Whether Compose is done with it, also when that failed. Before that, parts are not there yet, or still off. */
async function isStarted(id: string) {
  const { stdout } = await exec("systemctl", ["show", "-p", "SubState", "--value", `erf-app-${id}.service`], { timeout: TIMEOUT });
  return ["exited", "auto-restart", "failed"].includes(stdout.trim());
}

/** Until its Docker goes away, or gives no answer. */
async function follow(id: string, uid: number, services: Services) {
  const ended = new AbortController();
  const { signal } = ended;
  // `looking`: one at a time, or an older answer could come last. `suspects`: failed the last time, which can be a dip.
  const now: { timer?: Timer; looking: Promise<void>; suspects: string[] } = { looking: Promise.resolve(), suspects: [] };
  const lookSoon = () => {
    now.timer ??= setTimeout(() => {
      now.timer = undefined;
      now.looking = now.looking.then(look).catch((error: unknown) => ended.abort(error));
    }, SETTLES);
  };
  const look = async () => {
    const before = known.get(id);
    const failing = failingIn(services, await containersOf(uid, AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT)])), before);
    const news = failing?.filter((part) => !before?.includes(part)) ?? [];
    const isSure = news.every((part) => now.suspects.includes(part)) && (news.length === 0 || (await isStarted(id)));
    now.suspects = news;
    if (signal.aborted) return;
    if (isSure) learn(id, failing);
    else lookSoon();
  };
  // Also for a Docker that hangs: that gives no answer to this.
  const regularly = setInterval(lookSoon, LOOK_AGAIN);
  try {
    // First, or what happens in between is missed.
    const { body } = await ask(uid, `/events?filters=${EVENTS}`, signal);
    lookSoon();
    for await (const _ of body!) lookSoon();
  } finally {
    clearInterval(regularly);
    clearTimeout(now.timer);
    ended.abort();
  }
}

async function keepFollowing(id: string, { uid, compose }: Apps[string]) {
  // An app that is refused has none.
  const file = join(compose, "compose.json");
  if (!fs.existsSync(file)) return;
  // Nobody starts those of a profile.
  const services = Object.fromEntries(Object.entries(readJson<{ services: Services }>(file).services).filter(([, { profiles = [] }]) => profiles.length === 0));
  for (;;) {
    // Mostly because it is not running.
    await follow(id, uid, services).catch(() => {});
    learn(id, null);
    await sleep(RETRY);
  }
}

if (import.meta.main) {
  tell();
  setInterval(tell, STILL_HERE);
  for (const [id, app] of Object.entries(readJson<Apps>(process.argv[2]!))) void keepFollowing(id, app);
}
