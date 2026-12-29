// The devices that are plugged into the box and that a person can give to an app.
import * as fs from "node:fs";
import { basename, join } from "node:path";
import { type Device, isDevices } from "@erf/contract/request.ts";
import { readable } from "./app-file.ts";

const USB = "/sys/bus/usb/devices";
/**
 * `serial`, `maker`, `product`: as it says itself, which can be anything. `serial`: "" for most cheap ones, and many of a kind can have the same. `port`: where it is, such as 1-4.2. `bus` and
 * `number`: as in /dev/bus/usb, the second another one each time it is plugged in.
 */
export type Plugged = { id: string; serial: string; port: string; maker: string; product: string; /** Of its parts, as USB numbers them. */ classes: string[]; bus: number; number: number; /** What has its parts. */ drivers: string[] };

const read = (dir: string, name: string) => {
  try {
    return fs.readFileSync(join(dir, name), "utf8").trim();
  } catch {
    return "";
  }
};
const driverOf = (dir: string) => {
  try {
    return [basename(fs.readlinkSync(join(dir, "driver")))];
  } catch {
    return [];
  }
};
const STORAGE = "08";
const HUB = "09";
/** What the box may need itself: disks, such as the one for its backups, and network cards. */
const isForBox = (part: string) => [STORAGE, HUB].includes(read(part, "bInterfaceClass")) || fs.existsSync(join(part, "net"));

export function pluggedIn(): Plugged[] {
  const names = fs.existsSync(USB) ? fs.readdirSync(USB) : [];
  return names.filter((name) => !name.includes(":")).flatMap((port) => {
    const dir = join(USB, port);
    const parts = names.filter((part) => part.startsWith(`${port}:`)).map((part) => join(USB, part));
    const id = `${read(dir, "idVendor")}:${read(dir, "idProduct")}`;
    // Without parts it is on its way in or out.
    if (id.length !== 9 || read(dir, "bDeviceClass") === HUB || parts.length === 0 || parts.some(isForBox)) return [];
    const says = (what: string) => [...readable(read(dir, what)).trim()].slice(0, 60).join("").trim();
    return [{ id, serial: says("serial"), port, maker: says("manufacturer"), product: says("product"), classes: parts.map((part) => read(part, "bInterfaceClass")), bus: Number(read(dir, "busnum")), number: Number(read(dir, "devnum")), drivers: parts.flatMap(driverOf) }];
  });
}

/** How to know it again. The port only when there is another one that says the same. */
export function describe(one: Plugged, all: Plugged[]): Omit<Device, "name"> {
  const { id, serial, port } = one;
  const hasTwin = all.some((other) => other !== one && other.id === id && other.serial === serial);
  return { kind: "usb", id, ...(serial && { serial }), ...(hasTwin && { port }) };
}

const fits = ({ id, serial, port }: Device, one: Plugged) => id === one.id && (serial === undefined || serial === one.serial) && (port === undefined || port === one.port);
export const isInMachine = ({ drivers }: Plugged) => drivers.length > 0 && drivers.every((driver) => driver === "usbfs");

/** Several when nothing tells them apart: then none of them is it. One that is in use already is not a guess. */
export function find(device: Device, all: Plugged[]): Plugged[] {
  const found = all.filter((one) => fits(device, one));
  const inUse = found.filter(isInMachine);
  return inUse.length === 1 ? inUse : found;
}

export const isSame = (one: Device, other: Device) => (["id", "serial", "port"] as const).every((what) => one[what] === other[what]);
/** Whether both could mean the same one. */
export const overlap = (one: Device, other: Device) => one.id === other.id && (["serial", "port"] as const).every((what) => one[what] === undefined || other[what] === undefined || one[what] === other[what]);

/** Someone can have written state.json by hand. */
export const givenIn = (value: unknown): Device[] => (isDevices(value) ? value : []);
