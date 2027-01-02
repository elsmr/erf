import { type AppDetail, type AppVariable, type OwnVariable, readVariable, type VariableValues, warningFor } from "@erf/contract/request.ts";
import { t } from "@erf/contract/text.ts";
import { change, detailOf, findApp, type Found } from "./app.ts";
import { ask, type Call, type Command, confirm, WrongUse } from "./command.ts";

type Parts = AppDetail["parts"];

const fromOf = (own: Exclude<OwnVariable, string>, box: string) => t(`variables.from.${own.from}`, { box });
const inBrackets = (text: string) => `(${text[0]!.toLowerCase()}${text.slice(1)})`;
const valueOf = ({ value }: AppVariable) => (typeof value === "object" ? inBrackets(t("variables.isSecret")) : value || inBrackets(t("variables.empty")));
function ownLine({ own }: AppVariable, { app, boxName }: Found) {
  if (own === undefined) return [];
  const names = { app: app.name, box: boxName };
  return [typeof own === "string" ? t("variables.own", { ...names, value: own || inBrackets(t("variables.empty")) }) : t(`variables.own.${own.from}`, names)];
}

const aboutPart = ({ name, image, startsOnly }: Parts[number], { app }: Found) => `${name}  ${image}${startsOnly ? ` ${inBrackets(t("variables.atStart", { app: app.name }))}` : ""}`;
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
    ...inPart(others, ({ name, own }) => [`    ${name}=${typeof own === "object" ? inBrackets(fromOf(own, boxName)) : own || inBrackets(t("variables.empty"))}`]),
    `To set one: erf apps variables ${id} --set <NAME>${parts.length > 1 ? " --part <part>" : ""}`,
  ].join("\n");
}

/** As `variables` of the API takes them: lines NAME=value. Never says what is in one, as it can be a password. */
function readLines(text: string) {
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "");
  if (lines.length === 0) throw new WrongUse("Nothing came in, so nothing was changed. It takes lines NAME=value");
  const wrong = lines.findIndex((line) => !/^[^\s=]+=/.test(line));
  if (wrong !== -1) throw new WrongUse(`Line ${wrong + 1} of what came in is not NAME=value`);
  return lines.map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)] as const);
}

function partFrom({ values }: Call, found: Found, { parts, variables = [] }: AppDetail, isClearing: boolean) {
  const all = `Its parts are:\n${lastAtStart(parts).map((part) => `  ${aboutPart(part, found)}`).join("\n")}`;
  const { part } = values;
  // To take away what was for a part that it no longer has.
  const isThere = (name: string) => parts.some((one) => one.name === name) || (isClearing && variables.some((one) => one.part === name));
  if (part === undefined && parts.length === 1) return parts[0]!.name;
  if (part === undefined) throw new WrongUse(`${found.app.name} has more than one part, so say for which: --part <part>. ${all}`);
  if (!isThere(part)) throw new WrongUse(`${found.app.name} has no part ${part}. ${all}`);
  return part;
}

async function variables(given: Call, asked: string) {
  const { set, clear, part: wanted } = given.values;
  const isAll = given.flags["set-all"] !== undefined;
  const actions = [set, clear, isAll || undefined].filter((one) => one !== undefined);
  if (actions.length > 1) throw new WrongUse("Only one of --set, --set-all and --clear at a time");
  if (actions.length === 0 && (wanted !== undefined || given.flags.visible)) throw new WrongUse("What is missing: --set <NAME>, --set-all or --clear <NAME>");
  const name = set ?? clear;
  const isClearing = clear !== undefined;
  const found = await findApp(asked);
  const detail = await detailOf(found);
  const { id, app, boxName } = found;
  if (!detail.variables) throw new Error(`${app.name} is a virtual machine, which has no variables`);
  if (actions.length === 0) return { text: describe(found, detail), json: detail.variables };
  const part = partFrom(given, found, detail, isClearing);
  const isSecret = !given.flags.visible;
  if (isAll && process.stdin.isTTY) throw new WrongUse(`--set-all is for a file or a pipe: erf apps variables ${id} --set-all --part ${part} < variables.txt`);
  const lines = isAll ? readLines(await ask("")) : undefined;
  const names = lines ? lines.map(([one]) => one) : [name!];
  const wrong = names.find((one) => readVariable(`${part}/${one}`) === null);
  // Not which: it can be a value.
  if (wrong !== undefined) throw new WrongUse(`That can't be a name. ${t("variables.name.wrong")}`);
  const before = detail.variables.filter((one) => one.part === part);
  const now = before.find((one) => one.name === name);
  if (isClearing && !now) throw new WrongUse(`${part} of ${app.name} has no variable with that name. All there are: erf apps variables ${id}`);
  if (isClearing && now!.value === undefined) return { text: `${name} of ${app.name} is as it came already.`, json: detail.variables };
  const warnings = before.flatMap((one) => {
    const warning = names.includes(one.name) && warningFor(one.own, isClearing ? null : { value: "" });
    return warning ? [`${one.name}: ${t(`variables.sure.${warning}`, { app: app.name, box: boxName })}`] : [];
  });
  for (const warning of warnings) await confirm(given, warning);
  const values = lines ?? [[name!, isClearing ? null : await ask(`${name}${isSecret ? " (not shown while you type)" : ""}: `, isSecret)] as const];
  // As where a script's variable is missing.
  if (!lines && values[0]![1] === "" && !process.stdin.isTTY) throw new WrongUse(`Nothing came in, so nothing was changed.${isSecret ? "" : ` For an empty value, give the line ${name}= with --set-all`}`);
  const changed: VariableValues = Object.fromEntries(values.map(([one, value]) => [`${part}/${one}`, value === null ? null : { value, secret: isSecret }]));
  const since = await change(given, found, "variables", { variables: changed, confirmed: warnings.length > 0 }, app.enabled ? `${app.name} restarts with it. If it doesn't work then, what it had before comes back.` : `${app.name} gets it when you install it.`);
  const after = await detailOf(since);
  return { text: describe(since, after), json: after.variables };
}

export const VARIABLES: Command[] = [
  {
    name: "apps variables",
    args: ["<app>"],
    options: { "set <NAME>": "give it this one, or another value for it", "set-all": "the same for lines NAME=value, from a file or a pipe", "clear <NAME>": "take away what you chose; the app's own value comes back, if it has one", "part <part>": "which part of the app it is for; only needed when there is more than one", visible: "keep the value in the box's settings, where you can read it back", yes: "don't ask" },
    does: "show the variables that an app reads when it starts; set one, or clear it",
    more: `The app restarts with it. Without --visible a value is secret: it is never shown again. --set-all takes 16 KB at most. Also for an app
that is not installed yet.`,
    examples: [
      "erf apps variables immich",
      "erf apps variables immich --set IMMICH_LOG_LEVEL --part immich-server --visible",
      "erf apps variables immich --set-all --part immich-server < variables.txt",
      "erf apps variables immich --clear IMMICH_LOG_LEVEL --part immich-server",
    ],
    asks: "the value, from a pipe without a terminal; and yes before it replaces what the box fills in itself, without --yes",
    routes: ["POST apps/:id/variables"],
    run: variables,
  },
];
