import { setTimeout as sleep } from "node:timers/promises";
import { asksOf, goneText, isBad, lacksHttps, needsOf, restartsWith, sizesOf, stateOf, stateText } from "@erf/contract/apps.ts";
import { nameIn } from "@erf/contract/request.ts";
import type { AppAccount, AppDetail, AppInfo, AppInput, BackupInfo, InputValues, SharedFolder } from "@erf/contract/request.ts";
import { formatBytes, formatDate, formatPart, makersVersion, t } from "@erf/contract/text.ts";
import { asJson, change, detailOf, findApp, type Found, nameOf, networkLines, offText, pageOf, readBox } from "./app.ts";
import { LOG } from "./apps-log.ts";
import { NETWORK } from "./apps-network.ts";
import { DEVICES, TILE } from "./apps-settings.ts";
import { SHELL } from "./apps-shell.ts";
import { VARIABLES } from "./apps-variables.ts";
import { ask, type Call, call, type Command, confirm, failureText, WrongUse } from "./command.ts";
import { askFor } from "./inputs.ts";

// --- how they are ---

function stateLine(app: AppInfo) {
  const { busy, failing, newer } = app;
  const progress = busy?.progress?.step === "download" ? t("step.downloading", { done: formatBytes(busy.progress.done) }) : busy?.progress && t(`step.${busy.progress.step}`);
  return [stateText(app), progress, failing?.length && failing.join(", "), newer && `version ${makersVersion(newer)} is available`].filter(Boolean).join(", ");
}

async function list({ flags }: Call) {
  const { box } = await readBox();
  const all = Object.entries(box.apps).toSorted(([, a], [, b]) => a.name.localeCompare(b.name));
  // Of a change that failed there is only one until someone hides it in the dashboard.
  const failed = new Map((box.notices ?? []).flatMap((notice) => (notice.kind === "change-failed" ? [[notice.app, notice]] : [])));
  const isHere = ([id, app]: [string, AppInfo]) => app.enabled || app.busy !== null || failed.has(id);
  const isWrong = ([id, app]: [string, AppInfo]) => isBad(app) || failed.get(id)?.level === "bad";
  const wrong = all.filter(isWrong);
  const [here, gone] = [all.filter((one) => isHere(one) && !isWrong(one)), all.filter((one) => !isHere(one) && !isWrong(one))];
  const left = gone.filter(([, { disk }]) => disk !== null);
  const width = Math.max(...wrong.concat(here).map(([id, app]) => nameOf(id, app).length));
  const row = ([id, app]: [string, AppInfo]) => [nameOf(id, app).padEnd(width), stateLine(app), app.running && pageOf(app, box)].filter(Boolean).join("  ");
  const rows = (apps: [string, AppInfo][]) =>
    apps.flatMap(([id, app]) => {
      const failure = failed.get(id);
      return [row([id, app]), ...(failure ? [`  ${failureText(id, failure, box)}`] : []), ...(isBad(app) ? [`  What it writes: erf apps log ${id}`] : [])];
    });
  const section = (title: string, lines: string[]) => (lines.length > 0 ? [`${title}:\n${lines.map((line) => `  ${line}`).join("\n")}`] : []);
  const text = [
    ...section("Something is wrong with", rows(wrong)),
    ...section(wrong.length > 0 ? "The others on this box" : "On this box", rows(here)),
    ...section(t("space.left"), left.map(([id, app]) => `${nameOf(id, app)}  ${formatBytes(app.disk!)}`)),
    ...(flags.all ? section("To install", gone.map(([id, app]) => `${nameOf(id, app)}  ${app.description}`)) : []),
    ...(wrong.length + here.length === 0 ? ["No apps are installed."] : []),
    ...(flags.all || gone.length === 0 ? [] : [`${gone.length} more can be installed. To see them: erf apps --all`]),
  ];
  return { text: text.join("\n\n"), json: box.apps };
}

