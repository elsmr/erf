// What erf-apply does with the Docker of an app: download its images, look after its containers, throw it all away. How
// the app starts and stops is up to its units; see modules/realms.nix, and modules/vm.nix for a virtual machine, which has one
// image and no containers.

import * as fs from "node:fs";
import { join } from "node:path";
import type { InputSpec } from "@erf/contract/request.ts";
import { PUSHED } from "@erf/common/app-file.ts";
import { Failed, jsonFiles, readJson, REQUESTS, run, stepFailed, UPDATE, wait } from "@erf/common/lib.ts";

/** An app, as in /etc/erf/apply.json. */
export type App = {
  target: string;
  slice: string;
  login: { registry: string; username: string; passwordFile: string } | null;
  /** Missing for one without a page, as `path`. */
  port?: number;
  path?: string;
  uid: number;
  dataDir: string;
  realmDir: string;
  /** What its Docker, and nothing else of it, talks to the network as; see egress.nix. */
  engineGid: number;
  inputs: Record<string, InputSpec>;
  /** Whether people could sign in to it with their account of the box. */
  canSignIn: boolean;
  /** As in app.toml: names in `secretsFile`, and what people sign in with. */
  account: { name: string; password: string; key: string | null } | null;
  /** Of root: what the box made for the app, and what people entered. */
  secretsFile: string;
  /** Output of compose.ts. */
  compose: string;
  /** For a virtual machine: its first disk, and what people gave it. */
  vm?: { image: { url: string; sha256: string }; devices: unknown };
  /** Only for an own app: the file in the box's repo that says which exact image each tag was. */
  pins?: string | null;
};
/** One in images.json, which compose.ts makes. */
export type Image = {
  image: string;
  /** Only when the app insists on one. */
  platform?: string;
};

export const TROUBLE = "something went wrong on the box; try again, or ask the person who set it up";
const NO_DOWNLOAD = "couldn't download the app";
// Of one image with all its tries. Apart from the start of an app: a slow connection must not make it impossible to install.
const DOWNLOAD_TIMEOUT = 3600;
// Seconds before each next try. Docker's own tries are milliseconds apart.
const RETRY_WAITS = [5, 15, 40];
// An engine that hangs must not hold up every other change.
const TIMEOUT = 120;

const engineOf = ({ uid, target, vm }: App) => (vm ? target.replace(/^erf-app-(.*)target$/, "erf-vm-$1service") : `user@${uid}.service`);

/** As the app's user. `config`: a directory with sign-ins. */
const docker = ({ uid }: App, args: string[], config = "/var/empty", timeout = TIMEOUT) =>
  run(
    "setpriv",
    ...[`--reuid=${uid}`, `--regid=${uid}`, "--clear-groups"],
    ...["env", `DOCKER_HOST=unix:///run/user/${uid}/docker.sock`, `DOCKER_CONFIG=${config}`],
    ...["timeout", String(timeout), "docker", ...args],
  );

async function startEngine(app: App) {
  // Without this systemd leaves out the one of a stopped app, whose containers may have to go. See modules/realms.nix.
  const asked = `/run/erf/engine-${app.uid}`;
  fs.writeFileSync(asked, "");
  const { ok, log } = await run("systemctl", "start", engineOf(app)).finally(() => fs.rmSync(asked, { force: true }));
  if (!ok) throw new Failed(TROUBLE, log);
}

/** Why compose.ts does not let it run, if so. Another version of erf may be stricter. */
export function refusal({ compose }: App) {
  const reason = join(compose, "refused");
  return fs.existsSync(reason) ? new Failed(fs.readFileSync(reason, "utf8").trim()) : null;
}

const imagesOf = (app: App) => readJson<Image[]>(join(app.compose, "images.json"));
const isPushed = ({ image }: Image) => image.startsWith(PUSHED);
/** The name of a pushed one has its own hash. Docker gives it a digest too, which would be one more to write down for each push. */
const isFixed = (one: Image) => one.image.includes("@") || isPushed(one);

