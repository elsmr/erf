import {
  ADDRESS,
  type AppNetwork,
  type AppNetworkInfo,
  type BoxInfo,
  type Egress,
  type Exposure,
  type NetworkChange,
  networkAfter,
  type NetworkHint,
  type Openness,
  opennessOf,
  type Reasons,
} from "@erf/contract/request.ts"
import { t } from "./text.ts"

/** What it can reach, line by line. */
export const REACH = ["internet", "lan", "apps"] as const
/** Each has a page to change it. */
export type Part = (typeof REACH)[number] | "exposure"
export const isPart = (text: string): text is Part => text === "exposure" || (REACH as readonly string[]).includes(text)

/** The same as AppNetwork, by part. */
export type Parts = Egress & { exposure: Openness }
export const partsOf = ({ ingress, egress }: AppNetwork): Parts => ({ ...egress, exposure: opennessOf(ingress) })

export function changeOf<P extends Part>(part: P, value: Parts[P] | null): NetworkChange {
  if (part !== "exposure") return { egress: { [part]: value } }
  return { ingress: value === null ? null : value === "whole" ? { from: "public", whole: true } : { from: value as Exposure } }
}

/** The second one goes over the first. */
export const mergeChanges = (first: NetworkChange, second: NetworkChange): NetworkChange => ({
  ...first,
  ...second,
  egress: { ...first.egress, ...second.egress },
})

/** With what someone chose before installing. */
export const withChange = ({ now, standard }: AppNetworkInfo, change: NetworkChange): Parts => partsOf(networkAfter(now, standard, change))

/** Whether the app gets what a line of the catalog is about. */
export function isGiven(hint: NetworkHint, { internet, lan, apps }: Egress, box: BoxInfo) {
  if (hint.to === "lan") return lan.mode === "all" || (lan.mode === "listed" && lan.devices.length > 0)
  if (hint.to === "app") return apps.includes(hint.app) && box.apps[hint.app]?.enabled === true
  if (internet.mode === "open") return true
  return internet.mode === "listed" && hint.names.length > 0 && hint.names.every((name) => internet.names.includes(name))
}

const PART_OF = { internet: "internet", lan: "lan", app: "apps" } as const
export const hintsFor = (part: Part, hints: NetworkHint[]) => hints.filter(({ to }) => PART_OF[to] === part)

export const appName = (id: string, box: BoxInfo) => box.apps[id]?.name ?? id

type Reach = { level: "all" | "some" | "none"; names: string[] }
const some = (names: string[]): Reach => ({ level: names.length > 0 ? "some" : "none", names })

/** What it can reach of one part; `names` only for `some`. */
export function reachOf(part: (typeof REACH)[number], { internet, lan, apps }: Egress, box: BoxInfo): Reach {
  if (part === "apps") return some(apps.map((id) => appName(id, box)))
  if (part === "internet") return internet.mode === "open" ? { level: "all", names: [] } : some(internet.mode === "listed" ? internet.names : [])
  return lan.mode === "all" ? { level: "all", names: [] } : some(lan.mode === "listed" ? lan.devices.map(({ name }) => name) : [])
}

/** What the catalog says that this part is for, as far as the app doesn't get it now. */
export function offIn(part: Part, now: Parts, { hints, standard }: AppNetworkInfo, box: BoxInfo) {
  const off = hintsFor(part, hints).filter((hint) => !isGiven(hint, now, box))
  const wasOn = (hint: NetworkHint) => isGiven(hint, partsOf(standard), box)
  return {
    missing: off.filter(({ isNeeded }) => isNeeded),
    turnedOff: off.filter((hint) => !hint.isNeeded && wasOn(hint)),
    extra: off.filter((hint) => !hint.isNeeded && !wasOn(hint)),
  }
}

/** An own app can say anything, however long. */
const shortened = (reason: string) => {
  const signs = [...reason]
  return signs.length > 500 ? `${signs.slice(0, 500).join("")}…` : reason
}
export const reasonLine = (reason: string | null | undefined) => (reason ? shortened(reason) : null)

/** What the app needs it for, in the words of who made it: of other apps, each has its own. */
export function reasonsFor(part: (typeof REACH)[number], reasons: Reasons | undefined, box: BoxInfo) {
  const all = part === "apps" ? Object.entries(reasons?.apps ?? {}).map(([id, reason]) => ({ about: appName(id, box), reason })) : [{ about: t(`part.${part}`), reason: reasons?.[part] }]
  return all.flatMap(({ about, reason }) => (reason ? [{ about, reason: shortened(reason) }] : []))
}

/** Whatever someone pastes: "https://www.Example.com/page" and "*.example.com" both mean a name. */
export const cleanName = (text: string) =>
  text
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, "")
    .replace(/[/:?#].*$/, "")
    .replace(/^\*?\./, "")

export const isIp = (text: string) => ADDRESS.test(text)
