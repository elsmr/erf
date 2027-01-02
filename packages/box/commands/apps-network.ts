import { isDeepStrictEqual } from "node:util";
import { openingLines } from "@erf/contract/apps.ts";
import { changeOf, cleanName, isIp, mergeChanges, type Parts, standardOf, withChange } from "@erf/contract/network.ts";
import { type AppDetail, type AppNetworkInfo, type Blocked, DOMAIN, type Openness, type PortExposure } from "@erf/contract/request.ts";
import { formatWhen, t } from "@erf/contract/text.ts";
import { detailOf, findApp, type Found, networkLines } from "./app.ts";
import { type Call, call, type Command, confirm, failureText, untilDone, WrongUse } from "./command.ts";

/** How each is typed, in the order of the dashboard. */
const OPEN_TO: Record<string, Openness> = { apps: "apps", home: "lan", "my-devices": "private", link: "public", everyone: "whole" };
const [NOTHING, EVERYTHING, STANDARD] = ["nothing", "everything", "standard"];
/** Of what there can be very many of. */
const SHOWN = 10;

async function read(asked: string) {
  const found = await findApp(asked);
  const detail = await detailOf(found);
  if (!detail.network) throw new Error(`This box doesn't limit what ${found.app.name} can reach.`);
  return { found, detail, info: detail.network };
}

const cut = (lines: string[]) => (lines.length > SHOWN ? [...lines.slice(0, SHOWN), `and ${lines.length - SHOWN} more: --json has all`] : lines);
const blockedLine = ({ name, times, last }: Blocked) => `${name} (${t("network.times", { count: times, when: formatWhen(last) })})`;

function describe(found: Found, detail: AppDetail) {
  const { used = [], blocked, ports = {} } = detail.network!;
  const section = (title: string, lines: string[]) => (lines.length > 0 ? ["", `${title}:`, ...cut(lines).map((line) => `  ${line}`)] : []);
  return [
    ...networkLines(found, detail, true),
    ...section("Ports that can be open to others than the rest", Object.entries(ports).map(([port, name]) => (port === name ? port : `${port} (${name})`))),
    ...section(t("network.blocked"), blocked.map(blockedLine)),
    ...section(t("network.used"), used),
    "",
    `To change it: erf apps network ${found.id} --open, --internet, --home or --apps${detail.network!.hasMdns ? ", --find or --announce" : ""}. With examples: erf apps network --help`,
  ].join("\n");
}

function listOf(what: string) {
  const all = what.split(",").map((one) => one.trim()).filter(Boolean);
  if (all.length === 0) throw new WrongUse(`What is missing: <what>, such as ${NOTHING}`);
  return all;
}
/** In no order, as the box has one of its own. */
const comparable = ({ exposure, internet, lan, apps, mdns }: Parts) => ({
  exposure,
  mdns,
  internet: { ...internet, names: new Set(internet.names) },
  lan: { ...lan, devices: new Set(lan.devices.map(({ id }) => id)) },
  apps: new Set(apps),
});

function opennessFrom(what: string) {
  const to = Object.hasOwn(OPEN_TO, what) ? OPEN_TO[what] : undefined;
  if (!to) throw new WrongUse(`Not one of ${Object.keys(OPEN_TO).join(", ")}, ${STANDARD}: ${what}`);
  return to;
}

/** As the page of the dashboard greys it out. */
function refuseImpossible({ app, boxName }: Found, { exposures, publicNeeds }: AppNetworkInfo, to: Openness) {
  if (exposures.includes(to)) return;
  const names = { app: app.name, box: boxName };
  if (to === "public" || to === "whole") {
    if (!app.enabled) throw new Error(`First install ${app.name}; it can be opened to everyone after that.`);
    const how = { address: ": erf address on <domain>", tunnel: ": erf address add-tunnel", links: "" }[publicNeeds ?? "links"];
    throw new Error(`${t(`exposure.public.${publicNeeds ?? "links"}`, names)}${how}`);
  }
  throw new Error(to === "private" ? `${t("exposure.private.not", names)}: erf remote on tailscale|wireguard` : `${app.name} is a virtual machine: it has an address of its own at home, which the box can't close.`);
}

