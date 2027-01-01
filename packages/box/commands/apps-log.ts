import { setTimeout as sleep } from "node:timers/promises";
import { ADMIN_SOCKET } from "@erf/common/lib.ts";
import { isOpenTo, type LiveEvents, type LogLine, type LogPage } from "@erf/contract/request.ts";
import { t } from "@erf/contract/text.ts";
import { isBad } from "@erf/contract/apps.ts";
import { detailOf, findApp, type Found, TIME_ZONE } from "./app.ts";
import { type Call, call, type Command, type Result, WrongUse } from "./command.ts";

/** Of 200 lines. */
const MOST_PAGES = 25;

const FEWER = "For fewer: --search, or a later --since. All of every app: journalctl --namespace=erf-apps --since=<day>";

const dayOf = (seconds: number) => new Date(seconds * 1000).toLocaleDateString("sv");
const lineText = ({ time, part, text }: LogLine) => `${new Date(time * 1000).toLocaleString("sv")}  ${part}  ${text}`;

const SECONDS = { s: 1, m: 60, h: 3600, d: 86_400 };
/** In Unix seconds, of how long ago, a day, a time of today, or both of those. */
export function timeOf(when: string) {
  const [, count, unit] = /^(\d{1,6}) ?(s|sec|seconds?|m|min|minutes?|h|hours?|d|days?)(?: ago)?$/.exec(when) ?? [];
  if (count) return Date.now() / 1000 - Number(count) * SECONDS[unit![0] as keyof typeof SECONDS];
  const [, day, time] = /^(\d{4}-\d\d-\d\d)?[ T]?(\d\d:\d\d(?::\d\d)?)?$/.exec(when) ?? [];
  const seconds = new Date(`${day ?? dayOf(Date.now() / 1000)}T${time ?? "00:00"}`).getTime() / 1000;
  // JavaScript takes 31 February for 3 March.
  if ((!day && !time) || Number.isNaN(seconds) || (day && dayOf(seconds) !== day)) throw new WrongUse(`Not a day such as 2027-01-31, a time such as 18:30, "2027-01-31 18:30", or how long ago, such as 5m, 2h or 3d: ${when}`);
  return seconds;
}

const pathOf = (path: string, query: Record<string, string | undefined>) => `${path}?${new URLSearchParams(Object.entries(query).flatMap(([name, value]) => (value ? [[name, value]] : [])))}`;

/** The newest lines, or all `since` then. `hasOlder`: of what was asked for. */
async function read(id: string, only: Record<string, string | undefined>, since?: number): Promise<LogPage> {
  const page = (before?: string) => call<LogPage>(pathOf(`apps/${id}/log`, { ...only, before }));
  const pages = [await page()];
  const isMore = () => pages[0]!.hasOlder && (since === undefined || pages[0]!.lines[0]!.time >= since);
  while (since !== undefined && isMore() && pages.length < MOST_PAGES) pages.unshift(await page(pages[0]!.lines[0]!.id));
  return {
    lines: pages.flatMap(({ lines }) => lines).filter(({ time }) => time >= (since ?? 0)),
    hasOlder: isMore(),
    ...(pages.some(({ isCut }) => isCut) && { isCut: true as const }),
  };
}

function filterOf({ values }: Call) {
  const { search, part, since } = values;
  return { only: { search, part }, since: since === undefined ? undefined : timeOf(since) };
}

/** Of `erf apps network`. */
const OPTION = { internet: "internet", lan: "home", app: "apps" };
/** Of an app that doesn't work, what it could not reach: its own log only says that a website doesn't answer. */
async function blockedFor(found: Found) {
  // The log itself matters more, when something on the box doesn't work.
  const network = isBad(found.app) ? (await detailOf(found).catch(() => undefined))?.network : undefined;
  const blocked = network?.blocked.filter((place) => place.last > Date.now() / 1000 - 86_400 && isOpenTo(network.now.egress, place) === false) ?? [];
  const some = blocked.filter(({ to }) => to === blocked[0]!.to).slice(0, 3);
  const allow = some[0] && `erf apps network ${found.id} --${OPTION[some[0].to]} ${some.map(({ id }) => id).join(",")} --also`;
  return some.length === 0 ? [] : [`The box keeps ${found.app.name} from ${some.map(({ name }) => name).join(", ")}. If it can't do without, allow only that: ${allow}`];
}