const versionLines = ({ app, box, boxName }: Found, { version, update, links }: AppDetail) => {
  if (!update) return [];
  const isSame = version !== undefined && makersVersion(version) === makersVersion(update.version);
  const names = { app: app.name, box: boxName };
  const asks = asksOf(update.asks, app, box, boxName);
  return [
    `${isSame ? `${t("update.same", names)}. ${t("update.same.text", names)}` : `${t("update.available", { ...names, version: makersVersion(update.version) })}.`} ${t("update.since", { date: formatDate(Date.parse(`${update.date}T12:00`) / 1000) })}`,
    ...(links?.releases && !isSame ? [`${t("update.new")}: ${links.releases}`] : []),
    ...(asks.length > 0 ? [`${t("update.asks")}:`, ...asks.map(({ title, text }) => `  ${[title, text].filter(Boolean).join(". ")}`)] : []),
  ];
};

async function show(_: Call, asked: string) {
  const found = await findApp(asked);
  const { id, app, box } = found;
  const detail = await detailOf(found);
  const { version, links, dataDir } = detail;
  const uses = [app.cpu !== null && `${formatPart(app.cpu)} of the processor`, sizesOf({ memory: app.memory ?? undefined, disk: app.disk ?? undefined })].filter(Boolean).join(", ");
  const page = pageOf(app, box);
  const text = [
    `${nameOf(id, app)}: ${t(stateOf(app))}${app.failing?.length ? ` (${app.failing.join(", ")})` : ""}`,
    ...(app.failure ? [failureText(id, app.failure, box)] : []),
    app.description,
    ...versionLines(found, detail),
    "",
    ...(page ? [`${t("tech.address")}: ${page}`] : []),
    ...(app.ports ?? []).map(({ name, port, type }) => `${name}: ${type === "api" ? "http://" : ""}${box.hostName}.local:${port}`),
    ...(detail.network?.forApps ? [`${t("app.forApps")}: ${detail.network.forApps.join(", ")}`] : []),
    ...(version ? [`${t("tech.version")}: ${makersVersion(version)}`] : []),
    ...networkLines(found, detail, !app.enabled),
    ...(app.enabled ? [] : needsOf(app) ? [`${t("needs.title")}: ${needsOf(app)}`] : []),
    ...(uses ? [`Uses: ${uses}`] : []),
    ...(app.disk === null ? [] : [`${t("tech.data")}: ${dataDir}`]),
    ...(detail.inputs ? [`${t("input.title")}: erf inputs ${id}`] : []),
    ...(detail.variables ? [`${t("variables.title")}: erf apps variables ${id}`] : []),
    ...(detail.canHaveDevices ? [`${t("given.title")}: erf apps devices ${id}`] : []),
    ...(app.account ? [`Its first account: erf apps account ${id}`] : []),
    ...(["website", "docs"] as const).flatMap((kind) => (links?.[kind] ? [`${t(`app.${kind}`)}: ${links[kind]}`] : [])),
  ];
  return { text: text.join("\n"), json: { ...asJson(found), detail } };
}

// --- changing them ---

/** What comes after something else would work with how the app is then. */
function refuseBusy({ app }: Found) {
  if (app.busy) throw new Error(`${app.name} is busy: ${t(stateOf(app))} Try again when that is done: erf apps`);
}

/** Once it is known whether it answers, with what there is to say then. Throws when it doesn't. */
async function whenUp(found: Found, text: string) {
  const up = await untilKnown(found.id);
  const more = `What it writes: erf apps log ${found.id}`;
  if (up.app.failing) throw new Error(`${text}, but a part doesn't work: ${up.app.failing.join(", ")}. ${more}`);
  if (up.app.healthy === false) throw new Error(`${text}, but it doesn't answer. ${more}`);
  const page = pageOf(up.app, up.box);
  return { found: up, text: `${text}${up.app.healthy === null ? ", but nobody knows yet whether it answers: erf apps" : page ? `, at ${page}` : ""}` };
}
async function untilKnown(id: string, left = 30): Promise<Found> {
  const found = await findApp(id);
  if (!found.app.running || found.app.healthy !== null || left === 0) return found;
  await sleep(1000);
  return untilKnown(id, left - 1);
}

