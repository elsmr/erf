// app.toml of the box's own apps, which can be from anyone: only ever data here.

import * as fs from "node:fs";
import { join } from "node:path";

export type Uids = Record<string, number>;
type Asks = { app: string; /** The uid that it has files of, or that its file asks for. */ wish?: number };

const UIDS = { min: 31000, max: 59999 };
/** The catalog has those below 50000, and people were told to start there for their own apps. */
const GIVEN = { min: 55000, max: 59999 };
const MAX_SIZE = 2 ** 16;

export const isUid = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= UIDS.min && (value as number) <= UIDS.max;
const isId = (name: string) => /^[a-z0-9]+$/.test(name) && name !== "realms";

/** Someone can have written state.json by hand. */
export const uidsIn = (state: { uids?: unknown }): Uids =>
  Object.fromEntries(Object.entries(state.uids && typeof state.uids === "object" ? state.uids : {}).filter((entry): entry is [string, number] => isId(entry[0]) && isUid(entry[1])));

/** Null for a link, which could lead anywhere, and for one that is too big. */
export function readSmall(path: string): string | null {
  const stat = fs.lstatSync(path, { throwIfNoEntry: false });
  return stat?.isFile() && stat.size <= MAX_SIZE ? fs.readFileSync(path, "utf8") : null;
}

/** Without a parser: root does this, also for a file that is broken. */
export function wishIn(text: string): number | undefined {
  const uid = Number(/^[ \t]*uid[ \t]*=[ \t]*(\d+)[ \t]*(#.*)?\r?$/m.exec(text.split(/^[ \t]*\[/m)[0]!)?.[1]);
  return isUid(uid) ? uid : undefined;
}

export function ownApps(repo: string): Asks[] {
  const dir = join(repo, "apps");
  const folders = fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory() && isId(entry.name)) : [];
  return folders.map(({ name }) => ({ app: name, wish: wishIn(readSmall(join(dir, name, "app.toml")) ?? "") })).toSorted((a, b) => (a.app < b.app ? -1 : 1));
}

/**
 * `given`, with a uid for each of `apps` that isn't in it: what it asks for, or one that nobody has. Who comes first goes
 * first. They stay for ever, also when the app goes: what is left of its files must not become another app's.
 */
export function withUids(given: Uids, apps: Asks[], taken: number[]): Uids {
  const wishes = apps.flatMap(({ wish }) => wish ?? []);
  return apps.reduce<Uids>((uids, { app, wish }) => {
    if (Object.hasOwn(uids, app)) return uids;
    const used = [...Object.values(uids), ...taken];
    const free = () => Array.from({ length: GIVEN.max - GIVEN.min + 1 }, (_, n) => GIVEN.min + n).find((uid) => !used.includes(uid) && !wishes.includes(uid));
    const uid = wish !== undefined && !used.includes(wish) ? wish : free();
    return uid === undefined ? uids : { ...uids, [app]: uid };
  }, given);
}
