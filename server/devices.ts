// The devices that may use the dashboard, for root on the box: over SSH, and `code` and `approve` also from the console's
// login.

import { createInterface } from "node:readline/promises";
import { ADMIN_SOCKET } from "./lib.ts";
import type { DeviceInfo, JoinInfo, Session } from "./request.ts";

const USAGE = `erf-devices                      list them, and the ones asking to get in
erf-devices code [hours]         let a new one in with a code, by default within an hour
erf-devices approve [code]       let in one that is asking, by the code on its screen; without it, ask about each
erf-devices deny <code>          keep it out
erf-devices remove <id>|--all    shut one out; --all also cancels the code and who is asking`;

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

async function list() {
  const [devices, joins] = await Promise.all([call<DeviceInfo[]>("devices"), call<JoinInfo[]>("joins")]);
  const lines = devices.map(
    ({ id, name, added, used }) => `${id}  connected ${formatDay(added)}  last used ${formatDay(used)}  ${name}`,
  );
  console.log(lines.join("\n") || "no devices");
  if (joins.length > 0) console.log(`\nasking to get in:\n${joins.map(({ code, name }) => `${formatCode(code)}  ${name}`).join("\n")}`);
}

async function newCode(hours: number) {
  const { hostName } = await call<Session>("session");
  const { code } = await call<{ code: string }>("claim-code", { hours });
  const time = hours === 1 ? "hour" : hours < 48 ? `${hours} hours` : `${Math.floor(hours / 24)} days`;
  console.log(`On the phone or computer to connect, open http://${hostName}.local and type this code:

    ${code}

It works for one device, for the next ${time}.`);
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
    if (typed !== "yes" && typed !== "no") console.log("Not answered.\n");
    else {
      await call(`joins/${code}/${typed === "yes" ? "approve" : "deny"}`, {});
      console.log(typed === "yes" ? "It is connected in a moment.\n" : "It stays out.\n");
    }
  }
  terminal.close();
}

async function main([command, ...args]: string[]) {
  const argument = args.join("");
  if (command === undefined) await list();
  else if (command === "code" && args.length <= 1) await newCode(Number(argument || 1));
  else if (command === "approve" && !argument) await askAboutEach();
  // As shown, with a space, too.
  else if ((command === "approve" || command === "deny") && /^\d{6}$/.test(argument)) await call(`joins/${argument}/${command}`, {});
  else if (command === "remove" && args.length === 1) await call(argument === "--all" ? "reset-devices" : `devices/${argument}/remove`, {});
  else throw new Error(USAGE);
}

await main(process.argv.slice(2)).catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});