function beforeInstalling(found: Found, detail: AppDetail) {
  const { app, box, boxName } = found;
  const { needs = {} } = app;
  const { memoryFree, diskFree } = box.capacity ?? {};
  const isShort = (needs.memory ?? 0) > (memoryFree ?? Infinity) || (needs.disk ?? 0) > (diskFree ?? Infinity);
  const free = sizesOf({ memory: memoryFree, disk: diskFree });
  return [
    `${app.name}: ${app.description}`,
    ...(app.isOwn ? [t("before.own")] : []),
    ...(app.signIn ? [t("before.signIn", { box: boxName })] : []),
    ...(needsOf(app) ? [`${t("needs.title")}: ${needsOf(app)}.${free ? ` ${t("needs.free", { box: boxName, what: free })}.` : ""}${isShort ? ` ${t("needs.short", { app: app.name })}` : ""}`] : []),
    ...networkLines(found, detail, true),
  ].join("\n");
}

/** Lines such as API_KEY=abc. Never says what is in one: it can be a password. */
function readValues(text: string): InputValues {
  const lines = text.split(/\r?\n/).filter((line) => line.trim() !== "");
  if (lines.length === 0) throw new WrongUse("Nothing came in for --inputs, so nothing was changed. It takes lines NAME=value");
  const wrong = lines.findIndex((line) => !/^\w+=/.test(line));
  if (wrong !== -1) throw new WrongUse(`Line ${wrong + 1} of what came in is not NAME=value`);
  return Object.fromEntries(lines.map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1) || null]));
}

async function askAll([input, ...others]: AppInput[]): Promise<InputValues> {
  if (!input) return {};
  const value = await askFor(input);
  return { [input.id]: value || null, ...(await askAll(others)) };
}

async function install(given: Call, asked: string) {
  const found = await findApp(asked);
  const { id, app } = found;
  refuseBusy(found);
  if (app.enabled) return { text: `${app.name} is installed already.`, json: asJson(found) };
  if (lacksHttps(app)) throw new Error(`${t("app.needsHttps", { app: app.name })}: first give the box an address: erf address on <domain>`);
  const detail = await detailOf(found);
  const missing = (detail.inputs ?? []).filter((input) => input.required && input.default === null && !input.isSet);
  if (given.flags.inputs && process.stdin.isTTY) throw new WrongUse(`--inputs is for a file or a pipe: erf apps install ${id} --inputs < settings.txt`);
  if (missing.length > 0 && !given.flags.inputs && !process.stdin.isTTY) {
    throw new WrongUse(`${app.name} needs ${missing.map((input) => `${input.id} (${input.name})`).join(", ")}. Give each as a line NAME=value: erf apps install ${id} --yes --inputs < settings.txt`);
  }
  given.say(beforeInstalling(found, detail));
  await confirm(given, `This installs ${app.name}, with what is above`);
  const inputs = given.flags.inputs ? readValues(await ask("")) : await askAll(missing);
  const done = await change(given, found, "install", { inputs }, `Installing ${app.name}. That can take a few minutes, and goes on when you leave.`);
  const { found: up, text } = await whenUp(done, `${app.name} is installed`);
  const first = up.app.account ? `The account that the box made in it: erf apps account ${id}` : up.app.signIn ? t("before.signIn", { box: up.boxName }) : t("installing.first", { app: app.name });
  const others = detail.inputs ? [`What else it can use: erf inputs ${id}`] : [];
  return { text: [`${text}.`, first, ...others].join("\n"), json: asJson(up) };
}

