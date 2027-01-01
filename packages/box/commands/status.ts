import { existsSync, statfsSync } from "node:fs";
import { hostname } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { exec, INFLIGHT, UPDATE } from "@erf/common/lib.ts";
import { currentVersion } from "@erf/common/versions.ts";
import { stateOf } from "@erf/contract/apps.ts";
import { timeOf, wordsFor } from "@erf/contract/messages.ts";
import type { AppInfo, BoxInfo, Notice } from "@erf/contract/request.ts";
import { boxNameOf, formatBytes, formatSpan, formatWhen, t } from "@erf/contract/text.ts";
import { TIME_ZONE } from "./app.ts";
import { type Call, call, type Command, forAdmin } from "./command.ts";

// --- what is wrong, and what to do about it ---

const HISTORY_OF_CHANGES = "journalctl -u erf-apply -n 100";

/** In the order in which to try them. */
export function commandsFor(notice: Notice): string[] {
  switch (notice.kind) {
    case "app-down":
      return [`erf apps log ${notice.app}`, `erf apps restart ${notice.app}`];
    case "change-failed":
      // It doesn't work now, whatever was changed.
      if (notice.level === "bad" && notice.action !== "install") return [`erf apps log ${notice.app}`, `erf apps restart ${notice.app}`, HISTORY_OF_CHANGES];
      if (notice.action === "update") return [`erf apps update ${notice.app}`, HISTORY_OF_CHANGES];
      if (notice.action === "install" || notice.action === "delete-data") return [HISTORY_OF_CHANGES];
      return [`erf apps log ${notice.app}`, HISTORY_OF_CHANGES];
    case "app-updates":
      return notice.apps.map((app) => `erf apps update ${app}`);
    case "guessing":
      return [`erf apps network ${notice.app}`];
    case "box-full":
      return ["erf usage"];
    case "backup-none":
      return ["erf backup places"];
    case "backup-late":
      return ["erf backup"];
    case "backup-code-unseen":
      return ["erf backup code"];
    case "address-ends":
    case "tunnel-down":
      return ["erf address"];
    case "remote-ends":
    case "remote-moved":
      return ["erf remote"];
    case "home-dns":
      return ["erf dns"];
    case "ssh-key":
      return ["erf ssh-keys"];
    case "update-available":
      return ["erf updates"];
    case "update-failed":
    case "undo-stuck":
      return [HISTORY_OF_CHANGES];
    case "unsaved":
      return ["git -C /etc/nixos diff HEAD"];
    case "updating":
      return ["journalctl -fu erf-apply"];
    case "address-taken":
      return [];
  }
}

/** For `erf messages hide`. There is one of a kind, or one for each app. */
const nameOf = (notice: Notice) => ("app" in notice ? `${notice.kind}-${notice.app}` : notice.kind);

type Said = { level: Notice["level"]; title: string; text: string; commands: string[] };
const nameOfBox = ({ hostName, look }: BoxInfo) => boxNameOf({ hostName, name: look?.name });
const said = (box: BoxInfo) =>
  (box.notices ?? []).map((notice) => {
    const { title, text } = wordsFor(notice, box, nameOfBox(box));
    return { ...notice, name: nameOf(notice), title, text: forAdmin(text), commands: commandsFor(notice) };
  });

const show = ({ level, title, text, commands }: Said, time: number | null = null) =>
  [`${level === "info" ? "-" : "!"} ${title}${time === null ? "" : ` (${formatWhen(time)})`}`, `  ${text}`, ...commands.map((command) => `    ${command}`)].join("\n");

const isWrong = ({ level }: Said) => level !== "info";

// --- erf status ---

type Fact = [name: string, value: string | null | undefined];
/** In two columns, without what is not known. */
export const showFacts = (facts: Fact[]) => facts.flatMap(([name, value]) => (value ? [`${name.padEnd(14)}${value}`] : [])).join("\n");

const freeOf = (free: number, total: number) => t("share.free", { free: formatBytes(free), total: formatBytes(total) });
/** The apps' data is normally on another disk. Changes fail when this one is full. */
function systemDisk() {
  const { bavail, blocks, bsize } = statfsSync("/");
  return { total: blocks * bsize, free: bavail * bsize };
}
const ofSystem = ({ total, free }: ReturnType<typeof systemDisk>): Fact => ["System disk", freeOf(free, total)];
export const spaceIn = ({ capacity }: BoxInfo): Fact[] => [
  ofSystem(systemDisk()),
  [t("use.disk"), capacity && freeOf(capacity.diskFree, capacity.disk)],
  [t("use.memory"), capacity?.memoryFree === undefined ? null : freeOf(capacity.memoryFree, capacity.memory)],
];
export const healthOf = ({ health }: BoxInfo): Fact[] => [
  [t("usage.uptime"), health && formatSpan(health.bootedAt)],
  [t("usage.temperature"), health?.temperature == null ? null : t("usage.degrees", { degrees: Math.round(health.temperature) })],
];

/** Whether it works can't be told yet. The box waits only a moment for it, and one that hangs takes 5 seconds to fail. */
const isUnsure = ({ enabled, running, healthy, busy }: AppInfo) => enabled && running && !busy && healthy === null;

