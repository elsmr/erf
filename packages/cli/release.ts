#!/usr/bin/env bun
// Makes releases, in .github/workflows/release.yml.
//
//   check <commit>                      do the changes since then have a note in .changes? And are the manifests that a
//                                       release has still the same?
//   plan <dir> [version]                writes <dir>/plan.json: the next version and its notes
//   publish <dir> <action> <version>    writes <dir>/index.json, signed: release adds <dir>/version.json,
//                                       promote makes a version stable, withdraw takes it back
//   verify <dir>                        is what is in <dir> what a box would accept?
//   page <dir>                          the notes of <dir>/version.json, as its page on GitHub has them
//
// <dir>/current.json is the signed index as it is now; none before the first release.

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { checkFile, type Index, KINDS, type Kind, openIndex, Refused, RELEASE, type Signer, type Version } from "@erf/common/release.ts";

const CHANGES = ".changes";
/** What boxes get; flake.lock is their NixOS. */
const PUBLISHED = /^(packages\/(contract|common|box|server|dashboard)|modules|lib|apps)\/|^flake\.(nix|lock)$|^pnpm-lock\.yaml$/;

export type Note = { kind: Kind | "internal"; restart: boolean; text: string };
export type Plan = { version: string; kind: Kind; notes: string[]; restart: boolean; files: string[] };

export function parseNote(source: string): Note {
  const [, head, body] = /^---\n(.*?)\n---\n(.*)$/s.exec(source) ?? [];
  if (head === undefined || body === undefined) throw new Error("starts with ---, kind: …, ---");
  const fields = new Map(head.split("\n").map((line) => line.split(/:\s*/, 2) as [string, string]));
  const unknown = [...fields.keys()].filter((key) => key !== "kind" && key !== "restart");
  if (unknown.length) throw new Error(`unknown: ${unknown.join(", ")}`);
  const kind = [...KINDS, "internal" as const].find((one) => one === fields.get("kind"));
  if (!kind) throw new Error(`kind is ${KINDS.join(", ")} or internal`);
  const restart = fields.get("restart") ?? "false";
  if (restart !== "true" && restart !== "false") throw new Error("restart is true or false");
  const text = body.trim().replace(/\s+/g, " ");
  if (kind !== "internal") {
    if (!text) throw new Error("says nothing");
    if (/\berf\b/i.test(text)) throw new Error("people don't know the name erf: write {box}, or leave it out");
    if (text.split(/[.!?](?:\s|$)/).filter(Boolean).length > 3) throw new Error("at most 3 sentences");
  }
  return { kind, restart: restart === "true", text };
}

const numbers = (version: string) => version.split(".").map(Number) as [number, number, number];
const isNewer = (a: string, b: string) => {
  const [x, y] = [numbers(a), numbers(b)];
  const at = x.findIndex((n, i) => n !== y[i]);
  return at >= 0 && x[at]! > y[at]!;
};

export function planVersion(notes: Record<string, Note>, index: Index | null, wanted = ""): Plan {
  const told = Object.values(notes).filter((note): note is Note & { kind: Kind } => note.kind !== "internal");
  const kinds = KINDS.filter((kind) => told.some((note) => note.kind === kind));
  const kind = kinds[0];
  if (!kind) throw new Error(`nothing to tell people about: no notes in ${CHANGES}`);
  const latest = index?.erf.versions[0]?.version ?? "0.0.0";
  const [major, minor, patch] = numbers(latest);
  const version = wanted || (kinds.includes("features") || !index ? `${major}.${minor + 1}.0` : `${major}.${minor}.${patch + 1}`);
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`${version} is not a version like 0.4.2`);
  if (!isNewer(version, latest)) throw new Error(`${version} is not newer than ${latest}`);
  return {
    version,
    kind,
    notes: kinds.flatMap((one) => told.filter((note) => note.kind === one).map(({ text }) => text)),
    restart: Object.values(notes).some(({ restart }) => restart),
    files: Object.keys(notes),
  };
}

/** On GitHub there is no box with a name. */
export const asPage = (notes: string[]) =>
  notes.map((note) => `- ${note.replace(/(^|[.!?:] )\{box\}/g, "$1The box").replaceAll("{box}", "the box")}`).join("\n");

const known = (index: Index | null, version: string) => {
  const found = index?.erf.versions.find((one) => one.version === version);
  if (!index || !found) throw new Error(`there is no ${version}`);
  return { index, found };
};

const next = (index: Index | null, erf: Index["erf"], now: Date): Index => ({
  ...index,
  serial: (index?.serial ?? 0) + 1,
  signed: now.toISOString(),
  erf,
});

export function release(index: Index | null, added: Version, now = new Date()): Index {
  const { channels, versions } = index?.erf ?? { channels: { stable: null, beta: null }, versions: [] };
  const [latest] = versions;
  if (latest && !isNewer(added.version, latest.version)) throw new Error(`${added.version} is not newer than ${latest.version}`);
  const restart = added.restart || (latest !== undefined && !isDeepStrictEqual(latest.boot, added.boot));
  return next(index, { channels: { ...channels, beta: added.version }, versions: [{ ...added, restart }, ...versions] }, now);
}

