import { isDeepStrictEqual } from "node:util";
import type { AppDevices, Device, TileChange } from "@erf/contract/request.ts";
import { TILE_SHAPES, TILE_SIDE } from "@erf/contract/request.ts";
import { t } from "@erf/contract/text.ts";
import { asJson, findApp, type Found } from "./app.ts";
import { type Call, call, type Command, confirm, isSame, untilDone, WrongUse } from "./command.ts";

// --- what is plugged in ---

type Plugged = AppDevices["given" | "free"][number];

const devicesOf = ({ id }: Found) => call<AppDevices>(`apps/${id}/devices`);
const deviceOf = ({ kind, id, serial, port, name }: Device): Device => ({ kind, id, ...(serial && { serial }), ...(port && { port }), name });

function lineOf(device: Plugged, more?: string) {
  const { id, name, says, maker, sort, port, serial } = device;
  const about = [says === name ? undefined : says, maker, t(`given.sort.${sort ?? "usb"}`), id, serial && `${t("given.serial").toLowerCase()} ${serial}`, port && t("given.port", { port })];
  return `  ${name}  (${about.filter(Boolean).join(", ")})${more ? `: ${more}` : ""}`;
}

function describe({ id, app, boxName }: Found, { given, free }: AppDevices) {
  const stateOf = ({ state }: AppDevices["given"][number]) => {
    if (state === "waiting" && !app.running) return t("given.stopped");
    return state === "waiting" || state === "twins" ? `${t(`given.${state}`)}. ${t(`given.${state}.help`, { box: boxName })}` : t(`given.${state}`);
  };
  return [
    given.length > 0 ? `${app.name} has:` : `${app.name} has no devices.`,
    ...given.map((device) => lineOf(device, stateOf(device))),
    ...(free.length > 0 ? ["Plugged in:", ...free.map((device) => lineOf(device, device.usedBy && t("given.usedBy", { app: device.usedBy })))] : [t("given.nothing")]),
    ...(free.length > 0 ? [`To give it one: erf apps devices ${id} give "${free[0]!.name}"`] : []),
  ].join("\n");
}

/** By its name, or what tells two of them apart. */
function findDevice<D extends Plugged>(devices: D[], asked: string, where: string): D {
  const found = devices.filter(({ name, says, id, serial, port }) => [name, says, id, serial, port].some((one) => one && isSame(one, asked)));
  if (found.length > 1) throw new Error(`There are ${found.length} like that. Say which by its port or serial number:\n${found.map((device) => lineOf(device)).join("\n")}`);
  if (!found[0]) throw new Error(`There is no ${asked} ${where}`);
  return found[0];
}

async function devices(given: Call, asked: string, action?: string, device?: string, name?: string) {
  const found = await findApp(asked);
  const now = await devicesOf(found);
  const { id, app, boxName } = found;
  if (action === undefined) return { text: describe(found, now), json: now };
  if (!device) throw new WrongUse("What is missing: <device>");
  if (action === "rename" && !name) throw new WrongUse("What is missing: <name>");
  const all = `: erf apps devices ${id}`;
  const change = async (): Promise<Plugged[]> => {
    if (action === "give") {
      const chosen = findDevice(now.free, device, `plugged in that ${app.name} doesn't have yet${all}`);
      if (chosen.usedBy) throw new Error(`${chosen.usedBy} has that already. To take it away there: erf apps devices "${chosen.usedBy}" take "${chosen.name}"`);
      if (chosen.sort === "input" || chosen.sort === "bluetooth") await confirm(given, t("given.loses", { box: boxName, app: app.name }));
      return [...now.given, { ...chosen, name: name ?? chosen.name }];
    }
    const mine = findDevice(now.given, device, `that ${app.name} has${all}`);
    return action === "take" ? now.given.filter((one) => one !== mine) : now.given.map((one) => (one === mine ? { ...one, name: name! } : one));
  };
  const wanted = (await change()).map(deviceOf);
  await call(`apps/${id}/devices`, { devices: wanted });
  given.say(t("network.changing"));
  await untilDone(async () => ((await devicesOf(found)).isChanging ? undefined : null));
  const after = await devicesOf(found);
  if (!isDeepStrictEqual(after.given.map(deviceOf), wanted)) throw new Error("The box did not do it: journalctl -u erf-apply says why.");
  return { text: describe(found, after), json: after };
}