async function remove(given: Call, asked: string) {
  const found = await findApp(asked);
  const { id, app, box, boxName } = found;
  refuseBusy(found);
  if (!app.enabled) return { text: `${app.name} is not installed.`, json: asJson(found) };
  const used = ((await detailOf(found)).sharing?.folders ?? []).flatMap(({ now }) => (now ? [now] : []));
  const folders = used.length > 0 ? await call<SharedFolder[]>("folders") : [];
  const shared = Object.fromEntries(folders.map((folder) => [folder.id, folder]));
  const others = restartsWith(id, folders, box);
  const names = { app: app.name, box: boxName };
  const stays = app.disk === null ? t("remove.text", names) : t("remove.textSize", { ...names, size: formatBytes(app.disk) });
  const ends = used.length > 0 ? ` ${t("remove.folders", { folders: [...new Set(used.map((access) => nameIn(access, shared)))].join(", ") })}${others.length > 0 ? ` ${t("take.others", { apps: others.join(", ") })}` : ""}` : "";
  await confirm(given, `This removes ${app.name}. ${stays}${ends}`);
  const done = await change(given, found, "remove", {}, `Removing ${app.name}.`);
  return { text: `${app.name} is removed. ${stays}\nTo delete that as well: erf apps delete-data ${id}`, json: asJson(done) };
}

async function deleteData(given: Call, asked: string) {
  const found = await findApp(asked);
  const { id, app, boxName } = found;
  refuseBusy(found);
  if (app.enabled) throw new Error(`First remove ${app.name}: erf apps remove ${id}`);
  if (!app.canDeleteData) return { text: `${app.name} has no data here.`, json: asJson(found) };
  await confirm(given, goneText([id, app], boxName, await call<BackupInfo>("backups")), id);
  const done = await change(given, found, "delete-data", {}, `Deleting the data of ${app.name}.`);
  return { text: `The data of ${app.name} is gone.`, json: asJson(done) };
}

async function start(given: Call, asked: string) {
  const found = await findApp(asked);
  const done = await change(given, found, "start", {}, `Starting ${found.app.name}.`);
  if (done.app.waitsForDrives) return { text: offText(done), json: asJson(done) };
  const { found: up, text } = await whenUp(done, `${found.app.name} runs`);
  return { text: `${text}.`, json: asJson(up) };
}

async function stop(given: Call, asked: string) {
  const found = await findApp(asked);
  const done = await change(given, found, "stop", {}, `Stopping ${found.app.name}.`);
  return { text: `${found.app.name} is stopped. It stays off until someone starts it: erf apps start ${found.id}`, json: asJson(done) };
}

async function restart(given: Call, asked: string) {
  const found = await findApp(asked);
  const { app } = found;
  if (app.enabled && !app.running) throw new Error(offText(found));
  const done = await change(given, found, "restart", {}, `Restarting ${app.name}.`);
  const { found: up, text } = await whenUp(done, `${app.name} has restarted`);
  return { text: `${text}.`, json: asJson(up) };
}

async function update(given: Call, asked: string) {
  const found = await findApp(asked);
  const { app, box, boxName } = found;
  refuseBusy(found);
  const detail = await detailOf(found);
  if (!app.enabled) throw new Error(`${app.name} is not installed.`);
  if (!detail.update) return { text: `There is nothing newer for ${app.name}.`, json: asJson(found) };
  given.say(versionLines(found, detail).join("\n"));
  if (asksOf(detail.update.asks, app, box, boxName).length > 0) await confirm(given, `With this version ${app.name} gets what is above as well`);
  const done = await change(given, found, "update", { version: detail.update.version }, `${t("update.doing", { app: app.name })}. ${t("update.doing.text")}`);
  const text = `${t("update.done", { app: app.name })}, to version ${makersVersion(detail.update.version)}`;
  // One that was off stays off.
  if (!done.app.running) return { text: `${text}. ${done.app.waitsForDrives ? offText(done) : "It is stopped, as before."}`, json: asJson(done) };
  const up = await whenUp(done, text);
  return { text: `${up.text}.`, json: asJson(up.found) };
}

