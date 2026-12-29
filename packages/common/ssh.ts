// The keys for logging in over SSH, as they are written down: root changes them (box/ssh.ts), the dashboard only reads.
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import type { By, SshKey } from "@erf/contract/request.ts";

export const DIR = "/var/lib/erf/ssh";
export const PEOPLE = `${DIR}/admin`;
/** Of the installer's: one "<type> <key>" on each line. */
export const REMOVED = `${DIR}/removed`;
export const INSTALLED = "/etc/ssh/authorized_keys.d/admin";
export const LIMIT = 50;
/** An RSA key of 2048 bits. */
const RSA_BYTES = 277;
/** The last second that sshd can read. */
export const NEVER = Date.UTC(9999, 11, 31) / 1000;

export const KEY = /(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com) ([A-Za-z0-9+/]+={0,2})(?: (.*))?$/;
const LINE = new RegExp(`^(?:expiry-time="(\\d{14})Z" )?${KEY.source}`);

export type Key = SshKey & { type: string; blob: string; until: number | null };

export function read(path: string) {
  try {
    return fs.readFileSync(path, "utf8").split("\n");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

const idOf = (blob: string) => createHash("sha256").update(Buffer.from(blob, "base64")).digest("hex");
/** As sshd writes it in its log. */
export const fingerprintOf = (id: string) => `SHA256:${Buffer.from(id, "hex").toString("base64").replace(/=+$/, "")}`;

/** What someone pasted: one public key and nothing else, so no options either. */
export function parseKey(text: string): Pick<Key, "id" | "type" | "blob" | "name"> | null {
  const [, type, blob, comment = ""] = new RegExp(`^${KEY.source}`).exec(text.trim()) ?? [];
  if (!type || !blob) return null;
  const bytes = Buffer.from(blob, "base64");
  const isType = bytes.length > 4 + type.length && bytes.readUInt32BE(0) === type.length && bytes.toString("latin1", 4, 4 + type.length) === type;
  if (!isType || bytes.toString("base64") !== blob || (type === "ssh-rsa" && bytes.length < RSA_BYTES)) return null;
  const id = idOf(blob);
  return { id, type, blob, name: comment.replace(/\p{C}/gu, "").trim().slice(0, 60) || fingerprintOf(id).slice(0, 19) };
}

const stampOf = (until: number) => new Date(Math.min(until, NEVER) * 1000).toISOString().replace(/\D/g, "").slice(0, 14);
const timeOf = (stamp: string) => Date.parse(stamp.replace(/^(....)(..)(..)(..)(..)(..)$/, "$1-$2-$3T$4:$5:$6Z")) / 1000;
/** The comment: whose it is, since when, and its name. */
export const lineOf = ({ until, type, blob, person, added, name }: Key) =>
  `${until === null ? "" : `expiry-time="${stampOf(until)}Z" `}${type} ${blob} ${person} ${added} ${name}\n`;

export const peoplesKeys = (path = PEOPLE): Key[] =>
  read(path).flatMap((line) => {
    const [, stamp, type, blob, comment = ""] = LINE.exec(line) ?? [];
    const [, person, added, name] = /^([0-9a-f-]{36}) (\d+) (.*)$/.exec(comment) ?? [];
    return type && blob && person ? [{ id: idOf(blob), person, name: name!, added: Number(added), type, blob, until: stamp ? timeOf(stamp) : null }] : [];
  });

export const removedKeys = (path = REMOVED) => read(path).flatMap((line) => parseKey(line) ?? []);

/** Also those with options, which host.nix may have. */
function installedKeys(): Key[] {
  const removed = removedKeys().map(({ id }) => id);
  const keys = read(INSTALLED).flatMap((line) => parseKey(KEY.exec(line)?.[0] ?? "") ?? []);
  return keys.filter(({ id }) => !removed.includes(id)).map((key) => ({ ...key, person: null, added: null, until: null }));
}

export const sshKeys = (): Key[] => [...installedKeys(), ...peoplesKeys()];

export type Asked =
  | { do: "add"; person: { id: string; name: string }; until: number | null; key: string; by: By }
  /** `person`: whose it is, for the history. */
  | { do: "remove"; id: string; person: string; by: By }
  /** Of all keys of someone. 0, or over: they lose them. */
  | { do: "until"; person: string; until: number | null };
