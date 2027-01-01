import { hostname } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import type { AppInfo, BoxInfo, PersonInfo, RemoteDeviceAdded, RemoteInfo } from "@erf/contract/request.ts";
import { formatDate, formatWhen, t } from "@erf/contract/text.ts";
import { type Call, call, type Command, confirm } from "./command.ts";
import { boxName, findOne, findPerson, labelOf } from "./people.ts";

type Tunnel = Extract<RemoteInfo, { state: "wireguard" }>;

const FORTNIGHT = 14 * 86_400;
const ONE_OF_TWO = "and only one of the two can be. First: erf remote off";

const remoteNow = () => call<RemoteInfo>("remote");
const isEnding = (remote: RemoteInfo) => remote.state === "on" && remote.ends !== null && remote.ends < Date.now() / 1000 + FORTNIGHT;

async function tunnelNow() {
  const remote = await remoteNow();
  if (remote.state !== "wireguard") throw new Error("That is for WireGuard, which is not on. To turn it on: erf remote on wireguard");
  return remote;
}

/** Where the page of an app is for them. `isLed`: its own address with HTTPS works there. */
function pageAway({ exposure, url, port, path = "", hasDoor, needsHttps }: AppInfo, address: string, isLed: boolean) {
  // It can be another port that is open, as for Git over SSH.
  if (port === undefined || exposure === "lan" || exposure === "apps") return undefined;
  if (url && isLed) return `${url}${path}`;
  return hasDoor || needsHttps ? undefined : `http://${address}:${port}${path}`;
}

/** What is open to them. */
async function opens(who: string, address: string, isLed: boolean) {
  const { apps } = await call<BoxInfo>("apps");
  const away = Object.values(apps)
    .filter(({ enabled, isAway }) => enabled && isAway)
    .map((app) => [app.name, pageAway(app, address, isLed)])
    .map(([name, page]) => (page ? `${name} (${page})` : name));
  return `${who} can get to the dashboard, SSH and ${away.length > 0 ? `these apps: ${away.join(", ")}. ${t("remote.apps.devices")}` : "no apps."}`;
}

async function describeTunnel({ address, own, port, lan, host, outside, isShared, devices }: Tunnel) {
  const people = await call<PersonInfo[]>("people");
  const hasMoved = outside !== null && outside !== host && /^[\d.]+$/.test(host);
  return [
    t("remote.wireguard.on"),
    ...(isShared ? [`! ${t("remote.shared")}`] : []),
    ...(host ? [] : ["! The box doesn't know the address of your home on the internet. To say it: erf remote change --home-address <address>"]),
    ...(hasMoved ? [`! ${t("remote.host")}: ${t("remote.host.moved", { address: outside })} To use that: erf remote change --home-address ${outside}`] : []),
    "",
    `${t("remote.address")}: ${own ? `https://${own}` : `http://${address}`}`,
    `${t("remote.router")}: ${t("remote.router.text", { port, address: lan ?? hostname() })}`,
    ...(host ? [`${t("remote.host")}: ${host}`] : []),
    devices.length > 0 ? "Devices:" : "No devices yet. To add one: erf remote add <device> --person <person>",
    ...devices.map((device) => {
      const { person, seen, isOld } = device;
      const whose = people.find(({ id }) => id === person)?.name ?? "?";
      const connected = seen === null ? t("remote.devices.never", { person: whose }) : t("remote.devices.seen", { person: whose, when: formatWhen(seen) });
      return `  ${labelOf(devices, device)}  (${connected})${isOld ? `  ! ${t("remote.devices.old")}` : ""}`;
    }),
    await opens(devices.length > 0 ? "These devices" : "Devices that you add", address, own !== undefined),
  ].join("\n");
}

