// bun checks/12-release.ts [dir]   Change notes, version numbers and the index of releases: packages/cli/release.ts.
// With the files of a dry run (gh run download <run> -n signed -D dir) also what a box refuses, with the real signature
// on them: packages/common/release.ts. That needs cosign 3, and ERF_SIGNER=refs/heads/<branch of the dry run>. With ERF_TARGET it
// runs on that box, with what erf-apply has there.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { asPage, checkSchemas, type Note, parseNote, planVersion, promote, release, signer as signerOf, withdraw } from "@erf/cli/release.ts";
import { newest } from "@erf/common/versions.ts";
import { APPS, checkFile, offered, openIndex, Refused, RELEASE, type SignedIndex, type Version } from "@erf/common/release.ts";

const note = (kind: string, text = "It works.", more = "") => parseNote(`---\nkind: ${kind}\n${more}---\n${text}\n`);
assert.deepEqual(note("fixes", "{box} is\nfaster.", "restart: true\n"), { kind: "fixes", restart: true, text: "{box} is faster." });
assert.deepEqual(note("internal", "").kind, "internal");
assert.equal(asPage(["{box} is faster. {box} says so: {box} is.", "Use {box} away from home."]), "- The box is faster. The box says so: The box is.\n- Use the box away from home.");
for (const [bad, why] of [
  [() => parseNote("It works."), /---/],
  [() => note("feature"), /kind/],
  [() => note("fixes", "  "), /nothing/],
  [() => note("fixes", "Erf is faster."), /\{box\}/],
  [() => note("fixes", "One. Two. Three. Four."), /3 sentences/],
  [() => note("fixes", "It works.", "restart: maybe\n"), /restart/],
  [() => note("fixes", "It works.", "level: 3\n"), /unknown/],
] as const) assert.throws(bad, why);

const repo = fs.mkdtempSync(join(tmpdir(), "erf-schemas-"));
try {
  const git = (...args: string[]) => execFileSync("git", ["-C", repo, "-c", "user.name=x", "-c", "user.email=x", "-c", "commit.gpgsign=false", ...args], { encoding: "utf8" }).split("\n").filter(Boolean);
  const commit = (files: Record<string, string | null>) => {
    for (const [name, text] of Object.entries(files)) text === null ? fs.rmSync(join(repo, "apps", name)) : fs.writeFileSync(join(repo, "apps", name), text);
    git("add", "-A");
    git("commit", "-qm", "x");
  };
  git("init", "-q");
  fs.mkdirSync(join(repo, "apps"));
  commit({ "manifest-1.schema.json": "one" });
  commit({ "manifest-1.schema.json": "one, before any release", "app-1.schema.json": "of 0.1.0" });
  checkSchemas(git);
  git("tag", "v0.1.0");
  commit({ "manifest-2.schema.json": "two", "app.toml": "x" });
  checkSchemas(git);
  commit({ "manifest-1.schema.json": "changed" });
  assert.throws(() => checkSchemas(git), /manifest-1.schema.json, which v0.1.0 has/);
  commit({ "manifest-1.schema.json": null });
  assert.throws(() => checkSchemas(git), /manifest-1/, "nor gone");
  commit({ "manifest-1.schema.json": "one, before any release", "app-1.schema.json": null });
  assert.throws(() => checkSchemas(git), /app-1/, "also the one of 0.1.0, which own apps point to");
} finally {
  fs.rmSync(repo, { recursive: true });
}

const version = (number: string, change: Partial<Version> = {}): Version => ({
  version: number, date: "2027-01-11", kind: "fixes", notes: ["It works."], url: "", sha256: "", narHash: "", size: 1, restart: false, boot: ["kernel", "initrd", "drivers"], ...change,
});
const first = release(null, version("0.1.0"));
const boot = ["kernel", "another initrd", "drivers"];
const second = release(first, version("0.1.1", { boot }));
assert.deepEqual([first.serial, second.serial], [1, 2]);
assert.deepEqual(second.erf.channels, { stable: null, beta: "0.1.1" });
assert.deepEqual(second.erf.versions.map(({ version, restart }) => [version, restart]), [["0.1.1", true], ["0.1.0", false]], "only another first boot stage is a restart too");
assert.throws(() => release(second, version("0.1.1")), /not newer/);

