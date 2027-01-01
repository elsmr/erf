// What people entered for an app: lines in the file with its other secrets, which systemd reads as an EnvironmentFile, see
// modules/realms.nix. So it is in the app's backup, and gone with its data. Also what is no secret: one place for all.
// Of the variables that people chose only the secret ones, under a name of our own: see secretLineOf in request.ts.

import * as fs from "node:fs";
import { dirname, join } from "node:path";
import { writeSecret } from "./backup.ts";
import { readJson, write } from "@erf/common/lib.ts";
import type { App } from "./realm.ts";
import { type AppAccount, appNameOf, type InputSpec, type InputValues, lettersForApps } from "@erf/contract/request.ts";

/** Of the job that erf-apply is at: `<request>.json` is what someone asked for, `<app>.before.json` the lines from before. */
const INPUTS = "/var/lib/erf/inputs";
type Lines = Record<string, string | null>;
type Entered = { secretsFile: string; inputs: Record<string, InputSpec> };

const read = (file: string) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean) : []);
const nameOf = (line: string) => line.slice(0, line.indexOf("="));

function linesOf(file: string, names: string[]): Lines {
  const lines = read(file);
  return Object.fromEntries(names.map((name) => [name, lines.find((line) => nameOf(line) === name) ?? null]));
}

function setLines(file: string, lines: Lines) {
  const others = read(file).filter((line) => !Object.hasOwn(lines, nameOf(line)));
  const all = [...others, ...Object.values(lines).filter((line) => line !== null)];
  // An app that is not installed has none yet, and it would look as if it left something.
  if (all.length === 0 && !fs.existsSync(file)) return;
  fs.mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeSecret(file, all.map((line) => `${line}\n`).join(""));
  // Starts a backup of the settings, which looks at that folder and not at what is in the ones below it.
  fs.utimesSync(dirname(dirname(file)), new Date(), new Date());
}

// Within double quotes systemd takes a backslash before these, and nothing else as special.
const lineOf = (name: string, value: string) => `${name}="${value.replace(/["\\`$]/g, "\\$&")}"`;
function valueOf(line: string) {
  const value = line.slice(line.indexOf("=") + 1);
  return /^".*"$/.test(value) ? value.slice(1, -1).replace(/\\(["\\`$])/g, "$1") : value;
}

/** What is there of what the app asks for. Of a secret only that it is there. */
export const enteredIn = ({ secretsFile, inputs }: Entered): Record<string, string | true> =>
  Object.fromEntries(
    Object.entries(linesOf(secretsFile, Object.keys(inputs))).flatMap(([name, line]) =>
      line === null ? [] : [[name, inputs[name]!.kind === "secret" ? true : valueOf(line)]],
    ),
  );

const ACCOUNT = "ACCOUNT_NAME";
const EMAIL = "ACCOUNT_EMAIL";
/** Who installs an app manages it. `by`: see installerOf in people.ts. */
export function nameAccount({ secretsFile, account, canSignIn }: Pick<App, "secretsFile" | "account" | "canSignIn">, by: unknown) {
  const { name, username, email } = Object(by) as Record<string, unknown>;
  const { [ACCOUNT]: before = null, [account?.password ?? ""]: password } = linesOf(secretsFile, [ACCOUNT, account?.password ?? ""]);
  // One without a name is what someone made up.
  const isMade = account ? before !== null || !password : canSignIn;
  // To the letter what the app hears when they sign in, or they would get a second account.
  const own = canSignIn && username !== undefined ? lettersForApps(String(username)) : appNameOf(String(name ?? ""));
  if (isMade) setLines(secretsFile, { [ACCOUNT]: `${ACCOUNT}=${own || "admin"}` });
  if (canSignIn) setLines(secretsFile, { [EMAIL]: typeof email === "string" && /^[\w.-]+@[\w.-]+$/.test(email) ? `${EMAIL}=${email}` : null });
}

/** Null when the box didn't make it. */
export function accountIn({ secretsFile, account }: Pick<App, "secretsFile" | "account">): AppAccount | null {
  if (!account) return null;
  const { [ACCOUNT]: name, [account.password]: password, [account.key ?? ""]: key } = linesOf(secretsFile, [ACCOUNT, account.password, account.key ?? ""]);
  return name && password ? { name: account.name.replace("${ACCOUNT_NAME}", valueOf(name)), password: valueOf(password), ...(key && { key: valueOf(key) }) } : null;
}

const askedIn = (request: string) => join(INPUTS, `${request}.json`);
const beforeOf = (app: string) => join(INPUTS, `${app}.before.json`);

function keep(path: string, values: InputValues | Lines) {
  fs.mkdirSync(INPUTS, { recursive: true, mode: 0o700 });
  write(path, values);
}
export const keepAsked = (request: string, values: InputValues) => keep(askedIn(request), values);
export const askedBy = (requests: string[]): InputValues =>
  Object.assign({}, ...requests.map(askedIn).map((path) => (fs.existsSync(path) ? readJson<InputValues>(path) : {})));

export function enter(app: string, { secretsFile }: Entered, values: InputValues) {
  // It is there when an earlier try was cut off, and then the file may have the new values already.
  if (!fs.existsSync(beforeOf(app))) keep(beforeOf(app), linesOf(secretsFile, Object.keys(values)));
  setLines(secretsFile, Object.fromEntries(Object.entries(values).map(([name, value]) => [name, value === null ? null : lineOf(name, value)])));
}

/** Not the whole file from before: a first start can have added passwords, which the app's data has by now. */
export function takeBack(app: string, { secretsFile }: Entered) {
  if (fs.existsSync(beforeOf(app))) setLines(secretsFile, readJson<Lines>(beforeOf(app)));
}

/** Only between jobs. */
export const forgetAsked = () => fs.rmSync(INPUTS, { recursive: true, force: true });