/** As in telemetry=apps,ssh=home. */
const portsIn = (what: string, { ports = {} }: AppNetworkInfo) =>
  listOf(what).map((typed) => {
    const [, port = "", to = ""] = /^([^=]*)=(.*)$/.exec(typed) ?? [];
    if (!port || !to) throw new WrongUse(`Say who can open which port, such as ${Object.keys(ports)[0] ?? "web"}=home: ${typed}`);
    if (!Object.hasOwn(ports, port)) throw new WrongUse(`It has no port ${port} that can differ from the rest. Those that can: ${Object.keys(ports).join(", ") || "none"}`);
    return [port, to] as const;
  });

/** Who can open the app, and ports of it. null: as the app came. */
function openedAs(found: Found, info: AppNetworkInfo, what?: string, ports?: string): Parts["exposure"] | null {
  if (what === STANDARD && ports === undefined) return null;
  const opened = what === undefined ? withChange(info, {}).exposure : what === STANDARD ? standardOf(info).exposure : openedTo(found, info, opennessFrom(what));
  const others = (ports === undefined ? [] : portsIn(ports, info)).map(([port, to]): [string, PortExposure] => {
    const from = to === STANDARD ? standardOf(info).exposure.ports[port]! : opennessFrom(to);
    if (from === "public" || from === "whole") throw new WrongUse("Only the page of an app can be open to everyone");
    refuseImpossible(found, info, from);
    return [port, from];
  });
  return { ...opened, ports: { ...opened.ports, ...Object.fromEntries(others) } };
}
function openedTo(found: Found, info: AppNetworkInfo, to: Openness): Parts["exposure"] {
  refuseImpossible(found, info, to);
  // Closing the app away from home closes all of it there.
  const isClosed = to === "apps" || to === "lan";
  const ports = Object.entries(withChange(info, {}).exposure.ports).map(([name, from]): [string, PortExposure] => [name, isClosed && from === "private" ? "lan" : from]);
  return { to, ports: Object.fromEntries(ports) };
}

const sitesIn = (what: string) =>
  listOf(what).map((typed) => {
    const name = cleanName(typed);
    if (!DOMAIN.test(name)) throw new WrongUse(`${t("internet.wrong")} It is not ${NOTHING} or ${EVERYTHING} either: ${typed}`);
    return name;
  });

const addressesIn = (what: string, known: Parts["lan"]["devices"]) =>
  listOf(what).map((typed) => {
    if (!isIp(typed)) throw new WrongUse(`${t("lan.wrong")} It is not ${NOTHING} or ${EVERYTHING} either: ${typed}`);
    return known.find(({ id }) => id === typed) ?? { id: typed, name: typed };
  });

const both = <T>(before: T[], more: T[]) => [...before, ...more.filter((one) => !before.some((other) => isDeepStrictEqual(one, other)))];

/** null: as the app came. `isMore`: beside what it reaches already. */
async function reached(found: Found, { internet, lan, apps }: Parts, part: "internet" | "lan" | "apps", what: string, isMore: boolean) {
  if (what === STANDARD) return null;
  const isListed = what !== NOTHING && what !== EVERYTHING;
  if (isMore && !isListed) throw new WrongUse(`--also goes with names, not with ${what}`);
  if (isMore && (part === "internet" ? internet.mode === "open" : part === "lan" && lan.mode === "all")) throw new Error(`${found.app.name} can reach everything there already.`);
  if (part === "internet") {
    if (!isListed) return { mode: what === NOTHING ? "none" : "open", names: internet.names } as const;
    return { mode: "listed", names: both(isMore && internet.mode === "listed" ? internet.names : [], sitesIn(what)) } as const;
  }
  if (part === "lan") {
    if (!isListed) return { mode: what === NOTHING ? "none" : "all", devices: lan.devices } as const;
    return { mode: "listed", devices: both(isMore && lan.mode === "listed" ? lan.devices : [], addressesIn(what, lan.devices)) } as const;
  }
  if (what === EVERYTHING) throw new WrongUse("Name the apps, such as sonarr,radarr");
  const named = what === NOTHING ? [] : await Promise.all(listOf(what).map(async (one) => (await findApp(one)).id));
  if (named.includes(found.id)) throw new WrongUse(`${found.app.name} can't be one of its own other apps`);
  return both(isMore ? apps : [], named);
}