export const DEVICES: Command[] = [
  {
    name: "apps devices",
    args: ["<app>", "[give|take|rename]", "[device]", "[name]"],
    options: { yes: "don't ask" },
    does: "show what is plugged into the box for an app, such as a Zigbee stick; give it one, or take it away",
    more: "Only for an app that is a virtual machine. Without give, take or rename it shows what there is.",
    examples: [
      "erf apps devices homeassistant",
      'erf apps devices homeassistant give "Sonoff Zigbee 3.0 USB Dongle Plus" Zigbee',
      "erf apps devices homeassistant rename Zigbee Stick",
      "erf apps devices homeassistant take Stick",
    ],
    asks: "yes before giving a keyboard, mouse or Bluetooth, as the box can't use it then, without --yes",
    routes: ["GET apps/:id/devices", "POST apps/:id/devices"],
    run: devices,
  },
];

// --- how it looks on Home ---

const describeTile = ({ app: { name, tile } }: Found) => (tile ? `${name} has ${[tile.picture && `a picture of its own (${tile.picture})`, tile.color && `the colour ${tile.color}`].filter(Boolean).join(" and ")}.` : `${name} looks as it came.`);

async function tileFrom(what: string, value?: string): Promise<TileChange> {
  if (what === "reset") return { color: null, picture: null };
  if (what === "color") {
    if (!value || !/^(#?[0-9a-f]{6}|none)$/i.test(value)) throw new WrongUse("Say which colour, such as 0b5cad, or none");
    return { color: value === "none" ? null : `#${value.replace("#", "").toLowerCase()}` };
  }
  const shape = TILE_SHAPES.find((one) => one === (value ?? "fits"));
  if (!shape) throw new WrongUse(`Not one of ${TILE_SHAPES.join(", ")}: ${value}`);
  if (process.stdin.isTTY) throw new WrongUse("The picture comes from a file: put < picture.png behind it");
  return { picture: { png: Buffer.from(await new Response(Bun.stdin.stream()).arrayBuffer()).toString("base64"), shape } };
}

async function tile(_: Call, asked: string, what?: string, value?: string) {
  const found = await findApp(asked);
  if (what === undefined) return { text: describeTile(found), json: found.app.tile ?? null };
  await call(`apps/${found.id}/tile`, await tileFrom(what, value)).catch((error: Error) => {
    throw what === "picture" && error.message.includes("picture") ? new Error(`${error.message}. It takes a PNG of ${TILE_SIDE} by ${TILE_SIDE} pixels`) : error;
  });
  const now = await findApp(found.id);
  return { text: describeTile(now), json: asJson(now) };
}

export const TILE: Command[] = [
  {
    name: "apps tile",
    args: ["<app>", "[picture|color|reset]", "[fits|fills|lines or a colour]"],
    does: "show the picture and colour of an app on everyone's Home, or change them",
    more: `A picture is a PNG of ${TILE_SIDE} by ${TILE_SIDE} pixels, and comes from a file or a pipe. fits: with room around it, as when you don't say; fills: the
whole tile, for a photo; lines: one black drawing on nothing. reset: back to its own.`,
    examples: ["erf apps tile immich", "erf apps tile immich color 0b5cad", "erf apps tile immich picture fills < photo.png", "erf apps tile immich reset"],
    asks: "the picture, from a file or a pipe",
    routes: ["POST apps/:id/tile"],
    run: tile,
  },
];