const plan = (notes: Note[], index = second as typeof second | null, wanted?: string) =>
  planVersion(Object.fromEntries(notes.map((one, i) => [`${i}.md`, one])), index, wanted);
assert.equal(plan([note("fixes")], null).version, "0.1.0");
assert.equal(plan([note("fixes")]).version, "0.1.2");
assert.deepEqual(plan([note("fixes", "c"), note("features", "b"), note("internal", "d"), note("security", "a")]), {
  version: "0.2.0", kind: "security", notes: ["a", "b", "c"], restart: false, files: ["0.md", "1.md", "2.md", "3.md"],
});
assert.equal(plan([note("fixes")], second, "0.10.0").version, "0.10.0");
assert.throws(() => plan([note("fixes")], second, "0.1.1"), /not newer/);
assert.throws(() => plan([note("fixes")], second, "v1"), /not a version/);
assert.throws(() => plan([note("internal")]), /nothing to tell/);

const stable = promote(second, "0.1.1");
assert.equal(offered(stable.erf, "stable")?.version, "0.1.1");
assert.throws(() => promote(stable, "0.1.0"), /stable already/);
assert.throws(() => promote(stable, "0.1.2"), /there is no/);

const third = release(stable, version("0.2.0", { kind: "security", notes: ["{box} is safer."], boot }));
assert.equal(newest(third.erf, "0.1.1"), null, "not before it is stable");
const promoted = promote(release(third, version("0.2.1", { notes: ["It is blue."], boot })), "0.2.1").erf;
assert.deepEqual(newest(promoted, "0.1.0"), { version: "0.2.1", kind: "security", notes: ["It is blue.", "{box} is safer.", "It works."], restart: true }, "all that is new since");
assert.deepEqual(newest(promoted, "0.1.1"), { version: "0.2.1", kind: "security", notes: ["It is blue.", "{box} is safer."], restart: false });
for (const current of ["0.2.1", "0.3.0", null]) assert.equal(newest(promoted, current), null, `nothing for ${current}`);
assert.equal(newest(stable.erf, "0.2.0"), null, "never back");
const strange = promote(release(stable, { ...version("0.2.0", { boot }), kind: "later" as "fixes", notes: ["Same.", "Same.", ...Array.from({ length: 99 }, (_, i) => `${i}${"x".repeat(999)}`)] }), "0.2.0").erf;
const { kind, notes } = newest(strange, "0.1.1")!;
assert.deepEqual([kind, notes.length, notes[1]!.length], ["fixes", 50, 500], "a kind that it doesn't know, and a lot of text");

const without = withdraw(stable, "0.1.1");
assert.equal(newest(without.erf, "0.1.0"), null, "withdrawn");
assert.equal(without.serial, 4);
assert.equal(offered(without.erf, "stable"), null);
assert.throws(() => promote(without, "0.1.1"), /withdrawn/);
assert.equal(offered(promote(without, "0.1.0").erf, "stable")?.version, "0.1.0", "back to the one before");
assert.equal(release({ ...without, catalog: 1 } as typeof without, version("0.2.0")).serial, 5);
assert("catalog" in release({ ...without, catalog: 1 } as typeof without, version("0.2.0")), "keeps what it doesn't know");

// The dashboard still writes what it read, so a box would mix two versions. Goes when an update writes state.json anew.
assert.match(fs.readFileSync(join(import.meta.dirname, "../modules/erf.nix"), "utf8"), /lib\/state\.nix \{ inherit lib; \}/, "state.json gets a new version");
console.log("ok: notes, versions, index");