async function show(given: Call, asked: string): Promise<Result> {
  const found = await findApp(asked);
  const { id } = found;
  const { only, since } = filterOf(given);
  const page = await read(id, only, since);
  const { lines, hasOlder, isCut } = page;
  const isAll = !only.search && !only.part && since === undefined;
  const about = given.flags.json ? [] : await blockedFor(found);
  if (lines.length === 0) return { text: [t(isCut ? "log.cut" : isAll ? "log.empty" : "log.nothingFound"), ...about].join("\n"), json: page };
  const older = since === undefined ? `Older ones: erf apps log ${id} --since ${dayOf(lines[0]!.time)}` : FEWER;
  const notes = [...(hasOlder ? [`These are the newest ${lines.length} lines. ${older}`] : []), ...(isCut ? ["The log is too long to look through all of it."] : []), ...about, TIME_ZONE];
  return { text: [...lines.map(lineText), "", ...notes].join("\n"), json: page };
}

/** What the dashboard says from then on, until one of the two stops. */
async function* listen(path: string): AsyncGenerator<LiveEvents["log"]> {
  const response = await fetch(`http://localhost/api/${path}`, { unix: ADMIN_SOCKET } as RequestInit).catch(() => undefined);
  if (!response) return;
  if (!response.ok) throw new Error(((await response.json()) as { error: string }).error);
  const half = { text: "" };
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  for (;;) {
    // One that stops also ends it with an error.
    const { done, value } = await reader.read().catch(() => ({ done: true, value: undefined }));
    if (done) return;
    const events = `${half.text}${value}`.split("\n\n");
    half.text = events.pop()!;
    for (const event of events) {
      const [, name, data] = /^event: (\w+)\n(?:id: .*\n)?data: (.*)$/.exec(event) ?? [];
      if (name === "elsewhere") throw new Error("The log is being followed in too many places; this one, the oldest, ends.");
      if (name === "log") yield JSON.parse(data!) as LiveEvents["log"];
    }
  }
}

async function* follow(given: Call, asked: string): AsyncGenerator<Result> {
  const { id } = await findApp(asked);
  const { only, since } = filterOf(given);
  const { lines, hasOlder } = await read(id, only, since);
  if (hasOlder && since !== undefined) process.stderr.write(`These begin with the newest ${lines.length} lines. ${FEWER}\n`);
  const last = { id: lines.at(-1)?.id };
  const shown = (line: LogLine) => ({ text: lineText(line), json: line });
  yield* lines.map(shown);
  for (;;) {
    for await (const page of listen(pathOf("live", { app: id, log: "1", ...only, after: last.id }))) {
      if (page.isStart && last.id) process.stderr.write("Some lines are missing here: there were too many at once.\n");
      yield* page.lines.filter(({ time }) => time >= (since ?? 0)).map(shown);
      last.id = page.lines.at(-1)?.id ?? last.id;
    }
    // The app or the dashboard restarted. What was written since comes first.
    await untilBack();
  }
}

async function untilBack(left = 30): Promise<void> {
  await sleep(2000);
  await call("session").catch((error: unknown) => {
    if (left === 0) throw error;
    return untilBack(left - 1);
  });
}

export const LOG: Command[] = [
  {
    name: "apps log",
    args: ["<app>"],
    options: {
      follow: "go on with what it writes from now, until Ctrl+C; with --json each line is one object",
      "search <text>": "only lines with that in it",
      "since <when>": 'how long ago, such as 5m, 2h or 3d; or from a day, a time today, or "2027-01-31 18:30"',
      "part <name>": "only one part of the app: erf apps show --json has their names",
    },
    does: "show what an app writes, the newest 200 lines; with --since all from then on",
    more: "There can be passwords and keys in it.",
    examples: ["erf apps log immich", "erf apps log immich --search error --since 2027-01-31", "erf apps log immich --follow"],
    routes: ["GET apps/:id/log", "GET live"],
    run: (given, app: string) => (given.flags.follow ? follow(given, app) : show(given, app)),
  },
];
