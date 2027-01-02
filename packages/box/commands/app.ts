// What the commands about apps share: finding one, and saying how it is.
import { hasPage } from "@erf/contract/apps.ts";
import { differingIn, mdnsOf, type Part, REACH, reachOf, reasonLine, reasonsFor, withChange } from "@erf/contract/network.ts";
import type { AppDetail, AppInfo, BoxInfo } from "@erf/contract/request.ts";
import { boxNameOf, t } from "@erf/contract/text.ts";
import { type Call, call, changeApp, isSame } from "./command.ts";

export type Found = { id: string; app: AppInfo; box: BoxInfo; boxName: string };

export const readBox = async () => {
  const box = await call<BoxInfo>("apps");
  return { box, boxName: boxNameOf({ hostName: box.hostName, name: box.look?.name }) };
};

/** By its name or its id, however that is written; an id goes first. */
export async function findApp(asked: string): Promise<Found> {
  const all = await readBox();
  const isAsked = (text: string) => isSame(text, asked);
  const apps = Object.entries(all.box.apps);
  const byId = apps.filter(([id]) => isAsked(id));
  const found = byId.length > 0 ? byId : apps.filter(([, { name }]) => isAsked(name));
  if (found.length > 1) throw new Error(`There are ${found.length} called ${asked}. Say which: ${found.map(([id]) => id).join(" or ")}`);
  if (!found[0]) throw new Error(`There is no app called ${asked}. All there are: erf apps --all`);
  const [id, app] = found[0];
  return { id, app, ...all };
}

export const detailOf = ({ id }: Found) => call<AppDetail>(`apps/${id}`);

/** With what to type for it, where that is something else. */
export const nameOf = (id: string, { name }: AppInfo) => (name.toLowerCase() === id ? name : `${name} (${id})`);
/** As --json shows one app. */
export const asJson = ({ id, app }: Found) => ({ id, ...app });

/** As the dashboard has it at http. */
export const addressOf = ({ port, path = "", url }: AppInfo, { hostName }: BoxInfo) => `${url ?? `http://${hostName}.local:${port}`}${path}`;
export const pageOf = (app: AppInfo, box: BoxInfo) => (app.enabled && hasPage(app) ? addressOf(app, box) : undefined);

/** Of one that is installed and doesn't run. */
export function offText({ id, app: { name: app, waitsForDrives } }: Found) {
  if (!waitsForDrives) return `${app} is stopped. To start it: erf apps start ${id}`;
  const drives = waitsForDrives.map(({ name }) => name).join(", ");
  return `${drives ? t("app.waitsForDrive.title", { app, drives }) : t("app.waitsForDrive.unknown", { app })}. ${t("app.waitsForDrive.text", { app })}`;
}

/** It can be UTC, or that of who set up the box for someone else. */
export const TIME_ZONE = `Times are in ${Intl.DateTimeFormat().resolvedOptions().timeZone}.`;

/** A change to an app that is done, and the app since. */
export async function change(given: Call, { id }: Found, path: string, body: unknown, meanwhile: string) {
  await changeApp(given, id, path, body, meanwhile);
  return findApp(id);
}

/** What `part` is now, with why the app asks for it when `reasons` has that. */
function lineOf(part: Part, { app, box }: Found, { network, reasons }: AppDetail, isWhy: boolean) {
  const now = withChange(network!, {});
  if (part === "exposure") {
    const others = Object.entries(differingIn(now.exposure)).map(([port, from]) => `${network!.ports?.[port]}: ${t(`exposure.${from}`)}`);
    const link = network!.link && t("reach.at", { link: network!.link });
    return [t(`exposure.${now.exposure.to}`), link, ...others].filter(Boolean).join(". ");
  }
  const { level, names } = reachOf(part, now, box);
  const what = level === "all" ? t("internet.open") : level === "none" ? t("internet.none") : names.join(", ");
  const why = isWhy ? reasonsFor(part, reasons, box).map(({ about, reason }) => (part === "apps" ? t("reach.reasonApp", { app: about, reason }) : reason)) : [];
  return why.length > 0 ? `${what}\n    ${t("reach.because", { app: app.name, reason: why.join(" ") }).replaceAll("\n", " ")}` : what;
}

function mdnsLines({ app }: Found, { network, reasons }: AppDetail, isWhy: boolean) {
  if (!network?.hasMdns) return [];
  const { query, respond } = mdnsOf(withChange(network, {}));
  const why = isWhy && reasonLine(reasons?.mdns);
  return [`${t("mdns.query")}: ${query ? "yes" : "no"}`, `${t("mdns.respond")}: ${respond ? "yes" : "no"}${why ? `\n    ${t("reach.because", { app: app.name, reason: why })}` : ""}`];
}

/** Who can open it and what it can reach. */
export const networkLines = (found: Found, detail: AppDetail, isWhy = false) =>
  detail.network ? [...(["exposure", ...REACH] as const).map((part) => `${t(`part.${part}`)}: ${lineOf(part, found, detail, isWhy)}`), ...mdnsLines(found, detail, isWhy)] : [];
