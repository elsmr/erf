// What `erf` knows by itself from a list of commands: how each is used, the nearest one after a typo, and what Tab can add.
import { parseArgs } from "node:util";
import { type Command, WrongUse } from "./command.ts";

const EVERYWHERE = { json: "the result as JSON, and nothing else on stdout", help: "how this is used, with an example" };
const EXIT_CODES = { 0: "done", 1: "failed", 2: "wrong use, or it needs an answer and there is no terminal" };

const subjectOf = ({ name }: Command) => name.split(" ")[0]!;
const shown = (commands: Command[]) => commands.filter(({ isHidden }) => !isHidden);
/** The subject's own command first. */
const withSubject = (commands: Command[], subject: string) => shown(commands).filter((command) => subjectOf(command) === subject);

/** "<app>" is `app`, and "[admin|member]" one of two. */
function readArg(arg: string) {
  const inside = /^[<[]([^<>[\]]*)[>\]]$/.exec(arg)?.[1] ?? arg;
  return { name: inside, isRequired: !arg.startsWith("["), oneOf: /^[\w-]+(\|[\w-]+)+$/.test(inside) ? inside.split("|") : undefined };
}
const readOptions = (options: Record<string, string> = {}) =>
  Object.entries(options).map(([key, does]) => {
    const [, name = "", value] = /^(\S+)(?: <(.+)>)?$/.exec(key) ?? [];
    return { name, value, does, usage: `--${key}` };
  });

const usageOf = ({ name, args = [], options }: Command) => ["erf", name, ...args, ...readOptions(options).map(({ usage }) => `[${usage}]`)].join(" ");

/** In two columns; what is too long for the first goes on behind it. */
function columns(rows: [string, string][]) {
  const width = Math.max(...rows.map(([left]) => left.length).filter((length) => length <= 46));
  return rows.map(([left, right]) => `  ${left.padEnd(width)}  ${right}`).join("\n");
}
const stepsAfter = (commands: Command[], command: Command) => withSubject(commands, command.name).filter((other) => other !== command);
const listed = (commands: Command[]) => columns(commands.map((command) => [usageOf(command), command.does]));

// --- help ---

export const overview = (commands: Command[]) => `What this box can do:

${columns(shown(commands).filter((command) => command.name === subjectOf(command)).map(({ name, does }) => [`erf ${name}`, does]))}

More about one: erf <subject> --help
Everything at once, for scripts and agents: erf help --json
Exit codes: ${Object.entries(EXIT_CODES).map(([code, means]) => `${code} ${means}`).join("; ")}`;

/** Of a subject with verbs, those as well. */
export function helpOf(commands: Command[], command: Command) {
  const verbs = stepsAfter(commands, command);
  const { does, more, asks, isFinal, options } = command;
  const examples = [...command.examples, ...verbs.map((verb) => verb.examples[0]!)];
  return [
    verbs.length > 0 ? listed([command, ...verbs]) : `${usageOf(command)}\n\n  ${does}`,
    ...(more ? [more] : []),
    ...(asks ? [`Asks for ${asks}.`] : []),
    ...(isFinal ? ["This can't be undone."] : []),
    columns(readOptions({ ...options, ...EVERYWHERE }).map(({ usage, does }) => [usage, does])),
    `For example:\n\n${examples.map((example) => `    ${example}`).join("\n")}`,
    ...(verbs[0] ? [`More about one: erf ${verbs[0].name} --help`] : []),
  ].join("\n\n");
}

/** After showing how things are. */
export function nextSteps(commands: Command[], command: Command) {
  const steps = stepsAfter(commands, command);
  return steps.length > 0 ? `\nWhat you can do:\n${listed(steps)}` : undefined;
}

export const shortUsage = (command: Command) => `Usage: ${usageOf(command)}\nMore: erf ${command.name} --help`;

export const asJson = (commands: Command[]) => ({
  runAs: "root",
  exitCodes: EXIT_CODES,
  everywhere: readOptions(EVERYWHERE).map(({ usage, does }) => ({ option: usage, does })),
  commands: shown(commands).map((command) => ({
    name: `erf ${command.name}`,
    usage: usageOf(command),
    does: command.does,
    more: command.more ?? null,
    arguments: (command.args ?? []).map(readArg),
    options: readOptions(command.options).map(({ usage, value, does }) => ({ option: usage, hasValue: value !== undefined, does })),
    examples: command.examples,
    asks: command.asks ?? null,
    isFinal: command.isFinal ?? false,
    routes: command.routes,
  })),
});

// --- what someone typed ---

/** How many letters to add, drop or replace. */
const distance = (from: string, to: string) =>
  [...from].reduce(
    (row, letter, i) =>
      row.reduce<number[]>((next, above, j) => [...next, j === 0 ? i + 1 : Math.min(above + 1, next[j - 1]! + 1, row[j - 1]! + (letter === to[j - 1] ? 0 : 1))], []),
    Array.from({ length: to.length + 1 }, (_, j) => j),
  )[to.length]!;

