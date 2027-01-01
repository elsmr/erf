import type { AppDetail, AppInput, InputValues } from "@erf/contract/request.ts";
import { findApp } from "./app.ts";
import { ask, type Call, call, changeApp, type Command, WrongUse } from "./command.ts";

const describe = ({ id, name, kind, isSet, value, default: standard }: AppInput) =>
  `${id}  ${name}: ${kind === "secret" || !isSet ? (isSet ? "set" : (standard ?? "not set")) : value}`;

export function askFor({ name, kind, options, isSet }: AppInput) {
  const choices = Object.entries(options).map(([value, label]) => `  ${value}  ${label}\n`).join("");
  const isSecret = kind === "secret";
  return ask(`${choices}${name}${isSecret ? " (not shown while you type)" : ""}${isSet ? "; empty takes away what is set" : ""}: `, isSecret);
}

/** Lines such as API_KEY=abc. Never says what is in one: it can be a password. */
export function readValues(text: string): InputValues {
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "");
  if (lines.length === 0) throw new WrongUse("Nothing came in, so nothing was changed. It takes lines NAME=value");
  const wrong = lines.findIndex((line) => !/^\w+=/.test(line));
  if (wrong !== -1) throw new WrongUse(`Line ${wrong + 1} of what came in is not NAME=value`);
  return Object.fromEntries(lines.map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1) || null]));
}

async function settings(given: Call, asked: string) {
  const { set, clear } = given.values;
  const isAll = given.flags["set-all"] === true;
  if ([set, clear, isAll || undefined].filter((one) => one !== undefined).length > 1) throw new WrongUse("One at a time: --set, --set-all or --clear");
  if (isAll && process.stdin.isTTY) throw new WrongUse("--set-all is for a file or a pipe: put < settings.txt behind it");
  const { id, app } = await findApp(asked);
  const settingsNow = async () => (await call<AppDetail>(`apps/${id}`)).inputs ?? [];
  const all = await settingsNow();
  if (set === undefined && clear === undefined && !isAll) return { text: all.map(describe).join("\n") || `${app.name} has no settings here.`, json: all };
  const find = (name: string) => {
    const wanted = all.find((one) => one.id === name);
    // As --set-all takes it. What is behind it is the value.
    if (name.includes("=")) throw new WrongUse(`Only the name goes here: ${name.split("=")[0]}. The value is asked for, or comes from a pipe`);
    if (!wanted) throw new Error(`${app.name} has no setting ${name}. What it has: erf apps settings ${id}`);
    return wanted;
  };
  const values = isAll ? readValues(await ask("")) : clear !== undefined ? { [find(clear).id]: null } : { [set!]: (await askFor(find(set!))) || null };
  const names = Object.keys(values).map((name) => find(name).id);
  // From a script it can be a variable or a file that isn't there. At a terminal someone saw what Enter does.
  const empty = clear === undefined && !process.stdin.isTTY ? names.find((name) => values[name] === null) : undefined;
  if (empty) throw new WrongUse(`Nothing came in for ${empty}, so nothing was changed. To take away what is set: erf apps settings ${id} --clear ${empty}`);
  await changeApp(given, id, "inputs", values, `${app.name} restarts with it. If it doesn't work then, what was set before comes back.`);
  const now = (await settingsNow()).filter((one) => names.includes(one.id));
  return { text: now.map(describe).join("\n"), json: isAll ? now : now[0] };
}

export const SETTINGS: Command[] = [
  {
    name: "apps settings",
    args: ["<app>"],
    options: {
      "set <NAME>": "change that one; asks for the value",
      "set-all": "change several at once, from lines NAME=value in a file or a pipe",
      "clear <NAME>": "take away what is set for that one",
    },
    does: "show what an app asks for, such as a password, and what is set; or change that, and restart the app",
    more: "From a script, with the value in a file: erf apps settings photos --set API_KEY < key.txt",
    examples: ["erf apps settings photos", "erf apps settings photos --set API_KEY", "erf apps settings photos --set-all < settings.txt", "erf apps settings photos --clear API_KEY"],
    asks: "the value, with --set; also from a pipe",
    routes: ["POST apps/:id/inputs"],
    run: settings,
  },
];
