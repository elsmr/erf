import { isDeepStrictEqual } from "node:util";
import type { Access, AppDetail, BackupInfo, BoxInfo, SharedFolder } from "@erf/contract/request.ts";
import { type Call, call, type Command, confirm, untilDone } from "./command.ts";

const NOT_DONE = "The box did not do it: journalctl -u erf-apply says why.";

const listFolders = () => call<SharedFolder[]>("folders");

/** By its name, or its id when there are two of that name. */
async function findFolder(asked: string) {
  const found = (await listFolders()).filter(({ id, name }) => id === asked || name.toLowerCase() === asked.toLowerCase());
  if (found.length > 1) throw new Error(`There are ${found.length} called ${asked}. Say which: ${found.map(({ id }) => id).join(" or ")}`);
  if (!found[0]) throw new Error(`There is no shared folder called ${asked}`);
  return found[0];
}

const CAN = { read: "can read", change: "can read and change" };

async function list() {
  const folders = await listFolders();
  const lines = folders.flatMap(({ id, name, limit, used, uses, busy, failure }) => [
    `${name}  (${id}, ${used === null ? "" : `${Math.ceil(used / 1e6)} MB of `}at most ${limit}${busy ? `, busy: ${busy}` : ""})${failure ? `  ! ${failure}` : ""}`,
    ...uses.map(({ app, folder, inside, can }) => `  ${app} ${CAN[can]}${inside ? `, only ${inside}` : ""}: as its ${folder}`),
  ]);
  return { text: lines.join("\n") || "There are no shared folders. To make one: erf folder add <name>", json: folders };
}

async function add(_: Call, name: string, limit?: string) {
  const { id } = await call<{ id: string }>("folders/add", { name, limit });
  const find = async () => (await listFolders()).find((one) => one.id === id);
  await untilDone(async () => {
    const made = await find();
    return made?.busy ? undefined : made ? made.failure : "it could not be made";
  });
  return { text: `${name} is there. To let an app use it: erf folder give <app> <its folder> "${name}" read|change`, json: await find() };
}

async function changeAccess({ say }: Call, app: string, folder: string, access: Access | null) {
  const since = Date.now() / 1000 - 1;
  await call(`apps/${app}/folders`, { [folder]: access });
  say(`${app} stops for this, and starts again when it is done. That can take a few minutes.`);
  await untilDone(async () => {
    const { busy, failure } = (await call<BoxInfo>("apps")).apps[app]!;
    return busy ? undefined : failure && failure.time >= since ? `${app}: ${failure.reason}` : null;
  });
  const now = (await call<AppDetail>(`apps/${app}`)).sharing?.folders.find(({ path }) => path === folder);
  if (!isDeepStrictEqual(now?.now ?? null, access)) throw new Error(NOT_DONE);
  return { text: "Done.", json: now };
}

async function give(call: Call, app: string, folder: string, shared: string, can: string) {
  const [name = "", ...inside] = shared.split("/");
  return changeAccess(call, app, folder, { use: [(await findFolder(name)).id, ...inside].join("/"), can: can as Access["can"] });
}

async function backup({ say }: Call, asked: string, wanted: string) {
  const { id, name } = await findFolder(asked);
  if (wanted === "off") say(`What is in ${name} will only be on this box from then on.`);
  await call(`backups/folders/${id}/${wanted}`, { understood: true });
  const find = async () => (await call<BackupInfo>("backups")).folders[id]!;
  await untilDone(async () => {
    const { busy, on } = await find();
    return busy ? undefined : on === (wanted === "on") ? null : NOT_DONE;
  });
  return { text: "Done.", json: await find() };
}

async function remove(given: Call, asked: string) {
  const { id, name, uses } = await findFolder(asked);
  // With apps that use it, the box refuses and says which.
  if (uses.length === 0) {
    const { backups = [] } = (await call<BackupInfo>("backups")).folders[id] ?? {};
    const left = backups.length > 0 ? "Only what is in the backups by now stays" : "No backup has them";
    await confirm(given, name, `All files in ${name} go with it, for good. ${left}`);
  }
  await call(`folders/${id}/remove`, { understood: uses.length === 0 });
  await untilDone(async () => {
    const left = (await listFolders()).find((one) => one.id === id);
    return left?.busy ? undefined : (left?.failure ?? null);
  });
  return { text: `${name} is gone, with its files.`, json: { name, removed: true } };
}

export const FOLDER: Command[] = [
  { name: "folder", does: "the shared folders, and which app can do what in them", examples: ["erf folder"], routes: ["GET folders"], run: list },
  {
    name: "folder add",
    args: ["<name>", "[limit]"],
    does: "a new one, with a limit such as 500G or 50%",
    examples: ["erf folder add Films", "erf folder add Films 500G"],
    routes: ["POST folders/add"],
    run: add,
  },
  {
    name: "folder give",
    args: ["<app>", "<its folder>", "<shared folder>[/<folder inside>]", "read|change"],
    does: "let an app use one, in the place of a folder of its own",
    examples: ["erf folder give jellyfin media Films read", "erf folder give immich photos Photos/Kids change"],
    routes: ["POST apps/:id/folders"],
    run: give,
  },
  {
    name: "folder take",
    args: ["<app>", "<its folder>"],
    does: "the app stops first; if it doesn't work without, it stays stopped",
    examples: ["erf folder take jellyfin media"],
    routes: ["POST apps/:id/folders"],
    run: (call, app: string, folder: string) => changeAccess(call, app, folder, null),
  },
  {
    name: "folder backup",
    args: ["<shared folder>", "on|off"],
    does: "whether it goes into the backups",
    examples: ["erf folder backup Films on"],
    routes: ["POST backups/folders/:id/on", "POST backups/folders/:id/off"],
    run: backup,
  },
  {
    name: "folder remove",
    args: ["<shared folder>"],
    options: { yes: "don't ask" },
    does: "with all files in it, after asking",
    examples: ["erf folder remove Films"],
    asks: "its name, without --yes",
    isFinal: true,
    routes: ["POST folders/:id/remove"],
    run: remove,
  },
];
