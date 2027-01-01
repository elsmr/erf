#!/usr/bin/env bun
// Publishes each version of an app in the catalog, in .github/workflows/apps.yml. Needs docker-compose, and cosign and nix but
// for `check`.
//
//   check <commit>             may the apps that changed since then be published as they are now?
//   plan <dir> [app version]   writes <dir>/next.json, the next list, if there is something new: the versions that it doesn't
//                              have yet, or this one withdrawn. With DRY=true also those that wait for a release of erf
//   publish <dir>              writes <dir>/apps.json: that list, signed
//   verify <dir>               is that what a box would accept?

import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { type AppIndex, APPS, type AppVersion, MAX_APPS_BYTES, openIndex, Refused, REPO } from "@erf/common/release.ts";
import { sign, signer } from "./release.ts";

/** In full: a tag named origin/releases would go before the branch. */
const PUBLISHED = "refs/remotes/origin/releases";
const LIST = "apps.json";

type Input = { kind: string; required?: boolean; default?: string };
type Manifest = {
  version: string;
  manifestVersion: number;
  uid: number;
  ports?: Record<string, { port: number; protocol?: string; type?: string }>;
  secrets?: Record<string, string>;
  inputs?: Record<string, Input>;
  devices?: Record<string, object>;
  hostNetwork?: object;
  settings?: Record<string, string>;
  signIn?: object;
  login?: { registry: string };
  leaveOut?: string[];
  mounts?: Record<string, string>;
  runtime?: string;
  vm?: { image: { url: string; sha256: string } };
};
/** A folder in the catalog, as git has it: a box downloads the same bytes. */
export type Folder = { id: string; files: { name: string; mode: string; hash: string }[] };
/** The digest that a tag has now, or null if there is no such tag. Throws when the registry doesn't say. */
export type Ask = (image: string) => Promise<string | null>;
/** Whether boxes with the newest erf can read that version of the manifest. Until it is released it may still change. */
type IsReleased = (manifestVersion: number) => boolean;
type Added = Omit<AppVersion, "narHash">;
export type Judged = { id: string; refused: string[]; unsure: string[]; waits?: string; added?: Added };

const run = (...args: string[]) => execFileSync("git", args, { maxBuffer: 256 * 1024 * 1024 });
const lines = (...args: string[]) => run(...args).toString().split("\n").filter(Boolean);
const sha256 = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

export function catalog(commit: string): Folder[] {
  const entries = run("ls-tree", "-r", "-z", commit, "--", "apps/").toString().split("\0").filter(Boolean);
  const files = entries.map((entry) => {
    const [, mode, hash, id, name] = /^(\d+) \w+ (\w+)\tapps\/([^/]+)\/?(.*)$/s.exec(entry)!;
    return { mode: mode!, hash: hash!, id: id!, name: name! };
  });
  // README.md and the schemas are next to the folders; anything but a plain file there is meant to look like one.
  const inFolders = files.filter(({ name, mode }) => name || mode !== "100644");
  return [...Map.groupBy(inFolders, ({ id }) => id)].map(([id, found]) => ({ id, files: found.map(({ name, mode, hash }) => ({ name, mode, hash })) }));
}

function misplaced({ id, files }: Folder): string[] {
  const allowed = ["app.toml", "compose.yml", "icon.svg", "icon.png"];
  return [
    !/^[a-z0-9]+$/.test(id) && "its folder has a name with more than a-z and 0-9",
    ...files.map(({ name, mode }) =>
      mode !== "100644" ? `${name || "its folder"} is a link, a program or another repo, not a plain file` : !allowed.includes(name) && `${name} is not a file that an app has`,
    ),
    !files.some(({ name }) => name === "app.toml") && "it has no app.toml",
  ].filter((reason) => typeof reason === "string");
}