async function describe(remote: RemoteInfo) {
  if (remote.state === "wireguard") return describeTunnel(remote);
  if (remote.state === "off") {
    return `Off. ${t("remote.off", { box: await boxName() })}
  erf remote on tailscale  ${t("remote.tailscale.text")}
  erf remote on wireguard  ${t("remote.wireguard.text")}`;
  }
  const { link } = remote;
  if (remote.state === "waiting") {
    if (!link) return "Waiting for a link from Tailscale to sign in with. Does the internet work at home? To look again: erf remote";
    return `${t("remote.waiting", { box: await boxName() })}\n\n    ${link}\n\nOnce that worked, erf remote says "On".`;
  }
  const { account, address, isConnected, ends, own } = remote;
  return [
    t("remote.on", { account }),
    ...(!isConnected && !link ? [`! ${t("remote.offline")}`] : []),
    ...(link ? [`! ${t("remote.finish")}\n\n    ${link}\n\nOnce that worked, erf remote doesn't show this link any more.`] : []),
    ...(!link && isEnding(remote) ? [`! ${t("remote.ends", { date: formatDate(ends!) })} For a link: erf remote on tailscale`] : []),
    "",
    `${t("remote.address")}: ${own?.isLed ? `https://${own.address}` : `http://${address}`}`,
    ...(own && !own.isLed
      ? [
          `${t("remote.route", { address: `https://${own.address}`, box: hostname() })} ${t("remote.route.open")}: https://console.tailscale.com/admin/machines`,
        ]
      : []),
    await opens("Everyone in this Tailscale", address, own?.isLed === true),
  ].join("\n");
}

async function show() {
  const remote = await remoteNow();
  return { text: await describe(remote), json: remote };
}

async function turnOn(_: Call, how: string) {
  const before = await remoteNow();
  if (how === "wireguard") {
    if (before.state === "on") throw new Error(`Tailscale is on, ${ONE_OF_TWO}`);
    if (before.state === "waiting") throw new Error(`Tailscale is waiting for someone to sign in, ${ONE_OF_TWO}`);
    if (before.state === "off") await call("remote/wireguard", {});
    return show();
  }
  if (before.state === "wireguard") throw new Error(`WireGuard is on, ${ONE_OF_TWO}`);
  const isAgain = isEnding(before);
  // Asking while there is a link would make that one worthless, and someone may have it open.
  if (before.state === "off" || (before.state === "on" && isAgain && !before.link)) await call("remote/connect", {});
  for (const end = Date.now() + 60_000; Date.now() < end; await sleep(1000)) {
    const now = await remoteNow();
    if ((now.state === "waiting" && now.link) || (now.state === "on" && (now.link || !isAgain))) return show();
  }
  throw new Error("There is no link from Tailscale to sign in with yet. Does the internet work at home? The box keeps trying; to look again: erf remote");
}

async function turnOff(given: Call) {
  const { state } = await remoteNow();
  const box = await boxName();
  if (state === "wireguard") await confirm(given, t("remote.turnOff.devices", { box }));
  if (state === "on") await confirm(given, t("remote.turnOff.text", { box, hostName: hostname() }));
  if (state !== "off") await call("remote/off", {});
  return show();
}

async function change({ values }: Call) {
  await tunnelNow();
  await call("remote/address", { host: values["home-address"] });
  return show();
}

/** Two rows of squares in each line. What is drawn is the white, as most terminals are dark, with the empty edge that cameras need. */
function draw(code: string[]) {
  const isWhite = (x: number, y: number) => code[y]?.[x * 2] !== "#";
  const places = Array.from({ length: code.length + 8 }, (_, i) => i - 4);
  const lines = places.filter((_, i) => i % 2 === 0).map((y) => places.map((x) => " ▄▀█"[(isWhite(x, y) ? 2 : 0) + (isWhite(x, y + 1) ? 1 : 0)]).join(""));
  const hasColors = process.stdout.isTTY && !process.env.NO_COLOR;
  return lines.map((line) => (hasColors ? `\x1b[97;40m${line}\x1b[0m` : line)).join("\n");
}

