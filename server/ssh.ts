// Who may log in over SSH, as `admin`: see modules/ssh.nix. The installer's keys are in host.nix, and those of people in a
// file of their own. As root, `ssh.ts ssh-ask` changes that for the dashboard, which only reads.
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { promisify } from "node:util";
import { claimedBy, record } from "./changes.ts";
import { answerOver, syncDir } from "./lib.ts";
import type { By, SshKey } from "./request.ts";

export const DIR = "/var/lib/erf/ssh";
const PEOPLE = `${DIR}/admin`;
/** Of the installer's: one "<type> <key>" on each line. */
const REMOVED = `${DIR}/removed`;
export const INSTALLED = "/etc/ssh/authorized_keys.d/admin";
const LIMIT = 50;
/** An RSA key of 2048 bits. */
const RSA_BYTES = 277;
/** The last second that sshd can read. */
const NEVER = Date.UTC(9999, 11, 31) / 1000;

const KEY = /(ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp(?:256|384|521)|sk-ssh-ed25519@openssh\.com|sk-ecdsa-sha2-nistp256@openssh\.com) ([A-Za-z0-9+/]+={0,2})(?: (.*))?$/;
const LINE = new RegExp(`^(?:expiry-time="(\\d{14})Z" )?${KEY.source}`);

type Key = SshKey & { type: string; blob: string; until: number | null };

