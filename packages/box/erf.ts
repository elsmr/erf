// `erf` on the box, for root: over SSH, and in the shell on the box's own screen. Goes through the dashboard's
// socket, so the same rules and log apply.

import { hostname } from "node:os";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { text } from "node:stream/consumers";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { record } from "@erf/common/changes.ts";
import { ADMIN_SOCKET } from "@erf/common/lib.ts";
import { type Access, type AppDetail, type BackupInfo, type BoxInfo, type DeviceInfo, type Invite, type PersonInfo, ROLES, type Session, type SharedFolder } from "@erf/contract/request.ts";
import { currentVersion, findVersions, install, isNewer, isOld } from "@erf/common/versions.ts";

const ROLE_NAMES = Object.keys(ROLES).join("|");
const NAME = `erf name [--json]                       what the box is called on screen
erf name <name>                         call it something else; its address stays
erf name --reset                        back to its host name`;
const NAME_HELP = `${NAME}

A name with a space in it goes between quotes:

    erf name "Living room"`;
const USAGE = `${NAME}
erf people                              list people and the devices they are signed in on
erf people add <name> [${ROLE_NAMES}]     add someone, with an invite link to choose a password
erf people reset <name>                 a new invite link, for a forgotten password
erf people withdraw <name>              their invite link stops working
erf people rename <name> <new name>     what they sign in with; they stay signed in
erf people role <name> <${ROLE_NAMES}>
erf people last-day <name> <yyyy-mm-dd>|none    from the day after, they can't sign in and are signed out
erf people remove <name>|--all          and sign them out
erf people sign-out <device>            by its id
erf inputs <app>                        what an app asks for, and what is set
erf inputs <app> <NAME>                 asks for it and restarts the app; empty takes it away. Also from a pipe
erf folder                              the shared folders, and which app can do what in them
erf folder add <name> [limit]           a new one, with a limit such as 500G or 50%
erf folder give <app> <its folder> <shared folder>[/<folder inside>] read|change
erf folder backup <shared folder> on|off
erf folder take <app> <its folder>      it stops first; if it doesn't work without, it stays stopped
erf folder remove <shared folder>       with all files in it, after asking
erf claim-code [hours]                  a code that makes a new Admin, by default within an hour; while nobody is on the box, the
                                        one for the first visit
erf update                              the newer versions of erf, and what changes in them
erf update <version>                    install that one; undone if the box or an app doesn't work with it`;

async function call<T>(path: string, body?: unknown): Promise<T> {
  const init = { unix: ADMIN_SOCKET, ...(body ? { method: "POST", body: JSON.stringify(body) } : {}) };
  const response = await fetch(`http://localhost/api/${path}`, init as RequestInit).catch(() => {
    throw new Error("The dashboard is not running. Try again in a minute; if that does not help: journalctl -u erf-dashboard");
  });
  const answer = (await response.json()) as T & { error: string };
  if (!response.ok) throw new Error(answer.error);
  return answer;
}

const formatDay = (seconds: number) => new Date(seconds * 1000).toLocaleDateString("sv");
const isOver = (seconds: number) => seconds * 1000 <= Date.now();

function describe({ name, role, expiresAt, isSupport, hasPassword, invite }: PersonInfo) {
  const notes = [
    role,
    ...(isSupport ? ["support"] : []),
    ...(expiresAt === null ? [] : [`${isOver(expiresAt) ? "ended" : "until"} ${formatDay(expiresAt)}`]),
    ...(hasPassword ? [] : ["no password yet"]),
    ...(invite === null ? [] : [`invite link works until ${formatDay(invite)}`]),
  ];
  return `${name} (${notes.join(", ")})`;
}

async function findPerson(name: string) {
  const found = (await call<PersonInfo[]>("people")).find((person) => person.name.toLowerCase() === name.toLowerCase());
  if (!found) throw new Error(`There is nobody called ${name}`);
  return found;
}

async function list() {
  const [people, devices] = await Promise.all([call<PersonInfo[]>("people"), call<DeviceInfo[]>("devices")]);
  const lines = people.flatMap((person) => [
    describe(person),
    ...devices
      .filter((device) => device.person === person.id)
      .map(({ id, name, added, used }) => `  ${id}  signed in ${formatDay(added)}  last used ${formatDay(used)}  ${name}`),
  ]);
  console.log(lines.join("\n") || "nobody");
}

