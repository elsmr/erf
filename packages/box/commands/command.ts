// What the commands of `erf` are made of: see COMMANDS in erf.ts. Each subject has a file here.
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { text } from "node:stream/consumers";
import { setTimeout as sleep } from "node:timers/promises";
import { ADMIN_SOCKET } from "@erf/common/lib.ts";
import { wordsFor } from "@erf/contract/messages.ts";
import type { BoxInfo, Failure } from "@erf/contract/request.ts";
import { boxNameOf } from "@erf/contract/text.ts";

/** `flags`: the options without a value that were given. `say`: what happens meanwhile; not on stdout with --json. */
export type Call = { flags: Record<string, true | undefined>; values: Record<string, string | undefined>; say: (line: string) => void };
/** `json`: what --json prints, on one line. For what shows something the API's own answer, so that the types of the contract hold. */
export type Result = {
  text: string;
  json: unknown;
  /** Made only of signs of our own, with colours, so it goes to the terminal as it is. Never with a name or a word from elsewhere in it. */
  isDrawn?: true;
};
export type Command = {
  /** What comes after `erf`: a subject, which shows how things are, or a subject and a verb. Never three words. */
  name: string;
  /** As people see them: "<must be there>", "[may be there]". With only words and a | between them, it is one of those. */
  args?: string[];
  /** What each does: "yes" is there or not, "since <day>" has a value. All commands have --json and --help. */
  options?: Record<string, string>;
  does: string;
  /** Only in its --help. */
  more?: string;
  examples: string[];
  /** What it asks for when it is used, for who has no terminal. */
  asks?: string;
  /** It can't be undone. */
  isFinal?: true;
  /** It doesn't go through the dashboard's socket, which only root can open. */
  needsRoot?: true;
  /** Only for our own programs. */
  isHidden?: true;
  /** What it does of the dashboard's API, as in ROUTES: checks/31-routes.ts. */
  routes: string[];
  /** Gets what `args` says, counted and checked; what is in [] can be undefined. More than one result for what keeps coming: each is printed at once. */
  run: (call: Call, ...args: string[]) => Promise<Result> | AsyncIterable<Result>;
};

/** Ends with 2 instead of 1, and shows how the command is used. */
export class WrongUse extends Error {}

export async function call<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const init = { unix: ADMIN_SOCKET, signal, ...(body ? { method: "POST", body: JSON.stringify(body) } : {}) };
  const response = await fetch(`http://localhost/api/${path}`, init as RequestInit).catch(() => {
    if (process.getuid!() !== 0) throw new Error("Only root can do this: put sudo before it");
    throw new Error("The dashboard is not running. Try again in a minute; if that does not help: journalctl -u erf-dashboard");
  });
  const answer = (await response.json()) as T & { error: string };
  if (!response.ok) throw new Error(answer.error);
  return answer;
}

/** From a pipe without a terminal. Never as an argument: everyone on the box can see those. */
export async function ask(question: string, isSecret = false) {
  if (!process.stdin.isTTY) return (await text(process.stdin)).replace(/\r?\n$/, "");
  const silent = new Writable({ write: (_chunk, _encoding, done) => done() });
  const terminal = createInterface({ input: process.stdin, output: isSecret ? silent : process.stderr, terminal: true });
  if (isSecret) process.stderr.write(question);
  const answer = await terminal.question(isSecret ? "" : question);
  terminal.close();
  if (isSecret) console.error();
  return answer;
}

/** The command needs the option `yes`. `answer`: what to type, for what can't be undone the name of what goes. */
export async function confirm({ flags }: Call, why: string, answer = "yes") {
  if (flags.yes) return;
  const text = why.replace(/\.?$/, ".");
  if (!process.stdin.isTTY) throw new WrongUse(`${text} To go on, add --yes`);
  if ((await ask(`${text} Type ${answer} to go on: `)).trim() !== answer) throw new Error("Nothing was changed.");
}

/** As the dashboard's message about it. */
export function failureText(app: string, failure: Failure, box: BoxInfo) {
  const { title, text } = wordsFor({ kind: "change-failed", id: "", level: "info", since: failure.time, canDismiss: true, app, ...failure }, box, boxNameOf({ hostName: box.hostName, name: box.look?.name }));
  return `${title}. ${text}`;
}

/** Asks for a change to an app and waits until it is done; `meanwhile` is said when the box agreed. Throws why it didn't work. */
export async function changeApp({ say }: Call, app: string, path: string, body: unknown, meanwhile: string) {
  const since = Date.now() / 1000 - 1;
  await call(`apps/${app}/${path}`, body);
  say(meanwhile);
  await untilDone(async () => {
    const box = await call<BoxInfo>("apps");
    const { busy, failure } = box.apps[app]!;
    return busy ? undefined : failure && failure.time >= since ? failureText(app, failure, box) : null;
  });
}

/** Waits while `look` answers undefined; what it answers then is why it did not work, or null. */
export async function untilDone(look: () => Promise<string | null | undefined>) {
  for (;;) {
    const failure = await look();
    if (failure) throw new Error(failure);
    if (failure === null) return;
    await sleep(1000);
  }
}