/** null: as the app came. */
function mdnsAs({ app }: Found, { now, standard, hasMdns }: AppNetworkInfo, find?: string, announce?: string): Parts["mdns"] | null {
  if (!hasMdns) throw new Error(`${app.name} is on a network of its own, so it can't find devices at home or be found.`);
  const isOn = (can: keyof Parts["mdns"], what: string | undefined) => {
    if (what !== undefined && !["yes", "no", STANDARD].includes(what)) throw new WrongUse(`Not one of yes, no, ${STANDARD}: ${what}`);
    return what === undefined ? now.mdns[can] : what === STANDARD ? standard.mdns[can] : what === "yes";
  };
  const wanted = { query: isOn("query", find), respond: isOn("respond", announce) };
  if (find === "no" && wanted.respond) throw new WrongUse(`${app.name} announces itself, and can find devices with that. To end both: --find no --announce no`);
  return [find, announce].includes(STANDARD) && isDeepStrictEqual(wanted, standard.mdns) ? null : wanted;
}

async function network(given: Call, asked: string) {
  const { found, detail, info } = await read(asked);
  const { open, internet, home, apps, port, find, announce } = given.values;
  const isMdns = find !== undefined || announce !== undefined;
  const isMore = given.flags.also === true;
  const reaches = [["internet", internet], ["lan", home], ["apps", apps]] as const;
  if (isMore && reaches.every(([, what]) => what === undefined)) throw new WrongUse("--also goes with --internet, --home or --apps");
  if (open === undefined && port === undefined && !isMdns && reaches.every(([, what]) => what === undefined)) return { text: describe(found, detail), json: info };
  const now = withChange(info, {});
  const changes = [
    ...(open === undefined && port === undefined ? [] : [changeOf("exposure", openedAs(found, info, open, port))]),
    ...(isMdns ? [changeOf("mdns", mdnsAs(found, info, find, announce))] : []),
    ...(await Promise.all(reaches.flatMap(([part, what]) => (what === undefined ? [] : [reached(found, now, part, what, isMore).then((value) => changeOf(part, value))])))),
  ];
  const patch = changes.reduce(mergeChanges, {});
  const wanted = withChange(info, patch);
  const { to } = wanted.exposure;
  if ((to === "public" || to === "whole") && to !== now.exposure.to) {
    given.say([t("toAll.text"), ...openingLines(to, found.app, info, found.boxName).map((line) => `- ${line}`)].join("\n"));
    await confirm(given, `This opens ${to === "whole" ? "all" : "links"} of ${found.app.name} to everyone: strangers can try to get in`);
  }
  const since = Date.now() / 1000 - 1;
  await call(`apps/${found.id}/network`, patch);
  given.say(t("network.changing"));
  // The app is not busy with this, so the list of apps doesn't say when it is done.
  await untilDone(async () => ((await detailOf(found)).network?.isChanging ? undefined : null));
  const after = await read(found.id);
  const { failure } = after.found.app;
  if (failure && failure.time >= since) throw new Error(failureText(found.id, failure, after.found.box));
  if (!isDeepStrictEqual(comparable(withChange(after.info, {})), comparable(wanted))) throw new Error("The box did not do it: journalctl -u erf-apply says why.");
  return { text: networkLines(after.found, after.detail).join("\n"), json: after.info };
}

export const NETWORK: Command[] = [
  {
    name: "apps network",
    args: ["<app>"],
    options: {
      "open <who>": "who can open it: apps, home, my-devices, link or everyone",
      "internet <sites>": "which websites it can reach: only these, such as example.com; or nothing, or everything",
      "home <addresses>": "which other devices at home it can reach: only these, such as 192.168.1.20; or nothing, or everything",
      "apps <apps>": "which other apps it can reach: only these, or nothing",
      "port <port>=<who>": "who can open one port, where that can differ",
      "find <yes|no>": "whether it can find devices at home, such as TVs",
      "announce <yes|no>": "whether devices at home can find it; it can then find them too, and takes a name there that ends in .local",
      also: "beside what it can reach already, instead of only that",
      yes: "don't ask",
    },
    does: "show who can open an app, what it can reach and what was blocked; or change that, several at once",
    more: `Who can open it: apps (only your other apps), home (only at home), my-devices (also away from home), link (anyone with the
link) or everyone. More sites, addresses or apps go with a comma in between; example.com also covers www.example.com. With
${STANDARD} each goes back to how the app came. Also of an app that is not installed yet.`,
    examples: [
      "erf apps network jackett",
      "erf apps network jackett --internet example.com,example.org --home nothing",
      "erf apps network jackett --internet example.net --also",
      "erf apps network jackett --home 192.168.1.20",
      "erf apps network immich --open my-devices",
      "erf apps network clickstack --port telemetry=apps",
      "erf apps network homeassistant --find yes --announce no",
    ],
    asks: "yes before strangers can open it, without --yes",
    routes: ["POST apps/:id/network"],
    run: network,
  },
];