/**
 * What `pins` says now. Not always what the app was built with. Empty for a tag: someone wants the newest of it. The file
 * can come with the app: nothing else that it says, or leads to, may get into the box's repo.
 */
export function pinsOf({ pins }: App): Record<string, string> {
  try {
    if (!pins || !fs.lstatSync(pins).isFile()) return {};
    return Object.fromEntries(Object.entries(readJson<Record<string, string>>(pins)).filter(([, pin]) => /^(sha256:[0-9a-f]{64})?$/.test(pin)));
  } catch {
    return {};
  }
}

/** Only until its disk is made of it. */
const vmImage = ({ realmDir }: App) => join(realmDir, "image");
const hasDisk = ({ dataDir }: App) => fs.existsSync(join(dataDir, "disk.raw"));

export async function missingImages(app: App): Promise<Image[]> {
  if (app.vm) return hasDisk(app) || fs.existsSync(vmImage(app)) ? [] : [{ image: app.vm.image.url }];
  await startEngine(app);
  const images = imagesOf(app);
  const pins = pinsOf(app);
  const present = await Promise.all(
    images.map(async (one) => pins[one.image] !== "" && (await docker(app, ["image", "inspect", "-f", "{{.Id}}", one.image])).ok),
  );
  return images.filter((_, index) => !present[index]);
}

/** Which exact ones it has of the images that can change. */
export async function digestsOf(app: App): Promise<Record<string, string>> {
  const found = await Promise.all(
    imagesOf(app)
      .filter((one) => !isFixed(one))
      .map(async ({ image }) => {
        const { log } = await docker(app, ["image", "inspect", "-f", "{{index .RepoDigests 0}}", image]);
        return [image, /@(sha256:[0-9a-f]{64})$/.exec(log)?.[1]] as const;
      }),
  );
  return Object.fromEntries(found.flatMap(([image, digest]) => (digest ? [[image, digest]] : [])));
}

function signIn({ registry, username, passwordFile }: NonNullable<App["login"]>) {
  if (!fs.existsSync(passwordFile)) {
    throw new Failed("this app needs a sign-in to download; ask the person who set up the box", `${passwordFile} is missing`);
  }
  const server = registry === "docker.io" ? "https://index.docker.io/v1/" : registry;
  const auth = Buffer.from(`${username}:${fs.readFileSync(passwordFile, "utf8").trim()}`).toString("base64");
  return { auths: { [server]: { auth } } };
}

/** A maker can clean up old images. */
const isGone = (log: string) => /manifest unknown|not found/i.test(log);
function imageGone({ pins }: App, tag: string, log: string) {
  const line = tag.length > 120 ? `${tag.slice(0, 120)}…` : tag;
  return new Failed(`the version of it that this box had is not on the internet any more. For the newest one, empty the line "${line}" in ${pins!.replace("/etc/nixos/", "")} and deploy that`, log);
}

const isBusy = (log: string) => /too ?many ?requests|retry-after:/i.test(log);
/** A connection that was open, or the next one after it, as Docker and curl say it. */
const isDropped = (log: string) => /(read|write) tcp |failed open: failed to do request|reset by peer|\bEOF\b|broken pipe|handshake timeout|curl: \((16|18|52|55|56|92)\)/i.test(log);
/** At first this can be a wrong name, or a box without internet: people should hear that at once. After a drop it may soon be over. */
const isAway = (log: string) =>
  /no such host|failure in name resolution|server misbehaving|network is unreachable|no route to host|connection refused|i\/o timeout|timeout awaiting|curl: \((6|7|28)\)/i.test(log);

function downloadFailed({ login }: App, log: string) {
  if (isBusy(log)) return new Failed("too many downloads at the moment; try again later", log);
  return login && /incorrect username or password|unauthorized|access to the resource is denied|forbidden|no basic auth/i.test(log)
    ? new Failed("the sign-in to download this app no longer works; ask the person who set up the box", log)
    : stepFailed(NO_DOWNLOAD, log);
}

