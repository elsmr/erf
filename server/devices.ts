// The devices that may use the dashboard, for root on the box: over SSH, and `code` also from the console's login.

import { ADMIN_SOCKET } from "./lib.ts";
import type { DeviceInfo, Session } from "./request.ts";

const USAGE = `erf-devices                      list them
erf-devices code [hours]         let a new one in with a code, by default within an hour
erf-devices remove <id>|--all    shut one out`;

async function call<T>(path: string, body?: unknown): Promise<T> {
  const init = { unix: ADMIN_SOCKET, ...(body ? { method: "POST", body: JSON.stringify(body) } : {}) };
  const response = await fetch(`http://localhost/api/${path}`, init as RequestInit).catch(() => {
    throw new Error("The dashboard is not running. Try again in a minute");
  });
  const answer = await response.json();
  if (!response.ok) throw new Error(answer.error);
  return answer;
}

async function main([command, argument, ...rest]: string[]) {
  if (rest.length > 0) throw new Error(USAGE);
  if (command === undefined) {
    const devices = await call<DeviceInfo[]>("devices");
    const lines = devices.map(({ id, name, added }) => `${id}  ${new Date(added * 1000).toLocaleDateString("sv")}  ${name}`);
    console.log(lines.join("\n") || "no devices");
  } else if (command === "code") {
    const { hostName } = await call<Session>("session");
    const hours = Number(argument ?? 1);
    const { code } = await call<{ code: string }>("claim-code", { hours });
    const time = hours === 1 ? "hour" : hours < 48 ? `${hours} hours` : `${Math.floor(hours / 24)} days`;
    console.log(`On the phone or computer to connect, open http://${hostName}.local and type this code:

    ${code}

It works for one device, for the next ${time}.`);
  } else if (command === "remove" && argument) {
    const ids = argument === "--all" ? (await call<DeviceInfo[]>("devices")).map(({ id }) => id) : [argument];
    for (const id of ids) await call(`devices/${id}/remove`, {});
  } else throw new Error(USAGE);
}

await main(process.argv.slice(2)).catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});