function read(path: string) {
  try {
    return fs.readFileSync(path, "utf8").split("\n");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

const idOf = (blob: string) => createHash("sha256").update(Buffer.from(blob, "base64")).digest("hex");
/** As sshd writes it in its log. */
const fingerprintOf = (id: string) => `SHA256:${Buffer.from(id, "hex").toString("base64").replace(/=+$/, "")}`;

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
const lineOf = ({ until, type, blob, person, added, name }: Key) =>
  `${until === null ? "" : `expiry-time="${stampOf(until)}Z" `}${type} ${blob} ${person} ${added} ${name}\n`;

const peoplesKeys = (path = PEOPLE): Key[] =>
  read(path).flatMap((line) => {
    const [, stamp, type, blob, comment = ""] = LINE.exec(line) ?? [];
    const [, person, added, name] = /^([0-9a-f-]{36}) (\d+) (.*)$/.exec(comment) ?? [];
    return type && blob && person ? [{ id: idOf(blob), person, name: name!, added: Number(added), type, blob, until: stamp ? timeOf(stamp) : null }] : [];
  });

const removedKeys = (path = REMOVED) => read(path).flatMap((line) => parseKey(line) ?? []);

/** Also those with options, which host.nix may have. */
function installedKeys(): Key[] {
  const removed = removedKeys().map(({ id }) => id);
  const keys = read(INSTALLED).flatMap((line) => parseKey(KEY.exec(line)?.[0] ?? "") ?? []);
  return keys.filter(({ id }) => !removed.includes(id)).map((key) => ({ ...key, person: null, added: null, until: null }));
}

export const sshKeys = (): Key[] => [...installedKeys(), ...peoplesKeys()];

// --- as root ---

/** All of it or nothing, also when the disk is full or the power goes. */
function save(path: string, text: string) {
  fs.mkdirSync(DIR, { recursive: true, mode: 0o755 });
  const file = fs.openSync(`${path}.new`, "w", 0o644);
  try {
    fs.writeFileSync(file, text);
    fs.fsyncSync(file);
  } finally {
    fs.closeSync(file);
  }
  fs.renameSync(`${path}.new`, path);
  syncDir(DIR);
}
const savePeoples = (keys: Key[]) => save(PEOPLE, keys.map(lineOf).join(""));
const saveRemoved = (keys: Pick<Key, "type" | "blob">[]) => save(REMOVED, keys.map(({ type, blob }) => `${type} ${blob}\n`).join(""));

const run = promisify(execFile);

async function endOpen(ids: string[]) {
  const others = sshKeys().filter(({ id }) => !ids.includes(id)).map(({ id }) => fingerprintOf(id));
  const { stdout } = await run("loginctl", ["list-sessions", "--no-legend"]);
  for (const session of stdout.split("\n").flatMap((line) => line.trim().split(/\s+/)[0] || [])) {
    const { stdout: about } = await run("loginctl", ["show-session", session, "-p", "Service", "-p", "Leader"]).catch(() => ({ stdout: "" }));
    const leader = /^Leader=(\d+)$/m.exec(about)?.[1];
    if (!leader || !/^Service=sshd$/m.test(about)) continue;
    const { stdout: log } = await run("journalctl", ["-b", "-o", "cat", "--no-pager", `_PID=${leader}`, "_UID=0"]);
    const used = [...log.matchAll(/^Accepted publickey for admin from \S+ port \d+ ssh2: \S+ (SHA256:\S+)$/gm)].at(-1)?.[1];
    if (!used || !others.includes(used)) await run("loginctl", ["terminate-session", session]).catch(() => {});
  }
}

/** Those that came in with one of these keys, or with one that the log doesn't tell any more. */
async function endSessions(ids: string[]) {
  await endOpen(ids);
  // One that sshd was just letting in is not in logind's list yet.
  await setTimeout(2000);
  await endOpen(ids);
}

/** Those of a backup, in `dir`. `admins`: who may have one. `idOf`: people who were made here can be someone in the backup. */
export async function bringBackKeys(dir: string, admins: string[], idOf: (person: string) => string) {
  // Or whoever set up this box, with a key that was removed from the one before, could not get in any more.
  const inUse = read(join(dir, "installed")).flatMap((line) => parseKey(KEY.exec(line)?.[0] ?? "")?.id ?? []);
  const removed = [...removedKeys(), ...removedKeys(join(dir, "removed")).filter(({ id }) => !inUse.includes(id))];
  const here = peoplesKeys().map((key) => ({ ...key, person: idOf(key.person!) }));
  const back = peoplesKeys(join(dir, "admin")).filter(({ id, person }) => admins.includes(person!) && ![...here, ...removed].some((key) => key.id === id));
  savePeoples([...here, ...back].slice(0, LIMIT));
  if (removed.length === 0) return;
  saveRemoved(removed);
  // It reads that list when it starts; who is in stays in.
  await run("systemctl", ["restart", "sshd.service"]);
}

const isPerson = (value: unknown): value is { id: string; name: string } => {
  const by = claimedBy(value);
  return by !== null && typeof by === "object" && /^[0-9a-f-]{36}$/.test(by.id);
};
const isUntil = (value: unknown): value is number | null => value === null || Number.isSafeInteger(value);

/** One that ssh-keygen can't read makes it refuse the whole list that has it. */
function isReadable({ type, blob }: Pick<Key, "type" | "blob">) {
  try {
    execFileSync("ssh-keygen", ["-l", "-f", "-"], { input: `${type} ${blob}\n`, stdio: ["pipe", "ignore", "ignore"] });
    return true;
  } catch {
    return false;
  }
}

type Asked =
  | { do: "add"; person: { id: string; name: string }; until: number | null; key: string; by: By }
  /** `person`: whose it is, for the history. */
  | { do: "remove"; id: string; person: string; by: By }
  /** Of all keys of someone. 0, or over: they lose them. */
  | { do: "until"; person: string; until: number | null };

async function answer(line: string): Promise<string> {
  const asked = JSON.parse(line) as Asked;
  const keys = peoplesKeys();
  if (asked.do === "add") {
    const key = parseKey(asked.key);
    if (!key || !isPerson(asked.person) || !isUntil(asked.until) || !isReadable(key)) return "refused";
    if (keys.length >= LIMIT || [...sshKeys(), ...removedKeys()].some(({ id }) => id === key.id)) return "refused";
    savePeoples([...keys, { ...key, person: asked.person.id, added: Math.floor(Date.now() / 1000), until: asked.until }]);
    record({ what: "ssh-add", key: key.name, person: asked.person.name, by: claimedBy(asked.by) });
    return "done";
  }
  if (asked.do === "remove") {
    const key = sshKeys().find(({ id }) => id === asked.id);
    if (!key || !isReadable(key)) return "refused";
    if (key.person === null) {
      saveRemoved([...removedKeys(), key]);
      await run(process.env.ERF_REFUSE_REMOVED!, []);
    } else savePeoples(keys.filter(({ id }) => id !== key.id));
    record({ what: "ssh-remove", key: key.name, person: key.person === null ? null : String(asked.person).slice(0, 100), by: claimedBy(asked.by) });
    await endSessions([key.id]);
    return "done";
  }
  if (asked.do !== "until" || !isUntil(asked.until)) return "refused";
  const own = keys.filter(({ person }) => person === asked.person);
  const isOver = asked.until !== null && asked.until <= Date.now() / 1000;
  savePeoples(keys.flatMap((key) => (key.person !== asked.person ? [key] : isOver ? [] : [{ ...key, until: asked.until }])));
  if (isOver && own.length > 0) await endSessions(own.map(({ id }) => id));
  return "done";
}

// --- for the dashboard ---

/** Whether root did it. */
export const askSsh = async (asked: Asked) => (await answerOver("/run/erf-ssh-ask.sock", JSON.stringify(asked))).trim() === "done";

/** Before someone's rights change, so that a key never outlives them. `until`: 0 for who may have none. */
export async function keepKeys(person: string, until: number | null) {
  const wanted = until === null || until === 0 ? until : Math.min(until, NEVER);
  if (!peoplesKeys().some((key) => key.person === person && key.until !== wanted)) return;
  if (!(await askSsh({ do: "until", person, until: wanted }))) throw new Error(`the box did not change the SSH keys of ${person}`);
}

// Not import.meta.main: this is also in the dashboard's one file.
if (process.argv[2] === "ssh-ask") console.log(await answer(process.argv[3] ?? ""));