function appsIn({ apps }: BoxInfo) {
  const states = Object.values(apps)
    .filter(({ enabled, busy }) => enabled || busy)
    .map((app) => (isUnsure(app) ? "not known yet" : t(stateOf(app)).replace("…", "")));
  return [...new Set(states)].map((state) => `${states.filter((other) => other === state).length} ${state.toLowerCase()}`).join(", ");
}

async function status() {
  // It has to end, also when the dashboard hangs.
  const look = () => call<BoxInfo>("apps", undefined, AbortSignal.timeout(20_000)).catch(() => null);
  const first = await look();
  const isSure = !first || !Object.values(first.apps).some(isUnsure);
  const box = isSure ? first : await sleep(6000).then(look);
  return box ? statusOf(box) : withoutDashboard();
}

function statusOf(box: BoxInfo) {
  const { lastBackup, platform } = box;
  const notices = said(box);
  const isFine = !notices.some(isWrong);
  const about = showFacts([
    ["Apps", appsIn(box) || "none yet"],
    ...spaceIn(box),
    [t("usage.backup"), lastBackup == null ? null : formatWhen(lastBackup)],
    ["Version", platform?.version],
    ...healthOf(box),
  ]);
  const text = [isFine ? `${nameOfBox(box)} is fine.` : `${nameOfBox(box)} needs attention.`, ...notices.map((notice) => show(notice, timeOf(notice))), `${about}\n\nWhich app uses what, such as when the box is slow or full: erf usage\n${TIME_ZONE}`].join("\n\n");
  const apps = Object.fromEntries(Object.entries(box.apps).filter(([, { enabled, busy }]) => enabled || busy));
  return { text, json: { isFine, hasDashboard: true, ...box, systemDisk: systemDisk(), apps, notices } };
}

/** Undefined for what it can't tell: then the box itself is in trouble. */
const systemctl = (...args: string[]) => exec("systemctl", args, { timeout: 5000 }).then(({ stdout }) => stdout.trim(), () => undefined);

function versionNow() {
  try {
    return currentVersion();
  } catch {
    return null;
  }
}

/** What can be told without it, for why it is away. */
async function withoutDashboard() {
  const isBusy = existsSync(UPDATE) || existsSync(INFLIGHT);
  const isOn = (await systemctl("show", "--property=ActiveState", "--value", "erf-dashboard")) === "active";
  const units = JSON.parse((await systemctl("list-units", "--state=failed", "--output=json")) || "[]") as { unit: string }[];
  const failed = units.map(({ unit }) => unit).filter((unit) => unit !== "erf-dashboard.service");
  const notices: Said[] = [
    {
      level: "bad",
      title: isOn ? "The dashboard runs, but doesn’t answer" : "The dashboard doesn’t run",
      text: isBusy ? "The box is being changed or updated, so it may come back by itself in a few minutes." : "So this is only what can be told without it. Apps go on.",
      commands: [...(isBusy ? ["journalctl -fu erf-apply"] : []), "journalctl -u erf-dashboard -n 50", "systemctl restart erf-dashboard"],
    },
    ...failed.map((unit): Said => ({ level: "bad", title: `${unit} has failed`, text: "Its log says why.", commands: [`journalctl -u ${unit} -n 50`] })),
  ];
  const [version, disk] = [versionNow(), systemDisk()];
  const text = [`${boxNameOf({ hostName: hostname() })} needs attention.`, ...notices.map((notice) => show(notice)), showFacts([ofSystem(disk), ["Version", version]])].join("\n\n");
  return { text, json: { isFine: false, hasDashboard: false, hostName: hostname(), platform: { version }, systemDisk: disk, notices } };
}

// --- erf messages ---

async function list() {
  const box = await call<BoxInfo>("apps");
  const notices = said(box);
  const lines = notices.map((notice) => `${show(notice, timeOf(notice))}${notice.canDismiss ? `\n    erf messages hide ${notice.name}` : ""}`);
  return { text: lines.join("\n\n") || "There are no messages.", json: notices };
}

async function hide(_: Call, asked: string) {
  const notices = said(await call<BoxInfo>("apps"));
  const notice = notices.find(({ name }) => asked === name);
  if (!notice) throw new Error(`There is no message called ${asked}. All there are: erf messages`);
  if (!notice.canDismiss) throw new Error(`“${notice.title}” can’t be hidden: it goes once that is solved${notice.commands[0] ? `. See ${notice.commands[0]}` : ""}`);
  await call(`notices/${notice.id}/dismiss`, {});
  return { text: `Hidden for everyone: “${notice.title}”. It is back when it happens again.`, json: { ...notice, isHidden: true } };
}

export const STATUS: Command[] = [
  {
    name: "status",
    does: "show whether the box and its apps are fine; if not, what is wrong and which command helps",
    more: "Where to begin when something is wrong; it also works when the dashboard doesn’t. It ends with 0 as long as it could look: with --json, isFine says whether all is well.",
    examples: ["erf status", "erf status --json"],
    needsRoot: true,
    routes: ["GET apps"],
    run: status,
  },
  {
    name: "messages",
    does: "show the messages of the dashboard: what needs someone, and what is good to know",
    examples: ["erf messages"],
    routes: ["GET apps"],
    run: list,
  },
  {
    name: "messages hide",
    args: ["<message>"],
    does: "hide a message on all devices, by the name that `erf messages` shows",
    more: "Only what is good to know: what is wrong stays until it is solved.",
    examples: ["erf messages hide update-available"],
    routes: ["POST notices/:id/dismiss"],
    run: hide,
  },
];
