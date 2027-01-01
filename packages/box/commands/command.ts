// What the commands of `erf` on the box are made of: see COMMANDS in erf.ts. Each subject has a file here.
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { text } from "node:stream/consumers";
import { setTimeout as sleep } from "node:timers/promises";
import { type Call, WrongUse } from "@erf/common/commands.ts";
import { ADMIN_SOCKET } from "@erf/common/lib.ts";
import { wordsFor } from "@erf/contract/messages.ts";
import type { BoxInfo, Failure } from "@erf/contract/request.ts";
import { boxNameOf } from "@erf/contract/text.ts";

export { type Call, type Command, type Result, WrongUse } from "@erf/common/commands.ts";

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
  if (isSecret) process.stderr.write("\n");
  return answer;
}

/** A phone writes “Mum’s” where a keyboard has "Mum's", and nobody sees the difference. */
export const asTyped = (name: string) => name.normalize("NFC").replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
export const isSame = (one: string, other: string) => asTyped(one).toLowerCase() === asTyped(other).toLowerCase();

/** The command needs the option `yes`. `answer`: what to type, for what can't be undone the name of what goes. */
export async function confirm({ flags, say }: Call, why: string, answer = "yes") {
  const text = why.replace(/\.?$/, ".");
  // Who didn't ask first hears it now.
  if (flags.yes) return answer === "yes" ? undefined : say(text);
  if (!process.stdin.isTTY) throw new WrongUse(`${text} To go on, add --yes`);
  if (!isSame((await ask(`${text} Type ${answer} to go on: `)).trim(), answer)) throw new Error("Nothing was changed.");
}

/** Words of the dashboard without "ask the person who set up the box": who is at the command line is that person, or asked already. */
export function forAdmin(text: string) {
  const without = text.replace(/(^|, or | If it doesn’t, | If this message stays, | )ask the person who set (?:it up|up .*?)\.(?= |$)/i, (_, before: string) => (before === ", or " ? "." : ""));
  return without || "What happened is in the log: journalctl -u 'erf-*' -n 100";
}

/** As the dashboard's message about it. */
export function failureText(app: string, failure: Failure, box: BoxInfo) {
  const { title, text } = wordsFor({ kind: "change-failed", id: "", level: "info", since: failure.time, canDismiss: true, app, ...failure }, box, boxNameOf({ hostName: box.hostName, name: box.look?.name }));
  return `${title}. ${forAdmin(text)}`;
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
