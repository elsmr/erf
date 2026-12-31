// `erf` on the box, for root: over SSH, and in the shell on the box's own screen. Goes through the dashboard's
// socket, so the same rules and log apply. Only `wifi` doesn't: it also has to work without the dashboard.

import { hostname } from "node:os";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { text } from "node:stream/consumers";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { record } from "@erf/common/changes.ts";
import { ADMIN_SOCKET, WIFI_ROOT_SOCKET } from "@erf/common/lib.ts";
import { type Access, type AppDetail, type BackupInfo, type BoxInfo, type DeviceInfo, type ErrorCode, type Invite, type PersonInfo, ROLES, type Session, type SharedFolder, type WifiInfo } from "@erf/contract/request.ts";
import { currentVersion, findVersions, install, isNewer, isOld } from "@erf/common/versions.ts";

const ROLE_NAMES = Object.keys(ROLES).join("|");
const NAME = `erf name [--json]                       what the box is called on screen
erf name <name>                         call it something else; its address stays
erf name --reset                        back to its host name`;
const NAME_HELP = `${NAME}

A name with a space in it goes between quotes:

    erf name "Living room"`;
const WIFI = `erf wifi [--json]                       the networks it knows, which one it is on, and whether it has a cable
erf wifi add <name>                     asks for the password and connects; also a new password. Also from a pipe
erf wifi forget <name> [--yes]          asks first if the box has no other connection; not with --yes`;
const WIFI_HELP = `${WIFI}

With --json, add and forget print the network as it is then.

A name with a space in it goes between quotes:

    erf wifi add "Our home"

From a script, with the password in a file:

    erf wifi add "Our home" < password.txt`;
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
${WIFI}
erf claim-code [hours]                  a code that makes a new Admin, by default within an hour; while nobody is on the box, the
                                        one for the first visit
erf update                              the newer versions of erf, and what changes in them
erf update <version>                    install that one; undone if the box or an app doesn't work with it`;

/** Ends with 2 instead of 1. */
class WrongUse extends Error {}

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
  const terminal = createInterface({ input: process.stdin, output: isSecret ? silent : process.stderr, terminal: true });
  if (isSecret) process.stderr.write(question);
  const answer = await terminal.question(isSecret ? "" : question);
  terminal.close();
  if (isSecret) console.error();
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

async function askWifi<T>(path: string, body?: unknown) {
  const init = { unix: WIFI_ROOT_SOCKET, ...(body ? { method: "POST", body: JSON.stringify(body) } : {}) };
  const response = await fetch(`http://localhost/${path}`, init as RequestInit).catch(() => {
    throw new Error("The Wi-Fi does not answer. Try again in a minute; if that does not help: journalctl -u erf-wifi");
  });
  return (await response.json()) as T;
}

async function wifiInfo() {
  const info = await askWifi<WifiInfo | { error: string } | null>("info");
  if (info && "error" in info) throw new Error(info.error);
  return info;
}

const WIFI_ADVICE: Partial<Record<ErrorCode, string>> = {
  "wifi-password-missing": ". If it really has none, the box has to be in reach of it",
  "wifi-in-use": ". To forget it anyway, add --yes",
};

async function changeWifi(path: string, body: unknown) {
  // Seconds to wait: for its own network to close, and then until it has seen the ones around.
  const patience: Partial<Record<ErrorCode, number>> = { "wifi-setup-open": 60, "wifi-password-missing": 15 };
  for (;;) {
    const { error, code } = await askWifi<{ error?: string; code?: ErrorCode }>(path, body);
    if (!error) return;
    const left = (code && patience[code]) || 0;
    if (!code || left === 0) throw new Error(`${error}${(code && WIFI_ADVICE[code]) ?? ""}`);
    patience[code] = left - 1;
    await sleep(1000);
  }
}

function describeWifi(info: WifiInfo | null) {
  if (!info) return "This box has no Wi-Fi.";
  // As wifi-service.ts calls it.
  const own = `${hostname()}-setup`.slice(-32);
  const known = info.networks.filter(({ name, known }) => known && name !== own);
  const now = info.connected === own ? `not connected; ${own} is open, to connect it with a phone` : info.connected ? `on ${info.connected}` : "not connected";
  return [
    `Cable: ${info.cable ? "connected" : "not connected"}`,
    `Wi-Fi: ${now}`,
    known.length > 0 ? "Networks it knows:" : "It knows no networks.",
    ...known.map(({ name, refused }) => `  ${name}${refused ? " (turned it away: is the password right?)" : ""}`),
    "",
    "To add one, or change its password: erf wifi add <name>",
    ...(known.length > 0 ? ["To forget one: erf wifi forget <name>"] : []),
  ].join("\n");
}