async function account(_: Call, asked: string) {
  const { id, app } = await findApp(asked);
  const made = await call<AppAccount>(`apps/${id}/account`, {});
  const lines = [made.name && `${t("app.account.name")}: ${made.name}`, `${t("app.account.password")}: ${made.password}`, made.key && `${t("app.account.key")}: ${made.key}`];
  return { text: [`As the box made it; someone can have changed it in ${app.name} since.`, ...lines.filter(Boolean)].join("\n"), json: made };
}

const YES = { yes: "don't ask" };

export const APPS: Command[] = [
  {
    name: "apps",
    options: { all: "also those that can be installed" },
    does: "show the apps and how they are, what is wrong first",
    more: "An app goes by its name, or by what is behind that in brackets.",
    examples: ["erf apps", "erf apps --all"],
    routes: ["GET apps"],
    run: list,
  },
  {
    name: "apps show",
    args: ["<app>"],
    does: "show all about one app: its address, its version, who can open it and what it can reach",
    more: "Also of one that is not installed.",
    examples: ["erf apps show immich"],
    routes: ["GET apps/:id"],
    run: show,
  },
  {
    name: "apps install",
    args: ["<app>"],
    options: { ...YES, inputs: "what it asks for comes in as lines NAME=value" },
    does: "install an app, after showing what it gets",
    more: "To change what it can reach before that: erf apps network. To let it use a shared folder after that: erf folder give.",
    examples: ["erf apps install immich", "erf apps install immich --yes", "erf apps install karakeep --yes --inputs < settings.txt"],
    asks: "yes, without --yes; and for what the app can't do without, such as a password",
    routes: ["POST apps/:id/install"],
    run: install,
  },
  {
    name: "apps remove",
    args: ["<app>"],
    options: YES,
    does: "remove an app, and keep its data",
    examples: ["erf apps remove immich"],
    asks: "yes, without --yes",
    routes: ["POST apps/:id/remove"],
    run: remove,
  },
  {
    name: "apps delete-data",
    args: ["<app>"],
    options: YES,
    does: "delete what a removed app left behind: its settings, accounts and files",
    examples: ["erf apps delete-data immich"],
    asks: "its name, without --yes",
    isFinal: true,
    routes: ["POST apps/:id/delete-data"],
    run: deleteData,
  },
  { name: "apps start", args: ["<app>"], does: "start an app that is stopped", examples: ["erf apps start immich"], routes: ["POST apps/:id/start"], run: start },
  { name: "apps stop", args: ["<app>"], does: "stop an app; it stays off, also when the box restarts", examples: ["erf apps stop immich"], routes: ["POST apps/:id/stop"], run: stop },
  { name: "apps restart", args: ["<app>"], does: "restart an app, such as one that doesn't answer", examples: ["erf apps restart immich"], routes: ["POST apps/:id/restart"], run: restart },
  ...LOG,
  ...SHELL,
  {
    name: "apps update",
    args: ["<app>"],
    options: YES,
    does: "install the newest version of an app; asks first if that wants to reach more",
    more: "It is undone if the app doesn't work with it. Which apps have a newer version: erf apps. What changes: erf apps show.",
    examples: ["erf apps update immich"],
    asks: "yes if the new version asks for more, without --yes",
    routes: ["POST apps/:id/update"],
    run: update,
  },
  ...NETWORK,
  ...VARIABLES,
  ...DEVICES,
  {
    name: "apps account",
    args: ["<app>"],
    does: "show the name and password of the first account, which the box made in the app",
    more: "This shows the password.",
    examples: ["erf apps account immich"],
    routes: ["POST apps/:id/account"],
    run: account,
  },
  ...TILE,
];
