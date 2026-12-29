// Who may log in over SSH, as `admin`: see modules/ssh.nix. The installer's keys are in host.nix, and those of people in a
// file of their own. As root, `ssh.ts ssh-ask` changes that for the dashboard, which only reads.
import { execFile, execFileSync } from "node:child_process";
import * as fs from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { promisify } from "node:util";
import { claimedBy, record } from "@erf/common/changes.ts";
import { syncDir } from "@erf/common/lib.ts";
import { type Asked, DIR, fingerprintOf, type Key, KEY, lineOf, LIMIT, parseKey, PEOPLE, peoplesKeys, read, REMOVED, removedKeys, sshKeys } from "@erf/common/ssh.ts";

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

if (process.argv[2] === "ssh-ask") console.log(await answer(process.argv[3] ?? ""));
