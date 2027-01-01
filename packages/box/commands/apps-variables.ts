import { type AppDetail, type AppVariable, isOfBox, type OwnVariable, readVariable, type VariableValues } from "@erf/contract/request.ts";
import { t } from "@erf/contract/text.ts";
import { change, detailOf, findApp, type Found } from "./app.ts";
import { ask, type Call, type Command, confirm, WrongUse } from "./command.ts";

type Parts = AppDetail["parts"];

const fromOf = (own: Exclude<OwnVariable, string>, box: string) => t(`variables.from.${own.from}`, { box });
const valueOf = ({ value }: AppVariable) => (typeof value === "object" ? t("variables.isSecret").toLowerCase() : value || t("variables.empty").toLowerCase());
function ownLine({ own }: AppVariable, { app, boxName }: Found) {
  if (own === undefined) return [];
  const names = { app: app.name, box: boxName };
  return [typeof own === "string" ? t("variables.own", { ...names, value: own || t("variables.empty").toLowerCase() }) : t(`variables.own.${own.from}`, names)];
}

const aboutPart = ({ name, image, startsOnly }: Parts[number], { app }: Found) => `${name}  ${image}${startsOnly ? ` (${t("variables.atStart", { app: app.name }).toLowerCase()})` : ""}`;
const lastAtStart = (parts: Parts) => parts.toSorted((a, b) => Number(a.startsOnly ?? false) - Number(b.startsOnly ?? false));

function describe(found: Found, { parts, variables = [] }: AppDetail) {
  const { id, app, boxName } = found;
  const [yours, others] = [variables.filter(({ value }) => value !== undefined), variables.filter(({ value }) => value === undefined)];
  const inPart = (all: AppVariable[], lineOf: (one: AppVariable) => string[]) =>
    [...new Set(all.map(({ part }) => part))].flatMap((part) => [
      `  ${t("variables.isIn", { part })}:`,
      ...(parts.some(({ name }) => name === part) ? [] : [`    ${t("variables.gone", { app: app.name, part })}`]),
      ...all.filter((one) => one.part === part).flatMap(lineOf),
    ]);
  return [
    yours.length > 0 ? "What you chose:" : `${t("variables.none", { app: app.name })}.`,
    ...inPart(yours, (one) => [`    ${one.name}=${valueOf(one)}`, ...ownLine(one, found).map((line) => `      ${line}`)]),
    ...(others.length > 0 ? [`${t("variables.ofApp", { app: app.name, count: others.length })}:`] : []),
    ...inPart(others, ({ name, own }) => [`    ${name}=${typeof own === "object" ? `(${fromOf(own, boxName).toLowerCase()})` : (own ?? "")}`]),
    `To set one: erf apps variables ${id} set <NAME>${parts.length > 1 ? " --part <part>" : ""}`,
  ].join("\n");
}

/** As `variables` of the API takes them: lines NAME=value. Never says what is in one, as it can be a password. */
function readLines(text: string) {
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "");
  const wrong = lines.findIndex((line) => !/^[^\s=]+=/.test(line));
  if (wrong !== -1) throw new WrongUse(`Line ${wrong + 1} of what came in is not NAME=value`);
  return lines.map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)] as const);
}

function partFrom({ values }: Call, found: Found, { parts, variables = [] }: AppDetail, action: string) {
  const all = `Its parts are:\n${lastAtStart(parts).map((part) => `  ${aboutPart(part, found)}`).join("\n")}`;
  const { part } = values;
  // To take away what was for a part that it no longer has.
  const isThere = (name: string) => parts.some((one) => one.name === name) || (action === "reset" && variables.some((one) => one.part === name));
  if (part === undefined && parts.length === 1) return parts[0]!.name;
  if (part === undefined) throw new WrongUse(`${found.app.name} has more than one part, so say for which: --part <part>. ${all}`);
  if (!isThere(part)) throw new WrongUse(`${found.app.name} has no part ${part}. ${all}`);
  return part;
}

async function variables(given: Call, asked: string, action?: string, name?: string) {
  const found = await findApp(asked);
  const detail = await detailOf(found);
  const { id, app, boxName } = found;
  if (!detail.variables) throw new Error(`${app.name} is a virtual machine, which has no variables`);
  if (action === undefined) return { text: describe(found, detail), json: detail.variables };
  if (action === "reset" && !name) throw new WrongUse("What is missing: <NAME>");
  const part = partFrom(given, found, detail, action);
  const isSecret = !given.flags.visible;
  if (!name && process.stdin.isTTY) throw new WrongUse(`Say which, or give lines NAME=value from a file: erf apps variables ${id} set --part ${part} < variables.txt`);
  const lines = name ? undefined : readLines(await ask(""));
  const names = name ? [name] : lines!.map(([one]) => one);
  const wrong = names.find((one) => readVariable(`${part}/${one}`) === null);
  // Not which: it can be a value.
  if (wrong !== undefined) throw new WrongUse(`That can't be a name. ${t("variables.name.wrong")}`);
  const before = detail.variables.filter((one) => one.part === part);
  const missing = action === "reset" && !before.some((one) => one.name === name && one.value !== undefined);
  if (missing) return { text: `${name} of ${app.name} is as it came already.`, json: detail.variables };
  const ofBox = before.filter((one) => names.includes(one.name) && isOfBox(one.own));
  for (const one of ofBox) {
    await confirm(given, `${one.name}: ${t((one.own as { from: string }).from === "made" ? "variables.sure.made" : "variables.sure.box", { app: app.name, box: boxName })}`);
  }
  const values = lines ?? [[name!, action === "reset" ? null : await ask(`${name}${isSecret ? " (not shown while you type)" : ""}: `, isSecret)] as const];
  const wanted: VariableValues = Object.fromEntries(values.map(([one, value]) => [`${part}/${one}`, value === null ? null : { value, secret: isSecret }]));
  const since = await change(given, found, "variables", { variables: wanted, confirmed: ofBox.length > 0 }, app.enabled ? `${app.name} restarts with it. If it doesn't work then, what it had before comes back.` : `${app.name} gets it when you install it.`);
  const now = await detailOf(since);
  return { text: describe(since, now), json: now.variables };
}

export const VARIABLES: Command[] = [
  {
    name: "apps variables",
    args: ["<app>", "[set|reset]", "[NAME]"],
    options: { "part <part>": "which part of the app it is for; only needed when there is more than one", visible: "keep the value in the box's settings, where you can read it back", yes: "don't ask" },
    does: "show the variables that an app reads when it starts; set one, or reset it to what the app has",
    more: `The app restarts with it. Without --visible a value is secret: it is never shown again. set without a NAME takes lines NAME=value
from a file or a pipe. Also for an app that is not installed yet.`,
    examples: [
      "erf apps variables immich",
      "erf apps variables immich set IMMICH_LOG_LEVEL --part immich-server --visible",
      "erf apps variables immich set --part immich-server < variables.txt",
      "erf apps variables immich reset IMMICH_LOG_LEVEL --part immich-server",
    ],
    asks: "the value, from a pipe without a terminal; and yes before it replaces what the box fills in itself, without --yes",
    routes: ["POST apps/:id/variables"],
    run: variables,
  },
];
