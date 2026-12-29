// What the containers of apps write. It has a journal of its own, which the dashboard may read, unlike the box's: see
// modules/realms.nix.

import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { stripVTControlCharacters } from "node:util";
import { Refused } from "@erf/common/codes.ts";
import type { LogLine, LogPage } from "@erf/contract/request.ts";

export const PAGE = 200;
const MAX_TEXT = 4000;
// A search for something rare reads all there is, about 10 s for a full journal, and a few of those must not keep the box busy.
const MAX_SECONDS = 20;
const MAX_RUNNING = 4;

// Docker's own way in: what else is there of an app is about Docker and its user manager. journald says itself whose slice
// it is, so an app can't write lines for another one.
const READ = ["--namespace=erf-apps", "--quiet", "--no-pager", "--all", "--output=json", "--output-fields=MESSAGE,CONTAINER_NAME"];
const from = (app: string, slice: string, part: string | null = null) => {
  const own = `_SYSTEMD_SLICE=${slice}`;
  // The second is what a virtual machine shows on its console, see modules/vm.nix. Other apps have nothing like it.
  return [
    ...[own, "_TRANSPORT=journal", ...(part ? [`CONTAINER_NAME=${part}`, `CONTAINER_NAME=${app}-${part}-1`] : [])],
    ...(!part || part === "system" ? ["+", own, "_TRANSPORT=stdout", "CONTAINER_NAME=system"] : []),
  ];
};

type Entry = Partial<Record<"MESSAGE" | "CONTAINER_NAME" | "__CURSOR" | "__REALTIME_TIMESTAMP", string | number[] | null>>;

/** Compose calls it <app>-<part>-1, unless the app has a name of its own for it. */
const partOf = (app: string, container: string) =>
  container.startsWith(`${app}-`) ? container.slice(app.length + 1).replace(/-\d+$/, "") : container;

export function lineOf(app: string, json: string): LogLine[] {
  const { MESSAGE, CONTAINER_NAME, __CURSOR, __REALTIME_TIMESTAMP } = JSON.parse(json) as Entry;
  if (typeof __CURSOR !== "string" || MESSAGE === null || MESSAGE === undefined || typeof CONTAINER_NAME !== "string") return [];
  // The journal gives bytes when it isn't plain text, as with colours.
  const message = stripVTControlCharacters(typeof MESSAGE === "string" ? MESSAGE : Buffer.from(MESSAGE).toString());
  const text = message.length > MAX_TEXT ? `${message.slice(0, MAX_TEXT)}…` : message;
  return [{ id: __CURSOR, time: Number(__REALTIME_TIMESTAMP) / 1e6, part: partOf(app, CONTAINER_NAME), text }];
}

export function checkCursor(id: string) {
  if (!/^[\w=;]{1,300}$/.test(id)) throw new Refused(400, "That is not a line of the log");
}

/** As plain text: every sign that means something in a pattern gets a \. */
export const plain = (text: string) => text.replace(/[^\p{L}\p{N}\s]/gu, "\\$&");

/** `after` finds the oldest ones after it, the others the newest: their order is that of the answer. */
export function argumentsFor(app: string, slice: string, query: URLSearchParams): string[] {
  const [before, after, part, search] = ["before", "after", "part", "search"].map((key) => query.get(key) || null);
  for (const id of [before, after]) if (id) checkCursor(id);
  if (part && !/^[\w.-]{1,100}$/.test(part)) throw new Refused(400, "That is not a part of the app");
  return [
    ...READ,
    ...(after ? [`--after-cursor=${after}`, `--lines=+${PAGE}`] : ["--reverse", `--lines=${PAGE + 2}`]),
    ...(before && !after ? [`--cursor=${before}`] : []),
    ...(search ? [`--grep=${plain(search.slice(0, 200))}`, "--case-sensitive=no"] : []),
    ...from(app, slice, part),
  ];
}

const running = new Set<object>();

type Read = { lines: string[]; isCut: boolean };

