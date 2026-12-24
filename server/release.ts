// What the release workflow publishes, and how to know that it did: one index of all versions, signed with the
// workflow's own identity (Sigstore, no key to keep), with the hash of every version's file in it.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const REPO = "https://github.com/elsmr/erf";
export const INDEX_URL = "https://raw.githubusercontent.com/elsmr/erf/releases/index.json";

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
  /** Store path of the x86 kernel. */
  kernel: string;
  withdrawn?: true;
};
export type Channel = "stable" | "beta";
/** Newest first. */
export type Published = { channels: Record<Channel, string | null>; versions: Version[] };
/** Something with version numbers of its own, such as the catalog, gets a key next to `erf`. */
export type Index = { serial: number; signed: string; erf: Published };

/** One file, so that nobody can fetch the index of today with the signature of yesterday. */
export type SignedIndex = { index: string; bundle: { verificationMaterial?: { certificate?: { rawBytes?: string } } } };

export type Signer = { ref: string; environment: string | null };
/** `release` is the environment that someone has to approve. A run without it gets another certificate. */
export const RELEASE: Signer = { ref: "refs/heads/master", environment: "release" };

export class Refused extends Error {}

/** An extension of Fulcio's certificates (1.3.6.1.4.1.57264.1.<id>, a UTF8String), as bytes: cosign can't check this one. */
const extension = (id: number, value: string) => {
  const text = Buffer.from(value);
  const header = [0x06, 0x0a, 0x2b, 0x06, 0x01, 0x04, 0x01, 0x83, 0xbf, 0x30, 0x01, id];
  return Buffer.concat([Buffer.from([...header, 0x04, text.length + 2, 0x0c, text.length]), text]);
};
const ENVIRONMENT = 23;

/** The index, if `signer` signed it and it is not older than the newest one seen so far. Needs cosign 3 in PATH. */
export function openIndex(text: string, seen = 0, { ref, environment }: Signer = RELEASE): Index {
  const { index, bundle } = JSON.parse(text) as SignedIndex;
  const dir = fs.mkdtempSync(join(tmpdir(), "erf-index-"));
  try {
    fs.writeFileSync(join(dir, "index"), index);
    fs.writeFileSync(join(dir, "bundle"), JSON.stringify(bundle));
    execFileSync(
      "cosign",
      [
        "verify-blob",
        "--bundle=bundle",
        `--certificate-identity=${REPO}/.github/workflows/release.yml@${ref}`,
        "--certificate-oidc-issuer=https://token.actions.githubusercontent.com",
        "index",
      ],
      { cwd: dir, stdio: "pipe" },
    );
  } catch (error) {
    throw new Refused(`the index is not signed by the release workflow: ${(error as { stderr?: Buffer }).stderr ?? error}`);
  } finally {
    fs.rmSync(dir, { recursive: true });
  }
  const certificate = Buffer.from(bundle.verificationMaterial?.certificate?.rawBytes ?? "", "base64");
  if (environment && !certificate.includes(extension(ENVIRONMENT, environment))) throw new Refused("nobody approved this index");
  const opened = JSON.parse(index) as Index;
  if (opened.serial < seen) throw new Refused(`the index is an old one: ${opened.serial}, seen ${seen}`);
  return opened;
}

export const sha256 = (path: string) => createHash("sha256").update(fs.readFileSync(path)).digest("hex");

export function checkFile(path: string, { version, sha256: expected }: Version) {
  if (sha256(path) !== expected) throw new Refused(`this is not the file of ${version}`);
}

/** What a channel offers; nothing while the version it points to is withdrawn. */
export const offered = ({ channels, versions }: Published, channel: Channel) =>
  versions.find(({ version, withdrawn }) => version === channels[channel] && !withdrawn) ?? null;