function nearest(typed: string, known: string[]) {
  const [best] = known.map((word) => ({ word, far: distance(typed, word) })).sort((a, b) => a.far - b.far);
  return best && best.far < typed.length && best.far <= Math.max(2, typed.length / 3) ? best.word : undefined;
}
const didYouMean = (typed: string, known: string[], show: (word: string) => string) => {
  const word = nearest(typed, known);
  return word === undefined ? "" : ` Did you mean ${show(word)}?`;
};

const typeOf = ({ value }: { value?: string }) => (value ? "string" : "boolean");
/** Without the options and their values, wherever those are; an option means the same in each command. */
function wordsIn(commands: Command[], argv: string[]) {
  const options = commands.flatMap((command) => readOptions(command.options)).map((option) => [option.name, { type: typeOf(option) }] as const);
  return parseArgs({ args: argv, options: Object.fromEntries(options), strict: false, allowPositionals: true }).positionals;
}
const isNamed = ({ name }: Command, words: string[]) => name.split(" ").every((word, i) => word === words[i]);

export function find(commands: Command[], argv: string[]): Command {
  const words = wordsIn(commands, argv);
  const found = commands.filter((command) => isNamed(command, words)).sort((a, b) => b.name.length - a.name.length)[0];
  const [subject = argv[0] ?? "", verb] = words;
  if (!found) throw new WrongUse(`There is no erf ${subject}.${didYouMean(subject, [...new Set(shown(commands).map(subjectOf))], (word) => `erf ${word}`)}\n\nAll there is: erf`);
  const all = withSubject(commands, found.name);
  if (found.name !== subject || verb === undefined || all.length < 2) return found;
  const verbs = all.flatMap(({ name }) => name.split(" ").slice(1, 2));
  throw new WrongUse(`There is no erf ${subject} ${verb}.${didYouMean(verb, verbs, (word) => `erf ${subject} ${word}`)}\n\n${listed(all)}`);
}

/** What was given to that command. Throws what is wrong with it. */
export function parse({ name, args = [], options }: Command, argv: string[]) {
  const known = readOptions({ ...EVERYWHERE, ...options });
  const config = Object.fromEntries(known.map((option) => [option.name, { type: typeOf(option), ...(option.name === "help" && { short: "h" }) } as const]));
  const { values, positionals } = (() => {
    try {
      return parseArgs({ args: argv, options: config, allowPositionals: true });
    } catch (error) {
      // Without what is behind the =: it could be a password.
      const unknown = argv.filter((arg) => /^--./.test(arg)).map((arg) => arg.split("=")[0]!).find((arg) => !known.some((option) => arg === `--${option.name}`));
      if (unknown === undefined) throw new WrongUse((error as Error).message);
      throw new WrongUse(`There is no ${unknown} here.${didYouMean(unknown.slice(2), known.map((option) => option.name), (word) => `--${word}`)}`);
    }
  })();
  const given = positionals.slice(name.split(" ").length);
  const entries = Object.entries(values);
  return {
    args: given,
    flags: Object.fromEntries(entries.filter(([, value]) => value === true)) as Record<string, true | undefined>,
    values: Object.fromEntries(entries.filter(([, value]) => typeof value === "string")) as Record<string, string | undefined>,
    /** Apart, as `--help` goes before it. */
    check() {
      const missing = args.find((arg, i) => readArg(arg).isRequired && !given[i]);
      if (missing) throw new WrongUse(`What is missing: ${missing}`);
      // Not which: it could be a password.
      if (given.length > args.length) throw new WrongUse(`That is ${given.length - args.length} too many. A name with a space in it goes between quotes`);
      for (const [i, arg] of args.entries()) {
        const { oneOf } = readArg(arg);
        if (oneOf && given[i] !== undefined && !oneOf.includes(given[i])) throw new WrongUse(`Not one of ${oneOf.join(", ")}: ${given[i]}`);
      }
    },
  };
}

// --- Tab ---

/** What can come next in a line such as "erf wifi a". */
export function complete(commands: Command[], line: string) {
  const typed = line.trimStart().split(/\s+/).slice(1);
  const last = typed.at(-1) ?? "";
  const before = wordsIn(commands, typed.slice(0, -1));
  const all = shown(commands);
  const names = all.map(({ name }) => name.split(" ")).filter((words) => words.length > before.length && before.every((word, i) => word === words[i]));
  const command = all.filter((one) => isNamed(one, before)).sort((a, b) => b.name.length - a.name.length)[0];
  const arg = command?.args?.[before.length - command.name.split(" ").length];
  const options = last.startsWith("-") ? readOptions({ ...command?.options, ...EVERYWHERE }).map(({ name }) => `--${name}`) : [];
  const next = [...names.map((words) => words[before.length]!), ...((arg && readArg(arg).oneOf) || []), ...options];
  return [...new Set(next)].filter((word) => word.startsWith(last));
}