/** What packages/box/compose.ts goes by, as in modules/realms.nix. */
export const policyOf = (id: string, source: string, { ports = {}, devices = {}, secrets = {}, inputs = {}, hostNetwork, settings = {}, signIn, leaveOut = [], mounts = {} }: Partial<Manifest>) => ({
  id,
  dataDir: `/data/apps/${id}`,
  source,
  hostNetwork: hostNetwork !== undefined,
  devices: Object.keys(devices),
  ports: Object.values(ports).flatMap(({ port, protocol = "tcp", type }) => (type === "dns" ? [`${port}/tcp`, `${port}/udp`] : [`${port}/${protocol}`])),
  made: Object.keys(secrets),
  entered: Object.keys(inputs).filter((name) => inputs[name]!.kind === "secret"),
  later: [...Object.keys(secrets), ...Object.keys(inputs), ...(signIn ? ["SIGN_IN_URL", "SIGN_IN_ID", "SIGN_IN_SECRET", "SIGN_IN_DOOR"] : [])],
  settings,
  leaveOut,
  mounts,
});

/** The first disk of a virtual machine, or null for an app that isn't one. Written as an image is, with what has to be in it. */
function diskOf(files: Map<string, Buffer>, { runtime = "compose", vm }: Manifest): string | null {
  if (runtime === "vm" && files.has("compose.yml")) throw new Refused("it is a virtual machine, and has a compose.yml");
  if (runtime !== "vm" && !files.has("compose.yml")) throw new Refused("it has no compose.yml");
  if (runtime === "vm" && !vm) throw new Refused("it is a virtual machine, and has no [vm]");
  return runtime === "vm" ? `${vm!.image.url}@sha256:${vm!.image.sha256}` : null;
}

