// bun checks/185-app-versions.ts   What gets into the signed list of apps, and what doesn't: packages/cli/apps.ts. In a repo of its
// own, without network: cosign, docker-compose and the registries are stand-ins.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { type Ask, catalog, current, judgeAll, withdraw } from "@erf/cli/apps.ts";
import { sign, signer } from "@erf/cli/release.ts";
import { type AppIndex, APPS, OldList, openIndex, Refused, RELEASE, REPO, type Signer } from "@erf/common/release.ts";

const repo = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "erf-app-versions-")));
process.on("exit", () => fs.rmSync(repo, { recursive: true }));
process.chdir(repo);

const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=x", "-c", "user.email=x", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" }).trim();
const put = (path: string, text: string) => {
  fs.mkdirSync(dirname(path), { recursive: true });
  fs.writeFileSync(path, text);
};
const commit = () => {
  git("add", "-A", "--no-warn-embedded-repo", "apps");
  git("commit", "-qm", "x", "--allow-empty");
  return git("rev-parse", "HEAD");
};

put("bin/docker-compose", `#!/bin/sh\nwhile [ "$1" != -f ]; do shift; done\nexec "${process.execPath}" -e 'console.log(JSON.stringify(Bun.YAML.parse(await Bun.file(process.argv[1]).text())))' "$2"\n`);
// Its bundle says who signed what; the real one proves the same two things.
put("bin/cosign", `#!/bin/sh
for arg; do last=$arg; case $arg in --bundle=*) bundle=\${arg#*=};; --certificate-identity=*) who=\${arg#*=};; esac; done
what() { git hash-object --no-filters "$last"; }
case $1 in
  sign-blob) echo "{\\"who\\":\\"$SIGNS_AS\\",\\"what\\":\\"$(what)\\",\\"verificationMaterial\\":{\\"certificate\\":{\\"rawBytes\\":\\"$CERTIFICATE\\"}}}" > "$bundle";;
  verify-blob) grep -qF "\\"who\\":\\"$who\\",\\"what\\":\\"$(what)\\"" "$bundle";;
esac
`);
const narHash = `sha256-${"n".repeat(43)}=`;
const archive = (hash?: string, storePath = repo) => put("answer", JSON.stringify({ hash, storePath }));
archive(narHash);
/** Without an answer GitHub is away. */
put("bin/nix", `#!/bin/sh\necho "$@" >> "${repo}/asked"\ncat "${repo}/answer"\n`);
for (const name of ["docker-compose", "cosign", "nix"]) fs.chmodSync(join("bin", name), 0o755);
process.env.PATH = `${repo}/bin:${process.env.PATH}`;

const signed = (index: object, { workflow, ref, environment }: Signer = APPS) => {
  process.env.SIGNS_AS = `${REPO}/.github/workflows/${workflow}@${ref}`;
  const value = Buffer.from(environment ?? "");
  const header = [0x06, 0x0a, 0x2b, 0x06, 0x01, 0x04, 0x01, 0x83, 0xbf, 0x30, 0x01, 23, 0x04, value.length + 2, 0x0c, value.length];
  process.env.CERTIFICATE = Buffer.concat([Buffer.from(environment ? header : []), value]).toString("base64");
  sign(repo, "signed.json", index);
  return fs.readFileSync("signed.json", "utf8");
};

