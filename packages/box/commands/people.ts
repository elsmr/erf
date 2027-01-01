import { createInterface } from "node:readline/promises";
import { type DeviceInfo, type Invite, type PersonInfo, ROLES, type Session } from "@erf/contract/request.ts";
import { type Call, call, type Command, WrongUse } from "./command.ts";

const ROLE_NAMES = Object.keys(ROLES).join("|");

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
  return { text: lines.join("\n") || "nobody", json: people };
}

async function showInvite(name: string, { code, until }: Invite) {
  const { hostName } = await call<Session>("session");
  const link = `http://${hostName}.local/#/invite/${code}`;
  return { text: `For ${name}, to choose a password. Works once, until ${formatDay(until)}:\n\n    ${link}`, json: { name, code, until, link } };
}

const add = async (_: Call, name: string, role?: string) => showInvite(name, await call<Invite>("people/add", { name, role }));

async function reset(_: Call, asked: string) {
  const { id, name } = await findPerson(asked);
  return showInvite(name, await call<Invite>(`people/${id}/invite`, {}));
}

async function change(asked: string, path: string, body: unknown = {}) {
  const { id } = await findPerson(asked);
  await call(`people/${id}/${path}`, body);
  const now = (await call<PersonInfo[]>("people")).find((person) => person.id === id)!;
  return { text: describe(now), json: now };
}

async function remove({ flags }: Call, asked?: string) {
  if ((asked === undefined) !== (flags.all === true)) throw new WrongUse("Give a name or --all");
  if (asked === undefined) {
    await call("reset-people", {});
    return { text: "Nobody is on this box any more.", json: [] };
  }
  const { id, name } = await findPerson(asked);
  await call(`people/${id}/remove`, {});
  return { text: `${name} is removed, and signed out.`, json: { name, removed: true } };
}

async function signOut(_: Call, id: string) {
  await call(`devices/${id}/remove`, {});
  return { text: "That device is signed out.", json: { id, removed: true } };
}

/** The end of that day, here. */
function endOf(day: string) {
  const time = new Date(`${day}T23:59:59`).getTime();
  if (!/^\d{4}-\d\d-\d\d$/.test(day) || Number.isNaN(time)) throw new WrongUse(`Not a day like 2027-01-31: ${day}`);
  return Math.floor(time / 1000);
}

async function claimCode(hours: number) {
  const { hostName } = await call<Session>("session");
  const address = `http://${hostName}.local`;
  const first = await call<{ code: string | null }>("first-code");
  if (first.code !== null) return { text: `Nobody uses this box yet. Open ${address}, with this code:\n\n    ${first.code}`, json: { code: first.code, until: null, link: address } };
  const { code, until } = await call<Invite>("claim-code", { hours });
  const text = `Open ${address}/#/invite and type this code:

    ${code}

It makes a new Admin. It works once, for ${hours === 1 ? "an hour" : `${hours} hours`}.`;
  return { text, json: { code, until, link: `${address}/#/invite` } };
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
  return showInvite(person.name, await call<Invite>(`people/${person.id}/invite`, {}));
}

export const PEOPLE: Command[] = [
  { name: "people", does: "the people, and the devices they are signed in on", examples: ["erf people"], routes: ["GET people"], run: list },
  {
    name: "people add",
    args: ["<name>", `[${ROLE_NAMES}]`],
    does: "add someone, with an invite link to choose a password; a member if you don't say",
    examples: ["erf people add Ann", "erf people add Ann admin"],
    routes: ["POST people/add"],
    run: add,
  },
  { name: "people reset", args: ["<name>"], does: "a new invite link, for a forgotten password", examples: ["erf people reset Ann"], routes: ["POST people/:id/invite"], run: reset },
  {
    name: "people withdraw",
    args: ["<name>"],
    does: "their invite link stops working",
    examples: ["erf people withdraw Ann"],
    routes: ["POST people/:id/invite/withdraw"],
    run: (_, name: string) => change(name, "invite/withdraw"),
  },
  {
    name: "people rename",
    args: ["<name>", "<new name>"],
    does: "what they sign in with; they stay signed in",
    examples: ['erf people rename Ann "Ann Peeters"'],
    routes: ["POST people/:id/change"],
    run: (_, name: string, wanted: string) => change(name, "change", { name: wanted }),
  },
  {
    name: "people role",
    args: ["<name>", `<${ROLE_NAMES}>`],
    does: "what they may do",
    examples: ["erf people role Ann admin"],
    routes: ["POST people/:id/change"],
    run: (_, name: string, role: string) => change(name, "change", { role }),
  },
  {
    name: "people last-day",
    args: ["<name>", "<yyyy-mm-dd>|none"],
    does: "from the day after, they can't sign in and are signed out",
    examples: ["erf people last-day Ann 2027-01-31", "erf people last-day Ann none"],
    routes: ["POST people/:id/change"],
    run: (_, name: string, day: string) => change(name, "change", { expiresAt: day === "none" ? null : endOf(day) }),
  },
  {
    name: "people remove",
    args: ["[name]"],
    options: { all: "everyone, as on a new box" },
    does: "and sign them out",
    examples: ["erf people remove Ann", "erf people remove --all"],
    isFinal: true,
    routes: ["POST people/:id/remove", "POST reset-people"],
    run: remove,
  },
  { name: "people sign-out", args: ["<device>"], does: "sign out a device, by its id", more: "erf people shows the ids.", examples: ["erf people sign-out k3f9"], routes: ["POST devices/:id/remove"], run: signOut },
  {
    name: "claim-code",
    args: ["[hours]"],
    options: { console: "ask who can't sign in first, as on the box's own screen" },
    does: "a code that makes a new Admin, by default within an hour",
    more: "While nobody is on the box, it is the one for the first visit.",
    examples: ["erf claim-code", "erf claim-code 24"],
    asks: "a name, only with --console",
    routes: ["POST claim-code", "GET first-code"],
    run: async ({ flags }, hours = "1") => {
      if (!(Number(hours) > 0)) throw new WrongUse(`Not a number of hours: ${hours}`);
      return flags.console ? atConsole() : claimCode(Number(hours));
    },
  },
];