/** Docker starts over with all of the image after a reset, whatever it had; curl goes on where it was. */
async function insist(attempt: (seconds: number) => ReturnType<typeof run>, [seconds, ...later] = RETRY_WAITS, end = performance.now() + DOWNLOAD_TIMEOUT * 1000): ReturnType<typeof run> {
  const result = await attempt(Math.max(1, Math.ceil((end - performance.now()) / 1000)));
  const isAgain = later.length < RETRY_WAITS.length - 1;
  const canHelp = isBusy(result.log) || isDropped(result.log) || (isAgain && isAway(result.log));
  if (result.ok || !canHelp || seconds === undefined || performance.now() + seconds * 1000 > end) return result;
  // erf-apply does one thing at a time, so what people ask for in the meantime ends the waiting, and with it this download.
  const waited = await wait(async () => (jsonFiles(REQUESTS).length > 0 || fs.existsSync(UPDATE) ? null : "nothing asked"), seconds);
  return waited ? insist(attempt, later, end) : result;
}

const pull = (app: App, { image, platform }: Image, config: string) =>
  insist((seconds) => docker(app, ["pull", "--quiet", ...(platform ? ["--platform", platform] : []), image], config, seconds));

const online = ["element", "inet", "erf", "downloading"];

/** As the app's user, and with its rules: the address is what the app's file says, so it must not lead to something at home. */
async function downloadVm(app: App, { url, sha256 }: NonNullable<App["vm"]>["image"]): Promise<Failed | null> {
  const folders = await run("systemctl", "start", app.target.replace(/^erf-app-(.*)target$/, "erf-realm-$1service"));
  if (!folders.ok) throw stepFailed(TROUBLE, folders.log);
  const steps = 'curl -fsSL --globoff --proto =https --proto-redir =https --retry 3 -C - -o "$1.tmp" -- "$2" && echo "$3  $1.tmp" | sha256sum --check --quiet && sync "$1.tmp" && mv "$1.tmp" "$1"';
  try {
    await run("nft", "add", ...online, `{ ${app.engineGid} timeout ${DOWNLOAD_TIMEOUT}s }`);
    const asApp = (seconds: number, script: string) =>
      run("setpriv", `--reuid=${app.uid}`, `--regid=${app.engineGid}`, "--clear-groups", "timeout", String(seconds), "/bin/sh", "-c", script, "sh", vmImage(app), url, sha256);
    // Of an earlier download, which can have been another image.
    await asApp(TIMEOUT, 'rm -f "$1.tmp"');
    const { ok, log } = await insist((seconds) => asApp(seconds, steps));
    if (ok) return null;
    return /did NOT match/i.test(log) ? new Failed("what was downloaded is not what its maker published", log) : stepFailed(NO_DOWNLOAD, log);
  } finally {
    await run("nft", "delete", ...online, `{ ${app.engineGid} }`);
  }
}

/** Resolves to why it did not work; throws `Failed` when it could not even start. */
export async function download(app: App): Promise<Failed | null> {
  const refused = refusal(app);
  if (refused) return refused;
  const missing = await missingImages(app);
  if (missing.length === 0) return null;
  if (app.vm) return downloadVm(app, app.vm.image);
  if (missing.some(isPushed)) return new Failed("the box doesn't have the app itself any more, only its settings and data: push it again from the computer that it was made on");
  // Readable by the app, and only now: the sign-in never gets into its realm.
  const config = `/run/erf/auth-${app.uid}`;
  try {
    fs.rmSync(config, { recursive: true, force: true });
    fs.mkdirSync(config, { mode: 0o750 });
    fs.writeFileSync(join(config, "config.json"), JSON.stringify(app.login ? signIn(app.login) : {}), { mode: 0o640 });
    // Never its own: in a directory of its own it could put a link where root goes next.
    fs.chownSync(join(config, "config.json"), 0, app.uid);
    fs.chownSync(config, 0, app.uid);
    await run("nft", "add", ...online, `{ ${app.engineGid} timeout ${missing.length * DOWNLOAD_TIMEOUT}s }`);
    const pins = pinsOf(app);
    for (const { image, platform } of missing) {
      const tag = image.split("@")[0]!;
      const pin = pins[tag];
      const exact = pin && !isFixed({ image }) ? `${image}@${pin}` : image;
      const { ok, log } = await pull(app, { image: exact, platform }, config);
      if (!ok) return pin && exact.endsWith(`@${pin}`) && isGone(log) ? imageGone(app, tag, log) : downloadFailed(app, log);
      // So that it goes on with this one while a newer one is downloaded.
      if (pin) await docker(app, ["tag", exact, tag]);
    }
    return null;
  } finally {
    await run("nft", "delete", ...online, `{ ${app.engineGid} }`);
    fs.rmSync(config, { recursive: true, force: true });
  }
}