/** The images that a box would run, or why it wouldn't: the same two steps as `resolve` in modules/realms.nix. */
function imagesOf(id: string, files: Map<string, Buffer>, manifest: Manifest): string[] {
  const dir = fs.mkdtempSync(join(tmpdir(), "erf-app-"));
  // Nothing of ours in the environment, and no include from the internet: a build on a box has neither.
  const env = { PATH: process.env.PATH, HOME: dir, COMPOSE_EXPERIMENTAL_GIT_REMOTE: "0", COMPOSE_EXPERIMENTAL_OCI_REMOTE: "0" };
  const step = (program: string, ...args: string[]) => {
    const { status, stdout, stderr, error, signal } = spawnSync(program, args, { cwd: dir, env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 60_000 });
    if (status === null) throw new Error(`${program} did not work: ${error?.message ?? signal}`);
    if (status !== 0) throw new Refused(stderr.trim().split("\n").at(-1));
    return stdout;
  };
  try {
    for (const [name, bytes] of files) fs.writeFileSync(join(dir, name), bytes);
    const resolved = step("docker-compose", "--project-name", id, "--project-directory", `/data/apps/${id}`, "-f", join(dir, "compose.yml"), "config", "--no-interpolate", "--format", "json");
    fs.writeFileSync(join(dir, "resolved.json"), resolved);
    const policy = policyOf(id, dir, manifest);
    fs.mkdirSync(join(dir, "out"));
    step(process.execPath, join(import.meta.dirname, "../box/compose.ts"), join(dir, "resolved.json"), JSON.stringify(policy), join(dir, "out"));
    const images = JSON.parse(fs.readFileSync(join(dir, "out", "images.json"), "utf8")) as { image: string }[];
    // A box writes down for an own app which one it was. In the catalog every box has the same.
    const loose = images.find(({ image }) => !image.includes("@"));
    if (loose) throw new Refused(`erf: ${id} can't be installed: it has an image that can change (${loose.image}); add its @sha256`);
    return [...new Set(images.map(({ image }) => image))].sort();
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
}

const PART = "[a-z0-9]+(?:[._-]+[a-z0-9]+)*";
const IMAGE = new RegExp(`^(?:([a-z0-9-]+(?:\\.[a-z0-9-]+)+(?::\\d+)?)/)?(${PART}(?:/${PART})*):(\\w[\\w.-]{0,127})@(sha256:[0-9a-f]{64})$`);
function parseImage(image: string) {
  const [, registry = "docker.io", name, tag, digest] = IMAGE.exec(image) ?? [];
  if (!name || !tag || !digest) return null;
  return { registry, name: registry === "docker.io" && !name.includes("/") ? `library/${name}` : name, tag, digest };
}
/** 9 and 17-alpine are whatever is the newest of those; 9.2.2, 17.12-alpine and 2026-12-01 are one version. */
const isExact = (tag: string) => /\d[._-]\d/.test(tag);

/** Of a virtual machine. Nobody asks for it here: the box checks what it downloads. */
const isDisk = (image: string) => image.startsWith("https://");

type Seen = Pick<Added, "app" | "version" | "uid" | "secrets" | "images">;

/** What is wrong with a version that is not in the list, going by the list alone. */
export function refusals({ app, version, uid, secrets, images }: Seen, list: Added[]): string[] {
  const [, maker] = /^([0-9A-Za-z][\w.+-]*)-([1-9]\d*)$/.exec(version) ?? [];
  if (!maker) return [`its version is ${version}, and not the maker's with our own number, such as 4.0.1-2`];
  const earlier = list.filter((one) => one.app === app);
  const numbers = earlier.map((one) => /^(.+)-(\d+)$/.exec(one.version)!).filter(([, one]) => one === maker);
  // Boxes had some apps from before the list, with a number that is higher than 1 by now.
  const next = earlier.length ? `${maker}-${Math.max(0, ...numbers.map(([, , number]) => Number(number))) + 1}` : version;
  const taken = list.find((one) => one.uid === uid && one.app !== app);
  const parsed = images.map((image) => ({ image, tag: parseImage(image)?.tag ?? "" }));
  return [
    version !== next &&
      (earlier.some((one) => one.version === version) ? `${version} is published already, and stays as it is: make this ${next}` : `its version is ${version}, and has to be ${next}`),
    ...parsed.map(({ image, tag }) => !isDisk(image) && !isExact(tag) && `its image ${image} has no exact tag, such as 9.2.2`),
    !parsed.some(({ image, tag }) => (isDisk(image) ? image.includes(maker) : tag.replace(/^v/, "") === maker)) && `none of its images has the tag ${maker}, as its version says`,
    !Number.isInteger(uid) && "it has no uid",
    earlier[0] && earlier[0].uid !== uid && `its uid was ${earlier[0].uid}, and never changes`,
    taken && `its uid is that of ${taken.app}`,
    ...(earlier[0]?.secrets ?? []).map((name) => !secrets.includes(name) && `the secret ${name} is gone, which its data needs`),
  ].filter((reason) => typeof reason === "string");
}

const mustBeEntered = (input?: Input) => input?.required === true && input.default === undefined;

/** What boxes that have the app would miss: nobody is asked anything at an update. */
function inputRefusals({ inputs = {}, secrets = {} }: Manifest, { inputs: before = {} }: Manifest): string[] {
  return [
    ...Object.keys(inputs)
      .filter((name) => mustBeEntered(inputs[name]) && !mustBeEntered(before[name]))
      .map((name) => `boxes that have it may have no ${name}: that input needs a default, or can't be required`),
    ...Object.keys(before)
      .filter((name) => before[name]!.kind === "secret" && inputs[name]?.kind !== "secret" && !Object.hasOwn(secrets, name))
      .map((name) => `the secret ${name} that people entered is gone`),
  ];
}

const newestOf = <T extends Added>(id: string, list: T[]) => list.find(({ app }) => app === id);
const parseManifest = (bytes: Buffer) => Bun.TOML.parse(bytes.toString()) as Manifest;
const reasonOf = (error: unknown) => (error as Error).message;

/** What people chose or gave for the version before, and an update can't ask them about again. */
function changeRefusals({ ports = {}, runtime = "compose", login }: Manifest, { ports: had = {}, runtime: was = "compose", login: gave }: Manifest): string[] {
  const renamed = Object.entries(had).filter(([name, { port }]) => ports[name]?.port !== port && Object.values(ports).some((one) => one.port === port));
  return [
    ...renamed.map(([name, { port }]) => `its port ${port} was called ${name}: what people chose for it goes by that name`),
    ...(runtime === was ? [] : [`it was ${was}, and now ${runtime}: a virtual machine is on the home network itself, whatever people chose`]),
    ...(gave && login && login.registry !== gave.registry ? [`boxes have a sign-in for ${gave.registry}, which ${login.registry} must not get`] : []),
  ];
}

export async function judge(folder: Folder, commit: string, list: Added[], ask: Ask, isReleased: IsReleased, now: Date): Promise<Judged> {
  const { id } = folder;
  const wrong = misplaced(folder);
  if (wrong.length) return { id, refused: wrong, unsure: [] };
  const contents = new Map(folder.files.map(({ name, hash }) => [name, run("cat-file", "blob", hash)]));
  const files = Object.fromEntries([...contents].map(([name, bytes]) => [name, sha256(bytes)]));
  const newest = newestOf(id, list);
  if (isDeepStrictEqual(files, newest?.files)) return { id, refused: [], unsure: [] };
  try {
    const manifest = parseManifest(contents.get("app.toml")!);
    const { version, manifestVersion, uid, secrets = {} } = manifest;
    const disk = diskOf(contents, manifest);
    const images = disk ? [disk] : imagesOf(id, contents, manifest);
    const added: Added = { app: id, version: String(version), date: now.toISOString().slice(0, 10), manifestVersion, uid, secrets: Object.keys(secrets).sort(), images, commit, files };
    const before = newest ? parseManifest(run("show", `${newest.commit}:apps/${id}/app.toml`)) : manifest;
    const refused = [...refusals(added, list), ...inputRefusals(manifest, before), ...changeRefusals(manifest, before)];
    if (refused.length) return { id, refused, unsure: [] };
    if (!isReleased(manifestVersion)) return { id, refused, unsure: [], waits: `waits for a release of erf that knows manifestVersion ${manifestVersion}` };
    // A maker may build the same version again, so an image that we published before is not asked for again.
    const unseen = images.filter((image) => parseImage(image) && !newest?.images.includes(image));
    const answers = await Promise.all(
      unseen.map(async (image) => {
        const { digest } = parseImage(image)!;
        try {
          const found = await ask(image);
          return found === digest ? {} : { refused: found ? `its image ${image} is not what that tag is now: ${found}` : `its image ${image} is not at its registry` };
        } catch (error) {
          return { unsure: `can't check its image ${image}: ${reasonOf(error)}` };
        }
      }),
    );
    const moved = answers.flatMap((answer) => answer.refused ?? []);
    const unsure = answers.flatMap((answer) => answer.unsure ?? []);
    return { id, refused: moved, unsure, ...(!moved.length && !unsure.length && { added }) };
  } catch (error) {
    if (error instanceof Refused || error instanceof SyntaxError) return { id, refused: [reasonOf(error)], unsure: [] };
    throw error;
  }
}

/** Of what a box downloads for these. Throws when GitHub doesn't answer. */
function narHashOf(commit: string, added: Added[]): string {
  const said = execFileSync("nix", ["flake", "prefetch", "--json", `tarball+${REPO}/archive/${commit}.tar.gz`], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
  const { hash, storePath } = JSON.parse(said);
  // What is published without one stays without one.
  if (!/^sha256-[\w+/]{43}=$/.test(hash)) throw new Error(`nix gives no hash of ${commit}`);
  // .gitattributes can leave files out of the archive, or change them.
  const filesIn = (dir: string) => Object.fromEntries(fs.readdirSync(dir).map((name) => [name, sha256(fs.readFileSync(join(dir, name)))]));
  const other = added.find(({ app, files }) => !isDeepStrictEqual(filesIn(join(storePath, "apps", app)), files));
  if (other) throw new Error(`GitHub's archive of ${commit} has other files for ${other.app} than git`);
  return hash;
}

export async function judgeAll(folders: Folder[], commit: string, index: AppIndex | null, ask: Ask, isReleased: IsReleased, hashOf = narHashOf, now = new Date()): Promise<{ judged: Judged[]; next: AppIndex | null }> {
  const judged: Judged[] = [];
  const published = index?.apps ?? [];
  const added = () => judged.flatMap((one) => one.added ?? []).reverse();
  // One by one, for two new apps with the same uid.
  for (const folder of folders) judged.push(await judge(folder, commit, [...added(), ...published], ask, isReleased, now));
  if (!added().length) return { judged, next: null };
  const narHash = hashOf(commit, added());
  return { judged, next: nextIndex(index, [...added().map((one) => ({ ...one, narHash })), ...published], now) };
}

const nextIndex = (index: AppIndex | null, apps: AppVersion[], now: Date): AppIndex => ({ ...index, serial: (index?.serial ?? 0) + 1, signed: now.toISOString(), apps });

export function withdraw(index: AppIndex | null, wanted: string, now = new Date()): AppIndex {
  const found = index?.apps.find(({ app, version }) => `${app} ${version}` === wanted);
  if (!index || !found) throw new Error(`there is no ${wanted}; write it as immich 4.0.1-2`);
  if (found.withdrawn) throw new Error(`${wanted} is withdrawn already`);
  return nextIndex(index, index.apps.map((one) => (one === found ? { ...one, withdrawn: true as const } : one)), now);
}

const unsigned = (text: string) => JSON.parse(JSON.parse(text).index) as AppIndex;
const listAt = (commit: string) => run("show", `${commit}:${LIST}`).toString();
/** Every commit that brought a list. The branch can't lose its history, so these are all there ever were. */
const listed = () => lines("log", "--full-history", "--diff-filter=d", "--format=%H", PUBLISHED, "--", LIST);

/** The list to go on from. An old one that someone put back would bring back withdrawn versions, and free numbers that boxes have. */
export function current(): AppIndex | null {
  const commits = listed();
  if (!commits.length) return null;
  const index = openIndex<AppIndex>(listAt(PUBLISHED), 0, APPS);
  const isNewer = (commit: string) => {
    // Not a link to another repo, which git can't show.
    if (!lines("ls-tree", commit, "--", LIST)[0]?.startsWith("100644 blob ")) return false;
    try {
      const text = listAt(commit);
      return unsigned(text).serial > index.serial && openIndex<AppIndex>(text, 0, APPS).serial > index.serial;
    } catch (error) {
      // Anyone who may push could leave something there that only looks newer, and it would stay for good.
      if (error instanceof Refused || error instanceof SyntaxError || error instanceof TypeError) return false;
      throw error;
    }
  };
  const newer = commits.find(isNewer);
  if (newer) throw new Error(`the branch releases has an old ${LIST}; the newest is in its commit ${newer}`);
  return index;
}

const isReleased: IsReleased = (manifestVersion) =>
  lines("tag", "--list", "v*").some((tag) => lines("ls-tree", "--name-only", tag, "--", `apps/manifest-${manifestVersion}.schema.json`).length > 0);

// --- registries ---

const MANIFESTS = ["oci.image.index.v1", "docker.distribution.manifest.list.v2", "oci.image.manifest.v1", "docker.distribution.manifest.v2"].map((type) => `application/vnd.${type}+json`).join(", ");

const askRegistry: Ask = async (image) => {
  const { registry, name, tag } = parseImage(image)!;
  const get = (url: string | URL, init: RequestInit = {}) => fetch(url, { ...init, signal: AbortSignal.timeout(10_000) });
  const ask = (more = {}) => get(`https://${registry === "docker.io" ? "registry-1.docker.io" : registry}/v2/${name}/manifests/${tag}`, { method: "HEAD", headers: { Accept: MANIFESTS, ...more } });
  const first = await ask();
  const token = async () => {
    const said = Object.fromEntries([...(first.headers.get("WWW-Authenticate") ?? "").matchAll(/(\w+)="([^"]*)"/g)].map(([, key, value]) => [key, value]));
    const url = new URL(said.realm ?? "");
    url.search = String(new URLSearchParams({ service: said.service ?? "", scope: `repository:${name}:pull` }));
    const answer = await get(url);
    if (!answer.ok) throw new Error(`${url.host} answers ${answer.status}`);
    const { token, access_token } = (await answer.json()) as { token?: string; access_token?: string };
    return token ?? access_token;
  };
  const response = first.status === 401 ? await ask({ Authorization: `Bearer ${await token()}` }) : first;
  // What isn't there and what isn't public look the same.
  if ([401, 403, 404].includes(response.status)) return null;
  const digest = response.headers.get("Docker-Content-Digest");
  if (!response.ok || !digest) throw new Error(`${registry} answers ${response.status}`);
  return digest;
};

/** Tries again after so many seconds each. */
const patiently =
  (ask: Ask, waits: number[]): Ask =>
  async (image) => {
    for (const wait of waits) {
      try {
        return await ask(image);
      } catch {
        await sleep(wait * 1000);
      }
    }
    return ask(image);
  };

// --- the commands ---

/** On GitHub's page. The text can come from a stranger, and a new line in it could start a command of its own. */
const say = (level: "error" | "warning" | "notice", id: string, text: string) => console.log(`::${level}::${`${id}: ${text}`.replace(/[\x00-\x1f\x7f]/g, " ").replaceAll("%", "%25")}`);

async function check(since: string) {
  const before = new Map(catalog(since).map((folder) => [folder.id, folder]));
  const changed = catalog("HEAD").filter((folder) => !isDeepStrictEqual(folder, before.get(folder.id)));
  // Not whether it is genuine: this only helps whoever makes the change, and `plan` looks again.
  const index = listed().length ? unsigned(listAt(PUBLISHED)) : null;
  // No hash: this list is not published, and the commit may not be on GitHub.
  const { judged } = await judgeAll(changed, "HEAD", index, patiently(askRegistry, [2]), () => true, () => "");
  for (const { id, refused, unsure } of judged) {
    for (const reason of refused) say("error", id, reason);
    for (const reason of unsure) say("warning", id, `${reason}. It is checked again before it is published`);
  }
  console.log(`checked: ${judged.map(({ id }) => id).join(", ").replace(/[^a-z0-9, ]/g, "?") || "no app changed"}`);
  return judged.every(({ refused }) => !refused.length);
}

async function plan(dir: string, withdrawn: string) {
  const index = current();
  const write = (next: AppIndex) => fs.writeFileSync(join(dir, "next.json"), JSON.stringify(next));
  if (withdrawn) {
    write(withdraw(index, withdrawn));
    return true;
  }
  const [commit] = lines("rev-parse", "HEAD");
  const { judged, next } = await judgeAll(catalog("HEAD"), commit!, index, patiently(askRegistry, [5, 30, 60]), process.env.DRY === "true" ? () => true : isReleased);
  if (next) write(next);
  for (const { id, refused, unsure, waits, added } of judged) {
    for (const reason of [...refused, ...unsure]) say("error", id, reason);
    if (waits || added) say("notice", id, waits ?? `${added!.version} is new`);
  }
  return judged.every(({ refused, unsure }) => !refused.length && !unsure.length);
}

function verify(dir: string) {
  const { size } = fs.statSync(join(dir, LIST));
  if (size > MAX_APPS_BYTES / 2) throw new Refused(`the list is ${size} bytes, and boxes take at most ${MAX_APPS_BYTES}: first release an erf that takes more`);
  const { serial, apps } = openIndex<AppIndex>(fs.readFileSync(join(dir, LIST), "utf8"), (current()?.serial ?? 0) + 1, signer(APPS));
  console.log(`ok: list ${serial}, ${apps.length} versions`);
}

if (import.meta.main) {
  const [command, dir = "", more = ""] = process.argv.slice(2);
  try {
    if (command === "check") process.exitCode = (await check(dir)) ? 0 : 1;
    else if (command === "plan") process.exitCode = (await plan(dir, more)) ? 0 : 1;
    else if (command === "publish") sign(dir, LIST, JSON.parse(fs.readFileSync(join(dir, "next.json"), "utf8")));
    else if (command === "verify") verify(dir);
    else throw new Error("check, plan, publish or verify");
  } catch (error) {
    console.error(error instanceof Refused ? `refused: ${error.message}` : reasonOf(error));
    process.exit(1);
  }
}