async function showInvite(name: string, { code, until }: Invite) {
  const { hostName } = await call<Session>("session");
  console.log(`For ${name}, to choose a password. Works once, until ${formatDay(until)}:

    http://${hostName}.local/#/invite/${code}`);
}

async function claimCode(hours: number) {
  const { hostName } = await call<Session>("session");
  const first = await call<{ code: string | null }>("first-code");
  if (first.code !== null) return console.log(`Nobody uses this box yet. Open http://${hostName}.local, with this code:

    ${first.code}`);
  const { code } = await call<Invite>("claim-code", { hours });
  console.log(`Open http://${hostName}.local/#/invite and type this code:

    ${code}

It makes a new Admin. It works once, for ${hours === 1 ? "an hour" : `${hours} hours`}.`);
}

/** At the console, by someone who can't get in. */
async function atConsole() {
  const people = await call<PersonInfo[]>("people");
  if (people.length === 0) return claimCode(1);
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  console.log(`On this box: ${people.map(({ name }) => name).join(", ")}\n`);
  const name = (await terminal.question("Who can't sign in? Type their name, or just Enter for a new Admin: ")).trim();
  terminal.close();
  console.log();
  if (!name) return claimCode(1);
  const person = await findPerson(name);
  await showInvite(person.name, await call<Invite>(`people/${person.id}/invite`, {}));
}

/** The end of that day, here. */
function endOf(day: string) {
  const time = new Date(`${day}T23:59:59`).getTime();
  if (!/^\d{4}-\d\d-\d\d$/.test(day) || Number.isNaN(time)) throw new Error(`Not a day like 2027-01-31: ${day}`);
  return Math.floor(time / 1000);
}

async function people([action, name, value, ...rest]: string[]) {
  if (action === undefined) return list();
  if (!name || rest.length > 0) throw new Error(USAGE);
  const post = async (path: string, body: unknown = {}) => call<Invite>(`people/${(await findPerson(name)).id}/${path}`, body);
  if (action === "add") await showInvite(name, await call<Invite>("people/add", { name, role: value }));
  else if (action === "remove" && name === "--all") await call("reset-people", {});
  else if (action === "remove" && !value) await post("remove");
  else if (action === "reset" && !value) await showInvite(name, await post("invite"));
  else if (action === "withdraw" && !value) await post("invite/withdraw");
  else if (action === "rename" && value) await post("change", { name: value });
  else if (action === "role" && value) await post("change", { role: value });
  else if (action === "last-day" && value) await post("change", { expiresAt: value === "none" ? null : endOf(value) });
  else if (action === "sign-out" && !value) await call(`devices/${name}/remove`, {});
  else throw new Error(USAGE);
}

/** Never as an argument: everyone on the box can see those. */
async function askValue(question: string, isSecret: boolean) {
  if (!process.stdin.isTTY) return (await text(process.stdin)).replace(/\r?\n$/, "");
  const silent = new Writable({ write: (_chunk, _encoding, done) => done() });
  const terminal = createInterface({ input: process.stdin, output: isSecret ? silent : process.stdout, terminal: true });
  if (isSecret) process.stdout.write(question);
  const answer = await terminal.question(isSecret ? "" : question);
  terminal.close();
  if (isSecret) console.log();
  return answer;
}

async function inputs([app, name, ...rest]: string[]) {
  if (!app || rest.length > 0) throw new Error(USAGE);
  const asked = (await call<AppDetail>(`apps/${app}`)).inputs ?? [];
  if (name === undefined) {
    const lines = asked.map(({ id, name, kind, isSet, value, default: standard }) => {
      const now = kind === "secret" || !isSet ? (isSet ? "set" : (standard ?? "not set")) : value;
      return `${id}  ${name}: ${now}`;
    });
    return console.log(lines.join("\n") || `${app} asks for nothing`);
  }
  const wanted = asked.find(({ id }) => id === name);
  if (!wanted) throw new Error(`${app} does not ask for ${name}`);
  const options = Object.entries(wanted.options).map(([value, label]) => `  ${value}  ${label}\n`).join("");
  const isSecret = wanted.kind === "secret";
  const value = await askValue(`${options}${wanted.name}${isSecret ? " (not shown while you type)" : ""}${wanted.isSet ? "; empty takes away what is set" : ""}: `, isSecret);
  await call(`apps/${app}/inputs`, { [name]: value || null });
  console.log(`${app} restarts with it. If it doesn't work then, the old one comes back; erf inputs ${app} shows what is set.`);
}

