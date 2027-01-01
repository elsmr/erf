import { type BoxInfo, type DeviceInfo, type Invite, type PersonInfo, type RemoteInfo, ROLES, type Session, type SshKey } from "@erf/contract/request.ts";
import { boxNameOf, formatDate, formatDay, t } from "@erf/contract/text.ts";
import { ask, type Call, call, type Command, confirm, WrongUse } from "./command.ts";

const ROLE_NAMES = Object.keys(ROLES).join("|");

const isoDay = (seconds: number) => new Date(seconds * 1000).toLocaleDateString("sv");
const isOver = (seconds: number) => seconds * 1000 <= Date.now();

function describe({ name, role, expiresAt, isSupport, hasPassword, invite }: PersonInfo) {
  const notes = [
    role,
    ...(isSupport ? ["support"] : []),
    ...(expiresAt === null ? [] : [`${isOver(expiresAt) ? "ended" : "until"} ${isoDay(expiresAt)}`]),
    ...(hasPassword ? [] : ["no password yet"]),
    ...(invite === null ? [] : [`invite link works until ${isoDay(invite)}`]),
  ];
  return `${name} (${notes.join(", ")})`;
}

type Named = { id: string; name: string };
const isSame = (one: string, other: string) => one.toLowerCase() === other.toLowerCase();

/** With the start of its id when there are more of that name. */
export const labelOf = (all: Named[], { id, name }: Named) => (all.filter((other) => isSame(other.name, name)).length > 1 ? `${name} (${id.slice(0, 8)})` : name);

/** By its name, or by what `labelOf` adds to that. */
export function findOne<T extends Named>(all: T[], asked: string, describe: (one: T) => string, none: string) {
  const isMeant = (one: T) => isSame(one.name, asked) || isSame(labelOf(all, one), asked) || (asked.length >= 8 && one.id.startsWith(asked));
  const found = all.filter(isMeant);
  if (!found[0]) throw new Error(none);
  // A key that came back from a backup can be there twice.
  if (found.some(({ id }) => id !== found[0]!.id)) throw new Error(`There are ${found.length} called ${asked}. Say which, by what is in front:\n${found.map((one) => `  ${one.id.slice(0, 8)}  ${describe(one)}`).join("\n")}`);
  return found[0];
}

export async function findPerson(name: string) {
  const found = (await call<PersonInfo[]>("people")).find((person) => person.name.toLowerCase() === name.toLowerCase());
  if (!found) throw new Error(`There is nobody called ${name}`);
  return found;
}

export const describeDevice = ({ used, added }: DeviceInfo) => t("devices.other", { used: formatDay(used), added: formatDay(added) });

export const boxName = async () => boxNameOf(await call<Session>("session"));

async function list() {
  const [people, devices] = await Promise.all([call<PersonInfo[]>("people"), call<DeviceInfo[]>("devices")]);
  const lines = people.flatMap((person) => [
    describe(person),
    ...devices
      .filter((device) => device.person === person.id)
      .map((device) => `  ${labelOf(devices, device)}  ${describeDevice(device)}`),
  ]);
  const json = people.map((person) => ({ ...person, devices: devices.filter((device) => device.person === person.id) }));
  return { text: lines.join("\n") || "nobody", json };
}

/** Whoever helps mostly does that from elsewhere, so their link has the address for there, if the box has one. */
async function showInvite({ name, isSupport }: Pick<PersonInfo, "name" | "isSupport">, { code, until }: Invite) {
  const [{ hostName }, remote] = await Promise.all([call<Session>("session"), isSupport ? call<RemoteInfo>("remote") : null]);
  const date = formatDate(until);
  const atHome = { address: `${hostName}.local`, text: t("inviteLink.text", { name, date }) };
  const { address, text } =
    remote?.state === "on" || remote?.state === "wireguard"
      ? { address: remote.address, text: t("inviteLink.outside", { name, date, way: remote.state === "on" ? "Tailscale" : "WireGuard" }) }
      : atHome;
  const share = remote?.state === "on" ? `\n\n${t("support.share", { name, hostName })}. ${t("support.share.text", { name })}` : "";
  const link = `http://${address}/#/invite/${code}`;
  return { text: `${t("inviteLink.title", { name })}. ${text}\n\n    ${link}${share}`, json: { name, code, until, link } };
}

const add = async (_: Call, name: string, role?: string) => showInvite({ name, isSupport: false }, await call<Invite>("people/add", { name, role }));

async function reset(_: Call, asked: string) {
  const person = await findPerson(asked);
  return showInvite(person, await call<Invite>(`people/${person.id}/invite`, {}));
}

async function change(asked: string, path: string, body: unknown = {}) {
  const before = await findPerson(asked);
  await call(`people/${before.id}/${path}`, body);
  const now = (await call<PersonInfo[]>("people")).find((person) => person.id === before.id)!;
  const text = [
    describe(now),
    ...(before.hasPassword && before.role !== now.role ? [`${now.name} is signed out everywhere, and has to sign in again.`] : []),
    ...(path === "change" && before.invite !== null && now.invite === null ? [`The invite link they had doesn’t work anymore. For a new one: erf people reset "${now.name}"`] : []),
  ];
  return { text: text.join("\n"), json: now };
}

