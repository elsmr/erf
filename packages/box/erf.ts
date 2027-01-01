// `erf` on the box, for root: over SSH, and in the shell on the box's own screen. Goes through the dashboard's
// socket, so the same rules and log apply.
import { ADDRESS } from "./commands/address.ts";
import { APPS } from "./commands/apps.ts";
import { BACKUP } from "./commands/backup.ts";
import { type Command, type Result, WrongUse } from "./commands/command.ts";
import { CONNECTIONS } from "./commands/connections.ts";
import { DEVICES } from "./commands/devices.ts";
import { DNS } from "./commands/dns.ts";
import { FOLDER } from "./commands/folder.ts";
import { asJson, complete, find, helpOf, nextSteps, overview, parse, shortUsage } from "./commands/help.ts";
import { HISTORY } from "./commands/history.ts";
import { INPUTS } from "./commands/inputs.ts";
import { NAME } from "./commands/name.ts";
import { PEOPLE } from "./commands/people.ts";
import { REMOTE } from "./commands/remote.ts";
import { SSH_KEYS } from "./commands/ssh-keys.ts";
import { STATUS } from "./commands/status.ts";
import { TRAFFIC } from "./commands/traffic.ts";
import { UPDATE } from "./commands/update.ts";
import { USAGE } from "./commands/usage.ts";
import { WIFI } from "./commands/wifi.ts";

const helpFor = (command: Command) => ({
  text: helpOf(COMMANDS, command),
  json: asJson(COMMANDS.filter(({ name }) => `${name} `.startsWith(`${command.name} `))),
});

const HELP: Command[] = [
  {
    name: "help",
    args: ["[subject]", "[verb]"],
    does: "all commands, or how one is used",
    examples: ["erf help", "erf help people add", "erf help --json"],
    routes: [],
    run: async (_, ...words) => {
      if (words.length === 0) return { text: overview(COMMANDS), json: asJson(COMMANDS) };
      return helpFor(find(COMMANDS, words));
    },
  },
  {
    name: "complete",
    args: ["<line>"],
    does: "what Tab can add to that line: modules/people.nix",
    examples: ['erf complete -- "erf wifi a"'],
    isHidden: true,
    routes: [],
    run: async (_, line: string) => ({ text: complete(COMMANDS, line).join("\n"), json: complete(COMMANDS, line) }),
  },
];

/** All there is: help, hints and completion come from this. In this order. */
export const COMMANDS: Command[] = [
  ...STATUS,
  ...HISTORY,
  ...TRAFFIC,
  ...USAGE,
  ...NAME,
  ...APPS,
  ...PEOPLE,
  ...DEVICES,
  ...SSH_KEYS,
  ...CONNECTIONS,
  ...INPUTS,
  ...FOLDER,
  ...BACKUP,
  ...WIFI,
  ...REMOTE,
  ...ADDRESS,
  ...DNS,
  ...UPDATE,
  ...HELP,
];

/** Names, reasons and log lines are from apps and people: nothing in them may steer the terminal. */
const plain = (text: string) => text.replace(/[^\P{Cc}\n\t]/gu, "");

/** Beside the result. Bun makes console.error red on a terminal, which is for what went wrong. */
const tell = (line: string) => void process.stderr.write(`${line}\n`);

async function run(command: Command, argv: string[]) {
  const { args, flags, values, check } = parse(command, argv);
  const print = ({ text, json, isDrawn }: Result) => console.log(flags.json ? JSON.stringify(json ?? null) : isDrawn ? text : plain(text));
  if (flags.help) return print(helpFor(command));
  check();
  if (command.needsRoot && process.getuid!() !== 0) throw new Error(`Only root can do this: sudo erf ${command.name}`);
  const results = command.run({ flags, values, say: (line) => (flags.json ? tell : console.log)(plain(line)) }, ...args);
  for await (const result of Symbol.asyncIterator in results ? results : [results]) print(result);
  const next = flags.json ? undefined : nextSteps(COMMANDS, command);
  if (next) tell(next);
}

async function main(argv: string[]) {
  const command = find(COMMANDS, argv);
  await run(command, argv).catch((error: Error) => {
    throw error instanceof WrongUse ? new WrongUse(`${error.message}\n\n${shortUsage(command)}`) : error;
  });
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const isBare = argv.every((arg) => ["--json", "--help", "-h"].includes(arg));
  await main(isBare ? ["help", ...argv.filter((arg) => arg === "--json")] : argv).catch((error: Error) => {
    console.error(plain(error.message));
    process.exit(error instanceof WrongUse ? 2 : 1);
  });
}
