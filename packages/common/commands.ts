// What `erf` is on a box and on someone's own computer: a list of commands. From that it knows by itself how each is used, the
// nearest one after a typo, and what Tab can add.
import { parseArgs } from "node:util";

/** `flags`: the options without a value that were given. `say`: what happens meanwhile; not on stdout with --json. */
export type Call = { flags: Record<string, true | undefined>; values: Record<string, string | undefined>; /** What came after `--`, for a command with `behind`. */ behind?: string[]; say: (line: string) => void };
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
  /**
   * At most one: what it is about, as "<app>", or "[app]" when that may be left out. With only words and a | between them, it is
   * one of those. Everything else is an option.
   */
  args?: string[];
  /** What each does: "yes" is there or not, "since <day>" has a value, and "role <admin|member>" one of two. All commands have --json and --help. */
  options?: Record<string, string>;
  /** The names of the options that it can't do without. */
  needs?: string[];
  /** What can come after `--`, as people see it. That stays as it was typed, also what looks like an option. */
  behind?: string;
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

const EVERYWHERE = { json: "the result as JSON, and nothing else on stdout", help: "how this is used, with an example" };
export const EXIT_CODES = { 0: "done", 1: "failed", 2: "wrong use, or it needs an answer and there is no terminal" };

export const subjectOf = ({ name }: Command) => name.split(" ")[0]!;
const shown = (commands: Command[]) => commands.filter(({ isHidden }) => !isHidden);
/** The subject's own command first. */
const withSubject = (commands: Command[], subject: string) => shown(commands).filter((command) => subjectOf(command) === subject);

const oneOf = (text = "") => (/^[\w-]+(\|[\w-]+)+$/.test(text) ? text.split("|") : undefined);
/** "<app>" is `app`, and "[admin|member]" one of two. */
function readArg(arg: string) {
  const inside = /^[<[]([^<>[\]]*)[>\]]$/.exec(arg)?.[1] ?? arg;
  return { name: inside, isRequired: !arg.startsWith("["), oneOf: oneOf(inside) };
}
const readOptions = (options: Record<string, string> = {}) =>
  Object.entries(options).map(([key, does]) => {
    const [, name = "", value] = /^(\S+)(?: <(.+)>)?$/.exec(key) ?? [];
    return { name, value, does, usage: `--${key}`, oneOf: oneOf(value) };
  });

function usageOf({ name, args = [], options, needs = [], behind }: Command) {
  const [needed, others] = [true, false].map((isNeeded) => readOptions(options).filter((option) => needs.includes(option.name) === isNeeded));
  return ["erf", name, ...args, ...needed!.map(({ usage }) => usage), ...others!.map(({ usage }) => `[${usage}]`), ...(behind ? [`[-- ${behind}]`] : [])].join(" ");
}

/** Of how it is used, without what may be left out. */
export const startOf = (usage: string) => usage.split(" [")[0]!;

/** In two columns; what is too long for the first goes on behind it. */
export function columns(rows: [string, string][]) {
  const width = Math.max(...rows.map(([left]) => left.length).filter((length) => length <= 46));
  return rows.map(([left, right]) => `  ${left.padEnd(width)}  ${right}`).join("\n");
}
const stepsAfter = (commands: Command[], command: Command) => withSubject(commands, command.name).filter((other) => other !== command);
const listed = (commands: Command[]) => columns(commands.map((command) => [usageOf(command), command.does]));

// --- help ---

/** A subject that shows nothing by itself is there with its verbs. */
const isInOverview = (command: Command, _: number, all: Command[]) => command.name === subjectOf(command) || !all.some(({ name }) => name === subjectOf(command));

/** `others`: what comes after them. */
export const overview = (commands: Command[], { title = "What this box can do:", others = "", exitCodes = EXIT_CODES as Record<number, string> } = {}) => `${title}

${columns(shown(commands).filter(isInOverview).map((command) => [startOf(usageOf(command)), command.does]))}
${others}
More about one: erf <subject> --help
Everything at once, for scripts and agents: erf help --json
Exit codes: ${Object.entries(exitCodes).map(([code, means]) => `${code} ${means}`).join("; ")}`;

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
function nextSteps(commands: Command[], command: Command) {
  const steps = stepsAfter(commands, command);
  return steps.length > 0 ? `\nWhat you can do:\n${listed(steps)}` : undefined;
}

