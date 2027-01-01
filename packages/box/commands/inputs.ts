import type { AppDetail, AppInput } from "@erf/contract/request.ts";
import { ask, type Call, call, changeApp, type Command, WrongUse } from "./command.ts";

const describe = ({ id, name, kind, isSet, value, default: standard }: AppInput) =>
  `${id}  ${name}: ${kind === "secret" || !isSet ? (isSet ? "set" : (standard ?? "not set")) : value}`;

export function askFor({ name, kind, options, isSet }: AppInput) {
  const choices = Object.entries(options).map(([value, label]) => `  ${value}  ${label}\n`).join("");
  const isSecret = kind === "secret";
  return ask(`${choices}${name}${isSecret ? " (not shown while you type)" : ""}${isSet ? "; empty takes away what is set" : ""}: `, isSecret);
}

async function inputs(given: Call, app: string, name?: string) {
  const inputsNow = async () => (await call<AppDetail>(`apps/${app}`)).inputs ?? [];
  if (given.flags.clear && name === undefined) throw new WrongUse("What is missing: [NAME], of what has to go");
  const asked = await inputsNow();
  if (name === undefined) return { text: asked.map(describe).join("\n") || `${app} asks for nothing`, json: asked };
  const wanted = asked.find(({ id }) => id === name);
  if (!wanted) throw new Error(`${app} does not ask for ${name}. What it asks for: erf inputs ${app}`);
  const value = given.flags.clear ? "" : await askFor(wanted);
  // From a script it can be a variable or a file that isn't there.
  if (!value && !given.flags.clear && !process.stdin.isTTY) throw new WrongUse(`Nothing came in for ${name}, so nothing was changed. To take away what is set, add --clear`);
  await changeApp(given, app, "inputs", { [name]: value || null }, `${app} restarts with it. If it doesn't work then, the old one comes back.`);
  const now = (await inputsNow()).find(({ id }) => id === name)!;
  return { text: describe(now), json: now };
}

export const INPUTS: Command[] = [
  {
    name: "inputs",
    args: ["<app>", "[NAME]"],
    options: { clear: "take away what is set for that NAME" },
    does: "show what an app asks for, such as a password, and what is set; with a NAME, set that one and restart the app",
    more: "From a script, with the value in a file: erf inputs photos API_KEY < key.txt",
    examples: ["erf inputs photos", "erf inputs photos API_KEY", "erf inputs photos API_KEY --clear"],
    asks: "the value, with a NAME and without --clear; also from a pipe",
    routes: ["POST apps/:id/inputs"],
    run: inputs,
  },
];
