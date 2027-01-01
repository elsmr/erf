import { execFile, spawn } from "node:child_process";
import * as fs from "node:fs";
import { connect } from "node:net";
import { basename, dirname, join } from "node:path";
import { text } from "node:stream/consumers";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

export const REQUESTS = "/run/erf/requests";
export const STATUS = "/var/lib/erf/apply";
export const INFLIGHT = "/var/lib/erf/inflight.json";
/** `version`, `url` and `narHash` of where to go, as in the index of releases: versions.ts. Or `app` and `files`, of `erf apps push`. Only root can write it. */
export const UPDATE = "/var/lib/erf/update";
/** What root found when it last looked for a new version: Found in updates.ts. */
export const FOUND = "/var/lib/erf/updates.json";
/** The list of apps from then: AppsFound in versions.ts. */
export const APPS_FOUND = "/var/lib/erf/apps-found.json";
/** What people can update, for the dashboard: AppUpdates in versions.ts. */
export const APP_UPDATES = "/var/lib/erf/app-updates.json";
/**
 * The dashboard asks root to look, or to install the newest, by making one of these. In the second is the version that the
 * page showed, only to compare: when that is not the newest any more, nothing is installed.
 */
export const LOOK_ASKED = `${REQUESTS}/look-for-updates`;
export const INSTALL_ASKED = `${REQUESTS}/install-newest`;

/**
 * A file for each app that someone stopped. Only root can change it, and systemd looks there before it starts anything of an
 * app: see modules/realms.nix.
 */
export const STOPPED_APPS = "/var/lib/erf/stopped";
/** A file for each app with a shared folder on a drive that is away, with the ids of those drives; see modules/drives.nix. */
const WAITING_APPS = "/run/erf-drives/waiting";

/** The box's network card and its virtual machines as one network, and that card in it: see modules/vm.nix. */
export const HOME_BRIDGE = "lan";
export const CARD = "cable";

/** The folders of an app that a shared one can take the place of, or of a folder in them. Null when compose.yml is refused. */
export function ownFolders({ compose, dataDir }: { compose: string; dataDir: string }): string[] | null {
  const file = join(compose, "directories");
  if (!fs.existsSync(file)) return null;
  const paths = fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => line.slice(line.indexOf(" ") + 1));
  return paths.map((path) => path.slice(dataDir.length + 1));
}

/** The API without signing in, for root: the directory is closed to everyone else. */
export const ADMIN_SOCKET = "/run/erf-dashboard/admin.sock";
/** Starts `erf-backup answer` for one request about the recovery code. Only the dashboard's user and root may open it. */
export const CODE_SOCKET = "/run/erf-recovery-code.sock";
/** Starts `erf-backup ask` for one request to restore something. */
export const RESTORE_SOCKET = "/run/erf-restore.sock";
/** For the dashboard: start, stop or look at an app, or write a line in the history. See erf-run in modules/apply.nix. */
export const RUN_SOCKET = "/run/erf-run.sock";
/** By app, the parts that don't work: of box/parts.ts, which writes it every minute. Gone when that is. */
export const FAILING = "/run/erf-parts/failing.json";
const FAILING_LASTS = 180_000;
/** Undefined when nothing is known. */
export const failingIn = (id: string): string[] | undefined =>
  Date.now() - (fs.statSync(FAILING, { throwIfNoEntry: false })?.mtimeMs ?? 0) < FAILING_LASTS ? readIfThere<Record<string, string[]>>(FAILING)?.[id] : undefined;
/** Of wifi-service.ts, for the dashboard and root. */
export const WIFI_SOCKET = "/run/erf-wifi/socket";
/** The same for root alone: what it asks for also closes the box's own network. */
export const WIFI_ROOT_SOCKET = "/run/erf-wifi/root";

export const readJson = <T>(path: string): T => JSON.parse(fs.readFileSync(path, "utf8"));

export function readIfThere<T>(path: string): T | null {
  try {
    return readJson<T>(path);
  } catch {
    return null;
  }
}

export function syncDir(path: string) {
  const dir = fs.openSync(path, "r");
  fs.fsyncSync(dir);
  fs.closeSync(dir);
}

/** Whole or not at all, also when the power goes out. */
export function write(path: string, value: unknown) {
  // Of this process: two can write the same file at once, and the last one counts.
  const tmp = join(dirname(path), `.${basename(path)}.${process.pid}.tmp`);
  // In a folder that someone else filled, this can be a link to elsewhere.
  fs.rmSync(tmp, { recursive: true, force: true });
  try {
    fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { flush: true, flag: "wx" });
    fs.renameSync(tmp, path);
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    throw error;
  }
  syncDir(dirname(path));
}