/** By its name, or its id when there are two of that name. */
async function findFolder(asked: string) {
  const all = await call<SharedFolder[]>("folders");
  const found = all.filter(({ id, name }) => id === asked || name.toLowerCase() === asked.toLowerCase());
  if (found.length > 1) throw new Error(`There are ${found.length} called ${asked}. Say which: ${found.map(({ id }) => id).join(" or ")}`);
  if (!found[0]) throw new Error(`There is no shared folder called ${asked}`);
  return found[0];
}

/** Resolves to why it did not work, if so. */
async function untilDone(failure: () => Promise<string | null | undefined>) {
  for (;;) {
    const found = await failure();
    if (found !== undefined) return found;
    await sleep(1000);
  }
}
async function changeAccess(app: string, folder: string, access: Access | null) {
  const since = Date.now() / 1000 - 1;
  await call(`apps/${app}/folders`, { [folder]: access });
  console.log(`${app} stops for this, and starts again when it is done. That can take a few minutes.`);
  const failure = await untilDone(async () => {
    const { busy, failure } = (await call<BoxInfo>("apps")).apps[app]!;
    return busy ? undefined : failure && failure.time >= since ? failure.reason : null;
  });
  if (failure) throw new Error(`${app}: ${failure}`);
  const { sharing } = await call<AppDetail>(`apps/${app}`);
  if (!isDeepStrictEqual(sharing?.folders.find(({ path }) => path === folder)?.now ?? null, access)) throw new Error("The box did not do it: journalctl -u erf-apply says why.");
  console.log("Done.");
}

const CAN = { read: "can read", change: "can read and change" };

async function listAccess() {
  const lines = (await call<SharedFolder[]>("folders")).flatMap(({ id, name, limit, used, uses, busy, failure }) => [
    `${name}  (${id}, ${used === null ? "" : `${Math.ceil(used / 1e6)} MB of `}at most ${limit}${busy ? `, busy: ${busy}` : ""})${failure ? `  ! ${failure}` : ""}`,
    ...uses.map(({ app, folder, inside, can }) => `  ${app} ${CAN[can]}${inside ? `, only ${inside}` : ""}: as its ${folder}`),
  ]);
  console.log(lines.join("\n") || "There are no shared folders. To make one: erf folder add <name>");
}

async function folder([action, first, second, third, can, ...rest]: string[]) {
  if (action === undefined) return listAccess();
  if (!first || rest.length > 0) throw new Error(USAGE);
  if (action === "add" && third === undefined) {
    const { id } = await call<{ id: string }>("folders/add", { name: first, limit: second });
    const failure = await untilDone(async () => {
      const made = (await call<SharedFolder[]>("folders")).find((one) => one.id === id);
      return made?.busy ? undefined : made ? made.failure : "it could not be made";
    });
    if (failure) throw new Error(failure);
    console.log(`${first} is there. To let an app use it: erf folder give <app> <its folder> "${first}" read|change`);
  } else if (action === "give" && second && third && (can === "read" || can === "change")) {
    const [name = "", ...inside] = third.split("/");
    await changeAccess(first, second, { use: [(await findFolder(name)).id, ...inside].join("/"), can });
  } else if (action === "take" && second && third === undefined) await changeAccess(first, second, null);
  else if (action === "backup" && (second === "on" || second === "off") && third === undefined) {
    const { id, name } = await findFolder(first);
    if (second === "off") console.log(`What is in ${name} will only be on this box from then on.`);
    await call(`backups/folders/${id}/${second}`, { understood: true });
    const saved = await untilDone(async () => {
      const { busy, on } = (await call<BackupInfo>("backups")).folders[id]!;
      return busy ? undefined : on === (second === "on") ? null : "The box did not do it: journalctl -u erf-apply says why.";
    });
    if (saved) throw new Error(saved);
    console.log("Done.");
  } else if (action === "remove" && second === undefined) {
    const { id, name, uses } = await findFolder(first);
    if (uses.length === 0) {
      const { backups = [] } = (await call<BackupInfo>("backups")).folders[id] ?? {};
      const left = backups.length > 0 ? "Only what is in the backups by now stays" : "No backup has them";
      const typed = await askValue(`All files in ${name} go with it, for good. ${left}. Type its name to go on: `, false);
      if (typed.trim() !== name) throw new Error("Nothing was removed.");
    }
    await call(`folders/${id}/remove`, { understood: uses.length === 0 });
    const failure = await untilDone(async () => {
      const left = (await call<SharedFolder[]>("folders")).find((one) => one.id === id);
      return left?.busy ? undefined : (left?.failure ?? null);
    });
    if (failure) throw new Error(failure);
    console.log(`${name} is gone, with its files.`);
  } else throw new Error(USAGE);
}

