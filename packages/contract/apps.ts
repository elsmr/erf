// How an app is doing and what it asks for, in the words of the dashboard. For the pages, and for `erf` on the box.
import { appName } from "./messages.ts";
import { reasonLine } from "./network.ts";
import type { AppInfo, AppNetworkInfo, Asked, BackupInfo, BoxInfo, SharedFolder } from "./request.ts";
import { formatBytes, t } from "./text.ts";

export const stateOf = ({ busy, enabled, running, healthy, failing, waitsFor, waitsForDrives }: AppInfo) => {
  if (busy) return busy.queued ? "app.waiting" : busy.isUndoing ? "doing.undo" : (`doing.${busy.action}` as const);
  if (!enabled) return "app.notInstalled";
  if (!running) return waitsFor ? "app.waitsFor" : waitsForDrives ? "app.waitsForDrive" : "app.stopped";
  if (failing) return "app.partFails";
  return healthy === false ? "app.notAnswering" : "app.running";
};
export const isBad = (app: AppInfo) => ["app.notAnswering", "app.partFails", "app.waitsFor"].includes(stateOf(app));

/** With which drive it waits for, where there is room for that. */
export const stateText = (app: AppInfo): string => {
  const state = stateOf(app);
  const drives = (app.waitsForDrives ?? []).map(({ name }) => name).join(", ");
  return state === "app.waitsForDrive" && drives ? t("drive.waits", { drives }) : t(state);
};

/** One that people can open, not only other apps. */
export const hasPage = ({ port, exposure }: AppInfo) => port !== undefined && exposure !== "apps";

/** It can't work here before the box has an address. */
export const lacksHttps = ({ needsHttps, url }: AppInfo) => needsHttps !== undefined && url === undefined;

/** "2 GB memory, 5 GB storage" */
export const sizesOf = ({ memory, disk }: NonNullable<AppInfo["needs"]>) =>
  [memory !== undefined && t("needs.memory", { size: formatBytes(memory) }), disk !== undefined && t("needs.disk", { size: formatBytes(disk) })]
    .filter(Boolean)
    .join(", ");

/** Empty for an app that doesn't say. */
export const needsOf = ({ needs = {} }: AppInfo) => {
  const what = sizesOf(needs);
  return what && t("needs.about", { what });
};

/** When its data is deleted. */
export const goneText = ([id, app]: [id: string, app: AppInfo], boxName: string, backups?: BackupInfo | null) =>
  [t("deleteData.text", { box: boxName, size: formatBytes(app.disk ?? 0) }), backups?.apps[id]?.backups.length && t("deleteData.backups")].filter(Boolean).join(" ");

const appsOf = ({ uses, leaving = [] }: SharedFolder) => [...uses.map(({ app }) => app), ...leaving];
const sharing = (found: string[], folders: SharedFolder[]): string[] => {
  const near = folders.map(appsOf).filter((apps) => apps.some((app) => found.includes(app)));
  const all = [...new Set([...found, ...near.flat()])];
  return all.length > found.length ? sharing(all, folders) : all;
};
/** The other apps that restart when something is taken away from this one: as sharingWith in packages/box/apply.ts. */
export const restartsWith = (id: string, folders: SharedFolder[], box: BoxInfo) =>
  sharing([id], folders).flatMap((one) => (one !== id && box.apps[one]?.running ? [box.apps[one].name] : []));

/** What to know before strangers get in. */
export const openingLines = (to: "public" | "whole", app: AppInfo, info: AppNetworkInfo, boxName: string): string[] => {
  const names = { app: app.name, box: boxName };
  const ofWhole = [t("toAll.passwords"), ...(info.isUnclaimed ? [t("toAll.first", names)] : []), ...(app.signIn ? [t("toAll.box", names)] : []), ...(info.hasVideo ? [t("toAll.video")] : [])];
  return [...(to === "whole" ? ofWhole : [t("toAll.find")]), t("toAll.hole", names), ...(info.now.egress.lan.mode === "none" ? [] : [t("toAll.lan", names)])];
};

// --- a newer version ---

/** In the words of installing an app. */
function wordsOf(asked: Exclude<Asked, { what: "strangers" | "no-sign-in" }>, box: BoxInfo, boxName: string): [about: string, what: string] {
  switch (asked.what) {
    case "internet":
      return [t("part.internet"), asked.name ?? t("internet.open")];
    case "lan":
      return [t("part.lan"), asked.id === null ? t("lan.all") : asked.name === null || asked.name === asked.id ? asked.id : `${asked.name} (${asked.id})`];
    case "app":
      return [t("part.apps"), appName(box, asked.app)];
    case "port":
      return [t("given.portName"), [asked.name, `${asked.port} ${asked.protocol.toUpperCase()}`].filter(Boolean).join(", ")];
    case "device":
      return [t("tech.device"), asked.device];
    case "box-network":
      return [t("tech.network"), t("tech.network.text", { box: boxName })];
    case "mdns":
      return [t("part.lan"), t(`mdns.${asked.can}`)];
    case "folder":
      return [t("folders.title"), `${asked.folder} (${t(`folder.can.${asked.can}`)})`];
  }
}

/** Together, as an app can have a dozen of them. */
const pathsOf = (asks: Asked[], what: "strangers" | "no-sign-in") => [...new Set(asks.flatMap((asked) => (asked.what === what && asked.path !== null ? [asked.path] : [])))].join(", ");

/** What a newer version asks for. None of it can matter on this box. */
export function asksOf(asks: Asked[], app: AppInfo, box: BoxInfo, boxName: string): { title: string; text: string }[] {
  const [paths, pastSignIn] = [pathsOf(asks, "strangers"), pathsOf(asks, "no-sign-in")];
  const isSignInGone = asks.some((asked) => asked.what === "no-sign-in" && asked.path === null);
  return [
    // First, as it matters most. On a box without an address that sign-in was never there.
    ...(app.hasDoor && isSignInGone ? [{ title: t("update.asks.noSignIn", { box: boxName }), text: t("update.asks.noSignIn.text") }] : []),
    ...(app.hasDoor && !isSignInGone && pastSignIn ? [{ title: t("update.asks.noSignIn.paths", { box: boxName, paths: pastSignIn }), text: t("update.asks.noSignIn.paths.text") }] : []),
    ...asks.flatMap((asked) => {
      if (asked.what === "strangers" || asked.what === "no-sign-in") return [];
      const [about, what] = wordsOf(asked, box, boxName);
      return [{ title: t("reach.reasonApp", { app: about, reason: what }), text: [reasonLine(asked.reason), asked.what === "folder" && t("update.asks.folder")].filter(Boolean).join(" ") }];
    }),
    ...(paths ? [{ title: t("reach.reasonApp", { app: t("part.exposure"), reason: t("update.asks.strangers", { paths }) }), text: t("update.asks.strangers.when", { app: app.name }) }] : []),
  ];
}
