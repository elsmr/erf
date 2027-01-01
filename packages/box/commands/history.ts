import { sentencesOf } from "@erf/contract/messages.ts";
import type { HistoryLine, HistoryPage, Session } from "@erf/contract/request.ts";
import { boxNameOf, formatWhen, sentence, t } from "@erf/contract/text.ts";
import { TIME_ZONE } from "./app.ts";
import { type Call, call, type Command } from "./command.ts";

export const MOST = 20;

/** Newest first, page after page, until there are `most`. `older`: there is more, from before then. */
export async function newest<Line>(most: number, ask: (before?: number) => Promise<{ lines: Line[]; older: number | null }>, timeOf: (line: Line) => number) {
  const from = async (found: Line[], before?: number): Promise<{ lines: Line[]; older: number | null }> => {
    const page = await ask(before);
    const lines = [...found, ...page.lines];
    if (lines.length > most) return { lines: lines.slice(0, most), older: timeOf(lines[most - 1]!) };
    return page.older === null || lines.length === most ? { lines, older: page.older } : from(lines, page.older);
  };
  return from([]);
}

const show = (line: HistoryLine, box: string) => {
  const { failure } = line;
  const why = failure && t(failure.reverted ? "history.undone" : "history.didntWork", { reason: sentence(failure.reason) });
  return `${formatWhen(line.time).padEnd(22)}  ${sentencesOf(line, box).join(". ")}${why ? `\n${" ".repeat(24)}${why}` : ""}`;
};

async function history({ flags }: Call) {
  const box = boxNameOf(await call<Session>("session"));
  const ask = async (before?: number) => {
    const { lines, hasOlder } = await call<HistoryPage>(`history${before === undefined ? "" : `?before=${before}`}`);
    return { lines, older: hasOlder ? lines.at(-1)!.time : null };
  };
  const { lines, older } = await newest(flags.all ? Infinity : MOST, ask, ({ time }) => time);
  const more = older === null ? [] : [`These are the newest ${lines.length}; with --all you see all of the last year.`];
  return { text: [lines.map((line) => show(line, box)).join("\n") || t("history.none"), [...more, TIME_ZONE].join(" ")].join("\n\n"), json: { lines, hasOlder: older !== null } };
}

export const HISTORY: Command[] = [
  {
    name: "history",
    options: { all: `all of the last year, not only the newest ${MOST}` },
    does: "show who changed what on the box, the newest first, and whether it worked",
    examples: ["erf history", "erf history --all --json"],
    routes: ["GET history"],
    run: history,
  },
];