const digest = (letter: string) => `sha256:${letter.repeat(64)}`;
type Change = { version?: string; uid?: number; secrets?: string[]; images?: string[]; more?: string };
const jackettImage = `lscr.io/linuxserver/jackett:v0.25.1-ls73@${digest("a")}`;
const app = (id: string, { version = "0.25.1-ls73-1", uid = 39117, secrets = ["KEY"], images = [jackettImage], more = "" }: Change = {}) => {
  put(`apps/${id}/app.toml`, `manifestVersion = 1\nversion = "${version}"\nuid = ${uid}\nports.web.port = 9117\n${more}\n[secrets]\n${secrets.map((name) => `${name} = "\${hex:32}"\n`).join("")}`);
  put(`apps/${id}/compose.yml`, `services:\n${images.map((image, i) => `  part${i}: { image: "${image}" }\n`).join("")}`);
};
const registry: Ask = async (image) => image.split("@")[1]!;
const offline: Ask = async () => assert.fail("no reason to ask a registry");
const busy: Ask = async () => {
  throw new Error("docker.io answers 429");
};
const look = (index: AppIndex | null, ask = registry, isReleased = () => true) => judgeAll(catalog("HEAD"), git("rev-parse", "HEAD"), index, ask, isReleased);
/** What is refused after this change, which is then undone. */
const refused = async (index: AppIndex | null, change: () => void, ask = registry) => {
  const before = git("rev-parse", "HEAD");
  change();
  commit();
  const { judged, next } = await look(index, ask);
  git("reset", "-q", "--hard", before);
  git("clean", "-ffdqx", "apps");
  const reasons = judged.flatMap((one) => one.refused.map((reason) => `${one.id}: ${reason}`));
  assert(!reasons.length || !next, `nothing of it is published: ${reasons}`);
  return reasons.join("\n");
};

git("init", "-q");
// Where someone has it on, each repo would leave a daemon behind.
git("config", "core.fsmonitor", "false");
put("apps/README.md", "x");
const norish = { version: "0.28.0-beta-1", uid: 33000, images: [`norishapp/norish:v0.28.0-beta@${digest("b")}`, `postgres:17.12-alpine@${digest("c")}`] };
app("jackett");
app("norish", norish);
const start = commit();

// --- once, and never again ---
const { next: first } = await look(null);
assert.deepEqual([first?.serial, first?.apps.map((one) => `${one.app} ${one.version}`)], [1, ["norish 0.28.0-beta-1", "jackett 0.25.1-ls73-1"]]);
assert.deepEqual([first!.apps[1]!.commit, first!.apps[1]!.uid, first!.apps[1]!.images], [start, 39117, [jackettImage]]);
assert.equal(first!.apps[1]!.files["app.toml"], new Bun.CryptoHasher("sha256").update(fs.readFileSync("apps/jackett/app.toml")).digest("hex"));
assert.deepEqual(first!.apps.map((one) => one.narHash), [narHash, narHash]);
const prefetch = (commit: string) => `flake prefetch --json tarball+https://github.com/elsmr/erf/archive/${commit}.tar.gz\n`;
assert.equal(fs.readFileSync("asked", "utf8"), prefetch(start), "one download for both");
assert.equal((await look(first, offline)).next, null, "running it again changes nothing");
assert.equal(fs.readFileSync("asked", "utf8"), prefetch(start), "nor downloads anything");
assert.match((await look(null, offline, () => false)).judged[0]!.waits!, /manifestVersion 1/, "not before boxes can read it");

