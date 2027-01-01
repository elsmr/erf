import { isDeepStrictEqual } from "node:util";
import type { Access, AppDetail, BackupInfo, SharedFolder } from "@erf/contract/request.ts";
import { appName } from "@erf/contract/messages.ts";
import { formatBytes } from "@erf/contract/text.ts";
import { quoted } from "@erf/common/commands.ts";
import { findApp, type Found, readBox } from "./app.ts";
import { type Call, call, changeApp, type Command, confirm, isSame, untilDone } from "./command.ts";

const NOT_DONE = "The box did not do it: journalctl -u erf-apply says why.";

const listFolders = () => call<SharedFolder[]>("folders");

/** By its name, or its id when there are two of that name. */
async function findFolder(asked: string) {
  const found = (await listFolders()).filter(({ id, name }) => id === asked || isSame(name, asked));
  if (found.length > 1) throw new Error(`There are ${found.length} called ${asked}. Say which: ${found.map(({ id }) => id).join(" or ")}`);
  if (!found[0]) throw new Error(`There is no shared folder called ${asked}`);
  return found[0];
}

const CAN = { read: "can read", change: "can read and change" };

async function list() {
  const [folders, { box }] = await Promise.all([listFolders(), readBox()]);
  const lines = folders.flatMap(({ id, name, limit, used, uses, busy, failure, on }) => [
    `${name}  (${id}, ${on ? `on the drive ${on.name}${on.isHere ? "" : ", which is away"}` : `${used === null ? "" : `${formatBytes(used)} of `}at most ${limit}`}${busy ? `, busy: ${busy}` : ""})${failure ? `  ! ${failure}` : ""}`,
    ...uses.map(({ app, folder, folderName, inside, can }) => `  ${appName(box, app)} ${CAN[can]}${inside ? `, only ${inside}` : ""}: as its ${folderName ?? folder}`),
  ]);
  return { text: lines.join("\n") || "There are no shared folders. To make one: erf folders add <name>", json: folders };
}

async function add({ values: { limit } }: Call, name: string) {
  const { id } = await call<{ id: string }>("folders/add", { name, limit });
  const find = async () => (await listFolders()).find((one) => one.id === id);
  await untilDone(async () => {
    const made = await find();
    return made?.busy ? undefined : made ? made.failure : "it could not be made";
  });
  return { text: `${name} is there. To let an app use it: erf folders share ${quoted(name)} --app <app> --as <its folder>`, json: await find() };
}

/** `as`: a folder of the app, by its path or its name. `shared`: as people know it. */
async function changeAccess(given: Call, { id, app: { name } }: Found, as: string, access: Access | null, shared: string) {
  const foldersNow = async () => (await call<AppDetail>(`apps/${id}`)).sharing?.folders ?? [];
  const path = (await foldersNow()).find((one) => one.path === as || (one.name && isSame(one.name, as)))?.path ?? as;
  await changeApp(given, id, "folders", { [path]: access }, `${name} stops for this, and starts again when it is done. That can take a few minutes.`);
  const now = (await foldersNow()).find((one) => one.path === path);
  if (!isDeepStrictEqual(now?.now ?? null, access)) throw new Error(NOT_DONE);
  const its = now?.name ?? path;
  const text = access ? `${name} ${CAN[access.can]} ${shared}, as its ${its}.` : `${name} doesn't use ${shared} as its ${its} any more, and has its own again.`;
  return { text, json: now };
}

async function share(given: Call, asked: string) {
  const [name = "", ...inside] = asked.split("/");
  const shared = await findFolder(name);
  const access: Access = { use: [shared.id, ...inside].join("/"), can: given.flags["read-only"] ? "read" : "change" };
  return changeAccess(given, await findApp(given.values.app!), given.values.as!, access, [shared.name, ...inside].join("/"));
}

async function unshare(given: Call, asked: string) {
  const { name, uses } = await findFolder(asked.split("/")[0]!);
  const found = await findApp(given.values.app!);
  const as = given.values.as!;
  const use = uses.find(({ app, folder, folderName }) => app === found.id && (folder === as || (folderName && isSame(folderName, as))));
  if (!use) throw new Error(`${found.app.name} doesn't use ${name} as its ${as}. What uses it: erf folders`);
  return changeAccess(given, found, use.folder, null, name);
}

async function remove(given: Call, asked: string) {
  const { id, name, uses, on } = await findFolder(asked);
  // With apps that use it, the box refuses and says which.
  if (uses.length === 0 && !on) {
    const { backups = [] } = (await call<BackupInfo>("backups")).folders[id] ?? {};
    const left = backups.length > 0 ? "Only what is in the backups by now stays" : "No backup has them";
    await confirm(given, `All files in ${name} go with it, for good. ${left}`, name);
  }
  await call(`folders/${id}/remove`, { understood: uses.length === 0 && !on });
  await untilDone(async () => {
    const left = (await listFolders()).find((one) => one.id === id);
    return left?.busy ? undefined : (left?.failure ?? null);
  });
  return { text: on ? `${name} is not shared any more. Its files are still on the drive ${on.name}.` : `${name} is gone, with its files.`, json: { name, removed: true } };
}

export const FOLDERS: Command[] = [
  { name: "folders", does: "show the shared folders, and which app can do what in them", examples: ["erf folders"], routes: ["GET folders"], run: list },
  {
    name: "folders add",
    args: ["<name>"],
    options: { "limit <size>": "how big it can get, such as 500G or 50%" },
    does: "make a shared folder, for files that several apps use",
    examples: ["erf folders add Films", "erf folders add Films --limit 500G"],
    routes: ["POST folders/add"],
    run: add,
  },
  {
    name: "folders share",
    args: ["<folder>"],
    options: { "app <app>": "which app gets it", "as <its folder>": "the folder of the app that it takes the place of", "read-only": "the app can't change what is in it" },
    needs: ["app", "as"],
    does: "let an app use a shared folder, in the place of a folder of its own",
    more: "For only a part of it, put that behind its name: Photos/Kids. The folders of an app: erf apps show <app> --json.",
    examples: ["erf folders share Films --app jellyfin --as media --read-only", "erf folders share Photos/Kids --app immich --as library"],
    routes: ["POST apps/:id/folders"],
    run: share,
  },
  {
    name: "folders unshare",
    args: ["<folder>"],
    options: { "app <app>": "which app uses it", "as <its folder>": "the folder of the app that it is there" },
    needs: ["app", "as"],
    does: "take a shared folder away from an app; the app stops first, and stays stopped if it doesn't work without",
    examples: ["erf folders unshare Films --app jellyfin --as media"],
    routes: ["POST apps/:id/folders"],
    run: unshare,
  },
  {
    name: "folders remove",
    args: ["<folder>"],
    options: { yes: "don't ask" },
    does: "delete a shared folder with all files in it, after asking; those on a drive stay there",
    examples: ["erf folders remove Films"],
    asks: "its name, without --yes",
    isFinal: true,
    routes: ["POST folders/:id/remove"],
    run: remove,
  },
];
