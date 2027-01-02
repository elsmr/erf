// Who can open an app, and what it can reach, as people read and choose it. For the pages, and for `erf` on the box.
import {
  ADDRESS,
  type AppNetwork,
  type AppNetworkInfo,
  type BoxInfo,
  type Egress,
  type Mdns,
  type NetworkChange,
  networkAfter,
  type NetworkHint,
  type Openness,
  opennessOf,
  openTo,
  type PortExposure,
  type Reasons,
} from "./request.ts";
import { appName } from "./messages.ts";
import { t } from "./text.ts";

/** What it can reach, line by line. */
export const REACH = ["internet", "lan", "apps"] as const;
/** Each has a page to change it. */
export type Part = (typeof REACH)[number] | "exposure";
export const isPart = (text: string): text is Part => text === "exposure" || (REACH as readonly string[]).includes(text);

/** Who can open it. `ports`: those that can differ, each with who gets to that now. */
export type Opened = { to: Openness; ports: Record<string, PortExposure> };
/** The same as AppNetwork, by part. */
export type Parts = Egress & { exposure: Opened; mdns: Mdns };
const partsOf = ({ ingress, egress, mdns }: AppNetwork, ports: AppNetworkInfo["ports"]): Parts => ({
  ...egress,
  mdns,
  exposure: { to: opennessOf(ingress), ports: Object.fromEntries(Object.keys(ports ?? {}).map((port) => [port, openTo(ingress, port)])) },
});
export const standardOf = ({ standard, ports }: AppNetworkInfo) => partsOf(standard, ports);
/** What is not as the rest of the app. */
export const differingIn = ({ to, ports }: Opened) => {
  const others = openTo({ from: to === "whole" ? "public" : to }, "");
  return Object.fromEntries(Object.entries(ports).filter(([, from]) => from !== others));
};

export function changeOf<P extends keyof Parts>(part: P, value: Parts[P] | null): NetworkChange {
  if (part === "mdns") return { mdns: value as Mdns | null };
  if (part !== "exposure") return { egress: { [part]: value } };
  if (value === null) return { ingress: null };
  const { to, ports } = value as Opened;
  const from = to === "whole" ? ({ from: "public", whole: true } as const) : { from: to };
  // Also those that are as the rest now: else a later change of that, somewhere else, would open them as well.
  return { ingress: { ...from, ...(Object.keys(ports).length > 0 && { ports }) } };
}

/** The second one goes over the first. */
export const mergeChanges = (first: NetworkChange, second: NetworkChange): NetworkChange => ({
  ...first,
  ...second,
  egress: { ...first.egress, ...second.egress },
});

/** With what someone chose before installing. */
export const withChange = ({ now, standard, ports }: AppNetworkInfo, change: NetworkChange): Parts => partsOf(networkAfter(now, standard, change), ports);

/** Whether the app gets what a line of the catalog is about. */
export function isGiven(hint: NetworkHint, { internet, lan, apps }: Egress, box: BoxInfo) {
  if (hint.to === "lan") return lan.mode === "all" || (lan.mode === "listed" && lan.devices.length > 0);
  if (hint.to === "app") return apps.includes(hint.app) && box.apps[hint.app]?.enabled === true;
  if (internet.mode === "open") return true;
  return internet.mode === "listed" && hint.names.length > 0 && hint.names.every((name) => internet.names.includes(name));
}

/** As on the page: who can announce itself can also find devices. */
export const mdnsOf = ({ mdns: { query, respond } }: Pick<Parts, "mdns">): Mdns => ({ query: query || respond, respond });

const PART_OF = { internet: "internet", lan: "lan", app: "apps" } as const;
export const hintsFor = (part: Part, hints: NetworkHint[]) => hints.filter(({ to }) => PART_OF[to] === part);

type Reach = { level: "all" | "some" | "none"; names: string[] };
const some = (names: string[]): Reach => ({ level: names.length > 0 ? "some" : "none", names });

/** What it can reach of one part; `names` only for `some`. */
export function reachOf(part: (typeof REACH)[number], { internet, lan, apps }: Egress, box: BoxInfo): Reach {
  if (part === "apps") return some(apps.map((id) => appName(box, id)));
  if (part === "internet") return internet.mode === "open" ? { level: "all", names: [] } : some(internet.mode === "listed" ? internet.names : []);
  return lan.mode === "all" ? { level: "all", names: [] } : some(lan.mode === "listed" ? lan.devices.map(({ name }) => name) : []);
}

/** What the catalog says that this part is for, as far as the app doesn't get it now. */
export function offIn(part: Part, now: Parts, info: AppNetworkInfo, box: BoxInfo) {
  const { hints } = info;
  const off = hintsFor(part, hints).filter((hint) => !isGiven(hint, now, box));
  const wasOn = (hint: NetworkHint) => isGiven(hint, standardOf(info), box);
  return {
    missing: off.filter(({ isNeeded }) => isNeeded),
    turnedOff: off.filter((hint) => !hint.isNeeded && wasOn(hint)),
    extra: off.filter((hint) => !hint.isNeeded && !wasOn(hint)),
  };
}

/** An own app can say anything, however long. */
const shortened = (reason: string) => {
  const signs = [...reason];
  return signs.length > 500 ? `${signs.slice(0, 500).join("")}…` : reason;
};
export const reasonLine = (reason: string | null | undefined) => (reason ? shortened(reason) : null);

/** What the app needs it for, in the words of who made it: of other apps, each has its own. */
export function reasonsFor(part: (typeof REACH)[number], reasons: Reasons | undefined, box: BoxInfo) {
  const all = part === "apps" ? Object.entries(reasons?.apps ?? {}).map(([id, reason]) => ({ about: appName(box, id), reason })) : [{ about: t(`part.${part}`), reason: reasons?.[part] }];
  return all.flatMap(({ about, reason }) => (reason ? [{ about, reason: shortened(reason) }] : []));
}

/** Whatever someone pastes: "https://www.Example.com/page" and "*.example.com" both mean a name. */
export const cleanName = (text: string) =>
  text
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, "")
    .replace(/[/:?#].*$/, "")
    .replace(/^\*?\./, "");

export const isIp = (text: string) => ADDRESS.test(text);
