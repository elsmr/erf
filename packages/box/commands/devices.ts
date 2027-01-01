import type { DeviceInfo } from "@erf/contract/request.ts";
import { t } from "@erf/contract/text.ts";
import { type Call, call, type Command } from "./command.ts";
import { describeDevice, findOne, labelOf } from "./people.ts";

const listDevices = () => call<DeviceInfo[]>("devices");
const describe = (device: DeviceInfo) => `${device.personName}  ${describeDevice(device)}`;

const findDevice = async (asked: string) =>
  findOne(await listDevices(), asked, describe, `There is no device called ${asked}. The ones that are signed in: erf devices`);

async function list() {
  const devices = await listDevices();
  return { text: devices.map((device) => `${labelOf(devices, device)}  ${describe(device)}`).join("\n") || "Nobody is signed in.", json: devices };
}

async function rename(_: Call, asked: string, wanted: string) {
  const { id, personName } = await findDevice(asked);
  await call(`devices/${id}/rename`, { name: wanted });
  const now = (await listDevices()).find((device) => device.id === id)!;
  return { text: `That device of ${personName} is called ${now.name} now.`, json: now };
}

async function signOut(_: Call, asked: string) {
  const { id, name, personName } = await findDevice(asked);
  await call(`devices/${id}/remove`, {});
  return { text: `${name} of ${personName} is signed out. ${t("removeDevice.text")}`, json: { name, personName, removed: true } };
}

const SAME_NAME = "With more devices of that name, use the code that erf devices shows behind it.";

export const DEVICES: Command[] = [
  { name: "devices", does: "show the phones and computers that people are signed in on", examples: ["erf devices"], routes: ["GET devices"], run: list },
  {
    name: "devices rename",
    args: ["<device>", "<new name>"],
    does: "call a device something else; it stays signed in",
    more: SAME_NAME,
    examples: ['erf devices rename "Safari on iPhone" "Ann\'s phone"'],
    routes: ["POST devices/:id/rename"],
    run: rename,
  },
  {
    name: "devices sign-out",
    args: ["<device>"],
    does: "sign out a device, such as a lost one",
    more: SAME_NAME,
    examples: ['erf devices sign-out "Safari on iPhone"'],
    routes: ["POST devices/:id/remove"],
    run: signOut,
  },
];
