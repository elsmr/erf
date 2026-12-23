// What apps write, from the journal. Needs the group systemd-journal, see modules/erf.nix.

import { execFile } from "node:child_process";
import { stripVTControlCharacters } from "node:util";
import { Refused } from "./codes.ts";
import type { LogLine, LogPage } from "./request.ts";

const PAGE = 200;
const MAX_TEXT = 4000;
// A search for something rare reads all there is, and a few of those must not keep the box busy.
const MAX_SECONDS = 5;
const MAX_RUNNING = 4;

type Entry = Partial<Record<"MESSAGE" | "CONTAINER_NAME" | "__CURSOR" | "__REALTIME_TIMESTAMP", string | number[] | null>>;

/** Compose calls it <app>-<part>-1, unless the app has a name of its own for it. */
const partOf = (app: string, container: string) =>
  container.startsWith(`${app}-`) ? container.slice(app.length + 1).replace(/-\d+$/, "") : container;

export function lineOf(app: string, json: string): LogLine[] {
  const { MESSAGE, CONTAINER_NAME, __CURSOR, __REALTIME_TIMESTAMP } = JSON.parse(json) as Entry;
  if (typeof __CURSOR !== "string" || MESSAGE === null || MESSAGE === undefined) return [];
  // The journal gives bytes when it isn't plain text, as with colours.
  const message = stripVTControlCharacters(typeof MESSAGE === "string" ? MESSAGE : Buffer.from(MESSAGE).toString());
  const text = message.length > MAX_TEXT ? `${message.slice(0, MAX_TEXT)}…` : message;
  const part = typeof CONTAINER_NAME === "string" ? partOf(app, CONTAINER_NAME) : "";
  return [{ id: __CURSOR, time: Number(__REALTIME_TIMESTAMP) / 1e6, part, text }];
}

/** `after` finds the oldest ones after it, the others the newest: their order is that of the answer. */
export function argumentsFor(app: string, slice: string, query: URLSearchParams): string[] {
  const [before, after, part, search] = ["before", "after", "part", "search"].map((key) => query.get(key) || null);
  for (const id of [before, after]) if (id && !/^[\w=;]{1,300}$/.test(id)) throw new Refused(400, "That is not a line of the log");
  if (part && !/^[\w.-]{1,100}$/.test(part)) throw new Refused(400, "That is not a part of the app");
  return [
    ...["--quiet", "--no-pager", "--all", "--output=json", "--output-fields=MESSAGE,CONTAINER_NAME"],
    ...(after ? [`--after-cursor=${after}`, `--lines=+${PAGE}`] : ["--reverse", `--lines=${PAGE + 2}`]),
    ...(before && !after ? [`--cursor=${before}`] : []),
    // As plain text: every sign that means something in a pattern gets a \.
    ...(search ? [`--grep=${search.slice(0, 200).replace(/[^\p{L}\p{N}\s]/gu, "\\$&")}`, "--case-sensitive=no"] : []),
    `_SYSTEMD_SLICE=${slice}`,
    ...(part ? [`CONTAINER_NAME=${part}`, `CONTAINER_NAME=${app}-${part}-1`] : []),
  ];
}

const running = new Set<Promise<unknown>>();

/** What it printed, also when it was stopped because it took too long. */
const journalctl = (args: string[]) =>
  new Promise<{ lines: string[]; isCut: boolean }>((resolve, reject) => {
    execFile("journalctl", args, { timeout: MAX_SECONDS * 1000, maxBuffer: 32 * 2 ** 20 }, (error, stdout) => {
      const isCut = error?.killed === true || (error?.code as unknown) === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
      // 1 without a message: nothing found.
      if (error && !isCut && error.code !== 1) return reject(error);
      const lines = stdout.split("\n");
      // The last one is empty, or half a line.
      resolve({ lines: lines.slice(0, -1), isCut });
    });
  });

export async function logOf(app: string, slice: string, query: URLSearchParams): Promise<LogPage> {
  const args = argumentsFor(app, slice, query);
  if (running.size >= MAX_RUNNING) throw new Refused(503, "Too many people are reading logs. Try again in a moment");
  const reading = journalctl(args);
  running.add(reading);
  const { lines, isCut } = await reading.finally(() => running.delete(reading));
  const found = lines.flatMap((line) => lineOf(app, line));
  if (query.get("after")) return { lines: found, hasOlder: true };
  // The one it starts at is known already.
  const older = found.filter(({ id }) => id !== query.get("before"));
  return { lines: older.slice(0, PAGE).reverse(), hasOlder: older.length > PAGE || (isCut && older.length > 0) };
}