const shortUsage = (command: Command) => `Usage: ${usageOf(command)}\nMore: erf ${command.name} --help`;

export const asJson = (commands: Command[]) => ({
  runAs: "root",
  exitCodes: EXIT_CODES as Record<number, string>,
  everywhere: readOptions(EVERYWHERE).map(({ usage, does }) => ({ option: usage, does })),
  commands: shown(commands).map((command) => ({
    name: `erf ${command.name}`,
    usage: usageOf(command),
    does: command.does,
    more: command.more ?? null,
    arguments: (command.args ?? []).map(readArg),
    options: readOptions(command.options).map(({ name, usage, value, does }) => ({ option: usage, hasValue: value !== undefined, isRequired: command.needs?.includes(name) ?? false, does })),
    behind: command.behind ?? null,
    examples: command.examples,
    asks: command.asks ?? null,
    isFinal: command.isFinal ?? false,
    routes: command.routes,
  })),
});

/** The other way round: what someone's own computer knows of the commands of a box. */
export const fromJson = (commands: ReturnType<typeof asJson>["commands"]): Command[] =>
  commands.map(({ name, arguments: args, options, more, asks, isFinal, behind, ...rest }) => ({
    ...rest,
    name: name.slice("erf ".length),
    args: args.map((arg) => (arg.isRequired ? `<${arg.name}>` : `[${arg.name}]`)),
    options: Object.fromEntries(options.map(({ option, does }) => [option.slice(2), does])),
    needs: options.filter(({ isRequired }) => isRequired).map(({ option }) => readOptions({ [option.slice(2)]: "" })[0]!.name),
    ...(more && { more }),
    ...(asks && { asks }),
    ...(isFinal && { isFinal }),
    ...(behind && { behind }),
    run: () => Promise.reject(new Error(`${name} is for a box`)),
  }));

