// Who may use the dashboard and on which devices, for root on the box: over SSH, and `code` and `approve` also from the
// console's login.

import { createInterface, type Interface } from "node:readline/promises";
import { ADMIN_SOCKET } from "./lib.ts";
import { type Approval, type DeviceInfo, type JoinInfo, type PersonInfo, ROLES, type Session } from "./request.ts";

const ROLE_NAMES = Object.keys(ROLES).join("|");
const USAGE = `erf-devices                          list people with their devices, and the devices asking to get in
erf-devices code [hours]             let an admin's device in with a code, by default within an hour
erf-devices approve                  go through the devices that are asking
erf-devices approve <code> <person>  let one in, by the code on its screen; a new person becomes a member
erf-devices deny <code>              keep it out
erf-devices remove <id>|--all        shut a device out; --all: all people and devices, the code and who is asking
erf-devices people add <person> [${ROLE_NAMES}]
erf-devices people role <person> <${ROLE_NAMES}>
erf-devices people until <person> <yyyy-mm-dd>|always    their devices stop working after that day
erf-devices people remove <person>   and their devices`;

async function call<T>(path: string, body?: unknown): Promise<T> {
  const init = { unix: ADMIN_SOCKET, ...(body ? { method: "POST", body: JSON.stringify(body) } : {}) };
  const response = await fetch(`http://localhost/api/${path}`, init as RequestInit).catch(() => {
    throw new Error("The dashboard is not running. Try again in a minute");
  });
  const answer = await response.json();
  if (!response.ok) throw new Error(answer.error);
  return answer;
}

const formatCode = (code: string) => `${code.slice(0, 3)} ${code.slice(3)}`;
const formatDay = (seconds: number) => new Date(seconds * 1000).toLocaleDateString("sv");
const describe = ({ name, role, expiresAt }: PersonInfo) =>
  `${name} (${role}${expiresAt === null ? "" : `, ${expiresAt * 1000 > Date.now() ? "until" : "ended"} ${formatDay(expiresAt)}`})`;

const findPerson = (people: PersonInfo[], name: string) => people.find((person) => person.name.toLowerCase() === name.toLowerCase());

async function idOf(name: string) {
  const person = findPerson(await call<PersonInfo[]>("people"), name);
  if (!person) throw new Error(`There is nobody called ${name}`);
  return person.id;
}

async function list() {
  const [people, devices, joins] = await Promise.all([
    call<PersonInfo[]>("people"),
    call<DeviceInfo[]>("devices"),
    call<JoinInfo[]>("joins"),
  ]);
  const lines = people.flatMap((person) => [
    describe(person),
    ...devices
      .filter((device) => device.person === person.id)
      .map(({ id, name, added, used }) => `  ${id}  connected ${formatDay(added)}  last used ${formatDay(used)}  ${name}`),
  ]);
  console.log(lines.join("\n") || "nobody");
  if (joins.length > 0) console.log(`\nasking to get in:\n${joins.map(({ code, name }) => `${formatCode(code)}  ${name}`).join("\n")}`);
}

async function newCode(hours: number) {
  const { hostName } = await call<Session>("session");
  const { code } = await call<{ code: string }>("claim-code", { hours });
  const time = hours === 1 ? "hour" : hours < 48 ? `${hours} hours` : `${Math.floor(hours / 24)} days`;
  console.log(`On the phone or computer to connect, open http://${hostName}.local and type this code:

    ${code}

It works for one device, for the next ${time}. Whoever uses it can manage everything.`);
}

async function askWho(terminal: Interface): Promise<Approval> {
  const people = await call<PersonInfo[]>("people");
  if (people.length > 0) console.log(`Known here: ${people.map(describe).join(", ")}`);
  const name = (await terminal.question("Whose is it? Type their name: ")).trim();
  const known = findPerson(people, name);
  if (known) return { person: known.id };
  const role = (await terminal.question(`${name} is new. An admin can manage everything, a member can use apps. Type ${ROLE_NAMES}: `)).trim();
  return { newPerson: { name, role: role.toLowerCase() } };
}

async function askAboutEach() {
  const joins = await call<JoinInfo[]>("joins");
  if (joins.length === 0) console.log("No device is asking to connect.");
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  for (const { code, name } of joins) {
    console.log(`A device wants to connect. It calls itself "${name}". Its screen must show exactly this code:

    ${formatCode(code)}
`);
    const typed = (await terminal.question("Does it? Type yes or no: ")).trim().toLowerCase();
    if (typed === "yes") {
      await call(`joins/${code}/approve`, await askWho(terminal));
      console.log("It is connected in a moment.\n");
    } else if (typed === "no") {
      await call(`joins/${code}/deny`, {});
      console.log("It stays out.\n");
    } else console.log("Not answered.\n");
  }
  terminal.close();
}

async function approve(code: string, name: string) {
  const person = findPerson(await call<PersonInfo[]>("people"), name);
  await call(`joins/${code}/approve`, person ? { person: person.id } : { newPerson: { name } });
}

/** The end of that day, here. */
function endOf(day: string) {
  const time = new Date(`${day}T23:59:59`).getTime();
  if (!/^\d{4}-\d\d-\d\d$/.test(day) || Number.isNaN(time)) throw new Error(`Not a day like 2027-01-31: ${day}`);
  return Math.floor(time / 1000);
}

async function changePeople([action, name, value, ...rest]: string[]) {
  if (!action || !name || rest.length > 0) throw new Error(USAGE);
  if (action === "add") await call("people/add", { name, role: value });
  else if (action === "remove" && !value) await call(`people/${await idOf(name)}/remove`, {});
  else if (action === "role" && value) await call(`people/${await idOf(name)}/change`, { role: value });
  else if (action === "until" && value) await call(`people/${await idOf(name)}/change`, { expiresAt: value === "always" ? null : endOf(value) });
  else throw new Error(USAGE);
}

async function main([command, ...args]: string[]) {
  // As shown, with a space, too.
  const [, first, second, name] = args.join(" ").match(/^(\d{3}) ?(\d{3})(?: (.+))?$/) ?? [];
  if (command === undefined) await list();
  else if (command === "people") await changePeople(args);
  else if (command === "code" && args.length <= 1) await newCode(Number(args[0] ?? 1));
  else if (command === "approve" && args.length === 0) await askAboutEach();
  else if (command === "approve" && first && second && name) await approve(first + second, name);
  else if (command === "deny" && first && second && !name) await call(`joins/${first}${second}/deny`, {});
  else if (command === "remove" && args.length === 1) await call(args[0] === "--all" ? "reset-devices" : `devices/${args[0]}/remove`, {});
  else throw new Error(USAGE);
}

await main(process.argv.slice(2)).catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});
