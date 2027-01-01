import type { AppConnection } from "@erf/contract/request.ts";
import { formatDay, t, textOf } from "@erf/contract/text.ts";
import { type Call, call, type Command, confirm } from "./command.ts";
import { findOne, labelOf } from "./people.ts";

type Named = AppConnection & { name: string };
const listConnections = async (): Promise<Named[]> => (await call<AppConnection[]>("connections")).map((one) => ({ ...one, name: one.app.name || t("connect.nameless") }));

const describe = ({ app, personName, used, since }: Named) =>
  [personName, ...(app.site ? [app.site] : app.isChecked ? [] : [t("connect.notChecked")]), t("connected.times", { used: formatDay(used), since: formatDay(since) })].join("  ");

async function list() {
  const all = await listConnections();
  const lines = all.flatMap((one) => [`${labelOf(all, one)}  ${describe(one)}`, `  ${one.scopes.map((scope) => textOf(`scope.${scope}`, scope)).join(" · ")}`]);
  return { text: lines.join("\n") || "No apps are connected.", json: all.map(({ name: _, ...one }) => one) };
}

async function disconnect(given: Call, asked: string) {
  const { id, name, personName } = findOne(await listConnections(), asked, describe, `Nobody connected an app called ${asked}. The ones there are: erf connections`);
  await confirm(given, `This takes away the access of ${name}, until ${personName} connects it again`);
  await call(`connections/${id}/remove`, {});
  return { text: `${name} of ${personName} is disconnected. ${t("disconnect.text")}`, json: { name, personName, removed: true } };
}

export const CONNECTIONS: Command[] = [
  {
    name: "connections",
    does: "show the apps from elsewhere, such as Claude Code, that people let in with their name on this box",
    more: `${t("connect.notChecked")} ${t("connect.notChecked.text")}`,
    examples: ["erf connections"],
    routes: ["GET connections"],
    run: list,
  },
  {
    name: "connections disconnect",
    args: ["<app>"],
    options: { yes: "don't ask" },
    does: "take away the access of an app from elsewhere at once, until someone connects it again",
    more: "With more apps of that name, use the code that erf connections shows behind it.",
    examples: ['erf connections disconnect "Claude Code"'],
    asks: "yes, without --yes",
    routes: ["POST connections/:id/remove"],
    run: disconnect,
  },
];