async function name(args: string[]) {
  const options = { help: { type: "boolean" }, json: { type: "boolean" }, reset: { type: "boolean" } } as const;
  const wrongUse = (problem: string): never => {
    console.error(`${problem}\n\n${NAME_HELP}`);
    process.exit(2);
  };
  const { values, positionals } = (() => {
    try {
      return parseArgs({ args, options, allowPositionals: true });
    } catch (error) {
      return wrongUse((error as Error).message);
    }
  })();
  if (values.help) return console.log(NAME_HELP);
  if (positionals.length > (values.reset ? 0 : 1)) wrongUse(values.reset ? "Give a name or --reset, not both" : "That is more than one name");
  if (values.reset || positionals.length === 1) await call("look", { name: positionals[0] ?? null });
  const { hostName, name = null } = await call<Session>("session");
  if (values.json) return console.log(JSON.stringify({ name }));
  console.log(`${name ?? hostName}\n\nIts address is http://${hostName}.local\nTo change the name: erf name <name>${name === null ? "" : `\nTo go back to ${hostName}: erf name --reset`}`);
}

async function listVersions() {
  // Also without the dashboard.
  const box = (await call<Session>("session").catch(() => undefined))?.name ?? hostname();
  const index = await findVersions();
  const { channels, versions } = index.erf;
  const current = currentVersion();
  const isWithdrawn = versions.some(({ version, withdrawn }) => version === current && withdrawn);
  const newer = versions.filter(({ version, withdrawn }) => !withdrawn && isNewer(version, current));
  const blocks = newer.map(({ version, date, kind, notes, restart }) => {
    const about = [date, kind, ...(isNewer(version, channels.stable) ? ["beta"] : []), ...(restart ? ["needs a restart"] : [])];
    return [`${version}  (${about.join(", ")})`, ...notes.map((note) => `  - ${note.replaceAll("{box}", () => box)}`)].join("\n");
  });
  const runs = current ? `version ${current}${isWithdrawn ? ", which was withdrawn" : ""}` : "a version without a number";
  console.log([`This box runs ${runs}.`, ...blocks, newer.length > 0 ? "To install one: erf update <version>" : "There is nothing newer."].join("\n\n"));
  if (isOld(index)) console.log(`\nThis list is from ${index.signed.slice(0, 10)}. Maybe nothing came out since; if you know of something newer, this box is kept from seeing it.`);
}

async function update([version, ...rest]: string[]) {
  if (rest.length > 0) throw new Error(USAGE);
  if (process.getuid!() !== 0) throw new Error("Only root can do this: sudo erf update");
  if (version === undefined) return listVersions();
  const ended = install(await findVersions(), version, "root");
  console.log(`Installing version ${version}. It goes on when you leave, and when the box restarts for it; journalctl -fu erf-apply shows what it does.`);
  const result = await ended();
  if (result?.state !== "applied") throw new Error(`Version ${version} is not installed: ${result?.reason ?? "see journalctl -u erf-apply"}`);
  console.log(`This box runs version ${version}.`);
}

async function main([command, ...args]: string[]) {
  if (command === "people") await people(args);
  else if (command === "claim-code" && args[0] === "--console") await atConsole();
  else if (command === "inputs") await inputs(args);
  else if (command === "folder") await folder(args);
  else if (command === "update") await update(args);
  else if (command === "name") await name(args);
  // For `erf deploy`, which works on the box from a computer.
  else if (command === "deployed") record({ what: "deploy", by: "root" });
  else if (command === "claim-code" && args.length <= 1) await claimCode(Number(args[0] ?? 1));
  else throw new Error(USAGE);
}

await main(process.argv.slice(2)).catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});