/** Only a few at a time. `isCut`: it took too long; then these are the lines that it found so far. */
export async function readJournal(args: string[], signal?: AbortSignal): Promise<Read> {
  if (running.size >= MAX_RUNNING) throw new Refused(503, "Too many people are reading logs. Try again in a moment");
  // By line, or the last few that a slow search found would be lost with it.
  const child = spawn("stdbuf", ["-oL", "journalctl", ...args], { stdio: ["ignore", "pipe", "pipe"], signal });
  running.add(child);
  const [timedOut, lines, trouble] = [new AbortController(), [] as string[], [] as Buffer[]];
  const timer = setTimeout(() => {
    timedOut.abort();
    child.kill();
  }, MAX_SECONDS * 1000);
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  createInterface({ input: child.stdout }).on("line", (line) => lines.push(line)).on("close", resolve);
  child.stderr.on("data", (data: Buffer) => trouble.push(data));
  // Nobody waits for it anymore.
  child.on("error", (error) => (signal?.aborted ? resolve() : reject(error)));
  await promise.finally(() => {
    clearTimeout(timer);
    running.delete(child);
  });
  const isCut = timedOut.signal.aborted;
  // It ends with 1 when nothing was found, and also when something is wrong; only then does it say so.
  if (trouble.length > 0 && !isCut) throw new Error(`journalctl: ${Buffer.concat(trouble).toString().trim().slice(0, 500)}`);
  // The last one can be half a line.
  return { lines: isCut ? lines.filter((line) => line.endsWith("}")) : lines, isCut };
}

/** `PAGE` long, or shorter when there is no more. */
export async function logOf(app: string, slice: string, query: URLSearchParams, signal?: AbortSignal): Promise<LogPage> {
  const { lines, isCut } = await readJournal(argumentsFor(app, slice, query), signal);
  const found = lines.flatMap((line) => lineOf(app, line));
  if (query.get("after")) return { lines: found, hasOlder: true };
  // The one it starts at is known already.
  const older = found.filter(({ id }) => id !== query.get("before"));
  return { lines: older.slice(0, PAGE).reverse(), hasOlder: older.length > PAGE || (isCut && older.length > 0), ...(isCut && { isCut }) };
}

// --- following ---

type Follower = { ready: Promise<void>; listeners: Set<Follow>; flush: () => void; stop: () => void };
type Follow = { lines: (lines: LogLine[]) => void; ended: () => void };
/** One per app, however many people look. */
const followers = new Map<string, Follower>();
const EVERY = 200;

function startFollower(app: string, slice: string): Follower {
  const listeners = new Set<Follow>();
  // The last line there is comes at once, and says that it is listening.
  const child = spawn("journalctl", [...READ, ...from(app, slice), "--follow", "--lines=1"], { stdio: ["ignore", "pipe", "ignore"] });
  const waiting: LogLine[] = [];
  const { promise: ready, resolve } = Promise.withResolvers<void>();
  // An app that never wrote anything has no last line.
  const state: { isLate?: true } = {};
  const patience = setTimeout(() => {
    state.isLate = true;
    resolve();
  }, 2000);
  createInterface({ input: child.stdout }).on("line", (line) => {
    // What was written since then is nowhere: whoever listens asks again, after the last line they had.
    if (state.isLate) return end();
    clearTimeout(patience);
    resolve();
    try {
      waiting.push(...lineOf(app, line));
    } catch (error) {
      // Half a line, when it was killed.
      console.error(`a line of ${app}:`, error);
    }
    // Of an app that writes more than anyone can read; the rest is in the log.
    if (waiting.length > PAGE * 5) waiting.splice(0, waiting.length - PAGE * 5);
  });
  const flush = () => {
    const lines = waiting.splice(0);
    if (lines.length > 0) for (const listener of listeners) listener.lines(lines);
  };
  const timer = setInterval(flush, EVERY);
  const stop = () => {
    clearInterval(timer);
    clearTimeout(patience);
    if (followers.get(app) === follower) followers.delete(app);
    child.kill();
  };
  // Whoever listened asks again, and goes on after the last line they had.
  const end = () => {
    stop();
    resolve();
    for (const listener of listeners) listener.ended();
  };
  child.on("error", end).on("exit", end);
  const follower = { ready, listeners, flush, stop };
  return follower;
}

/** New lines of an app from now on, all of its parts; resolves once none can be missed. */
export async function follow(app: string, slice: string, listener: Follow): Promise<() => void> {
  const follower = followers.get(app) ?? startFollower(app, slice);
  followers.set(app, follower);
  // What waits is from before this one came.
  follower.flush();
  follower.listeners.add(listener);
  await follower.ready;
  return () => {
    follower.listeners.delete(listener);
    if (follower.listeners.size === 0) follower.stop();
  };
}

/** The same choice as in `argumentsFor`, for a line that is new. */
export function fits({ part, text }: LogLine, query: URLSearchParams): boolean {
  const [wanted, search] = [query.get("part"), query.get("search")?.toLowerCase()];
  return (!wanted || part === wanted) && (!search || text.toLowerCase().includes(search));
}