/** What the box loses when this person can't be an Admin any more. */
async function lossesOf({ id, name, role }: PersonInfo) {
  const [keys, people, box] = await Promise.all([call<SshKey[]>("ssh-keys"), call<PersonInfo[]>("people"), boxName()]);
  const isAdmin = (one: PersonInfo) => one.role === "admin" && one.hasPassword && (one.expiresAt === null || !isOver(one.expiresAt));
  return [
    ...(keys.length > 0 && keys.every((key) => key.person === id) ? [t("ssh.last.person", { name, box })] : []),
    ...(role === "admin" && !people.some((one) => one.id !== id && isAdmin(one)) ? [`${box} then has no Admin who can sign in. To make one: erf claim-code`] : []),
  ];
}

async function changeRole(given: Call, asked: string, role: string) {
  const losses = role === "admin" ? [] : await lossesOf(await findPerson(asked));
  if (losses.length > 0) await confirm(given, losses.join(" "));
  return change(asked, "change", { role });
}

async function changeLastDay(given: Call, asked: string, day: string) {
  const expiresAt = day === "none" ? null : endOf(day);
  const losses = expiresAt !== null && isOver(expiresAt) ? await lossesOf(await findPerson(asked)) : [];
  if (losses.length > 0) await confirm(given, losses.join(" "));
  return change(asked, "change", { expiresAt });
}

async function remove(given: Call, asked?: string) {
  if ((asked === undefined) !== (given.flags.all === true)) throw new WrongUse("Give a name or --all");
  if (asked === undefined) {
    const keys = await call<SshKey[]>("ssh-keys");
    const isLast = keys.length > 0 && keys.every(({ person }) => person !== null);
    const last = isLast ? ` ${t("ssh.last", { box: await boxName() })}` : "";
    await confirm(given, `Everyone is signed out and removed, with their SSH keys, and the box gets its host name back. Whoever has the code for the first visit can then take it. Apps keep their data.${last}`, "everyone");
    await call("reset-people", {});
    return { text: "Nobody is on this box any more. The code for the first visit: erf claim-code", json: [] };
  }
  const person = await findPerson(asked);
  const { id, name, isSupport } = person;
  const [losses, { apps, hostName }, remote, box] = await Promise.all([lossesOf(person), call<BoxInfo>("apps"), isSupport ? call<RemoteInfo>("remote") : null, boxName()]);
  await confirm(given, [t("removePerson.text", { name, box }), ...losses].join(" "), name);
  await call(`people/${id}/remove`, {});
  const inUse = Object.values(apps).flatMap((app) => (app.enabled ? [app.name] : []));
  const text = [
    `${name} is removed, and signed out.`,
    ...(inUse.length > 0 ? [t("removePerson.apps", { name, apps: inUse.join(", ") })] : []),
    ...(remote?.state === "on" ? [t("support.stop", { hostName })] : []),
  ].join("\n");
  return { text, json: { name, removed: true } };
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
  process.stderr.write(`On this box: ${people.map(({ name }) => name).join(", ")}\n\n`);
  const name = (await ask("Who can't sign in? Type their name, or just Enter for a new Admin: ")).trim();
  process.stderr.write("\n");
  if (!name) return claimCode(1);
  const person = await findPerson(name);
  return showInvite(person, await call<Invite>(`people/${person.id}/invite`, {}));
}

export const PEOPLE: Command[] = [
  { name: "people", does: "who can use the box, and the devices they are signed in on", more: "To sign out a device: erf devices sign-out", examples: ["erf people"], routes: ["GET people"], run: list },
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
    options: { yes: "don't ask" },
    does: "what they may do; this signs them out everywhere",
    more: "Only an Admin can have SSH keys: a member loses them.",
    examples: ["erf people role Ann admin"],
    asks: "a yes if the last Admin or the last SSH key goes, without --yes",
    routes: ["POST people/:id/change"],
    run: changeRole,
  },
  {
    name: "people support",
    args: ["<name>", "on|off"],
    does: "mark someone as helping with the box; they can do no more or less with it",
    examples: ["erf people support Ann on"],
    routes: ["POST people/:id/change"],
    run: (_, name: string, wanted: string) => change(name, "change", { isSupport: wanted === "on" }),
  },
  {
    name: "people last-day",
    args: ["<name>", "<yyyy-mm-dd>|none"],
    options: { yes: "don't ask" },
    does: "from the day after, they can't sign in and are signed out",
    asks: "a yes if that day is over and the last Admin or the last SSH key goes, without --yes",
    examples: ["erf people last-day Ann 2027-01-31", "erf people last-day Ann none"],
    routes: ["POST people/:id/change"],
    run: changeLastDay,
  },
  {
    name: "people remove",
    args: ["[name]"],
    options: { all: "everyone, as on a new box", yes: "don't ask" },
    does: "remove someone and sign them out everywhere, after asking",
    examples: ["erf people remove Ann", "erf people remove --all"],
    asks: "their name, without --yes",
    isFinal: true,
    routes: ["POST people/:id/remove", "POST reset-people"],
    run: remove,
  },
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
      if (!(Number(hours) > 0 && Number.isFinite(Number(hours)))) throw new WrongUse(`Not a number of hours: ${hours}`);
      return flags.console ? atConsole() : claimCode(Number(hours));
    },
  },
];