export const helpFor = (commands: Command[], command: Command): Result => ({
  text: helpOf(commands, command),
  json: asJson(commands.filter(({ name }) => `${name} `.startsWith(`${command.name} `))),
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
export const didYouMean = (typed: string, known: string[], show: (word: string) => string) => {
  const word = nearest(typed, known);
  return word === undefined ? "" : ` Did you mean ${show(word)}?`;
};

const typeOf = ({ value }: { value?: string }) => (value ? "string" : "boolean");
/** Without the options and their values, wherever those are; an option means the same in each command. */
export function wordsIn(commands: Command[], argv: string[]) {
  const options = commands.flatMap((command) => readOptions(command.options)).map((option) => [option.name, { type: typeOf(option) }] as const);
  return parseArgs({ args: argv, options: Object.fromEntries(options), strict: false, allowPositionals: true }).positionals;
}
const isNamed = ({ name }: Command, words: string[]) => name.split(" ").every((word, i) => word === words[i]);

export function find(commands: Command[], argv: string[]): Command {
  const words = wordsIn(commands, argv);
  const found = commands.filter((command) => isNamed(command, words)).sort((a, b) => b.name.length - a.name.length)[0];
  const [subject = argv[0] ?? "", verb] = words;
  const all = withSubject(commands, subject);
  if (!found && all.length === 0) throw new WrongUse(`There is no erf ${subject}.${didYouMean(subject, [...new Set(shown(commands).map(subjectOf))], (word) => `erf ${word}`)}\n\nAll there is: erf`);
  if (found && (found.name !== subject || verb === undefined || all.length < 2)) return found;
  const verbs = all.flatMap(({ name }) => name.split(" ").slice(1, 2));
  const wrong = verb === undefined ? `What is missing: ${verbs.join(" or ")}` : `There is no erf ${subject} ${verb}.${didYouMean(verb, verbs, (word) => `erf ${subject} ${word}`)}`;
  throw new WrongUse(`${wrong}\n\n${listed(all)}`);
}

/** What was given to that command. Throws what is wrong with it. */
export function parse({ name, args = [], options, needs = [], behind }: Command, all: string[]) {
  const end = behind && all.includes("--") ? all.indexOf("--") : all.length;
  const [argv, rest] = [all.slice(0, end), end < all.length ? all.slice(end + 1) : undefined];
  const known = readOptions({ ...EVERYWHERE, ...options });
  const config = Object.fromEntries(known.map((option) => [option.name, { type: typeOf(option), ...(option.name === "help" && { short: "h" }) } as const]));
  const { values, positionals, tokens } = (() => {
    try {
      return parseArgs({ args: argv, options: config, allowPositionals: true, tokens: true });
    } catch (error) {
      // Without what is behind the =: it could be a password.
      const unknown = argv.filter((arg) => /^--./.test(arg)).map((arg) => arg.split("=")[0]!).find((arg) => !known.some((option) => arg === `--${option.name}`));
      const named = /^Option '--([\w-]+)(?: <value>)?' argument (?:missing|is ambiguous)/.exec((error as Error).message)?.[1];
      const bare = known.find(({ name }) => name === named);
      if (unknown === undefined && bare) throw new WrongUse(`What is missing: ${bare.usage}, ${bare.does}`);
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
    behind: rest,
    /** Apart, as `--help` goes before it. */
    check() {
      const missing = args.find((arg, i) => readArg(arg).isRequired && !given[i]);
      if (missing) throw new WrongUse(`What is missing: ${missing}`);
      const needed = known.find((option) => needs.includes(option.name) && !values[option.name]);
      if (needed) throw new WrongUse(`What is missing: ${needed.usage}`);
      // Only the last one would count, without a word.
      const typed = tokens.flatMap((token) => (token.kind === "option" ? [token.name] : []));
      const twice = typed.find((option, i) => typed.indexOf(option) !== i);
      if (twice) throw new WrongUse(`--${twice} is there more than once`);
      for (const option of known) {
        const value = values[option.name];
        if (option.oneOf && typeof value === "string" && !option.oneOf.includes(value)) throw new WrongUse(`--${option.name} is one of ${option.oneOf.join(", ")}, not ${value}`);
      }
      if (rest?.length === 0) throw new WrongUse(`What is missing: ${behind}, after --`);
      // Not which: it could be a password.
      if (args.length === 0 && given.length > 0) throw new WrongUse(`Nothing goes behind erf ${name}: ${given.length} too many`);
      if (given.length > args.length) throw new WrongUse(`That is ${given.length - args.length} too many: only ${args.join(" ")} goes behind erf ${name}. A name with a space in it goes between quotes`);
      for (const [i, arg] of args.entries()) {
        const { oneOf } = readArg(arg);
        if (oneOf && given[i] !== undefined && !oneOf.includes(given[i])) throw new WrongUse(`Not one of ${oneOf.join(", ")}: ${given[i]}`);
      }
    },
  };
}

// --- what it was called before ---

/** As it was typed before, and what does that now: "people role <name> <role>" and "people change <name> --role <role>". */
export type Renamed = [was: string, now: string];
/** For the shell. */
export const quoted = (text: string) => (/^[\w.:@%+=,/-]+$/.test(text) ? text : `'${text.replaceAll("'", `'\\''`)}'`);

/** What to type now for an old form, filled in with what was typed. Undefined for what never was one. `more`: options to add, such as which box. */
export function renamed(all: Renamed[], commands: Command[], typed: string[], more: string[] = []) {
  // What is behind -- is for the app.
  const end = typed.includes("--") ? typed.indexOf("--") : typed.length;
  const argv = typed.slice(0, end);
  const options = commands.flatMap((command) => readOptions(command.options)).map((option) => [option.name, { type: typeOf(option) }] as const);
  const { tokens } = parseArgs({ args: argv, options: Object.fromEntries(options), strict: false, allowPositionals: true, tokens: true });
  const words = tokens.flatMap((token) => (token.kind === "positional" ? [token.value] : []));
  const [asked, isHelp] = words[0] === "help" ? [words.slice(1), true] : [words, false];
  // Without the value of one that nobody knows: it could be a password.
  const isKnown = (name: string) => options.some(([option]) => option === name);
  const extra = tokens.flatMap((token) => (token.kind === "option" ? [token.value === undefined || !isKnown(token.name) ? token.rawName : `${token.rawName} ${quoted(token.value)}`] : []));
  const command = commands.filter((one) => isNamed(one, asked)).toSorted((a, b) => b.name.length - a.name.length)[0];
  // Then it is wrong in another way, such as an option that is missing.
  const isRight = command !== undefined && asked.length - command.name.split(" ").length <= (command.args?.length ?? 0);
  const fits = all.flatMap(([was, now]) => {
    const parts = was.match(/<[^>]*>|\S+/g)!;
    const [places, its] = [parts.filter((part) => !part.startsWith("-")), parts.filter((part) => part.startsWith("-"))];
    const isIt = places.every((part, i) => part.startsWith("<") || part === asked[i]) && asked.length <= places.length && its.every((option) => extra.includes(option)) && (!isRight || its.length > 0);
    return isIt ? [{ now, places, its, left: places.length - asked.length }] : [];
  });
  const [best] = fits.toSorted((a, b) => a.left - b.left || b.its.length - a.its.length);
  if (!best) return undefined;
  const filled = best.places.reduce((text, part, i) => (part.startsWith("<") && asked[i] !== undefined ? text.replaceAll(part, () => quoted(asked[i]!)) : text), best.now);
  if (isHelp) return `erf help ${filled.replace(/ (<|--).*$/, "")}`;
  const isGiven = more.some((option) => option.startsWith("--box "));
  return ["erf", isGiven ? filled.replace(" --box <box>", "") : filled, ...more, ...extra.filter((option) => !best.its.includes(option)), ...typed.slice(end).map(quoted)].join(" ");
}

/** Names, reasons and log lines are from apps and people: nothing in them may steer the terminal. */
export const plain = (text: string) => text.replace(/[^\P{Cc}\n\t]/gu, "");

/** Beside the result. Bun makes console.error red on a terminal, which is for what went wrong. */
export const tell = (line: string) => void process.stderr.write(`${line}\n`);

async function run(commands: Command[], command: Command, argv: string[]) {
  const { args, flags, values, behind, check } = parse(command, argv);
  const print = ({ text, json, isDrawn }: Result) => console.log(flags.json ? JSON.stringify(json ?? null) : isDrawn ? text : plain(text));
  if (flags.help) return print(helpFor(commands, command));
  check();
  if (command.needsRoot && process.getuid!() !== 0) throw new Error(`Only root can do this: sudo erf ${command.name}`);
  const results = command.run({ flags, values, behind, say: (line) => (flags.json ? tell : console.log)(plain(line)) }, ...args);
  for await (const result of Symbol.asyncIterator in results ? results : [results]) print(result);
  const next = flags.json ? undefined : nextSteps(commands, command);
  if (next) tell(next);
}

/** Does what someone typed, and prints what comes of it. */
export async function execute(commands: Command[], argv: string[], old: Renamed[] = []) {
  const wasOld = (error: Error) => {
    const now = error instanceof WrongUse ? renamed(old, commands, argv) : undefined;
    return now ? new WrongUse(`That is now: ${now}`) : error;
  };
  const command = (() => {
    try {
      return find(commands, argv);
    } catch (error) {
      throw wasOld(error as Error);
    }
  })();
  await run(commands, command, argv).catch((error: Error) => {
    const meant = wasOld(error);
    throw meant === error && error instanceof WrongUse ? new WrongUse(`${error.message}\n\n${shortUsage(command)}`) : meant;
  });
}

// --- Tab ---

/** What can come next in a line such as "erf wifi a". `names`: what is known of a name, such as of "<box>". */
export function complete(commands: Command[], line: string, names: Record<string, string[]> = {}) {
  const typed = line.trimStart().split(/\s+/).slice(1);
  const last = typed.at(-1) ?? "";
  const before = wordsIn(commands, typed.slice(0, -1));
  const all = shown(commands);
  const after = all.map(({ name }) => name.split(" ")).filter((words) => words.length > before.length && before.every((word, i) => word === words[i]));
  const command = all.filter((one) => isNamed(one, before)).sort((a, b) => b.name.length - a.name.length)[0];
  const arg = command?.args?.[before.length - command.name.split(" ").length];
  const options = readOptions({ ...command?.options, ...EVERYWHERE });
  const valuesOf = ({ name, oneOf: some }: { name: string; oneOf?: string[] }) => some ?? names[name] ?? [];
  const open = options.find((option) => option.value && `--${option.name}` === typed.at(-2));
  const next = open
    ? valuesOf({ name: open.value!, oneOf: open.oneOf })
    : [...after.map((words) => words[before.length]!), ...(arg ? valuesOf(readArg(arg)) : []), ...(last.startsWith("-") ? options.map(({ name }) => `--${name}`) : [])];
  return [...new Set(next)].filter((word) => word.startsWith(last));
}
