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
} from "../../../server/request.ts"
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

export const appNames = (ids: string[], box: BoxInfo) => ids.map((id) => box.apps[id]?.name ?? id).join(", ")

/** One line for what is allowed. */
export function summary(part: Part, network: Parts, box: BoxInfo) {
  const { internet, lan, apps, exposure } = network
  switch (part) {
    case "internet":
      if (internet.mode === "listed" && internet.names.length > 0) return internet.names.join(", ")
      return t(internet.mode === "open" ? "internet.open" : "internet.none")
    case "lan":
      if (lan.mode === "listed" && lan.devices.length > 0) return lan.devices.map(({ name }) => name).join(", ")
      return t(lan.mode === "all" ? "lan.all" : "lan.none")
    case "apps":
      return apps.length > 0 ? appNames(apps, box) : t("apps.none")
    case "exposure":
      return t(`exposure.${exposure}`)
  }
}

/** An own app can say anything, however long. */
const shortened = (reason: string) => {
  const signs = [...reason]
  return signs.length > 500 ? `${signs.slice(0, 500).join("")}…` : reason
}
export const reasonLine = (reason: string | null | undefined) => (reason ? shortened(reason) : null)

/** What the app needs this part for: a line, or one for each other app. */
export function reasonLines(part: Part, reasons: Reasons | undefined, box: BoxInfo) {
  if (!reasons || part === "exposure") return []
  if (part !== "apps") return [reasonLine(reasons[part])].filter((line) => line !== null)
  return Object.entries(reasons.apps).flatMap(([id, reason]) =>
    reason ? [t("reach.reasonApp", { app: appNames([id], box), reason: shortened(reason) })] : [],
  )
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
