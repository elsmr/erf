import { resolve } from "node:path";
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
    ...(free.length > 0 ? [`To give it one: erf apps devices ${id} --give "${free[0]!.name}"`] : []),
  ].join("\n");
}

/** By its name, or what tells two of them apart. */
function findDevice<D extends Plugged>(devices: D[], asked: string, where: string): D {
  const found = devices.filter(({ name, says, id, serial, port }) => [name, says, id, serial, port].some((one) => one && isSame(one, asked)));
  if (found.length > 1) throw new Error(`There are ${found.length} like that. Say which by its port or serial number:\n${found.map((device) => lineOf(device)).join("\n")}`);
  if (!found[0]) throw new Error(`There is no ${asked} ${where}`);
  return found[0];
}

async function devices(given: Call, asked: string) {
  const { give, take, rename, to } = given.values;
  const device = give ?? take ?? rename;
  if ([give, take, rename].filter((one) => one !== undefined).length > 1) throw new WrongUse("One at a time: --give, --take or --rename");
  if (rename !== undefined && !to) throw new WrongUse("What is missing: --to <name>");
  if (to !== undefined && give === undefined && rename === undefined) throw new WrongUse("--to goes with --rename or --give");
  const found = await findApp(asked);
  const now = await devicesOf(found);
  const { id, app, boxName } = found;
  if (device === undefined) return { text: describe(found, now), json: now };
  const all = `: erf apps devices ${id}`;
  const change = async (): Promise<Plugged[]> => {
    if (give !== undefined) {
      const chosen = findDevice(now.free, device, `plugged in that ${app.name} doesn't have yet${all}`);
      if (chosen.usedBy) throw new Error(`${chosen.usedBy} has that already. To take it away there: erf apps devices "${chosen.usedBy}" --take "${chosen.name}"`);
      if (chosen.sort === "input" || chosen.sort === "bluetooth") await confirm(given, t("given.loses", { box: boxName, app: app.name }));
      return [...now.given, { ...chosen, name: to ?? chosen.name }];
    }
    const mine = findDevice(now.given, device, `that ${app.name} has${all}`);
    return take !== undefined ? now.given.filter((one) => one !== mine) : now.given.map((one) => (one === mine ? { ...one, name: to! } : one));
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
    args: ["<app>"],
    options: {
      "give <device>": "let the app have it",
      "take <device>": "take it away from the app",
      "rename <device>": "call it something else, as in --to",
      "to <name>": "what it is called then, with --rename or --give",
      yes: "don't ask",
    },
    does: "show what is plugged into the box for an app, such as a Zigbee stick; give it one, or take it away",
    more: "Only for an app that is a virtual machine.",
    examples: [
      "erf apps devices homeassistant",
      'erf apps devices homeassistant --give "Sonoff Zigbee 3.0 USB Dongle Plus" --to Zigbee',
      "erf apps devices homeassistant --rename Zigbee --to Stick",
      "erf apps devices homeassistant --take Stick",
    ],
    asks: "yes before giving a keyboard, mouse or Bluetooth, as the box can't use it then, without --yes",
    routes: ["GET apps/:id/devices", "POST apps/:id/devices"],
    run: devices,
  },
];

// --- how it looks on Home ---

const describeTile = ({ app: { name, tile } }: Found) => (tile ? `${name} has ${[tile.picture && `a picture of its own (${tile.picture})`, tile.color && `the colour ${tile.color}`].filter(Boolean).join(" and ")}.` : `${name} looks as it came.`);

/** `from`: a file, where `erf` was typed, or - for a pipe. */
async function pictureFrom(from: string) {
  if (from === "-" && process.stdin.isTTY) throw new WrongUse("--picture - is for a pipe; else give the name of the file");
  const file = from === "-" ? new Response(Bun.stdin.stream()) : Bun.file(resolve(process.env.ERF_FROM ?? "", from));
  const bytes = await file.arrayBuffer().catch(() => {
    throw new WrongUse(`There is no file ${from}`);
  });
  return Buffer.from(bytes).toString("base64");
}

async function tileFrom({ flags, values: { picture, fit, color } }: Call): Promise<TileChange> {
  if (flags.reset && (picture !== undefined || color !== undefined || fit !== undefined)) throw new WrongUse("--reset goes alone");
  if (flags.reset) return { color: null, picture: null };
  if (fit !== undefined && picture === undefined) throw new WrongUse("--fit goes with --picture");
  if (color !== undefined && !/^(#?[0-9a-f]{6}|none)$/i.test(color)) throw new WrongUse("Say which colour, such as 0b5cad, or none");
  return {
    ...(color !== undefined && { color: color === "none" ? null : `#${color.replace("#", "").toLowerCase()}` }),
    ...(picture !== undefined && { picture: { png: await pictureFrom(picture), shape: (fit ?? "fits") as (typeof TILE_SHAPES)[number] } }),
  };
}

async function tile(given: Call, asked: string) {
  const change = await tileFrom(given);
  const found = await findApp(asked);
  if (Object.keys(change).length === 0) return { text: describeTile(found), json: found.app.tile ?? null };
  await call(`apps/${found.id}/tile`, change).catch((error: Error) => {
    throw change.picture && error.message.includes("picture") ? new Error(`${error.message}. It takes a PNG of ${TILE_SIDE} by ${TILE_SIDE} pixels`) : error;
  });
  const now = await findApp(found.id);
  return { text: describeTile(now), json: asJson(now) };
}

export const TILE: Command[] = [
  {
    name: "apps tile",
    args: ["<app>"],
    options: {
      "picture <file>": `a PNG of ${TILE_SIDE} by ${TILE_SIDE} pixels; - takes it from a pipe`,
      [`fit <${TILE_SHAPES.join("|")}>`]: "how the picture sits; fits when you don't say",
      "color <colour>": "such as 0b5cad, or none",
      reset: "back to its own picture and colour",
    },
    does: "show the picture and colour of an app on everyone's Home, or change them",
    more: "fits: with room around it. fills: the whole tile, for a photo. lines: one black drawing on nothing.",
    examples: ["erf apps tile immich", "erf apps tile immich --color 0b5cad", "erf apps tile immich --picture photo.png --fit fills", "erf apps tile immich --reset"],
    routes: ["POST apps/:id/tile"],
    run: tile,
  },
];
