import { isDeepStrictEqual } from "node:util";
import { openingLines } from "@erf/contract/apps.ts";
import { changeOf, cleanName, isIp, type Part, type Parts, standardOf, withChange } from "@erf/contract/network.ts";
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
    `To change one: erf apps network ${found.id} open|internet|home|apps <what>. With examples: erf apps network --help`,
  ].join("\n");
}

function listOf(what: string) {
  const all = what.split(",").map((one) => one.trim()).filter(Boolean);
  if (all.length === 0) throw new WrongUse(`What is missing: <what>, such as ${NOTHING}`);
  return all;
}
/** In no order, as the box has one of its own. */
const comparable = ({ exposure, internet, lan, apps }: Parts) => ({
  exposure,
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
    const how = { address: ": erf address on <domain>", tunnel: ": erf address tunnel", links: "" }[publicNeeds ?? "links"];
    throw new Error(`${t(`exposure.public.${publicNeeds ?? "links"}`, names)}${how}`);
  }
  throw new Error(to === "private" ? `${t("exposure.private.not", names)}: erf remote on tailscale|wireguard` : `${app.name} is a virtual machine: it has an address of its own at home, which the box can't close.`);
}

/** Who can open the app, or one port of it. */
async function openedAs(found: Found, info: AppNetworkInfo, port: string | undefined, what: string): Promise<Parts["exposure"] | null> {
  const now = withChange(info, {}).exposure;
  if (port !== undefined) {
    const from = what === STANDARD ? standardOf(info).exposure.ports[port]! : opennessFrom(what);
    if (from === "public" || from === "whole") throw new WrongUse("Only the page of an app can be open to everyone");
    refuseImpossible(found, info, from);
    return { ...now, ports: { ...now.ports, [port]: from } };
  }
  if (what === STANDARD) return null;
  const to = opennessFrom(what);
  refuseImpossible(found, info, to);
  // Closing the app away from home closes all of it there.
  const isClosed = to === "apps" || to === "lan";
  const ports = Object.entries(now.ports).map(([name, from]): [string, PortExposure] => [name, isClosed && from === "private" ? "lan" : from]);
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

const PARTS: Record<string, Part> = { open: "exposure", internet: "internet", home: "lan", apps: "apps" };

async function network(given: Call, asked: string, typed?: string, what?: string) {
  const { found, detail, info } = await read(asked);
  if (typed === undefined) return { text: describe(found, detail), json: info };
  const port = Object.hasOwn(info.ports ?? {}, typed) && !Object.hasOwn(PARTS, typed) ? typed : undefined;
  const part = port ? "exposure" : Object.hasOwn(PARTS, typed) ? PARTS[typed]! : undefined;
  if (!part) throw new WrongUse(`Not one of ${[...Object.keys(PARTS), ...Object.keys(info.ports ?? {})].join(", ")}: ${typed}`);
  if (!what) throw new WrongUse(`What is missing: <what>${part === "exposure" ? `, one of ${Object.keys(OPEN_TO).join(", ")}, ${STANDARD}` : ""}`);
  if (given.flags.also && part === "exposure") throw new WrongUse("--also goes with internet, home or apps");
  const now = withChange(info, {});
  const value = part === "exposure" ? await openedAs(found, info, port, what) : await reached(found, now, part, what, given.flags.also === true);
  const patch = changeOf(part, value);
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
    args: ["<app>", "[open|internet|home|apps|<port>]", "[what]"],
    options: { also: "beside what it can reach already, instead of only that", yes: "don't ask" },
    does: "show who can open an app, what it can reach and what was blocked; with a part and what, change that one",
    more: `open: who can open it. apps (only your other apps), home (only at home), my-devices (also away from home), link (anyone with
  the link) or everyone. A port that can differ goes by its own name.
internet: nothing, everything, or only these sites. example.com also covers www.example.com.
home: which other devices at home. nothing, everything, or only these addresses.
apps: which other apps. nothing, or only these.
More than one goes with a comma in between. With ${STANDARD} each goes back to how the app came.
Also of an app that is not installed yet. Without a part it also shows what was blocked.`,
    examples: [
      "erf apps network jackett",
      "erf apps network jackett internet example.com,example.org",
      "erf apps network jackett internet example.net --also",
      "erf apps network jackett home 192.168.1.20",
      "erf apps network jackett apps nothing",
      "erf apps network immich open home",
    ],
    asks: "yes before strangers can open it, without --yes",
    routes: ["POST apps/:id/network"],
    run: network,
  },
];
