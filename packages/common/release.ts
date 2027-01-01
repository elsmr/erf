// What the release workflow publishes, and how to know that it did: one index of all versions, signed with the
// workflow's own identity (Sigstore, no key to keep), with the hash of every version's file in it.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const REPO = "https://github.com/elsmr/erf";
export const INDEX_URL = "https://raw.githubusercontent.com/elsmr/erf/releases/index.json";
export const APPS_URL = "https://raw.githubusercontent.com/elsmr/erf/releases/apps.json";
/** Versions are never taken out of that one, and a box refuses a longer one. */
export const MAX_APPS_BYTES = 32 * 1024 * 1024;

/** The most important first. */
export const KINDS = ["security", "features", "fixes"] as const;
export type Kind = (typeof KINDS)[number];

export type Version = {
  version: string;
  date: string;
  kind: Kind;
  /** In plain words, for people; `{box}` is the box's name. */
  notes: string[];
  url: string;
  /** Of the file. */
  sha256: string;
  /** Of what is in it: what a flake.lock wants. */
  narHash: string;
  /** Of the file, in bytes; what a box has to download with it depends on what the box has. */
  size: number;
  /** Compared with the version before it. A box that skips versions needs one if any of them does. */
  restart: boolean;
  /** Store paths on x86 of what a box restarts for: the kernel, the first boot stage, the drivers. As in needsRestart in apply.ts. */
  boot: string[];
  withdrawn?: true;
};
export type Channel = "stable" | "beta";
/** Newest first. */
export type Published = { channels: Record<Channel, string | null>; versions: Version[] };
export type Index = { serial: number; signed: string; erf: Published };

/** One version of an app in the catalog. Its files are in the repo, at apps/<app>/ in `commit`. */
export type AppVersion = {
  app: string;
  /** The maker's, then our own number: 4.0.1-2. */
  version: string;
  date: string;
  manifestVersion: number;
  /** These two never change: the app's data hangs on them. */
  uid: number;
  secrets: string[];
  /** Each with its tag and digest. */
  images: string[];
  commit: string;
  /** Of GitHub's archive/<commit>.tar.gz, unpacked: what a box gets the app from. */
  narHash: string;
  /** The SHA-256 of each. */
  files: Record<string, string>;
  withdrawn?: true;
};
/** apps.json, next to index.json. Newest first, which the numbers don't say: every maker has their own way of counting. */
export type AppIndex = { serial: number; signed: string; apps: AppVersion[] };

/** One file, so that nobody can fetch the index of today with the signature of yesterday. */
export type SignedIndex = { index: string; bundle: { verificationMaterial?: { certificate?: { rawBytes?: string } } } };

export type Signer = { workflow: string; ref: string; environment: string | null };
/** `release` is the environment that someone has to approve. A run without it gets another certificate. */
export const RELEASE: Signer = { workflow: "release.yml", ref: "refs/heads/master", environment: "release" };
/** Nobody approves these after the merge, so they must never count as a list of erf's own versions. */
export const APPS: Signer = { ...RELEASE, workflow: "apps.yml", environment: "apps" };

export class Refused extends Error {}
/** Someone may hold back a newer one, but GitHub also gives out old ones for some minutes after a release. */
export class OldList extends Refused {}

/** An extension of Fulcio's certificates (1.3.6.1.4.1.57264.1.<id>, a UTF8String), as bytes: cosign can't check this one. */
const extension = (id: number, value: string) => {
  const text = Buffer.from(value);
  const header = [0x06, 0x0a, 0x2b, 0x06, 0x01, 0x04, 0x01, 0x83, 0xbf, 0x30, 0x01, id];
  return Buffer.concat([Buffer.from([...header, 0x04, text.length + 2, 0x0c, text.length]), text]);
};
const ENVIRONMENT = 23;

/** Whether cosign says yes. Why not goes to the log. */
function cosign(dir: string, ...args: string[]) {
  const { status, signal, error, stderr } = spawnSync("cosign", args, {
    cwd: dir,
    // Sigstore's keys change. Without a cache cosign begins at those it was built with and catches up, however old it is.
    env: { ...process.env, TUF_ROOT: join(dir, "keys") },
    stdio: ["ignore", "ignore", "pipe"],
    timeout: 120_000,
  });
  if (status !== 0) process.stderr.write(stderr ?? "");
  if (status === null) throw new Error(`the program that checks new versions did not work: ${error?.message ?? signal}`);
  return status === 0;
}

function parseSigned(text: string): SignedIndex {
  try {
    const { index, bundle } = JSON.parse(text);
    if (typeof index === "string" && bundle) return { index, bundle };
  } catch {}
  throw new Refused("this is not a list of versions");
}

/**
 * The index, if `signer` signed it and it is not older than the newest one seen so far. Needs cosign 3 in PATH, and the
 * internet. Anything but `Refused` says nothing about the index: try again later.
 */
export function openIndex<T extends { serial: number } = Index>(text: string, seen = 0, { workflow, ref, environment }: Signer = RELEASE): T {
  const { index, bundle } = parseSigned(text);
  const dir = fs.mkdtempSync(join(tmpdir(), "erf-index-"));
  try {
    fs.writeFileSync(join(dir, "index"), index);
    fs.writeFileSync(join(dir, "bundle"), JSON.stringify(bundle));
    const signed = () =>
      cosign(
        dir,
        "verify-blob",
        "--bundle=bundle",
        `--certificate-identity=${REPO}/.github/workflows/${workflow}@${ref}`,
        "--certificate-oidc-issuer=https://token.actions.githubusercontent.com",
        // The identity names the workflow's file; another repository that calls it would get the same one.
        `--certificate-github-workflow-repository=${new URL(REPO).pathname.slice(1)}`,
        "index",
      );
    if (!signed()) {
      // verify-blob fails the same way without internet; this only fetches the keys. It may have been gone for a moment only.
      if (!cosign(dir, "initialize")) throw new Error("can't reach sigstore.dev to check who made this list of versions");
      if (!signed()) throw new Refused("this list of versions was not made by the release workflow");
    }
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
  const certificate = Buffer.from(bundle.verificationMaterial?.certificate?.rawBytes ?? "", "base64");
  if (environment && !certificate.includes(extension(ENVIRONMENT, environment))) throw new Refused("nobody approved this list of versions");
  const opened = JSON.parse(index) as T;
  if (opened.serial < seen) throw new OldList(`this list of versions is an old one: ${opened.serial}, seen ${seen}. Just after a release that passes in a few minutes`);
  return opened;
}

export const sha256 = (path: string) => createHash("sha256").update(fs.readFileSync(path)).digest("hex");

export function checkFile(path: string, { version, sha256: expected }: Version) {
  if (sha256(path) !== expected) throw new Refused(`this is not the file of ${version}`);
}

/** What a channel offers; nothing while the version it points to is withdrawn. */
export const offered = ({ channels, versions }: Published, channel: Channel) =>
  versions.find(({ version, withdrawn }) => version === channels[channel] && !withdrawn) ?? null;