for (const [change, why] of [
  [{ more: "startTimeout = 600" }, /0.25.1-ls73-1 is published already.*make this 0.25.1-ls73-2/],
  [{ version: "0.25.1-ls73-3" }, /has to be 0.25.1-ls73-2/],
  [{ version: "0.26.0-2", images: [`jackett:0.26.0@${digest("d")}`] }, /has to be 0.26.0-1/],
  [{ version: "0.26.0-1" }, /none of its images has the tag 0.26.0/],
  [{ version: "0.26.0" }, /not the maker's with our own number/],
  [{ version: "0.25.1-ls73-2", uid: 39118 }, /uid was 39117/],
  [{ version: "0.25.1-ls73-2", uid: 33000 }, /uid is that of norish/],
  [{ version: "0.25.1-ls73-2", secrets: ["OTHER"] }, /secret KEY is gone/],
  [{ version: "0.25.1-ls73-2", images: ["lscr.io/linuxserver/jackett:v0.25.1-ls73"] }, /an image that can change/],
  [{ version: "0.25.1-ls73-2", images: [`${jackettImage}", command: "\${ASKED}`], more: 'inputs.ASKED = { kind = "secret", name = "x" }' }, /someone entered \(ASKED\)/],
  [{ version: "0.25.1-ls73-2", more: 'ports.web.port = "' }, /TOML/],
  ...["latest", "9", "17-alpine"].map((tag) => [{ version: "0.25.1-ls73-2", images: [jackettImage, `valkey:${tag}@${digest("d")}`] }, /no exact tag/] as const),
] as const) assert.match(await refused(first, () => app("jackett", change as Change)), why);

// --- what people entered ---
const asking = (inputs: string, change: Change = {}) => () => app("asks", { uid: 41000, version: "0.25.1-ls73-2", more: inputs, ...change });
asking('inputs.TOKEN = { kind = "secret", name = "x", required = true }\ninputs.PLACE = { kind = "text", name = "x" }', { version: "0.25.1-ls73-4" })();
commit();
const { next: asks } = await look(first);
assert.equal(asks!.apps[0]!.version, "0.25.1-ls73-4", "the first in the list can have any number");
const token = 'inputs.TOKEN = { kind = "secret", name = "x", required = true }\n';
for (const [inputs, why, change] of [
  [`${token}inputs.NEW = { kind = "text", name = "x", required = true }`, /^asks: boxes that have it may have no NEW: .*$/],
  [`${token}inputs.PLACE = { kind = "text", name = "x", required = true }`, /^asks: boxes that have it may have no PLACE: .*$/],
  [`${token}inputs.NEW = { kind = "text", name = "x", required = true, default = "y" }`, /^$/],
  [`${token}inputs.NEW = { kind = "secret", name = "x" }`, /^$/],
  ["", /^asks: the secret TOKEN that people entered is gone$/],
  ['inputs.TOKEN = { kind = "text", name = "x", required = true }', /^asks: the secret TOKEN that people entered is gone$/],
  ["", /^$/, { secrets: ["KEY", "TOKEN"] }],
] as [string, RegExp, Change?][]) assert.match(await refused(asks, asking(inputs, { version: "0.25.1-ls73-5", ...change })), why);
fs.rmSync("apps/asks", { recursive: true });
commit();

// --- what a box can't undo, or can't show ---
app("fixed", { uid: 41000, version: "0.25.1-ls73-4", more: 'ports.admin = { port = 9000, name = "Admin" }\nlogin = { registry = "a.example", username = "x", secret = "fixed" }' });
commit();
const { next: fixed } = await look(first);
for (const [more, why] of [
  ['ports.control = { port = 9000, name = "Admin" }\nlogin = { registry = "a.example", username = "x", secret = "fixed" }', /^fixed: its port 9000 was called admin: what people chose for it goes by that name$/],
  ['ports.admin = { port = 9001, name = "Admin" }\nlogin = { registry = "a.example", username = "x", secret = "fixed" }', /^$/],
  ['ports.admin = { port = 9000, name = "Admin" }\nlogin = { registry = "b.example", username = "x", secret = "fixed" }', /^fixed: boxes have a sign-in for a.example, which b.example must not get$/],
  ['ports.admin = { port = 9000, name = "Admin" }', /^$/],
] as const) assert.match(await refused(fixed, () => app("fixed", { uid: 41000, version: "0.25.1-ls73-5", more })), why);
assert.match(
  await refused(fixed, () => {
    app("fixed", { uid: 41000, version: "0.25.1-ls73-5", more: `runtime = "vm"\nvm.image = { url = "https://x.example/0.25.1-ls73.xz", sha256 = "${"a".repeat(64)}" }` });
    fs.rmSync("apps/fixed/compose.yml");
  }),
  /^fixed: it was compose, and now vm: .*$/,
);
fs.rmSync("apps/fixed", { recursive: true });
commit();

// --- a tag that moved between the check and the merge, and a registry that doesn't answer ---
const newer = { version: "0.26.0-1", images: [`jackett:0.26.0@${digest("d")}`] };
assert.equal(await refused(first, () => app("jackett", newer)), "");
assert.match(await refused(first, () => app("jackett", newer), async () => digest("e")), /not what that tag is now/);
assert.match(await refused(first, () => app("jackett", newer), async () => null), /not at its registry/);
app("jackett", newer);
commit();
const unsure = await look(first, busy);
assert.deepEqual([unsure.next, unsure.judged[0]!.refused, unsure.judged[0]!.unsure.length], [null, [], 1], "neither published nor wrong");
const second = (await look(first)).next!;
app("jackett", { ...newer, version: "0.26.0-2", more: "startTimeout = 600" });
commit();
const third = (await look(second, offline)).next!;
assert.deepEqual(third.apps.slice(1), second.apps, "a maker may build a version again: ours stays, and what is published doesn't change");

// --- two merges at once, each fine by itself ---
assert.match(await refused(third, () => app("jackett", { ...newer, version: "0.26.0-2", more: "startTimeout = 700" })), /0.26.0-2 is published already.*make this 0.26.0-3/);
for (const id of ["one", "two"]) app(id, { ...newer, uid: 40000 });
commit();
const twins = await look(third);
assert.deepEqual([twins.next!.apps[0]!.app, twins.judged.flatMap((one) => one.refused)], ["one", ["its uid is that of one"]], "the others don't wait for the one that is wrong");
for (const id of ["one", "two"]) fs.rmSync(`apps/${id}`, { recursive: true });
commit();

// --- a withdrawn version ---
const without = withdraw(third, "jackett 0.26.0-2");
assert.deepEqual([without.serial, without.apps.filter((one) => one.withdrawn).map(({ version }) => version)], [4, ["0.26.0-2"]]);
assert.equal((await look(without, offline)).next, null, "nor does it come back");
assert.throws(() => withdraw(without, "jackett 0.26.0-2"), /already/);
assert.throws(() => withdraw(without, "jackett 9"), /there is no/);

// --- a folder from a stranger ---
const link = (target: string, path: string) => { fs.rmSync(path, { force: true }); fs.mkdirSync(dirname(path), { recursive: true }); fs.symlinkSync(target, path); };
for (const [change, why] of [
  [() => app("Evil", { uid: 40000 }), /^Evil: .*more than a-z/],
  [() => app("$(id)", { uid: 40000 }), /more than a-z/],
  [() => app("a\n::set-output name=x::y", { uid: 40000 }), /more than a-z/],
  [() => link("/etc/passwd", "apps/jackett/icon.svg"), /icon.svg is a link/],
  [() => link("../norish/compose.yml", "apps/jackett/compose.yml"), /compose.yml is a link/],
  [() => link("jackett", "apps/evil"), /^evil: its folder is a link/],
  [() => git("clone", "-q", repo, "apps/evil"), /^evil: its folder is a link/],
  [() => fs.chmodSync("apps/jackett/app.toml", 0o755), /app.toml is a link, a program/],
  [() => put("apps/jackett/.env", "x"), /.env is not a file/],
  [() => put("apps/jackett/more/app.toml", "x"), /more\/app.toml is not a file/],
  [() => fs.rmSync("apps/jackett/compose.yml"), /no compose.yml/],
  [() => app("constructor", { uid: 40000, images: [`x:latest@${digest("f")}`] }), /^constructor: .*no exact tag/],
  [() => app("evil", { uid: 40000, images: [`x:0.25.1-ls73/../y:1.0@${digest("f")}`] }), /no exact tag/],
] as const) assert.match(await refused(third, change), why);

// --- lists that are not the newest, or not of apps ---
const publish = (text: string | null) => {
  const tree = execFileSync("git", ["mktree"], { input: text === null ? "" : `100644 blob ${execFileSync("git", ["hash-object", "-w", "--stdin"], { input: text })}`.trim() + "\tapps.json\n", encoding: "utf8" }).trim();
  const parent = spawnSync("git", ["rev-parse", "-q", "--verify", "refs/remotes/origin/releases"], { encoding: "utf8" }).stdout.trim();
  git("update-ref", "refs/remotes/origin/releases", git("commit-tree", tree, ...(parent ? ["-p", parent] : []), "-m", "x"));
};
publish(null);
assert.equal(current(), null, "no list yet");
publish(signed(first!));
publish(signed(third));
assert.deepEqual(current(), third);
publish(signed(first!));
assert.throws(current, /releases has an old apps.json/, "an old one put back");
publish(null);
assert.throws(current, /apps.json/, "nor starts over when it is gone");
publish("<html>");
assert.throws(current, Refused);
publish(signed({ ...third, serial: 99 }, { ...APPS, ref: "refs/heads/evil" }));
assert.throws(current, Refused, "of another branch");
publish(signed(third));
assert.deepEqual(current(), third, "what was never ours doesn't stand in the way for good");
const tip = git("rev-parse", "refs/remotes/origin/releases");
git("tag", "origin/releases", start);
assert.deepEqual(current(), third, "a tag with the name of the branch");
git("tag", "-d", "origin/releases");
const elsewhere = execFileSync("git", ["mktree"], { input: `160000 commit ${"1".repeat(40)}\tapps.json\n`, encoding: "utf8" }).trim();
git("update-ref", "refs/remotes/origin/releases", git("commit-tree", elsewhere, "-p", tip, "-m", "x"));
publish(signed(third));
assert.deepEqual(current(), third, "nor does a link to another repo");

const erf = signed({ serial: 1, erf: {} }, RELEASE);
const apps = signed(first!);
assert.deepEqual(openIndex<AppIndex>(apps, 1, APPS), first);
assert.throws(() => openIndex(apps, 2, APPS), OldList);
assert.throws(() => openIndex(apps), Refused, "a list of apps for erf");
assert.throws(() => openIndex(erf, 0, APPS), Refused, "erf's list for apps");
assert.throws(() => openIndex(signed(first!, { ...RELEASE, environment: "apps" })), /nobody approved/, "whoever has the one environment doesn't have the other");
assert.throws(() => openIndex(signed(first!, { ...APPS, environment: null }), 0, APPS), /nobody approved/, "without the environment");
assert.throws(() => openIndex(apps.replace("39117", "39118"), 0, APPS), Refused, "a changed list");
process.env.ERF_SIGNER = "refs/heads/x";
assert.throws(() => openIndex(signed(first!, signer(APPS)), 0, APPS), Refused, "a dry run");

// --- GitHub doesn't give the repo ---
delete process.env.ERF_SIGNER;
for (const id of ["jackett", "norish"]) fs.appendFileSync(`apps/${id}/compose.yml`, "# x\n");
for (const [id, from, to] of [["jackett", "0.26.0-2", "0.26.0-3"], ["norish", "beta-1", "beta-2"]] as const) put(`apps/${id}/app.toml`, fs.readFileSync(`apps/${id}/app.toml`, "utf8").replace(from, to));
const both = commit();
fs.mkdirSync("out");
const plan = () => {
  fs.rmSync("asked", { force: true });
  return spawnSync(process.execPath, [join(import.meta.dirname, "../packages/cli/apps.ts"), "plan", "out"], { encoding: "utf8", env: { ...process.env, DRY: "true" } });
};
fs.cpSync("apps", "other/apps", { recursive: true });
fs.rmSync("other/apps/norish/compose.yml");
for (const [answer, why] of [
  [() => fs.rmSync("answer"), /nix/],
  [() => archive(), /no hash/],
  [() => archive(narHash, join(repo, "other")), /other files for norish/],
] as const) {
  answer();
  const { status, stderr } = plan();
  assert.equal(status, 1);
  assert.match(stderr, why);
  assert(!fs.existsSync("out/next.json"), "nothing is published");
}
archive(narHash);
assert.equal(plan().status, 0, "again is enough");
const planned = (JSON.parse(fs.readFileSync("out/next.json", "utf8")) as AppIndex).apps;
assert.deepEqual(planned.slice(0, 2).map((one) => [one.app, one.commit, one.narHash]), [["norish", both, narHash], ["jackett", both, narHash]]);
assert.deepEqual([planned.slice(2), fs.readFileSync("asked", "utf8")], [third.apps, prefetch(both)]);

// --- what a pull request shows ---
app("a\n::add-mask::x", { uid: 40000 });
commit();
const shown = spawnSync(process.execPath, [join(import.meta.dirname, "../packages/cli/apps.ts"), "check", `${both}~1`], { encoding: "utf8" });
assert.equal(shown.status, 1);
assert.equal(fs.readFileSync("asked", "utf8"), prefetch(both), "a pull request downloads nothing");
assert.match(shown.stdout, /^::error::a ::add-mask::x: its folder has a name/);
assert.doesNotMatch(shown.stdout, /^::add-mask/m, "no commands to GitHub in a name");
console.log("ok: versions of apps, their list");
