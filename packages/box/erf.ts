// `erf` on the box, for root: over SSH, and in the shell on the box's own screen. Goes through the dashboard's
// socket, so the same rules and log apply.
import { asJson, type Command, complete, execute, find, helpFor, overview, plain, WrongUse } from "@erf/common/commands.ts";
import { OF_A_BOX } from "@erf/common/renamed.ts";
import { ADDRESS } from "./commands/address.ts";
import { APPS } from "./commands/apps.ts";
import { BACKUP } from "./commands/backup.ts";
import { CONNECTIONS } from "./commands/connections.ts";
import { DNS } from "./commands/dns.ts";
import { FOLDERS } from "./commands/folders.ts";
import { HISTORY } from "./commands/history.ts";
import { NAME } from "./commands/name.ts";
import { PEOPLE } from "./commands/people.ts";
import { REMOTE } from "./commands/remote.ts";
import { SSH_KEYS } from "./commands/ssh-keys.ts";
import { STATUS } from "./commands/status.ts";
import { TIME_ZONES } from "./commands/time-zone.ts";
import { TRAFFIC } from "./commands/traffic.ts";
import { UPDATES } from "./commands/updates.ts";
import { USAGE } from "./commands/usage.ts";
import { WIFI } from "./commands/wifi.ts";

const HELP: Command[] = [
  {
    name: "help",
    args: ["[subject]", "[verb]"],
    does: "show all commands, or how one is used",
    examples: ["erf help", "erf help apps install", "erf help --json"],
    routes: [],
    run: async (_, ...words) => {
      if (words.length === 0) return { text: overview(COMMANDS), json: asJson(COMMANDS) };
      return helpFor(COMMANDS, find(COMMANDS, words));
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
  ...TIME_ZONES,
  ...APPS,
  ...PEOPLE,
  ...SSH_KEYS,
  ...CONNECTIONS,
  ...FOLDERS,
  ...BACKUP,
  ...WIFI,
  ...REMOTE,
  ...ADDRESS,
  ...DNS,
  ...UPDATES,
  ...HELP,
];

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const isBare = argv.every((arg) => ["--json", "--help", "-h"].includes(arg));
  await execute(COMMANDS, isBare ? ["help", ...argv.filter((arg) => arg === "--json")] : argv, OF_A_BOX).catch((error: Error) => {
    console.error(plain(error.message));
    process.exit(error instanceof WrongUse ? 2 : 1);
  });
}
