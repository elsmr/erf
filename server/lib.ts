import { execFile } from "node:child_process";
import * as fs from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

export const REQUESTS = "/run/erf/requests";
export const STATUS = "/var/lib/erf/apply";
export const INFLIGHT = "/var/lib/erf/inflight.json";

/** Written by compose.ts, downloaded by apply.ts. */
export type RealmImage = {
  image: string;
  /** Only when the app insists on one. */
  platform?: string;
  /** The service to build it from, instead of downloading it. */
  build?: string;
};

export const readJson = <T>(path: string): T => JSON.parse(fs.readFileSync(path, "utf8"));

/** Oldest first. */
export const jsonFiles = (dir: string) =>
  fs
    .readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .map((name) => join(dir, name))
    .map((path) => ({ path, mtime: fs.lstatSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0 }))
    .sort((a, b) => a.mtime - b.mtime)
    .map(({ path }) => path);

export const exec = promisify(execFile);

/** Polls until `problem` finds nothing; resolves to the last problem otherwise. */
export async function wait(problem: () => Promise<string | null>, seconds: number): Promise<string | null> {
  const deadline = performance.now() + seconds * 1000;
  for (;;) {
    const found = await problem();
    if (!found || performance.now() >= deadline) return found;
    await sleep(1000);
  }
}

export async function answers(port: number, path: string, timeout = 5000) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      redirect: "manual",
      signal: AbortSignal.timeout(timeout),
    });
    await response.body?.cancel();
    return response.status < 500;
  } catch {
    return false;
  }
}