const [dir] = process.argv.slice(2);
if (dir && process.env.ERF_TARGET) {
  const script = `set -euo pipefail
    . "$0/target.sh"
    sync_source
    COPYFILE_DISABLE=1 tar --no-xattrs -C "$1" -cf - . | on_box bash -c "$unpack" /var/lib/erf-check-release
    on_box bash -c 'export $(systemctl show -p Environment --value erf-apply) ERF_SIGNER=$0
      bun=$(systemctl cat erf-apply | sed -n "s/^ExecStart=\\([^ ]*\\).*/\\1/p")
      $bun /var/lib/erf-src/checks/12-release.ts /var/lib/erf-check-release' "$ERF_SIGNER"`;
  execFileSync("bash", ["-c", script, import.meta.dirname, dir], { env: { ERF_SIGNER: "", ...process.env }, stdio: "inherit" });
} else if (dir) {
  const signer = signerOf(RELEASE);
  const text = fs.readFileSync(join(dir, "index.json"), "utf8");
  const index = openIndex(text, 0, signer);
  const [newest] = index.erf.versions;
  assert(newest);
  assert.deepEqual(openIndex(text, index.serial, signer), index, "the same one again");
  assert.throws(() => openIndex(text, index.serial + 1, signer), /an old one/);

  const signed = JSON.parse(text) as SignedIndex;
  const changed = JSON.stringify({ ...signed, index: signed.index.replace(newest.sha256, "0".repeat(64)) });
  assert.notEqual(JSON.parse(changed).index, signed.index);
  assert.throws(() => openIndex(changed, 0, signer), Refused, "a changed index");
  assert.throws(() => openIndex(JSON.stringify({ index: signed.index, bundle: {} }), 0, signer), Refused, "no signature");
  assert.throws(() => openIndex(text, 0, { ...signer, ref: "refs/heads/someone-else" }), Refused, "another branch");
  assert.throws(() => openIndex(text, 0, signerOf(APPS)), Refused, "not a list of apps");
  for (const other of ["<html>", "null", "{}"]) assert.throws(() => openIndex(other), /not a list/);

  const withEnv = (change: NodeJS.ProcessEnv, run: () => void) => {
    const before = { ...process.env };
    Object.assign(process.env, change);
    try {
      run();
    } finally {
      process.env = before;
    }
  };
  // Neither may look like a refusal: the box would say that a good version is a bad one.
  const failsWith = (message: RegExp) => (error: Error) => !(error instanceof Refused) && message.test(error.message);
  withEnv({ HTTPS_PROXY: "http://127.0.0.1:1" }, () => assert.throws(() => openIndex(text, 0, signer), failsWith(/can't reach/)));
  withEnv({ PATH: "/var/empty" }, () => assert.throws(() => openIndex(text, 0, signer), failsWith(/did not work/)));
  const shaky = fs.mkdtempSync(join(tmpdir(), "erf-"));
  const once = '#!/bin/sh\n[ -e "$0.1" ] || { : > "$0.1"; exit 1; }\nPATH=${PATH#*:} exec cosign "$@"\n';
  fs.writeFileSync(join(shaky, "cosign"), once, { mode: 0o755 });
  withEnv({ PATH: `${shaky}:${process.env.PATH}` }, () => assert.deepEqual(openIndex(text, 0, signer), index, "internet that was gone for a moment"));

  if (process.env.ERF_SIGNER) {
    assert.throws(() => openIndex(text), Refused, "a box doesn't take a dry run");
    assert.throws(() => openIndex(text, 0, { ...signer, environment: "release" }), /nobody approved/);
  }

  const file = join(dir, "erf.tar.gz");
  checkFile(file, newest);
  const copy = join(fs.mkdtempSync(join(tmpdir(), "erf-")), "erf.tar.gz");
  const bytes = fs.readFileSync(file);
  bytes[bytes.length >> 1]! ^= 1;
  fs.writeFileSync(copy, bytes);
  assert.throws(() => checkFile(copy, newest), Refused, "a changed file");
  console.log("ok: signature, counter, file");
}