/** Frees what only the previous version used. Never before the new one is healthy: an undo should not need a download. */
export async function prune(app: App) {
  if (!app.vm) await docker(app, ["image", "prune", "--all", "--force"]);
  else if (hasDisk(app)) fs.rmSync(vmImage(app), { force: true });
}

/** A removed app keeps its data, not its images. */
export async function clear(app: App) {
  // A virtual machine that is not installed has no unit to stop.
  if (!(await run("systemctl", "stop", engineOf(app))).ok && !app.vm) return;
  // Recursive: an app can make subvolumes itself.
  if (fs.existsSync(app.realmDir)) await run("btrfs", "subvolume", "delete", "--recursive", app.realmDir);
}

/** Null when its Docker doesn't say. */
async function containersOf(app: App) {
  const { ok, log } = await docker(app, ["ps", "--all", "--quiet", "--no-trunc"]);
  return ok ? log.split("\n").filter((line) => /^[0-9a-f]{64}$/.test(line)) : null;
}

/** Resolves to whether none are left. */
async function removeContainers(app: App) {
  await startEngine(app);
  const containers = await containersOf(app);
  if (containers?.length) await docker(app, ["rm", "--force", ...containers]);
  return (await containersOf(app))?.length === 0;
}

/**
 * After an install that failed, or a download for an app that is stopped. The images stay, as a second try may be all it
 * takes; `withContainers`: Docker would start those again with the next one.
 */
export async function leave(app: App, withContainers: boolean) {
  if (withContainers && !app.vm) await removeContainers(app);
  await run("systemctl", "stop", engineOf(app));
}

/** With its Docker: the target does not wait for its containers, which may still write. */
export async function halt({ target, slice }: App) {
  // One by one: a removed app has no target, and then systemd would stop neither.
  await run("systemctl", "stop", target);
  const { log } = await run("systemctl", "stop", slice);
  const { log: state } = await run("systemctl", "show", "-p", "ActiveState", "--value", slice);
  if (state !== "inactive") throw new Failed("the app didn't stop", log);
}

/**
 * Halts it for good: Docker starts the containers that ran before by itself. When it can't remove them, for instance
 * because it doesn't start, all of its realm goes. The images in there can be downloaded again.
 */
export async function forget(app: App) {
  if (!app.vm && !(await removeContainers(app).catch(() => false))) {
    await clear(app);
    if (fs.existsSync(app.realmDir)) throw new Failed(TROUBLE, `can't remove the containers of ${app.realmDir}`);
  }
  await halt(app);
}

/** How often its containers were started again, of the one that needed it most. */
export async function restarts(app: App) {
  if (app.vm) return 0;
  const { ok, log } = await docker(app, ["ps", "--all", "--quiet"]);
  if (!ok || log === "") return 0;
  const counts = await docker(app, ["inspect", "--format", "{{.RestartCount}}", ...log.split("\n")]);
  return counts.ok ? Math.max(...counts.log.split("\n").map(Number)) : 0;
}