async function addDevice({ flags, values }: Call, device: string) {
  const { host } = await tunnelNow();
  if (!host) throw new Error("The box doesn't know the address of your home on the internet, which the device needs. First: erf remote change --home-address <address>");
  const { id, name } = await findPerson(values.person!);
  const { config, code } = await call<RemoteDeviceAdded>("remote/devices/add", { person: id, name: device });
  // Not on stdout, which can be going into the file. Not console.error either: Bun makes that red.
  process.stderr.write(`${!flags.file ? t("remote.devices.added", { device }) : `The file for the WireGuard app on ${device}`}. ${t("remote.devices.once")} Who has it gets in.\n\n`);
  return !flags.file ? { text: draw(code), isDrawn: true as const, json: { device, person: name, code } } : { text: config.trimEnd(), json: { device, person: name, config } };
}

async function removeDevice(_: Call, asked: string) {
  const { devices } = await tunnelNow();
  const people = await call<PersonInfo[]>("people");
  const { id, name } = findOne(devices, asked, ({ person }) => people.find((one) => one.id === person)?.name ?? "?", `There is no device called ${asked}. Those there are: erf remote`);
  await call(`remote/devices/${id}/remove`, {});
  return { text: `${name} can't get in any more.`, json: { name, removed: true } };
}

export const REMOTE: Command[] = [
  { name: "remote", does: "show how you use the box away from home: Tailscale or WireGuard, its devices, and the apps that are open to them", examples: ["erf remote"], routes: ["GET remote"], run: show },
  {
    name: "remote on",
    args: ["<tailscale|wireguard>"],
    does: "turn on Tailscale or WireGuard, to use the box away from home; for Tailscale you get a link to sign in with",
    more: `Tailscale needs a free account. Everyone in that Tailscale can then get to the dashboard, SSH and the apps that are open away from home. It ends with a link for a browser; once someone signed in there, erf remote says "On", and with --json "state":"on" and "link":null.
WireGuard needs no account, but a port opened in your router, and each device has to be added. Only those get in, to the same.
Only one of the two can be on: erf remote off comes first.`,
    examples: ["erf remote on tailscale", "erf remote on wireguard"],
    routes: ["POST remote/connect", "POST remote/wireguard"],
    run: turnOn,
  },
  {
    name: "remote off",
    options: { yes: "don't ask" },
    does: "stop using the box away from home; WireGuard's devices are removed",
    examples: ["erf remote off"],
    asks: "yes when it is on, without --yes",
    routes: ["POST remote/off"],
    run: turnOff,
  },
  {
    name: "remote change",
    options: { "home-address <address>": "an address, or a name for it" },
    needs: ["home-address"],
    does: "say where devices find your home on the internet, for WireGuard",
    more: "Devices that were added before keep the old one: remove them and add them again.",
    examples: ["erf remote change --home-address 203.0.113.7", "erf remote change --home-address home.example.com"],
    routes: ["POST remote/address"],
    run: change,
  },
  {
    name: "remote add",
    args: ["<device>"],
    options: { "person <name>": "whose it is, as in erf people", file: "a file for the WireGuard app instead of a QR code" },
    needs: ["person"],
    does: "let someone's device in, for WireGuard, with a QR code to scan; with --file, a file instead",
    more: `What it prints is a secret, and shown only once: who has it gets to the dashboard, SSH and the apps that are open away from home.
Into a file, for a computer: erf remote add laptop --person Ann --file > laptop.conf
Delete that file once WireGuard on the computer has it.`,
    examples: ["erf remote add phone --person Ann", "erf remote add laptop --person Ann --file"],
    routes: ["POST remote/devices/add"],
    run: addDevice,
  },
  {
    name: "remote remove",
    args: ["<device>"],
    does: "keep a device out from now on, for WireGuard",
    examples: ["erf remote remove phone"],
    routes: ["POST remote/devices/:id/remove"],
    run: removeDevice,
  },
];
