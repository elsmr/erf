import { type BoxInfo, type DeviceInfo, type Invite, type PersonInfo, type RemoteInfo, ROLES, type Session, type SshKey } from "@erf/contract/request.ts";
import { boxNameOf, formatDate, formatDay, t } from "@erf/contract/text.ts";
import { quoted } from "@erf/common/commands.ts";
import { ask, type Call, call, type Command, confirm, isSame, WrongUse } from "./command.ts";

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

export const findPerson = async (name: string) => findOne(await call<PersonInfo[]>("people"), name, describe, `There is nobody called ${name}. Who there is: erf people`);

export const describeDevice = ({ used, added }: DeviceInfo) => t("devices.other", { used: formatDay(used), added: formatDay(added) });

export const boxName = async () => boxNameOf(await call<Session>("session"));

async function list() {
  const [people, devices] = await Promise.all([call<PersonInfo[]>("people"), call<DeviceInfo[]>("devices")]);
  const lines = people.flatMap((person) => {
    const its = devices.filter((device) => device.person === person.id);
    return [describe(person), ...its.map((device) => `  ${labelOf(its, device)}  ${describeDevice(device)}`)];
  });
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

const add = async ({ values: { role } }: Call, name: string) => showInvite({ name, isSupport: false }, await call<Invite>("people/add", { name, role }));

async function reset(_: Call, asked: string) {
  const person = await findPerson(asked);
  return showInvite(person, await call<Invite>(`people/${person.id}/invite`, {}));
}

async function change(before: PersonInfo, path: string, body: unknown = {}) {
  await call(`people/${before.id}/${path}`, body);
  const now = (await call<PersonInfo[]>("people")).find((person) => person.id === before.id)!;
  const text = [
    describe(now),
    ...(before.hasPassword && before.role !== now.role ? [`${now.name} is signed out everywhere, and has to sign in again.`] : []),
    ...(path === "change" && before.invite !== null && now.invite === null ? [`The invite link they had doesn’t work anymore. For a new one: erf people reset ${quoted(now.name)}`] : []),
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

async function changePerson(given: Call, asked: string) {
  const { name, role, support, "last-day": day } = given.values;
  const person = await findPerson(asked);
  const expiresAt = day === undefined ? undefined : day === "none" ? null : endOf(day);
  const body = {
    ...(name !== undefined && { name }),
    ...(role !== undefined && { role }),
    ...(support !== undefined && { isSupport: support === "on" }),
    ...(expiresAt !== undefined && { expiresAt }),
  };
  if (Object.keys(body).length === 0) throw new WrongUse("What is missing: what to change, such as --role admin");
  const isLess = (role !== undefined && role !== "admin") || (typeof expiresAt === "number" && isOver(expiresAt));
  const losses = isLess ? await lossesOf(person) : [];
  if (losses.length > 0) await confirm(given, losses.join(" "));
  return change(person, "change", body);
}

// --- their devices ---

async function findDevice(asked: string, device: string) {
  const person = await findPerson(asked);
  const devices = (await call<DeviceInfo[]>("devices")).filter((one) => one.person === person.id);
  return { person, device: findOne(devices, device, describeDevice, `${person.name} has no device called ${device}. Those there are: erf people`) };
}

async function renameDevice({ values }: Call, asked: string) {
  const { person, device } = await findDevice(asked, values.device!);
  await call(`devices/${device.id}/rename`, { name: values.name });
  const now = (await call<DeviceInfo[]>("devices")).find(({ id }) => id === device.id)!;
  return { text: `That device of ${person.name} is called ${now.name} now.`, json: now };
}

async function signOut(given: Call, asked: string) {
  const { person, device } = await findDevice(asked, given.values.device!);
  await confirm(given, `This signs out ${device.name} of ${person.name}`);
  await call(`devices/${device.id}/remove`, {});
  return { text: `${device.name} of ${person.name} is signed out. ${t("removeDevice.text")}`, json: { name: device.name, personName: person.name, removed: true } };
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

const SAME_NAME = "With more devices of that name, use the code that erf people shows behind it.";
const DEVICE = { "device <device>": "which one, as erf people shows it" };

export const PEOPLE: Command[] = [
  { name: "people", does: "show who can use the box, and the devices they are signed in on", examples: ["erf people"], routes: ["GET people", "GET devices"], run: list },
  {
    name: "people add",
    args: ["<name>"],
    options: { [`role <${ROLE_NAMES}>`]: "a member when you don't say" },
    does: "add someone, and show the link with which they choose a password",
    examples: ["erf people add Ann", "erf people add Ann --role admin"],
    routes: ["POST people/add"],
    run: add,
  },
  {
    name: "people change",
    args: ["<name>"],
    options: {
      "name <new name>": "what they sign in with; they stay signed in",
      [`role <${ROLE_NAMES}>`]: "what they may do; this signs them out everywhere",
      "support <on|off>": "mark them as helping with the box; they can do no more or less with it",
      "last-day <yyyy-mm-dd or none>": "the last day on which they can sign in; after it they are signed out",
      yes: "don't ask",
    },
    does: "change someone's name, role, support or last day, several at once",
    more: "Only an Admin can have SSH keys: a member loses them.",
    examples: ["erf people change Ann --role admin", 'erf people change Ann --name "Ann Peeters" --last-day 2027-01-31'],
    asks: "yes if the last Admin or the last SSH key goes, without --yes",
    routes: ["POST people/:id/change"],
    run: changePerson,
  },
  { name: "people reset", args: ["<name>"], does: "make a new invite link for someone who forgot their password", examples: ["erf people reset Ann"], routes: ["POST people/:id/invite"], run: reset },
  {
    name: "people withdraw",
    args: ["<name>"],
    does: "make someone's invite link stop working",
    examples: ["erf people withdraw Ann"],
    routes: ["POST people/:id/invite/withdraw"],
    run: async (_, name: string) => change(await findPerson(name), "invite/withdraw"),
  },
  {
    name: "people sign-out",
    args: ["<name>"],
    options: { ...DEVICE, yes: "don't ask" },
    needs: ["device"],
    does: "sign someone out on one device, such as a lost one",
    more: SAME_NAME,
    examples: ['erf people sign-out Ann --device "Safari on iPhone"'],
    asks: "yes, without --yes",
    routes: ["POST devices/:id/remove"],
    run: signOut,
  },
  {
    name: "people rename-device",
    args: ["<name>"],
    options: { ...DEVICE, "name <new name>": "what it is called then" },
    needs: ["device", "name"],
    does: "call a device of someone something else; it stays signed in",
    more: SAME_NAME,
    examples: [`erf people rename-device Ann --device "Safari on iPhone" --name "Ann's phone"`],
    routes: ["POST devices/:id/rename"],
    run: renameDevice,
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
    options: { "hours <number>": "how long it works", console: "ask who can't sign in first, as on the box's own screen" },
    does: "show a code that makes a new Admin, within an hour or as long as you say",
    more: "While nobody is on the box, it is the one for the first visit.",
    examples: ["erf claim-code", "erf claim-code --hours 24"],
    asks: "a name, only with --console",
    routes: ["POST claim-code", "GET first-code"],
    run: async ({ flags, values: { hours = "1" } }) => {
      if (!(Number(hours) > 0 && Number.isFinite(Number(hours)))) throw new WrongUse(`--hours takes a number, not ${hours}`);
      return flags.console ? atConsole() : claimCode(Number(hours));
    },
  },
];