/** As timedatectl and NixOS link it. Null when nobody said one, which is UTC. */
export function timeZoneIn(root: string) {
  try {
    return fs.readlinkSync(join(root, "etc/localtime")).split("/zoneinfo/")[1] ?? null;
  } catch {
    return null;
  }
}

/** By someone, or because it waits for a drive. */
export const isStopped = (app: string) => isStoppedByHand(app) || drivesAwaited(app).length > 0;
export const isStoppedByHand = (app: string) => fs.existsSync(join(STOPPED_APPS, app));
export const drivesAwaited = (app: string) => {
  try {
    return fs.readFileSync(join(WAITING_APPS, app), "utf8").split("\n").filter(Boolean);
  } catch {
    return [];
  }
};
export function setStopped(app: string, stopped: boolean) {
  if (stopped) fs.writeFileSync(join(STOPPED_APPS, app), "");
  else fs.rmSync(join(STOPPED_APPS, app), { force: true });
  syncDir(STOPPED_APPS);
}

/** For the dashboard: one line to a socket behind which root answers what it may ask for. */
export function answerOver(path: string, line: string): Promise<string> {
  const socket = connect(path);
  socket.write(`${line}\n`);
  return text(socket);
}
export async function askOver(path: string, line: string) {
  if ((await answerOver(path, line)).trim() !== "done") throw new Error(`the box did not do it: ${line}`);
}

/** For what the unprivileged dashboard left for root: nothing about the file can be assumed. */
export function readSpooled(path: string, limit = 4096): { text: string; uid: number } {
  const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  const fd = fs.openSync(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
  try {
    const info = fs.fstatSync(fd);
    if (!info.isFile()) throw new Error("not a regular file");
    const buffer = Buffer.alloc(limit + 1);
    const size = fs.readSync(fd, buffer);
    if (size === buffer.length) throw new Error("request too large");
    return { text: buffer.toString("utf8", 0, size), uid: info.uid };
  } finally {
    fs.closeSync(fd);
  }
}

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

/** The share of a time limit that the box waits. Only the checks set it, where something is meant to fail. */
export const PATIENCE = Number(process.env.ERF_PATIENCE ?? 1);

/** Polls until `problem` finds nothing; resolves to the last problem otherwise. */
export async function wait(problem: () => Promise<string | null>, seconds: number): Promise<string | null> {
  const deadline = performance.now() + seconds * 1000;
  for (;;) {
    const found = await problem();
    if (!found || performance.now() >= deadline) return found;
    await sleep(1000);
  }
}

export async function answers(port: number, path: string, timeout = 5000, unix?: string) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      redirect: "manual",
      signal: AbortSignal.timeout(timeout),
      unix,
    } as RequestInit);
    await response.body?.cancel();
    return response.status < 500;
  } catch {
    return false;
  }
}

type Page = { target: string; /** Missing for an app without a page, as `path`. */ port?: number; path?: string };
/** By its page. Without one by its service, which gets active once Docker found every part healthy, and by those parts since. */
export async function works({ target, port, path = "/" }: Page) {
  if (port !== undefined) return answers(port, path);
  const isStarted = await exec("systemctl", ["is-active", "--quiet", target.replace(/target$/, "service")]).then(() => true, () => false);
  return isStarted && !failingIn(target.replace(/^erf-app-|\.target$/g, ""))?.length;
}

/** Echoes output to the journal; resolves to success and the last lines. */
export function run(command: string, ...args: string[]): Promise<{ ok: boolean; log: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    const chunks: string[] = [];
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding("utf8").on("data", (chunk: string) => {
        process.stdout.write(chunk);
        chunks.push(chunk);
      });
    }
    child.on("error", reject);
    child.on("close", (code) => {
      resolve({ ok: code === 0, log: chunks.join("").trimEnd().split("\n").slice(-40).join("\n") });
    });
  });
}

/** `message` is for the user, `log` for the admin. */
export class Failed extends Error {
  readonly log: string;
  constructor(reason: string, log = "") {
    super(reason);
    this.log = log.slice(-16_384);
  }
}

/** For logs of the box's own steps. An app that reports a full disk means its data, which removing apps doesn't free. */
export const stepFailed = (reason: string, log: string) =>
  new Failed(/no space left on device/i.test(log) ? "the box is full; remove an app you don't use" : reason, log);
