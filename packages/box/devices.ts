// Gives each virtual machine the devices that people chose for it: every 30 seconds, and when one is plugged in; see
// modules/vm.nix. By where it is now, not by what it is: QEMU can look for that itself, but a stick that is gone for less than
// 2 seconds, as when it resets itself, it keeps as it was, dead.

import * as fs from "node:fs";
import { connect } from "node:net";
import { createInterface } from "node:readline";
import { readJson } from "@erf/common/lib.ts";
import { find, givenIn, type Plugged, pluggedIn } from "@erf/common/devices.ts";
import type { App } from "./realm.ts";

type Ask = <T>(execute: string, args?: object) => Promise<T>;

/** One conversation with QEMU. It has the rights of the app, so nothing it says is more than a hint. */
async function talk(path: string, what: (ask: Ask) => Promise<void>) {
  const socket = connect(path).setTimeout(5000, () => socket.destroy(new Error("QEMU does not answer")));
  const failed = new Promise<never>((_, reject) => socket.on("error", reject).on("close", () => reject(new Error("QEMU went away"))));
  failed.catch(() => {});
  const lines = createInterface({ input: socket.on("error", () => {}) })[Symbol.asyncIterator]();
  const answer = async <T>(): Promise<T> => {
    const { value, done } = await Promise.race([lines.next(), failed]);
    if (done) throw new Error("QEMU went away");
    const said = JSON.parse(value) as { return?: T; error?: { desc: string }; QMP?: object };
    if (said.error) throw new Error(said.error.desc);
    return "return" in said ? said.return! : said.QMP ? (undefined as T) : answer<T>();
  };
  const ask: Ask = async (execute, args) => {
    socket.write(`${JSON.stringify({ execute, arguments: args })}\n`);
    return answer();
  };
  try {
    await answer();
    await ask("qmp_capabilities");
    await what(ask);
  } finally {
    socket.destroy();
  }
}

const idOf = ({ bus, number }: Plugged) => `usb-${bus}-${number}`;
const nodeOf = ({ bus, number }: Plugged) => `/dev/bus/usb/${String(bus).padStart(3, "0")}/${String(number).padStart(3, "0")}`;

async function give(ask: Ask, uid: number, wanted: Plugged[], all: Plugged[]) {
  const machine = "/machine/peripheral";
  const has = (await ask<{ name: string }[]>("qom-list", { path: machine })).map(({ name }) => name).filter((name) => /^usb-\d+-\d+$/.test(name));
  const works = async (one: Plugged) =>
    has.includes(idOf(one)) &&
    // A driver of the box has it when QEMU lost it. None at all: the system in the machine is still starting.
    one.drivers.every((driver) => driver === "usbfs") &&
    (await ask<boolean>("qom-get", { path: `${machine}/${idOf(one)}`, property: "attached" }));
  const working: string[] = [];
  // One at a time: answers come in the order of the questions.
  for (const one of wanted) if (await works(one)) working.push(idOf(one));
  for (const id of has.filter((id) => !working.includes(id))) {
    await ask("device_del", { id });
    const gone = all.find((one) => idOf(one) === id);
    if (gone && !wanted.includes(gone)) fs.chownSync(nodeOf(gone), 0, 0);
  }
  for (const one of wanted.filter((one) => !working.includes(idOf(one)))) {
    fs.chownSync(nodeOf(one), uid, 0);
    await ask("device_add", { driver: "usb-host", id: idOf(one), bus: "xhci.0", hostbus: one.bus, hostaddr: one.number });
    console.log(`${one.product} (${one.id}, in ${one.port}) is in the virtual machine${has.includes(idOf(one)) ? " again" : ""}`);
  }
}

const { apps } = readJson<{ apps: Record<string, App> }>("/etc/erf/apply.json");
const all = pluggedIn();
const taken = new Set<Plugged>();
for (const [app, { vm, uid }] of Object.entries(apps)) {
  const socket = `/run/erf-vm/${app}/qmp`;
  if (!vm || !fs.existsSync(socket)) continue;
  const found = givenIn(vm.devices).map((device) => find(device, all)).flatMap((ones) => (ones.length === 1 ? ones : []));
  // Of one app at a time, whatever state.json says.
  const wanted = [...new Set(found)].filter((one) => !taken.has(one));
  for (const one of wanted) taken.add(one);
  await talk(socket, (ask) => give(ask, uid, wanted, all)).catch((error: unknown) => console.log(`${app}: ${error instanceof Error ? error.message : error}`));
}