async function addWifi(name: string, say: (line: string) => void) {
  const box = hostname();
  const wasOnIt = (await wifiInfo())?.connected === name;
  const password = await askValue(`Password of ${name} (not shown while you type; just Enter if it has none): `, true);
  // Here as well: the box closes its own network before it looks at this.
  if (password && !/^[\x20-\x7e]{8,63}$/.test(password)) throw new Error("a Wi-Fi password has 8 to 63 letters, digits and signs");
  await changeWifi("add", { name, password: password || null });
  say(`${box} knows ${name} now`);
  if (wasOnIt) return say("and is on it; if this was a new password, it counts from the next time it connects");
  // Not at the first refusal: WPA2 may still get in where WPA3 did not.
  const seen = { refusals: 0 };
  for (const end = Date.now() + 45_000; Date.now() < end && seen.refusals < 5; await sleep(3000)) {
    const info = await wifiInfo().catch(() => null);
    if (info?.connected === name) return say(`and is on it${info.cable ? ", next to its cable" : ""}`);
    if (info?.connected) return say(`and stays on ${info.connected} as long as that works`);
    if (info?.networks.some((network) => network.name === name && network.refused)) seen.refusals += 1;
  }
  if (seen.refusals > 0) {
    process.exitCode = 1;
    return console.error(`${name} turned ${box} away: is the password right? To type it again: erf wifi add <name>`);
  }
  say("but is not on it yet: is it in reach? It keeps trying; erf wifi shows how it is");
}

async function forgetWifi(name: string, isSure: boolean, say: (line: string) => void) {
  const info = await wifiInfo();
  if (info && !info.networks.some((network) => network.name === name && network.known)) throw new Error("the box does not know that network. The ones it knows: erf wifi");
  const needsYes = info?.connected === name && !info.cable && !isSure;
  if (needsYes) {
    const why = `${hostname()} is only connected through ${name}; without it nobody can reach it over the network`;
    if (!process.stdin.isTTY) throw new WrongUse(`${why}. To forget it anyway, add --yes`);
    const typed = await askValue(`${why}. Type the network's name to go on: `, false);
    if (typed.trim() !== name) throw new Error("Nothing was changed.");
  }
  await changeWifi("forget", { name, evenIfConnected: isSure || needsYes });
  say(`${hostname()} does not know ${name} any more`);
}

async function wifi(args: string[]) {
  const options = { help: { type: "boolean" }, json: { type: "boolean" }, yes: { type: "boolean" } } as const;
  const { values, positionals } = (() => {
    try {
      return parseArgs({ args, options, allowPositionals: true });
    } catch (error) {
      throw new WrongUse(`${(error as Error).message}\n\n${WIFI_HELP}`);
    }
  })();
  if (values.help) return console.log(WIFI_HELP);
  const [action, name, ...rest] = positionals;
  if (action !== undefined && (!name || rest.length > 0 || (action !== "add" && action !== "forget"))) throw new WrongUse(WIFI_HELP);
  if (process.getuid!() !== 0) throw new Error("Only root can do this: sudo erf wifi");
  const say = values.json ? console.error : console.log;
  if (name && action === "add") await addWifi(name, say);
  else if (name) await forgetWifi(name, values.yes ?? false, say);
  if (name && !values.json) return;
  const info = await wifiInfo();
  if (!values.json) return console.log(describeWifi(info));
  const network = info?.networks.find((other) => other.name === name);
  console.log(JSON.stringify(name ? { name, known: false, refused: false, ...network, connected: info?.connected === name } : info));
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
  else if (command === "wifi") await wifi(args);
  else if (command === "update") await update(args);
  else if (command === "name") await name(args);
  // For `erf deploy`, which works on the box from a computer.
  else if (command === "deployed") record({ what: "deploy", by: "root" });
  else if (command === "claim-code" && args.length <= 1) await claimCode(Number(args[0] ?? 1));
  else throw new Error(USAGE);
}

await main(process.argv.slice(2)).catch((error: Error) => {
  console.error(error.message);
  process.exit(error instanceof WrongUse ? 2 : 1);
});