export function promote(current: Index | null, version: string, now = new Date()): Index {
  const { index, found } = known(current, version);
  if (found.withdrawn) throw new Error(`${version} is withdrawn`);
  const { channels, versions } = index.erf;
  const stable = versions.find((one) => one.version === channels.stable);
  if (stable && !stable.withdrawn && !isNewer(version, stable.version)) throw new Error(`${stable.version} is stable already`);
  return next(index, { versions, channels: { ...channels, stable: version } }, now);
}

export function withdraw(current: Index | null, version: string, now = new Date()): Index {
  const { index, found } = known(current, version);
  const versions = index.erf.versions.map((one) => (one === found ? { ...one, withdrawn: true as const } : one));
  return next(index, { ...index.erf, versions }, now);
}

// --- what touches files and git ---

const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).split("\n").filter(Boolean);

const isNote = (path: string) => path.startsWith(`${CHANGES}/`) && path.endsWith(".md") && path !== `${CHANGES}/README.md`;

function readNotes(): Record<string, Note> {
  const read = (path: string): [string, Note] => {
    try {
      return [path, parseNote(fs.readFileSync(path, "utf8"))];
    } catch (error) {
      throw new Error(`${path}: ${(error as Error).message}`);
    }
  };
  return Object.fromEntries(git("ls-files", CHANGES).filter(isNote).map(read));
}

/** Versions of an app stay as they are for good, so what they are written in has to as well. */
export function checkSchemas(run = git) {
  const changed = run("tag", "--list", "v*").flatMap((tag) =>
    run("diff", "--name-only", "--no-renames", "--diff-filter=a", tag, "HEAD", "--", "apps/manifest-*.schema.json", "apps/app-*.schema.json").map((path) => `${path}, which ${tag} has`),
  );
  if (changed.length) throw new Error(`a change to the fields of app.toml needs a new manifestVersion, with a schema of its own; changed:\n${changed.join("\n")}`);
}

function check(since: string) {
  readNotes();
  checkSchemas();
  const changed = git("diff", "--name-only", "--diff-filter=d", `${since}...HEAD`);
  const published = git("diff", "--name-only", `${since}...HEAD`).filter((path) => PUBLISHED.test(path));
  if (published.length && !changed.some(isNote)) throw new Error(`no note in ${CHANGES} (see its README.md) about:\n${published.join("\n")}`);
}

const readIndex = (path: string) => (fs.existsSync(path) ? openIndex(fs.readFileSync(path, "utf8")) : null);

function publish(dir: string, action: string, version: string) {
  const current = readIndex(join(dir, "current.json"));
  const index =
    action === "release"
      ? release(current, JSON.parse(fs.readFileSync(join(dir, "version.json"), "utf8")))
      : action === "promote"
        ? promote(current, version)
        : action === "withdraw"
          ? withdraw(current, version)
          : null;
  if (!index) throw new Error(`release, promote or withdraw, not ${action}`);
  sign(dir, "index.json", index);
}

/** Writes <dir>/<name>, signed as the workflow that this runs in. */
export function sign(dir: string, name: string, index: object) {
  const text = JSON.stringify(index, null, 2);
  const [unsigned, bundle] = [join(dir, "unsigned"), join(dir, "bundle")];
  fs.writeFileSync(unsigned, text);
  execFileSync("cosign", ["sign-blob", "--yes", `--bundle=${bundle}`, unsigned], { stdio: ["ignore", "ignore", "inherit"] });
  fs.writeFileSync(join(dir, name), `${JSON.stringify({ index: text, bundle: JSON.parse(fs.readFileSync(bundle, "utf8")) })}\n`);
  for (const path of [unsigned, bundle]) fs.rmSync(path);
}

/** A dry run signs as someone else: ERF_SIGNER is its branch. */
export const signer = (real: Signer): Signer => (process.env.ERF_SIGNER ? { ...real, ref: process.env.ERF_SIGNER, environment: null } : real);

function verify(dir: string) {
  const seen = readIndex(join(dir, "current.json"))?.serial ?? 0;
  const index = openIndex(fs.readFileSync(join(dir, "index.json"), "utf8"), seen, signer(RELEASE));
  const file = join(dir, "erf.tar.gz");
  const [newest] = index.erf.versions;
  if (fs.existsSync(file) && newest) checkFile(file, newest);
  console.log(`ok: index ${index.serial}, ${JSON.stringify(index.erf.channels)}`);
}

if (import.meta.main) {
  const [command, dir = "", ...args] = process.argv.slice(2);
  try {
    if (command === "check") check(dir);
    else if (command === "plan") {
      const plan = planVersion(readNotes(), readIndex(join(dir, "current.json")), args[0]);
      fs.writeFileSync(join(dir, "plan.json"), `${JSON.stringify(plan, null, 2)}\n`);
    } else if (command === "publish") publish(dir, args[0] ?? "", args[1] ?? "");
    else if (command === "verify") verify(dir);
    else if (command === "page") console.log(asPage((JSON.parse(fs.readFileSync(join(dir, "version.json"), "utf8")) as Version).notes));
    else throw new Error("check, plan, publish, verify or page");
  } catch (error) {
    console.error(error instanceof Refused ? `refused: ${error.message}` : (error as Error).message);
    process.exit(1);
  }
}
