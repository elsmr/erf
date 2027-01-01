// Backs up the box to other places and restores it, with restic; see modules/backup.nix for when. Runs as root.
//
// Every place has one encrypted repository for this box, opened by its recovery code. Backups are tagged
// `config` (the box itself) or `data` plus `app=<id>`, with `path=<folder>` and `without=<folder>` for what is in them:
// restoring one must leave alone what it does not have. Those of an app have its data in `data/`, and next to it its
// generated passwords if they are tagged `secrets`. What an app has in a shared folder is not in them.
//
// A shared folder has backups of its own, tagged `shared` plus `folder=<id>`, with `name=`, `kind=` and `limit=` to make it
// again after someone deleted it. Not `data`: a version that doesn't know them leaves them alone.

import * as fs from "node:fs";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  type App,
  awaited,
  backupInfo,
  hasBackups,
  type CodeAnswer,
  type DiskName,
  disks,
  type Folder,
  isClockSet,
  KEEP_REPLACED_DAYS,
  listedBackups,
  parseSetup,
  type Place,
  type Job,
  readConf,
  readReport,
  readReports,
  readRestore,
  type Report,
  type Restore,
  RESTORES,
  SETUP,
  SETUP_LIMIT,
  SETUP_REQUESTS,
  type SetupRequest,
  SHEET_SHOWN,
  sheetText,
  STARTS_AFTER,
  STATE,
  usersOf,
  WAITING,
  waitingApps,
  waitingList,
  whyWaiting,
} from "@erf/common/backup-api.ts";
import { uidsIn } from "@erf/common/app-file.ts";
import { addHistory, claimedBy, HISTORY, record, withBy } from "@erf/common/changes.ts";
import { readDrives } from "@erf/common/drives.ts";
import { exec, INFLIGHT, isStopped, jsonFiles, PATIENCE, readIfThere, readJson, readSpooled, REQUESTS, setStopped, STATUS, STOPPED_APPS, syncDir, timeZoneIn, wait, works, write } from "@erf/common/lib.ts";
import {
  accessIn,
  ACTIONS,
  type AppPatch,
  type ApplyStatus,
  type BackupErrorCode,
  type BackupInfo,
  type BackupState,
  type BackupTrouble,
  type BackupWarning,
  type By,
  foldersAsNow,
  foldersIn,
  idIn,
  isObject,
  PLACE,
  placeOf,
  type PlaceSetting,
  type RecoverySheet,
  secretLineOf,
  SHARED_FOLDER,
  type SharedFolderSetting,
  withoutPublic,
} from "@erf/contract/request.ts";
import { DIR as SSH, INSTALLED as INSTALLED_KEYS } from "@erf/common/ssh.ts";
import { type AppsLock, fetchRepo, limited } from "@erf/common/versions.ts";
import { bringBackKeys } from "./ssh.ts";

const REPO = "/etc/nixos";
const SECRETS = "/var/lib/erf/secrets";
const CODE = `${SECRETS}/recovery-code`;
const NEXT_CODE = `${CODE}.next`;
// Restored, but not in use before the rest of the box is: with it, this box would add its own empty self to the backups.
const RESTORED_CODE = `${SECRETS}/.recovery-code-restored`;
/** Who may use the dashboard; packages/server/people.ts writes to it all the time. */
const PEOPLE = "/var/lib/erf/people/people.sqlite";
const PEOPLE_COPY = "/var/lib/erf/people-backup/people.sqlite";
/** Restored, but not in use yet, like RESTORED_CODE. Their SSH keys are beside it. */
const RESTORED_PEOPLE = "/var/lib/erf/people-restored/people.sqlite";
const CONFIG = [REPO, SECRETS, WAITING, PEOPLE_COPY, SSH, STOPPED_APPS, HISTORY, "/etc/localtime"];
const KNOWN = `${STATE}/known.json`;
const KNOWN_HOSTS = `${STATE}/known_hosts`;
const DEPLOY = "/var/lib/erf/deploy";
/** In REPO: which version the box has of each app of the catalog. */
const APPS_LOCK = "apps.lock";
/** Has the secrets in it for as long as a restore of the settings takes. */
const RESTORED = "/var/lib/erf/restored";
/** In REPO: what `erf boxes install` found in the machine, and the erf that it installed. The one of the backup can be years old. */
const INSTALLED = ["facter.json", "flake.nix", "flake.lock"];

// On the apps' filesystem, because folders get moved between them.
export const WORK = join(readConf().dataDir, ".backup");
const JOURNAL = `${STATE}/moving.json`;
const STOPPED = "/run/erf-backup-stopped";
const REPLACED = join(WORK, "replaced");
/** The passwords that belong with what is in REPLACED, under the same names. */
const REPLACED_SECRETS = join(WORK, "replaced-secrets");
/** What the dashboard asked erf-restore.service to do; see `ask`. */
const ASKED = "/run/erf-restore.json";
const APP_TIMEOUT = 180 * PATIENCE;
/** Milliseconds. */
const PROBE_TIMEOUT = 120_000 * PATIENCE;
/** Milliseconds. */
const FROZEN_AT_MOST = 20_000;
const SPARE = 2 ** 30;

const KEEP_CONFIG = ["--keep-last=20", "--keep-daily=30", "--keep-monthly=24"];
const KEEP_DATA = ["--keep-daily=7", "--keep-weekly=5", "--keep-monthly=12"];

/** The message is for the box's people. */
class Problem extends Error {
  readonly code: BackupTrouble;
  readonly log: string;
  constructor(code: BackupTrouble, message: string, log = "") {
    super(message);
    this.code = code;
    this.log = log.slice(-4096);
  }
}
const UNKNOWN = "something went wrong with the backup; ask whoever set up the box";
/** For the box's people, whatever happened. */
const warningOf = (error: unknown): BackupWarning =>
  error instanceof Problem ? { code: error.code, text: error.message } : { code: "unknown", text: UNKNOWN };

// An app is known by its id, and a shared folder by this: in reports, WAITING, WORK, the journal and at the command line.
const keyOf = (folder: string) => `${SHARED_FOLDER}${folder}`;
const folderIn = (key: string) => (key.startsWith(SHARED_FOLDER) ? key.slice(SHARED_FOLDER.length) : null);
const folderDir = (folder: string) => join(readConf().dataDir, "folders", folder);
/** What its backups are tagged with. */
const tagOf = (key: string) => (folderIn(key) === null ? `app=${key}` : `folder=${folderIn(key)}`);

const now = () => Math.floor(Date.now() / 1000);
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function writeSecret(path: string, text: string) {
  const tmp = join(dirname(path), `.${basename(path)}.tmp`);
  fs.writeFileSync(tmp, text, { mode: 0o600, flush: true });
  fs.renameSync(tmp, path);
  syncDir(dirname(path));
}
const readSecret = (path: string) => fs.readFileSync(path, "utf8").trim();

/** Bytes. */
async function sizeOf(paths: string[]) {
  const existing = paths.filter((path) => fs.existsSync(path));
  if (existing.length === 0) return 0;
  const { stdout } = await exec("du", ["-sk", "--", ...existing]);
  return stdout.trimEnd().split("\n").reduce((sum, line) => sum + Number(line.split("\t")[0]) * 1024, 0);
}

function needSpace(bytes: number, what: string) {
  const { bavail, bsize } = fs.statfsSync(WORK);
  if (bavail * bsize < bytes + SPARE) throw new Problem("box-full", `the box is too full to ${what}`);
}

// --- sign-ins ---

/** Next to a sign-in that came through the dashboard: the only address it is for. */
type GivenFor = { repository: string; hash: string };
const givenFor = (secretFile: string) => `${secretFile}.for`;
const hashOf = (secret: string) => createHash("sha256").update(secret.trim()).digest("hex");

/**
 * Whoever broke into the dashboard can choose any address, and would get the password that is kept here. Letter for letter:
 * asking once too often is better than guessing what is the same server. Without a note about it, someone with root put the
 * sign-in there, for the address in host.nix.
 */
function isFor({ repository, chosen }: Address, secretFile: string) {
  const note = givenFor(secretFile);
  const given = fs.existsSync(note) ? readJson<GivenFor>(note) : null;
  return given?.hash === hashOf(readSecret(secretFile)) ? given.repository === repository : !chosen;
}

/** For each place its own: trusting another computer for one says nothing about the others. A new one starts with all. */
function hostsOf(name: string) {
  const hosts = `${KNOWN_HOSTS}-${name}`;
  if (!fs.existsSync(hosts)) {
    const all = fs.readdirSync(STATE).filter((file) => /^known_hosts(-|$)/.test(file));
    const lines = all.flatMap((file) => fs.readFileSync(join(STATE, file), "utf8").split("\n").filter(Boolean));
    // Whole or not at all: with half of it, whoever answers would be trusted. Two jobs can be here at once.
    const tmp = join(STATE, `.${basename(hosts)}.${process.pid}.tmp`);
    fs.writeFileSync(tmp, [...new Set(lines)].map((line) => `${line}\n`).join(""), { mode: 0o600, flush: true });
    fs.renameSync(tmp, hosts);
  }
  return hosts;
}

// --- restic ---

const TOO_LONG = -1;
type Result = { code: number; out: string; log: string };

/** `at`: another place than the one in use under this name. `tmp`: what restic finds in /tmp. */
type Options = { cwd?: string; code?: string; timeout?: number; at?: Address; tmp?: string; /** With `--json`: 0 to 1. */ onShare?: (share: number) => unknown };
type Address = Pick<Place, "repository" | "kind" | "secretFile" | "chosen"> & { knownHosts?: string };

async function attempt(name: string, args: string[], options: Options = {}): Promise<Result> {
  const address: Address = options.at ?? readConf().places[name]!;
  const { repository, kind, secretFile, knownHosts = hostsOf(name) } = address;
  if (secretFile && !isFor(address, secretFile)) {
    throw new Problem("sign-in-elsewhere", "the sign-in was not given for this address; fill it in again", repository);
  }
  const code = options.code ?? (fs.existsSync(CODE) ? readSecret(CODE) : "unknown");
  const [keyId, ...key] = kind === "s3" ? readSecret(secretFile!).split(":") : [];
  const env = {
    ...process.env,
    RESTIC_REPOSITORY: repository,
    RESTIC_PASSWORD: code,
    RESTIC_PROGRESS_FPS: "0.5",
    ...(kind === "s3" && { AWS_ACCESS_KEY_ID: keyId, AWS_SECRET_ACCESS_KEY: key.join(":") }),
    ...(kind === "ssh" && { ERF_BACKUP_PASSWORD_FILE: secretFile!, SSH_ASKPASS_REQUIRE: "force" }),
  };
  // Whoever answers first is what we stay with: a false one can refuse backups, but neither read nor change them.
  const ssh = () => {
    const signIn = readSecret(secretFile!).startsWith("-----BEGIN")
      ? `-i ${secretFile} -o IdentitiesOnly=yes -o BatchMode=yes`
      : "-o PubkeyAuthentication=no -o NumberOfPasswordPrompts=1";
    const host = `-o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=${knownHosts}`;
    return `-F none ${signIn} ${host} -o ConnectTimeout=30 -o ServerAliveInterval=30`;
  };
  /** restic sometimes stops before it has passed on what ssh said. */
  const askSsh = async () => {
    const [, server, port] = /^sftp:\/\/([^:/]+):(\d+)/.exec(repository) ?? [];
    if (!server) return "";
    const asked = exec("ssh", [...ssh().split(" "), "-p", port!, server, "-s", "sftp"], { env, timeout: 45_000 });
    asked.child.stdin?.end();
    return asked.then(() => "", ({ stderr }: { stderr: string }) => `${stderr}\n`);
  };
  const { uploadLimit } = readConf();
  const limit = uploadLimit && kind !== "disk" ? [`--limit-upload=${uploadLimit}`] : [];
  const ours = ["--retry-lock=30m", ...limit, ...(kind === "ssh" ? ["-o", `sftp.args=${ssh()}`] : [])];
  const [command, ...before] = options.tmp
    ? ["unshare", "--mount", "/bin/sh", "-c", 'mount --bind "$1" /tmp && shift && exec "$@"', "sh", options.tmp, "restic"]
    : ["restic"];
  try {
    const running = exec(command!, [...before, ...ours, ...args], {
      cwd: options.cwd ?? "/",
      env,
      maxBuffer: 2 ** 28,
      timeout: options.timeout ?? 0,
    });
    const { onShare } = options;
    if (onShare) running.child.stdout?.on("data", (chunk) => {
      const share = /"percent_done":([\d.]+)/.exec(String(chunk))?.[1];
      if (share) onShare(Number(share));
    });
    const { stdout, stderr } = await running;
    return { code: 0, out: stdout, log: stderr };
  } catch (error) {
    const failed = error as { code?: number | string; killed?: boolean; signal?: string; stdout?: string; stderr?: string };
    if (typeof failed.code !== "number" && !failed.signal) throw error;
    // What `dump` puts out is secret.
    const out = args[0] === "dump" || options.onShare ? "" : (failed.stdout ?? "");
    const said = `${failed.stderr ?? ""}\n${out}`.trim();
    const log = said.includes("unable to start the sftp session") ? `${await askSsh()}${said}` : said;
    console.error(`${name}: restic ${args[0]} failed (${failed.killed ? "took too long" : (failed.signal ?? failed.code)})\n${log}`);
    return { code: failed.killed ? TOO_LONG : Number(failed.code), out: failed.stdout ?? "", log };
  }
}

function explain({ code, log }: Result): [BackupTrouble, string] {
  if (code === 10) return ["gone", "there are no backups of this box there"];
  if (code === 12) return ["wrong-code", "the recovery code on this box does not open the backups there"];
  if (code === 3) return ["incomplete", "some files could not be read"];
  if (code === 11) return ["busy", "something else is still busy with the backups there"];
  if (/host key verification failed|identification has changed/i.test(log)) {
    return ["other-host", "a different computer answers there than before"];
  }
  // Not made here: how a bucket is set up (region, how long deleted files are kept) is up to whoever pays for it.
  if (/bucket does not exist/i.test(log)) return ["gone", "the bucket for backups does not exist"];
  if (/no space left|quota|disk full|insufficient storage/i.test(log)) return ["full", "the backup place is full"];
  if (/permission denied|access ?denied|invalid ?access ?key|signature we calculated|forbidden/i.test(log)) {
    return ["sign-in-refused", "the sign-in to the backup place does not work"];
  }
  if (/contains errors|ciphertext verification failed|invalid data returned/i.test(log)) {
    return ["damaged", "the backups there are damaged"];
  }
  if (code === TOO_LONG || /resolve host|no such host|refused|timed? ?out|no route|unreachable|closed connection|i\/o error/i.test(log)) {
    return ["unreachable", "the backup place cannot be reached"];
  }
  return ["unknown", UNKNOWN];
}

async function restic(name: string, args: string[], options?: Options) {
  const result = await attempt(name, args, options);
  if (result.code !== 0) throw new Problem(...explain(result), result.log);
  return result.out;
}

/**
 * Through /tmp, as short as the DATA_NAME that the backup was read through: with the whole name of `next` before it, a path
 * that an app made long enough does not fit, and then restic fails for all that is in the backup.
 */
const restoreTo = (name: string, { id }: Saved, next: string, key: string) =>
  restic(name, ["restore", `${id}:/${DATA_NAME}`, "--target=/tmp", "--sparse", "--json"], {
    tmp: next,
    onShare: (share) => Math.floor(share * 100) === Math.floor((readRestore(key)?.share ?? 0) * 100) || tell(key, { share }),
  });

/** What restic says about a backup itself counts holes in files, and a file with two names twice. */
async function spaceFor(name: string, backup: Saved): Promise<number> {
  // It takes no id together with a host, which RESTIC_HOST sets.
  const { out } = await attempt(name, ["stats", "--json", "--mode=raw-data", "--host=", backup.id]);
  return (out && JSON.parse(out).total_uncompressed_size) || sizeIn(backup);
}

/**
 * Backs up `paths` under `tag`. restic also keeps a copy when it could not read everything; that one gets another tag, so
 * that nothing takes it for a good one: not the reports, not what gets restored, not the choice of what to drop.
 */
async function save(name: string, tag: string, args: string[], cwd = "/") {
  const result = await attempt(name, ["backup", `--tag=${tag}`, "--group-by=host,tags", "--quiet", "--json", ...args], { cwd });
  if (result.code === 3) {
    const id = /"snapshot_id":"([0-9a-f]+)"/.exec(result.out)?.[1];
    // It takes no id together with a host, which RESTIC_HOST sets.
    if (id) await restic(name, ["tag", "--host=", `--remove=${tag}`, `--add=${INCOMPLETE}${tag}`, id]);
  }
  if (result.code !== 0) throw new Problem(...explain(result), result.log);
}
const INCOMPLETE = "incomplete-";

/** What restic calls a snapshot. */
type Saved = { id: string; time: string; tags?: string[]; summary?: { total_bytes_processed: number } };
const savedAt = async (name: string, tag: string, code?: string): Promise<Saved[]> =>
  JSON.parse(await restic(name, ["snapshots", "--json", `--tag=${tag}`], { code }));
const secondsOf = ({ time }: Saved) => Math.floor(Date.parse(time) / 1000);
const sizeIn = ({ summary }: Saved) => summary?.total_bytes_processed ?? 0;
const byAge = (a: Saved, b: Saved) => secondsOf(b) - secondsOf(a);
const tagged = ({ tags }: Saved, key: string) =>
  (tags ?? []).flatMap((tag) => (tag.startsWith(`${key}=`) ? [tag.slice(key.length + 1)] : []));

/** Throws unless there is something to talk to. */
function checkAccess(name: string) {
  const { secretFile, device, mount } = readConf().places[name]!;
  if (secretFile && !fs.existsSync(secretFile)) {
    throw new Problem("sign-in-missing", "the sign-in to the backup place is missing", `${secretFile} does not exist`);
  }
  if (!device || !mount) return;
  if (!fs.existsSync(device)) throw new Problem("unplugged", "the backup disk is not plugged in");
  try {
    // Going there mounts it.
    fs.readdirSync(mount);
  } catch (error) {
    throw new Problem("disk-broken", "the backup disk does not work", messageOf(error));
  }
  // Or the backups would fill up the box itself.
  if (fs.statSync(mount).dev === fs.statSync(dirname(mount)).dev) throw new Problem("disk-broken", "the backup disk does not work", `${mount} is not mounted`);
}

/** Without waiting for whoever is using it: that would look like a place that cannot be reached. */
const PROBE = ["cat", "config", "--no-lock"];

async function open(name: string, code?: string) {
  checkAccess(name);
  await restic(name, PROBE, { code, timeout: PROBE_TIMEOUT });
  await dropStaleLocks(name, code);
}

/** Only of processes that are gone. One that a power cut left during a check or prune would stop everything else. */
const dropStaleLocks = (name: string, code?: string) => restic(name, ["unlock"], { code });

const FOREIGN = "there are backups of this box there already, and it does not have their recovery code";

/** Without a code: do backups exist that need the one this box should have had? Then it must not make up another. */
async function replacesAnother(names: string[]) {
  if (fs.existsSync(CODE)) return false;
  const probes = names.map(async (name) => {
    try {
      checkAccess(name);
      return (await attempt(name, PROBE, { timeout: PROBE_TIMEOUT })).code === 12;
    } catch (error) {
      if (error instanceof Problem) return false;
      throw error;
    }
  });
  return (await Promise.all(probes)).includes(true);
}

/** Also makes a new place ready. Only for the config job: there is never more than one of it. */
async function openOrCreate(name: string, isReplacement: boolean) {
  checkAccess(name);
  const { repository } = readConf().places[name]!;
  const known = fs.existsSync(KNOWN) ? readJson<string[]>(KNOWN) : [];
  const probe = await attempt(name, PROBE, { timeout: PROBE_TIMEOUT });
  if (probe.code === 12 && !fs.existsSync(CODE)) throw new Problem("wrong-code", FOREIGN);
  if (probe.code === 10) {
    if (known.includes(repository)) throw new Problem("gone", "the backups that were there are gone", `see ${KNOWN}`);
    if (isReplacement) throw new Problem("wrong-code", "there are backups of this box in another place, and it does not have their recovery code");
    if (!fs.existsSync(CODE)) writeSecret(CODE, `${newCode()}\n`);
    await restic(name, ["init"]);
  } else if (probe.code !== 0) throw new Problem(...explain(probe), probe.log);
  else await dropStaleLocks(name);
  if (!known.includes(repository)) write(KNOWN, [...known, repository]);
}

// --- recovery code ---

// Without I, L, O and U.
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
/** 120 bits, in the form that restic gets it too: whoever has the paper can use restic by itself. */
const newCode = () =>
  [...randomBytes(24)].map((byte) => ALPHABET[byte % ALPHABET.length]).join("").match(/.{4}/g)!.join("-");

function currentCode() {
  if (!fs.existsSync(CODE)) throw new Problem("unknown", "there is no recovery code yet; the first backup makes it");
  return readSecret(CODE);
}

/** The new code works everywhere before the old one stops working anywhere, so an interruption never locks anyone out. */
async function replaceCode() {
  await finishReplacing();
  const names = Object.keys(readConf().places);
  const old = currentCode();
  for (const name of names) await open(name);
  writeSecret(NEXT_CODE, `${newCode()}\n`);
  for (const name of names) await restic(name, ["key", "add", `--new-password-file=${NEXT_CODE}`], { code: old });
  // A place that was made ready with the old code in the meantime would never open again.
  if (Object.keys(readConf().places).join() !== names.join()) throw new Problem("busy", "a backup place was just added or removed; try again");
  // Before, or a power cut would leave a new code that counts as shown; and after, as someone may just be shown the old one.
  fs.rmSync(SHEET_SHOWN, { force: true });
  writeSecret(CODE, `${readSecret(NEXT_CODE)}\n`);
  fs.rmSync(SHEET_SHOWN, { force: true });
  // Not a failure from here on: the new code is the one to write down.
  await finishReplacing().catch((error: unknown) =>
    console.error(`The old recovery code still works in some places, which is tried again every night: ${messageOf(error)}`),
  );
}

async function finishReplacing() {
  if (!fs.existsSync(NEXT_CODE)) return;
  if (fs.existsSync(CODE) && readSecret(CODE) === readSecret(NEXT_CODE)) {
    for (const name of Object.keys(readConf().places)) {
      await open(name);
      const keys = JSON.parse(await restic(name, ["key", "list", "--json"])) as { id: string; current: boolean }[];
      for (const { id, current } of keys) if (!current) await restic(name, ["key", "remove", id]);
    }
  }
  fs.rmSync(NEXT_CODE);
}

/** For showing to someone: from then on it counts as seen. */
function recoverySheet(): RecoverySheet {
  const code = currentCode();
  write(SHEET_SHOWN, now());
  // Replaced in the meantime: the old one is of no use to them.
  if (currentCode() !== code) return recoverySheet();
  return { code, places: Object.entries(readConf().places).map(([name, { repository }]) => `${name}: ${repository}`) };
}

/**
 * To the dashboard, which has no other way to the code. Over the socket that is stdin: what goes to stdout is in the
 * journal. See modules/backup.nix.
 */
async function answer(request: string | undefined, said: string | undefined) {
  const answered = async (): Promise<CodeAnswer> => {
    if (request === "busy") return { refused: { error: "a backup is running; try again when it is done", code: "backup-running" } };
    if (!fs.existsSync(CODE)) return { refused: { error: "there is no recovery code yet; the first backup makes it", code: "no-recovery-code" } };
    if (request === "show") return { sheet: recoverySheet() };
    await undoUnfinished();
    await replaceCode();
    return { sheet: null };
  };
  const result = await answered().catch((error: unknown): CodeAnswer => {
    console.error(`the recovery code: ${messageOf(error)}`);
    const { code, text } = warningOf(error);
    return { refused: { error: text, code } };
  });
  if (!("refused" in result)) record({ what: request === "show" ? "code-show" : "code-replace", by: withBy(`${request} ${said}`)[1] });
  fs.writeSync(0, JSON.stringify(result));
}

const sheet = () => sheetText(process.env.RESTIC_HOST!, recoverySheet());

// --- backup places ---

/** Carries out what the dashboard asked for, one at a time. */
async function setUp() {
  for (const path of jsonFiles(SETUP_REQUESTS)) {
    const read = (): SetupRequest | null => {
      try {
        return parseSetup(readSpooled(path, SETUP_LIMIT).text);
      } catch (error) {
        console.error(`ignoring a request: ${messageOf(error)}`);
        return null;
      }
    };
    const request = read();
    const report = (state: NonNullable<BackupInfo["setup"]>["state"], fingerprint: string | null, warning: BackupWarning | null = null) =>
      request && write(SETUP, { name: request.name, time: now(), state, fingerprint, warning } satisfies BackupInfo["setup"]);
    // Before the request goes, or the dashboard would show how the one before it ended.
    report("checking", null);
    // It has a sign-in in it, and would start this again.
    fs.rmSync(path, { recursive: true, force: true });
    if (!request) continue;
    const { name, setting } = request;
    const { [name]: before } = readConf().places;
    const isRemoval = setting !== null && "removed" in setting;
    const line = {
      what: isRemoval ? "place-remove" : before ? "place-change" : "place-add",
      name,
      place: setting && !isRemoval ? placeOf(setting) : before ? placeOf(before.disk ? { disk: before.disk } : { repository: before.repository }) : null,
      by: claimedBy(request.by),
    } as const;
    try {
      report("done", isRemoval ? await removePlace(name) : await savePlace(request, (fingerprint) => report("saving", fingerprint)));
      record(line);
    } catch (error) {
      console.error(`${name}: ${messageOf(error)}`);
      const other = error instanceof Problem && error.code === "other-host" ? FINGERPRINT.exec(error.log)?.[0] : null;
      report("failed", other ?? null, warningOf(error));
      record({ ...line, failure: { reason: warningOf(error).text, reverted: false } });
    }
  }
}

const FINGERPRINT = /SHA256:[A-Za-z0-9+/]{43}/;

/** Resolves to the fingerprint of the server that answered, to compare with what its owner says it is. */
async function savePlace({ name, setting, secret, trustNewHost }: SetupRequest, saving: (fingerprint: string | null) => void) {
  const { hostName, places } = readConf();
  const current = Object.hasOwn(places, name) ? places[name]! : null;
  const secretFile = current?.secretFile ?? `${SECRETS}/${hostName}-backup-${name}`;
  const place = await placeToTry(setting, current, secretFile);
  const newSecret = `${SECRETS}/.${basename(secretFile)}.new`;
  // Nobody new is trusted unless signing in there works.
  const newHosts = `${KNOWN_HOSTS}.new`;
  // Before it learns about another computer here.
  for (const other of Object.keys(places)) hostsOf(other);
  const hosts = hostsOf(name);
  let fingerprint: string | null = null;
  const tidy = () => {
    for (const file of [newSecret, givenFor(newSecret), newHosts, `${newHosts}.old`]) fs.rmSync(file, { force: true });
  };
  // What a power cut left would count as given now.
  tidy();
  try {
    if (secret !== undefined && place) {
      writeSecret(givenFor(newSecret), JSON.stringify({ repository: place.repository, hash: hashOf(secret) } satisfies GivenFor));
      writeSecret(newSecret, secret);
    }
    if (place) {
      const [, address, port] = /^sftp:\/\/[^@]+@([^:/]+):(\d+)/.exec(place.repository) ?? [];
      const host = port === "22" ? address : `[${address}]:${port}`;
      fs.copyFileSync(hosts, newHosts);
      if (trustNewHost && address) await exec("ssh-keygen", ["-R", host!, "-f", newHosts]);
      const tried = await attempt(name, PROBE, {
        at: { ...place, secretFile: secret === undefined ? secretFile : newSecret, knownHosts: newHosts },
        // restic keeps trying S3, also when it says no; someone is waiting for the answer.
        timeout: place.kind === "s3" ? 20_000 : 60_000,
      });
      // Empty is fine. So are backups of a box that this one replaces: `restore-config` needs the place first.
      const works = tried.code === 0 || tried.code === 10 || (tried.code === 12 && !fs.existsSync(CODE));
      if (!works) throw new Problem(...explain(tried), tried.log);
      if (address) {
        const { stdout } = await exec("ssh-keygen", ["-l", "-F", host!, "-f", newHosts]);
        fingerprint = FINGERPRINT.exec(stdout)?.[0] ?? null;
      }
    }
    saving(fingerprint);
    // Before the sign-in is put there, so that the old one never has to come back: ssh only reads it when the server asks, and
    // that can be the new server, which can wait with asking for as long as it likes.
    const failure = setting && (await apply(`${PLACE}${name}`, { place: setting }));
    if (failure) throw new Problem("unknown", failure);
    // In this order: cut off in between, neither sign-in goes where the other one belongs.
    const changes = [[givenFor(newSecret), givenFor(secretFile)], [newSecret, secretFile], [newHosts, hosts]] as const;
    for (const [from, to] of changes) if (fs.existsSync(from)) fs.renameSync(from, to);
    syncDir(SECRETS);
  } finally {
    tidy();
  }
  // The change of the address started it already, and without the new sign-in it only complains.
  if (secret !== undefined) await exec("systemctl", ["restart", "--no-block", "erf-backup-config.service"]);
  await exec("systemctl", ["start", "--no-block", "erf-backup-config.service", "erf-backup.service"]);
  return fingerprint;
}

/** null for a disk, which only has to be there: it gets mounted once it is in the configuration. */
async function placeToTry(setting: PlaceSetting | null, current: Place | null, secretFile: string): Promise<Address | null> {
  if (setting && "repository" in setting) {
    return { repository: setting.repository, kind: setting.repository.startsWith("s3:") ? "s3" : "ssh", secretFile, chosen: true };
  }
  if (setting && "disk" in setting) {
    // Or it could be the box's own disk, which breaks together with the box.
    const isThere = (await disks()).some(({ disk, isUsb }) => disk === setting.disk && isUsb);
    if (!isThere) throw new Problem("unplugged", "that is not a USB disk that is plugged in");
    const drive = Object.values(readDrives().drives).find(({ uuid }) => uuid === setting.disk);
    if (drive) throw new Problem("unknown", `"${drive.name}" has files for apps; first remove that drive`);
    return null;
  }
  if (current?.device && !fs.existsSync(current.device)) throw new Problem("unplugged", "the backup disk is not plugged in");
  return current?.device ? null : current;
}

async function removePlace(name: string) {
  const { places } = readConf();
  if (!Object.hasOwn(places, name)) return null;
  const { hasPreset, secretFile, repository } = places[name]!;
  const failure = await apply(`${PLACE}${name}`, { place: hasPreset ? { removed: true } : null });
  if (failure) throw new Problem("unknown", failure);
  for (const file of secretFile ? [secretFile, givenFor(secretFile)] : []) fs.rmSync(file, { force: true });
  // Whoever adds it again later may have emptied it.
  if (fs.existsSync(KNOWN)) write(KNOWN, readJson<string[]>(KNOWN).filter((known) => known !== repository));
  return null;
}

// --- jobs ---

const listed = (place: string, all: Saved[]) =>
  all.toSorted(byAge).map((backup) => ({ place, id: backup.id.slice(0, 8), time: secondsOf(backup), size: sizeIn(backup) }));

/** Written after every step, so that what is already done shows during a long first backup. */
function reporter(job: Job) {
  const conf = readConf();
  const names = Object.keys(conf.places);
  const before = readReport(job, conf);
  // Copies stay as they were last seen while a place is out of reach.
  const report: Report = {
    time: now(),
    places: Object.fromEntries(
      names.map((name) => {
        const { backups = {}, used = null, diskName } = before?.places[name] ?? {};
        return [name, { repository: conf.places[name]!.repository, problem: null, backups, used, diskName }];
      }),
    ),
    apps: {},
    sizes: before?.sizes ?? {},
    names: before?.names,
  };
  const save = () => write(join(STATE, `${job}.json`), { ...report, time: now() });
  return {
    names,
    failed(name: string, error: unknown) {
      console.error(`${name}: ${messageOf(error)}`);
      const log = error instanceof Problem ? error.log : messageOf(error);
      report.places[name] = { ...report.places[name]!, problem: warningOf(error), log };
      save();
    },
    /** From the place itself: what we believe to have sent says nothing about what is there. */
    async saw(name: string, tag: string, key: string) {
      report.places[name]!.backups[key] = listed(name, await savedAt(name, tag));
      save();
    },
    /** All shared folders that have backups there, also deleted ones. */
    async sawFolders(name: string) {
      // Not the incomplete ones, which have another tag.
      const complete = (await savedAt(name, "shared")).filter((backup) => tagged(backup, "folder").length > 0);
      const ofFolders = Map.groupBy(complete, (backup) => keyOf(tagged(backup, "folder")[0]!));
      const place = report.places[name]!;
      const others = Object.entries(place.backups).filter(([key]) => folderIn(key) === null);
      place.backups = Object.fromEntries([...others, ...[...ofFolders].map(([key, all]) => [key, listed(name, all)] as const)]);
      const names = [...ofFolders].map(([key, all]) => [key, decodeURIComponent(tagged(all.toSorted(byAge)[0]!, "name")[0] ?? "")]);
      report.names = { ...report.names, ...Object.fromEntries(names) };
      save();
    },
    disk(name: string, diskName: DiskName) {
      report.places[name]!.diskName = diskName;
      save();
    },
    used(name: string, bytes: number) {
      report.places[name]!.used = bytes;
      save();
    },
    sizes(id: string, sizes: Record<string, number>) {
      report.sizes[id] = sizes;
      save();
    },
    app(id: string, problem: BackupWarning) {
      console.error(`${id}: ${problem.text}`);
      report.apps[id] = problem;
      save();
    },
    save,
  };
}

const head = async () => (await exec("git", ["-C", REPO, "rev-parse", "HEAD"])).stdout.trim();

/** What the settings backup has in it; a change during a backup would otherwise wait for the night. */
const version = async () => {
  const changed = [SECRETS, PEOPLE, SSH, STOPPED_APPS].map((path) => fs.statSync(path, { throwIfNoEntry: false })?.mtimeMs);
  return [await head(), ...changed].join();
};

const sqlite = async (file: string, sql: string, ...options: string[]) =>
  (await exec("sqlite3", ["-bail", "-cmd", ".timeout 10000", ...options, file, sql])).stdout;

const PEOPLE_TABLES = ["user", "account", "passkey", "verification", "erf_setting", "erf_app_name", "oauthClient", "oauthResource", "oauthClientResource", "oauthConsent"];
/** What lets a device or an app in, and keys that the dashboard makes again. Stay in the backup without their rows. */
const EMPTY_TABLES = ["session", "erf_code", "jwks", "oauthAccessToken", "oauthRefreshToken", "oauthClientAssertion"];

/** Whole, unlike the file itself while it is in use. Without what lets a device in: a restore signs everyone out. */
async function copyPeople() {
  fs.rmSync(dirname(PEOPLE_COPY), { recursive: true, force: true });
  if (!fs.existsSync(PEOPLE)) return;
  fs.mkdirSync(dirname(PEOPLE_COPY), { mode: 0o700 });
  await sqlite(PEOPLE, `vacuum into '${PEOPLE_COPY}'`, "-readonly");
  const tables = (await sqlite(PEOPLE_COPY, "select name from sqlite_master where type = 'table' and name not like 'sqlite_%'")).trim().split("\n");
  // An update can add a table with secrets, so one that is in neither list stays out until someone looked at it.
  const unknown = tables.filter((table) => ![...PEOPLE_TABLES, ...EMPTY_TABLES].includes(table));
  if (unknown.length > 0) console.error(`not in the backup, as this version does not know them: ${unknown.join(", ")} in ${PEOPLE}`);
  const quoted = (table: string) => `"${table.replaceAll('"', '""')}"`;
  await sqlite(
    PEOPLE_COPY,
    [
      ...unknown.map((table) => `drop table ${quoted(table)}`),
      ...tables.filter((table) => EMPTY_TABLES.includes(table)).map((table) => `delete from ${quoted(table)}`),
      // It signs cookies; the dashboard makes another one.
      "delete from erf_setting where name = 'secret'",
      // Deleted rows would otherwise still be in the file.
      "vacuum",
    ].join("; "),
  );
}

async function backUpConfig() {
  // Once started, an app is no longer waiting, also not when it is stopped later.
  if (fs.existsSync(WAITING)) write(WAITING, waitingApps(readConf()));
  const report = reporter("config");
  const isReplacement = await replacesAnother(report.names);
  for (const name of report.names) {
    try {
      const { disk } = readConf().places[name]!;
      const found = disk && (await disks()).find((other) => other.disk === disk);
      if (found) report.disk(name, { label: found.label, model: found.model });
      await openOrCreate(name, isReplacement);
    } catch (error) {
      report.failed(name, error);
      continue;
    }
    for (let saved = ""; saved !== (await version()); ) {
      saved = await version();
      try {
        await copyPeople();
        // Not the code: whoever got into these backups with an old one would find the new one in them.
        await save(name, "config", [`--exclude=${CODE}*`, `--exclude=${RESTORED_CODE}`, ...CONFIG.filter((path) => fs.existsSync(path))]);
        await report.saw(name, "config", "config");
        // On a box that was just restored, nothing else has looked for these yet.
        for (const key of waitingApps(readConf()).filter((entry) => !entry.startsWith(STARTS_AFTER))) await report.saw(name, tagOf(key), key);
      } catch (error) {
        report.failed(name, error);
        break;
      }
    }
  }
  fs.rmSync(dirname(PEOPLE_COPY), { recursive: true, force: true });
  report.save();
}

async function backUpData() {
  // One app that can't get back what it had, for instance after its disk broke, must not keep the others from backups.
  const stuck = await undoUnfinished().then(() => null, (error: unknown) => {
    if (!(error instanceof Problem) || !fs.existsSync(JOURNAL)) throw error;
    return { id: readJson<Journal>(JOURNAL).app, error };
  });
  await finishReplacing().catch((error: unknown) => console.error(`replacing the recovery code: ${messageOf(error)}`));
  const report = reporter("data");
  const reachable = await opened(report);
  report.save();
  const conf = readConf();
  const waiting = waitingApps(conf);
  if (stuck) report.app(stuck.id, warningOf(stuck.error));
  for (const [id, app] of Object.entries(conf.apps)) {
    if (id === stuck?.id) continue;
    // restic refuses to back up nothing.
    if (!fs.existsSync(app.dataDir) || fs.readdirSync(app.dataDir).length === 0 || waiting.includes(id)) continue;
    const on = Object.keys(app.folders).filter((folder) => app.folders[folder]!.on);
    try {
      report.sizes(id, await sizesOf(app));
      if (reachable.length > 0 && on.length > 0) await backUpApp(id, app, on, reachable, report);
    } catch (error) {
      if (!(error instanceof Problem)) console.error(error);
      report.app(id, warningOf(error));
    }
  }
  // After the apps: what they know of is then in here too, unless it was deleted since. And films can fill a place.
  for (const [id, folder] of Object.entries(conf.folders)) {
    const [key, dir] = [keyOf(id), folderDir(id)];
    if (key === stuck?.id || !fs.existsSync(dir)) continue;
    try {
      const size = await sizeOf([dir]);
      report.sizes(key, { ".": size });
      // An empty one would be the newest, so the one that gets restored.
      if (size === 0 && folder.on && hasBackups(id)) {
        report.app(key, { code: "shrunk", text: "there is nothing in it any more: is something missing? Its last backup is kept" });
      } else if (reachable.length > 0 && folder.on) await backUpFolder(id, folder, dir, reachable, report);
    } catch (error) {
      if (!(error instanceof Problem)) console.error(error);
      report.app(key, warningOf(error));
    }
  }
  for (const name of reachable) {
    await report.sawFolders(name).catch((error: unknown) => report.failed(name, error));
    const stats = await attempt(name, ["stats", "--json", "--mode=raw-data"]);
    if (stats.code === 0) report.used(name, JSON.parse(stats.out).total_size);
  }
}

/** "." without the folders that have their own line. */
async function sizesOf({ dataDir, folders }: App) {
  const listed = Object.keys(folders).filter((folder) => folder !== ".");
  const sizes = await Promise.all(listed.map(async (folder) => [folder, await sizeOf([join(dataDir, folder)])] as const));
  const rest = sizes.reduce((left, [, size]) => left - size, await sizeOf([dataDir]));
  return { ...Object.fromEntries(sizes), ".": Math.max(0, rest) };
}

async function opened(report: ReturnType<typeof reporter>) {
  const names: string[] = [];
  for (const name of report.names) {
    try {
      await open(name);
      names.push(name);
    } catch (error) {
      report.failed(name, error);
    }
  }
  return names;
}

async function backUpApp(id: string, app: App, on: string[], names: string[], report: ReturnType<typeof reporter>) {
  const paths = on.includes(".") ? ["."] : on.filter((folder) => fs.existsSync(join(app.dataDir, folder)));
  const without = on.includes(".") ? Object.keys(app.folders).filter((folder) => !on.includes(folder)) : [];
  if (paths.length === 0) return;
  const { path, moving, release } = await snapshot(id, app.dataDir, [app]);
  // Its passwords go along: what is in its databases does not open with those of another box.
  const secrets = on.includes(".") && fs.existsSync(app.secretsFile);
  try {
    if (moving) throw new Problem("app-stuck", `${moving} did not stand still for the backup`);
    for (const folder of paths) checkParents(join(path, DATA_NAME), folder);
    if (await hasSubvolumes(app.dataDir)) {
      report.app(id, { code: "incomplete", text: "some of its folders can't be backed up: the app made them in a special way" });
    }
    if (secrets) fs.copyFileSync(app.secretsFile, join(path, SECRETS_NAME));
    const tags = ["data", ...(app.version ? [`version=${app.version}`] : []), ...(secrets ? ["secrets"] : []), ...paths.map((path) => `path=${path}`), ...without.map((path) => `without=${path}`)];
    const what = [...paths.map((folder) => join(DATA_NAME, folder)), ...(secrets ? [SECRETS_NAME] : [])];
    const excludes = without.map((folder) => `--exclude=${join(path, DATA_NAME, folder)}`);
    await saveTo(names, id, [`--tag=${tags.join(",")}`, ...excludes, "--", ...what], path, report);
  } finally {
    await release();
  }
}

async function saveTo(names: string[], key: string, args: string[], path: string, report: ReturnType<typeof reporter>) {
  for (const name of names) {
    try {
      await save(name, tagOf(key), args, path);
      await report.saw(name, tagOf(key), key);
    } catch (error) {
      report.failed(name, error);
      if (error instanceof Problem && error.code === "incomplete") report.app(key, { code: "incomplete", text: "some files in it could not be read, so its last backup is not complete" });
    }
  }
}

async function backUpFolder(id: string, { name, kind, limit }: Folder, dir: string, names: string[], report: ReturnType<typeof reporter>) {
  const key = keyOf(id);
  // Also those that only read: which of them can change it may be different by now.
  const { path, moving, release } = await snapshot(key, dir, usersOf(readConf(), id).map(([, app]) => app));
  try {
    // One of several, perhaps one that only reads, must not keep all files from being saved.
    if (moving) report.app(key, { code: "app-stuck", text: `${moving} did not stand still for it, so a file that it was changing can be damaged in the last backup` });
    if (await hasSubvolumes(dir)) {
      report.app(key, { code: "incomplete", text: "some folders in it can't be backed up: an app made them in a special way" });
    }
    // Encoded, as a tag ends at a comma.
    const tags = ["shared", ...Object.entries({ name, kind: kind ?? "", limit }).map(([what, value]) => `${what}=${encodeURIComponent(String(value))}`)];
    await saveTo(names, key, [`--tag=${tags.join(",")}`, "--", DATA_NAME], path, report);
  } finally {
    await release();
  }
}

// --- the apps' data ---

/** In a backup of an app. */
const DATA_NAME = "data";
const SECRETS_NAME = "secrets.env";

const btrfs = (...args: string[]) => exec("btrfs", args);
/** With everything in it, also what an app made a subvolume itself. */
export const drop = async (path: string) => {
  if (fs.existsSync(path)) await btrfs("subvolume", "delete", "--recursive", path);
};

/** They are not in a snapshot. */
const hasSubvolumes = async (dir: string) => (await btrfs("subvolume", "list", "-o", dir)).stdout.trim() !== "";

/**
 * What is in `dir` at one moment, while `apps`, which use it, stand still, in a directory that stays as it is until
 * `release`. To a database it looks like after a power cut, which it can deal with. Reading along with a running app is not
 * that: it gave broken databases without any error. `moving`: the apps that did not stand still.
 */
async function snapshot(id: string, dir: string, apps: App[]) {
  const path = join(WORK, "snapshot", id);
  const release = async () => {
    await drop(join(path, DATA_NAME));
    fs.rmSync(path, { recursive: true, force: true });
  };
  await release();
  fs.mkdirSync(path, { recursive: true });
  // So that little is left to write while the app stands still.
  await btrfs("filesystem", "sync", dir);
  const start = performance.now();
  // A snapshot can wait long for a busy disk. It is of one moment without standing still as well.
  const deadline = setTimeout(() => apps.forEach(thaw), FROZEN_AT_MOST);
  try {
    const stood = await Promise.all(apps.map(freeze));
    await btrfs("subvolume", "snapshot", "-r", dir, join(path, DATA_NAME));
    console.log(`${id}: stood still for ${Math.round(performance.now() - start)} ms`);
    const moving = apps.filter((_, index) => !stood[index]).map(({ name }) => name).join(" and ");
    return { path, moving, release };
  } finally {
    clearTimeout(deadline);
    apps.forEach(thaw);
  }
}

const inCgroup = ({ slice }: App, file: string) => `/sys/fs/cgroup/user.slice/${slice}/${file}`;

/** Resolves to whether it stands still, also when nothing of it runs. */
async function freeze(app: App) {
  setFrozen(app, "1");
  const isFrozen = () => {
    try {
      return /^frozen 1$/m.test(fs.readFileSync(inCgroup(app, "cgroup.events"), "utf8"));
    } catch {
      return true;
    }
  };
  for (const end = performance.now() + 10_000; !isFrozen(); await sleep(5)) if (performance.now() > end) return false;
  return true;
}
const thaw = (app: App) => setFrozen(app, "0");

function setFrozen(app: App, value: "0" | "1") {
  try {
    fs.writeFileSync(inCgroup(app, "cgroup.freeze"), value);
  } catch (error) {
    // Only there while something of the app runs.
    if (!["ENOENT", "ENODEV"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
  }
}

const isActive = async (unit: string) =>
  (await exec("systemctl", ["show", "-p", "ActiveState", "--value", unit])).stdout.trim() !== "inactive";

async function untilNoChange() {
  const busy = await wait(async () => (fs.existsSync(INFLIGHT) ? "busy" : null), 3600);
  if (busy) throw new Problem("busy", "the box was busy with another change for too long");
}

/** Until `startStopped`: see isBeingRestored. */
function hold(key: string) {
  fs.mkdirSync(STOPPED, { recursive: true });
  fs.writeFileSync(join(STOPPED, key), "");
}

async function stopApp(id: string, app: App) {
  await untilNoChange();
  hold(id);
  // The slice as well, with its Docker: a target does not wait for its containers, which may still write.
  await exec("systemctl", ["stop", app.target, app.slice]).catch(() => {});
  if (!(await isActive(app.slice))) return;
  await startStopped();
  throw new Problem("app-stuck", `${app.name} did not stop`);
}

async function startApp({ target }: App) {
  const { stdout } = await exec("systemctl", ["show", "-p", "Wants", "--value", target]);
  // systemd gives up on what kept crashing, for instance on data that is being replaced here.
  await exec("systemctl", ["reset-failed", ...stdout.trim().split(" ")]).catch(() => {});
  await exec("systemctl", ["start", "--no-block", target]);
}

/** After `startStopped`. Someone who stops it meanwhile must not undo a restore with that. */
async function comesUp(id: string, app: App) {
  const isFine = async () => isStopped(id) || (await works(app));
  // Without a page its health checks decide, which can take as long as its start may, and say so when it went wrong.
  const hasPage = app.port !== undefined;
  const hasFailed = async () => {
    if (hasPage) return false;
    const { stdout } = await exec("systemctl", ["show", "-p", "SubState", "--value", app.target.replace(/target$/, "service")]);
    return ["auto-restart", "failed"].includes(stdout.trim());
  };
  const down = await wait(async () => ((await isFine()) || (await hasFailed()) ? null : "down"), hasPage ? APP_TIMEOUT : app.startTimeout + APP_TIMEOUT);
  return !down && !(await hasFailed());
}

/** As it should be by now: someone may have stopped the app in the meantime. */
async function startStopped() {
  if (!fs.existsSync(STOPPED)) return;
  for (const id of fs.readdirSync(STOPPED)) {
    // First: a start that is asked for as long as it is there counts on this.
    fs.rmSync(join(STOPPED, id));
    const app = readConf().apps[id];
    if (app?.shouldRun) await startApp(app);
  }
}

/** The apps that have to stop for a restore of `key`: the app itself, or all that use the shared folder. */
function appsOf(key: string): [string, App][] {
  const conf = readConf();
  const folder = folderIn(key);
  if (folder !== null) return usersOf(conf, folder);
  return Object.hasOwn(conf.apps, key) ? [[key, conf.apps[key]!]] : [];
}

/** Then only the choice to start or stop it is kept, and counts once the restore is done. Also for a shared folder. */
export function isBeingRestored(key: string) {
  if (fs.existsSync(join(STOPPED, key))) return true;
  if (!fs.existsSync(JOURNAL)) return false;
  const { app } = readJson<Journal>(JOURNAL);
  return app === key || appsOf(app).some(([id]) => id === key);
}

/** After anything that ended halfway. At boot this runs before the apps start. `next`: what is about to be restored. */
async function undoUnfinished(why: unknown = new Problem("cut-off", "the box stopped halfway"), next?: string) {
  fs.rmSync(RESTORED, { recursive: true, force: true });
  for (const app of Object.values(readConf().apps)) thaw(app);
  if (fs.existsSync(JOURNAL)) {
    const { app: id, moves } = readJson<Journal>(JOURNAL);
    for (const [user, app] of appsOf(id)) {
      if (!(await isActive(app.slice))) continue;
      hold(user);
      await exec("systemctl", ["stop", app.target, app.slice]);
    }
    try {
      undo(moves);
    } catch (error) {
      tellFailed(new Problem("not-undone", messageOf(error)));
      throw error;
    }
    forgetMoves();
    console.log(`${id}: undid a restore that did not finish`);
  }
  for (const app of Object.values(readConf().apps)) for (const path of secretsBeside(app)) fs.rmSync(path, { force: true });
  await startStopped();
  await dropOldWork();
  tellFailed(why, next);
}

/** For the page of the app or shared folder. */
function tell(key: string, news: Partial<Restore>) {
  const none = { state: "fetching", backup: null, share: 0, kept: null, warning: null } as const;
  fs.mkdirSync(RESTORES, { recursive: true });
  write(join(RESTORES, `${key}.json`), { ...none, ...readRestore(key), ...news, time: now() } satisfies Restore);
}

/** Of whatever did not get to its end. */
function tellFailed(error: unknown, but?: string) {
  for (const path of fs.existsSync(RESTORES) ? jsonFiles(RESTORES) : []) {
    const key = basename(path, ".json");
    const state = readRestore(key)?.state;
    if (key !== but && (state === "fetching" || state === "placing")) tell(key, { state: "failed", warning: warningOf(error) });
  }
}

/** When all that the app stored is deleted. What it had before a restore, in REPLACED, is for apply.ts. */
export function forgetRestores(app: string) {
  const secrets = fs.existsSync(REPLACED_SECRETS) ? fs.readdirSync(REPLACED_SECRETS).filter((name) => name.replace(/-\d+$/, "") === app) : [];
  for (const path of [join(RESTORES, `${app}.json`), ...secrets.map((name) => join(REPLACED_SECRETS, name))]) fs.rmSync(path, { force: true });
}

const rootId = async (path: string) => (await btrfs("inspect-internal", "rootid", path)).stdout.trim();

/** For what is kept aside, or it would count for the app twice. What it shares with other data counts where it was made. */
export async function leaveLimit(path: string, uid: number) {
  await btrfs("qgroup", "remove", `0/${await rootId(path)}`, `1/${uid}`, WORK).catch((error: unknown) => console.error(messageOf(error)));
}

/** After an update that was undone the app still shares files with it: those count for the app again, if they didn't. */
async function dropReplaced(path: string) {
  const app = readConf().apps[basename(path).replace(/-\d+$/, "")];
  // Not after the drop, as then it would have to wait until all of it is gone, and with it the apps at boot.
  if (app) await btrfs("qgroup", "assign", `0/${await rootId(path)}`, `1/${app.uid}`, WORK).catch(() => {});
  await drop(path);
}

async function dropOldWork() {
  const inside = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir).map((name) => join(dir, name)) : []);
  // Named <app>-<Unix seconds>.
  // Right after a start the clock can be years ahead, and this can be the only place with what people entered last.
  const isOld = (path: string) => isClockSet() && Number(path.split("-").at(-1)) < now() - KEEP_REPLACED_DAYS * 86_400;
  const unfinished = ["snapshot", "restore"].flatMap((dir) => inside(join(WORK, dir)));
  for (const path of unfinished.flatMap(inside).filter(isSubvolume)) await drop(path);
  for (const path of inside(REPLACED).filter(isOld)) await dropReplaced(path);
  for (const path of inside(REPLACED_SECRETS).filter(isOld)) fs.rmSync(path);
  for (const path of unfinished) fs.rmSync(path, { recursive: true, force: true });
}
const isSubvolume = (path: string) => fs.lstatSync(path).ino === 256;

// --- checking ---

async function check() {
  await finishReplacing().catch((error: unknown) => console.error(`replacing the recovery code: ${messageOf(error)}`));
  const report = reporter("check");
  for (const name of await opened(report)) {
    try {
      // Before anything gets deleted.
      await restic(name, ["check", "--read-data-subset=5%"]);
      await restic(name, ["forget", "--tag=config", "--group-by=host", ...KEEP_CONFIG]);
      const saved = [
        ...(await savedAt(name, "data")).flatMap((backup) => tagged(backup, "app").slice(0, 1).map((key) => ({ key, backup }))),
        ...(await savedAt(name, "shared")).flatMap((backup) => tagged(backup, "folder").slice(0, 1).map((id) => ({ key: keyOf(id), backup }))),
      ];
      for (const [key, all] of Map.groupBy(saved, ({ key }) => key)) {
        if (shrank(all.map(({ backup }) => backup))) report.app(key, { code: "shrunk", text: "much smaller than before: is something missing? Older backups are kept for now" });
        else await restic(name, ["forget", `--tag=${tagOf(key)}`, "--group-by=host", ...KEEP_DATA]);
      }
      const { apps, folders } = readConf();
      for (const tag of ["config", ...[...Object.keys(apps), ...Object.keys(folders).map(keyOf)].map(tagOf)]) {
        await restic(name, ["forget", `--tag=${INCOMPLETE}${tag}`, "--group-by=host", "--keep-last=3"]);
      }
      await restic(name, ["prune"]);
    } catch (error) {
      report.failed(name, error);
    }
  }
  report.save();
}

/** To less than half within a month. Dropping old backups could then drop the only good ones. */
function shrank(ofApp: Saved[]) {
  const recent = ofApp.toSorted(byAge).filter((backup) => secondsOf(backup) > now() - 30 * 86_400).map((backup) => sizeIn(backup));
  const most = Math.max(0, ...recent);
  return most > 10e6 && recent[0]! < most / 2;
}

// --- restoring ---

export type Move = [from: string, to: string];
/** `app`: also `folder:<id>`. */
type Journal = { app: string; moves: Move[] };

/**
 * What `next` still lacks, as [from, to]: what is in `current` and not in the backup (`covered` is false for it), as
 * turning off the backup of a folder must not empty it. Makes the directories above them.
 */
export function lacking(current: string, next: string, covered: Map<string, boolean>): Move[] {
  const keep = (folder: string, isCovered: boolean): Move[] =>
    fs.readdirSync(join(current, folder)).flatMap((name): Move[] => {
      const path = join(folder, name);
      const here = covered.get(path) ?? isCovered;
      const isAbove = [...covered.keys()].some((other) => other.startsWith(`${path}/`));
      if (!isAbove) return here ? [] : [[join(current, path), join(next, path)]];
      const { mode, uid, gid } = realFolder(join(current, path))!;
      if (!realFolder(join(next, path))) {
        fs.mkdirSync(join(next, path));
        fs.chownSync(join(next, path), uid, gid);
        fs.chmodSync(join(next, path), mode);
      }
      return keep(path, here);
    });
  return fs.existsSync(current) ? keep("", covered.get(".") ?? false) : [];
}

/** An app could make one a link to another app's folder. */
function realFolder(path: string) {
  const found = fs.lstatSync(path, { throwIfNoEntry: false });
  if (found && !found.isDirectory()) throw new Problem("unknown", `${path} is not a folder`);
  return found;
}

/** So that a folder further down is not somewhere else. */
export function checkParents(root: string, folder: string) {
  const parent = dirname(folder);
  if (parent === ".") return;
  checkParents(root, parent);
  realFolder(join(root, parent));
}

const syncAround = (moves: Move[]) => {
  for (const dir of new Set(moves.flat().map((path) => dirname(path)))) if (fs.existsSync(dir)) syncDir(dir);
};

export function move(moves: Move[]) {
  for (const [from, to] of moves) fs.renameSync(from, to);
  syncAround(moves);
}

/** From any point: only what was moved is moved back. */
export function undo(moves: Move[]) {
  const lost = moves.find((pair) => !pair.some((path) => fs.existsSync(path)));
  if (lost) throw new Problem("unknown", "cannot undo a restore that was cut off", `neither ${lost.join(" nor ")} exists; if the data disk was replaced, remove ${JOURNAL}`);
  for (const [from, to] of moves.toReversed()) {
    // Not if what was there never left, or is back already.
    const before = moves.find(([source]) => source === to)?.[1];
    if (!fs.existsSync(to) || (before && !fs.existsSync(before))) continue;
    // An app that was started in between made itself an empty one.
    const isMadeSince = fs.existsSync(from) && moves.some(([, target]) => target === from);
    if (isMadeSince) fs.renameSync(from, join(dirname(to), `stray-${basename(to)}`));
    if (!fs.existsSync(from)) fs.renameSync(to, from);
  }
  syncAround(moves);
}

/** For good before anything else goes: undoing them again would then take away the only data there is. */
function forgetMoves() {
  fs.rmSync(JOURNAL);
  syncDir(dirname(JOURNAL));
}

/** The newest one, of all places that can be reached, or the one asked for. */
async function find(tag: string, from: string | undefined, wanted: string | undefined, code?: string) {
  const names = Object.keys(readConf().places).filter((name) => !from || name === from);
  if (names.length === 0) throw new Problem("unknown", from ? `there is no backup place called ${from}` : "there is no backup place");
  const problems: Problem[] = [];
  const found: { name: string; backup: Saved }[] = [];
  const partial: { name: string; backup: Saved }[] = [];
  for (const name of names) {
    try {
      await open(name, code);
      const incomplete = await savedAt(name, `${INCOMPLETE}${tag}`, code);
      const all = [...(await savedAt(name, tag, code)), ...(wanted ? incomplete : [])];
      found.push(...all.filter(({ id }) => !wanted || id.startsWith(wanted)).map((backup) => ({ name, backup })));
      partial.push(...incomplete.map((backup) => ({ name, backup })));
    } catch (error) {
      if (!(error instanceof Problem)) throw error;
      problems.push(new Problem(error.code, `${name}: ${error.message}`));
    }
  }
  const newestOf = (all: typeof found) => all.toSorted((a, b) => byAge(a.backup, b.backup))[0];
  const newest = newestOf(found);
  if (newest) return newest;
  const other = wanted ? undefined : newestOf(partial);
  const why = other
    ? `there are only backups without the files that could not be read. The newest is of ${dateOf(other.backup)}; to restore that one, add: ${other.name} ${other.backup.id.slice(0, 8)}`
    : "no such backup";
  throw new Problem(problems[0]?.code ?? "gone", [why, ...problems.map(({ message }) => message)].join("\n"));
}

const dateOf = (backup: Saved) => new Date(backup.time).toLocaleString("sv").slice(0, 16);

const replacing = (current: string, before: string, after: string): Move[] =>
  [...(fs.existsSync(current) ? [[current, before] as Move] : []), [after, current]];

/** Where the generated passwords of a backup wait, and those they replace. */
const secretsBeside = ({ secretsFile }: App) => [`${secretsFile}.new`, `${secretsFile}.old`] as const;

async function restoreApp(id: string, from: string | undefined, wanted: string | undefined) {
  const conf = readConf();
  const app = Object.hasOwn(conf.apps, id) ? conf.apps[id]! : null;
  if (!app) throw new Problem("unknown", `this box has no app ${id}`);
  const { name, backup } = await find(`app=${id}`, from, wanted);
  console.log(`${app.name} as it was on ${dateOf(backup)}, from ${name}`);
  tell(id, { backup: secondsOf(backup) });

  const dir = join(WORK, "restore", id);
  const next = join(dir, "next");
  fs.mkdirSync(dir, { recursive: true });
  needSpace(await spaceFor(name, backup), `restore ${app.name} next to what it has now`);
  // Not counted for the app before it uses it, or its limit would have to fit both; see prepareRealm in realms.nix.
  await btrfs("subvolume", "create", next);
  await restoreTo(name, backup, next, id);
  const secrets = backup.tags?.includes("secrets") ? await restic(name, ["dump", backup.id, `/${SECRETS_NAME}`]) : null;
  if (fs.existsSync(app.dataDir)) {
    const { mode, uid, gid } = fs.statSync(app.dataDir);
    fs.chownSync(next, uid, gid);
    fs.chmodSync(next, mode);
  }

  const covered = new Map([
    [".", false] as const,
    ...tagged(backup, "path").map((path) => [path, true] as const),
    ...tagged(backup, "without").map((path) => [path, false] as const),
  ]);
  await placeApp(id, app, next, secrets, covered);
}

/** Those of a backup, with the variables that people chose as they are now: what those are is in state.json, which stays. See secretLineOf in request.ts. */
function withVariablesOf({ secretsFile }: App, secrets: string) {
  if (!fs.existsSync(secretsFile)) return secrets;
  const isVariable = (line: string) => line.startsWith("ERF_VAR_");
  const now = fs.readFileSync(secretsFile, "utf8").split("\n").filter(isVariable);
  return [...secrets.split("\n").filter((line) => line && !isVariable(line)), ...now].map((line) => `${line}\n`).join("");
}

/** The secret variables that a restored state.json has and this box no longer does. */
function addVariables(then: string, apps: Record<string, { variables?: unknown }>) {
  for (const [id, { variables }] of Object.entries(apps)) {
    const [from, to] = [then, SECRETS].map((secrets) => join(secrets, "apps", `${id}.env`)) as [string, string];
    if (!fs.existsSync(from) || !fs.existsSync(to)) continue;
    const lines = (path: string) => fs.readFileSync(path, "utf8").split("\n").filter(Boolean);
    const now = lines(to);
    const nameOf = (line: string) => line.slice(0, line.indexOf("="));
    const wanted = Object.entries(isObject(variables) ? variables : {}).flatMap(([key, one]) => (isObject(one) ? [secretLineOf(key)] : []));
    const missing = lines(from).filter((line) => wanted.includes(nameOf(line)) && !now.some((one) => nameOf(one) === nameOf(line)));
    if (missing.length > 0) writeSecret(to, [...now, ...missing].map((line) => `${line}\n`).join(""));
  }
}

/** `covered`: as in `lacking`; without it, `next` has everything. */
async function placeApp(id: string, app: App, next: string, secrets: string | null, covered?: Map<string, boolean>) {
  const isWaiting = waitingApps(readConf()).includes(id);
  tell(id, { state: "placing" });
  await stopApp(id, app);
  // Where it stays: from the first rename on, nothing that tidies up may take it for something unfinished.
  const old = join(REPLACED, `${id}-${now()}`);
  fs.mkdirSync(REPLACED, { recursive: true });
  // Not moved, as `next` is another subvolume. Where it can (not for files with `chattr +C`), a copy shares what is in the
  // file, so it is quick and takes no space.
  const kept = covered ? lacking(app.dataDir, next, covered) : [];
  for (const [from, to] of kept) await exec("cp", ["-a", "--reflink=auto", "-T", "--", from, to]);
  const [newSecrets, oldSecrets] = secretsBeside(app);
  if (secrets !== null) {
    fs.mkdirSync(dirname(app.secretsFile), { recursive: true, mode: 0o700 });
    fs.rmSync(oldSecrets, { force: true });
    writeSecret(newSecrets, withVariablesOf(app, secrets));
    if (fs.existsSync(app.secretsFile)) {
      fs.mkdirSync(REPLACED_SECRETS, { recursive: true, mode: 0o700 });
      writeSecret(join(REPLACED_SECRETS, basename(old)), fs.readFileSync(app.secretsFile, "utf8"));
    }
  }
  const moves = [...replacing(app.dataDir, old, next), ...(secrets === null ? [] : replacing(app.secretsFile, oldSecrets, newSecrets))];
  // Or a power cut could leave empty files.
  await btrfs("filesystem", "sync", next);
  if (await isActive(app.slice)) throw new Problem("busy", `${app.name} was started while its data was being restored`);
  write(JOURNAL, { app: id, moves } satisfies Journal);
  move(moves);
  // Not when they share files. An undo needs nothing: what the app has counts from its next start.
  if (kept.length === 0 && fs.existsSync(old)) await leaveLimit(old, app.uid);

  if (!isStopped(id) && app.shouldRun) {
    await startStopped();
    if (!(await comesUp(id, app))) throw new Problem("app-down", `${app.name} does not work with that data, so it has what it had before again`);
  }
  // An update that is undone would put its copy of the data next to the passwords of this backup.
  const updates = join(WORK, "before-update");
  for (const name of fs.existsSync(updates) ? fs.readdirSync(updates) : []) await drop(join(updates, name, id));
  forgetMoves();
  tellDone(id, old);
  fs.rmSync(oldSecrets, { force: true });
  await startStopped();
  if (isStopped(id)) await exec("systemctl", ["stop", app.target]);
  if (!isWaiting) return;
  // Only now: from here on it counts as an app like any other.
  await startWaiting(waitingList().map((other) => (other === id ? `${STARTS_AFTER}${id}` : other)));
  const why = whyWaiting(id, true);
  if (why) console.log(`${app.name} has its data back, and ${why}`);
}

const tellDone = (key: string, old: string) => tell(key, { state: "done", share: 1, kept: fs.existsSync(old) ? basename(old) : null });

/** Undoes the last restore of `key`. What is there now is kept in turn. */
async function putBack(key: string) {
  const kept = readRestore(key)?.kept;
  const before = kept && join(REPLACED, kept);
  if (!before || !fs.existsSync(before)) throw new Problem("gone", "what was there before is not kept any more");
  const { apps, folders } = readConf();
  const folder = folderIn(key);
  if (folder !== null && Object.hasOwn(folders, folder)) return placeFolder(folder, folders[folder]!.name, before);
  if (!Object.hasOwn(apps, key)) throw new Problem("gone", `this box has no ${key}`);
  const secrets = join(REPLACED_SECRETS, kept);
  return placeApp(key, apps[key]!, before, fs.existsSync(secrets) ? fs.readFileSync(secrets, "utf8") : null);
}

/** Starts the apps in `waiting`, the new WAITING, that have all they waited for. */
async function startWaiting(waiting: string[]) {
  const { apps } = readConf();
  const ready = waiting.filter((entry) => {
    const app = entry.startsWith(STARTS_AFTER) && apps[entry.slice(STARTS_AFTER.length)];
    return app && awaited(app, waiting).length === 0;
  });
  write(WAITING, waiting.filter((entry) => !ready.includes(entry)));
  const failures: string[] = [];
  for (const id of ready.map((entry) => entry.slice(STARTS_AFTER.length))) {
    const failure = await apply(id, ACTIONS.start);
    if (failure) failures.push(`everything is back, but ${apps[id]!.name} does not start: ${failure}`);
  }
  if (failures.length > 0) throw new Problem("unknown", failures.join("\n"));
}

/** A shared folder as a whole. The apps that use it stop for it, and what they stored themselves stays as it is. */
async function restoreFolder(id: string, from: string | undefined, wanted: string | undefined) {
  const key = keyOf(id);
  const { name, backup } = await find(tagOf(key), from, wanted);
  const [title, kind, limit] = ["name", "kind", "limit"].map((what) => decodeURIComponent(tagged(backup, what)[0] ?? ""));
  console.log(`"${title}" as it was on ${dateOf(backup)}, from ${name}`);
  tell(key, { backup: secondsOf(backup) });
  if (!Object.hasOwn(readConf().folders, id)) {
    // Someone deleted it. No app has access to it until someone gives it again.
    // Films are only in the backups when someone wanted that.
    const failure = await apply(key, { sharedFolder: { name: title!, ...(kind && { kind: kind as SharedFolderSetting["kind"] }), limit: limit!, ...(kind === "media" && { backup: true }) } });
    if (failure) throw new Problem("unknown", `cannot make "${title}" again: ${failure}`);
  }

  const next = join(WORK, "restore", key, "next");
  fs.mkdirSync(dirname(next), { recursive: true });
  needSpace(await spaceFor(name, backup), `restore "${title}" next to what is in it now`);
  await btrfs("subvolume", "create", next);
  await restoreTo(name, backup, next, key);

  await placeFolder(id, title!, next);
}

async function placeFolder(id: string, title: string, next: string) {
  const [key, dir] = [keyOf(id), folderDir(id)];
  tell(key, { state: "placing" });
  // First: no app gets it from here on, and it isn't deleted. See folderProblem in packages/box/apply.ts.
  hold(key);
  await untilNoChange();
  if (!Object.hasOwn(readConf().folders, id)) throw new Problem("unknown", `"${title}" was deleted in the meantime; try again`);
  const working: [string, App][] = [];
  for (const [user, app] of appsOf(key)) if (app.shouldRun && (await works(app))) working.push([user, app]);
  for (const [user, app] of appsOf(key)) await stopApp(user, app);
  const old = join(REPLACED, `${key}-${now()}`);
  fs.mkdirSync(REPLACED, { recursive: true });
  // As modules/folders.nix does, which may not have been here yet.
  fs.mkdirSync(dirname(dir), { recursive: true, mode: 0o700 });
  await btrfs("filesystem", "sync", next);
  const moves = replacing(dir, old, next);
  const isMissingSome = fs.existsSync(dir) && (await hasSubvolumes(dir));
  for (const [, app] of appsOf(key)) if (await isActive(app.slice)) throw new Problem("busy", `${app.name} was started while "${title}" was being restored`);
  write(JOURNAL, { app: key, moves } satisfies Journal);
  move(moves);

  await startStopped();
  for (const [user, app] of working) {
    if (!(await comesUp(user, app))) throw new Problem("app-down", `${app.name} does not work with those files, so "${title}" has what it had before again. To get them back all the same, stop ${app.name} first`);
  }
  forgetMoves();
  tellDone(key, old);
  // Someone can have stopped or started one while this waited, and then only the choice was kept.
  for (const [user, app] of appsOf(key)) await (isStopped(user) ? exec("systemctl", ["stop", app.target]) : startApp(app));
  if (fs.existsSync(old)) console.log(`what was in it is kept for ${KEEP_REPLACED_DAYS} days, in ${old}`);
  if (isMissingSome) console.log("some folders in it are never in a backup, as an app made them in a special way: after that they are gone, so copy what you need");
  if (waitingList().includes(key)) await startWaiting(waitingList().filter((other) => other !== key));
}

const nameOf = (key: string) => {
  const { apps, folders } = readConf();
  return (folderIn(key) === null ? apps[key]?.name : (folders[folderIn(key)!]?.name ?? readReports().data?.names?.[key])) ?? key;
};

type Wish = { what: "restore" | "put-back" | "start-empty"; key: string; place?: string; backup?: string };

/** One at a time, and with it how that goes for the pages, and the history. */
async function carryOut({ what, key, place, backup }: Wish, by: By) {
  fs.mkdirSync(WORK, { recursive: true, mode: 0o700 });
  await undoUnfinished(undefined, key);
  if (what === "start-empty") return startEmpty(key);
  tell(key, { state: "fetching", share: 0, backup: null, warning: null });
  const folder = folderIn(key);
  const work = what === "put-back" ? putBack(key) : folder === null ? restoreApp(key, place, backup) : restoreFolder(folder, place, backup);
  const failed = await work.then(() => null, (error: unknown) => ({ error }));
  record({ what, app: nameOf(key), by, ...(failed && { failure: { reason: warningOf(failed.error).text, reverted: false } }) });
  await undoUnfinished(failed?.error);
  if (failed) throw failed.error;
}

async function startEmpty(key: string) {
  const folder = folderIn(key);
  if (folder === null || !waitingList().includes(key)) throw new Problem("unknown", "that shared folder does not wait for its files");
  const dir = folderDir(folder);
  fs.mkdirSync(dirname(dir), { recursive: true, mode: 0o700 });
  // Or modules/folders.nix would have it wait again, as there are backups of it.
  if (!fs.existsSync(dir)) await btrfs("subvolume", "create", dir);
  return startWaiting(waitingList().filter((other) => other !== key));
}

/**
 * From the dashboard, which can say only this: `restore <key> <place> <backup>`, `put-back <key>` or `start-empty <key>`,
 * and who asked. The rest is up to erf-restore.service, as it can take hours. See modules/backup.nix.
 */
async function ask(line: string) {
  const refuse = (error: string, code: BackupErrorCode) => fs.writeSync(0, JSON.stringify({ error, code }));
  if (line === "busy") return refuse("the box is busy with the backups; try again when that is done", "restore-busy");
  const [what = "", key = "", ...rest] = line.split(" ");
  const [place, backup] = what === "restore" ? rest : [];
  const by = rest.slice(what === "restore" ? 2 : 0).join(" ");
  const { apps, folders } = readConf();
  const folder = folderIn(key);
  const found = listedBackups(key, readReports()).find((one) => one.place === place && one.id === backup);
  // A deleted folder comes back with a restore.
  const isKnown = folder === null ? Object.hasOwn(apps, key) : Object.hasOwn(folders, folder) || what === "restore";
  if (!["restore", "put-back", "start-empty"].includes(what) || !isKnown) return refuse("there is nothing to restore", "restore-gone");
  if (what === "restore" ? !found : what === "put-back" && !readRestore(key)?.kept) return refuse("that is not there any more", "restore-gone");
  write(ASKED, { wish: { what, key, place, backup } as Wish, by: claimedBy(JSON.parse(by)) });
  if (what !== "start-empty") tell(key, { state: "fetching", share: 0, backup: found?.time ?? null, warning: null });
  await exec("systemctl", ["start", "--no-block", "erf-restore.service"]);
  fs.writeSync(0, "{}");
}

/** `folder:Films` is as good as `folder:k3f9`, when there is one of that name. */
function keyFrom(asked: string) {
  const wanted = folderIn(asked);
  const { folders } = readConf();
  if (wanted === null || Object.hasOwn(folders, wanted)) return asked;
  const [found, other] = Object.keys(folders).filter((id) => folders[id]!.name === wanted);
  return found && !other ? keyOf(found) : asked;
}

/** Has erf-apply do it, with the download that it may need. Resolves to why that did not work. */
async function apply(app: string, patch: AppPatch): Promise<string | null> {
  const request = randomUUID();
  const tmp = join(REQUESTS, `.${request}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify({ app, ...patch }));
  fs.renameSync(tmp, join(REQUESTS, `${request}.json`));
  const status = join(STATUS, `${request}.json`);
  const result = () => (fs.existsSync(status) ? readJson<ApplyStatus>(status) : null);
  await wait(async () => (["applied", "reverted", "failed", "rejected"].includes(result()?.state ?? "") ? null : "busy"), 7200);
  const done = result();
  return done?.state === "applied" ? null : (done?.reason ?? "it takes too long");
}

/** Before anything is built with them: one that is missing would stop all of it. `lost`: apps that nobody can get any more. */
async function fetchApps(lock: AppsLock): Promise<{ lines: AppsLock; lost: string[] }> {
  const commits = [...Map.groupBy(Object.entries(lock), ([, { commit, narHash }]) => `${commit} ${narHash}`).values()];
  const lost: string[] = [];
  for (const apps of commits) {
    const found = await fetchRepo(apps[0]![1], limited("erf-restore-download", 10));
    if ("path" in found) continue;
    if (found.problem === "away") throw new Problem("unknown", "can't reach GitHub to get your apps, so nothing was changed. Try again later");
    lost.push(...apps.map(([app]) => app));
  }
  return { lines: Object.fromEntries(Object.entries(lock).filter(([app]) => !lost.includes(app))), lost };
}

/**
 * Prepares a system with the apps and settings from a backup in DEPLOY, for `erf` to try out, and puts the secrets in
 * place. Only what describes the machine stays as it was just installed. Apps with data in the backups will not start
 * before they have it back.
 */
async function restoreConfig(from: string | undefined, wanted: string | undefined, code: string) {
  const { name, backup } = await find("config", from, wanted, code);
  console.log(`settings from ${dateOf(backup)}, from ${name}`);
  const dir = RESTORED;
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { mode: 0o700 });
  try {
    await restic(name, ["restore", backup.id, `--target=${dir}`, "--quiet"], { code });
    const git = async (...args: string[]) =>
      (await exec("git", ["-C", DEPLOY, "-c", "user.name=erf", "-c", "user.email=erf@localhost", ...args])).stdout;
    fs.rmSync(DEPLOY, { recursive: true, force: true });
    await exec("git", ["clone", "-q", REPO, DEPLOY]);
    await git("fetch", "-q", join(dir, REPO), "HEAD");
    // Keeps the history of both.
    await git("merge", "-q", "-s", "ours", "--no-commit", "--allow-unrelated-histories", "FETCH_HEAD");
    const saved = (await git("ls-tree", "-rz", "--name-only", "FETCH_HEAD")).split("\0").filter(Boolean);
    // A box that made these backups itself still has its apps' data, which goes with the versions that they have now.
    const known = fs.existsSync(KNOWN) ? readJson<string[]>(KNOWN) : [];
    const isNew = !known.includes(readConf().places[name]!.repository);
    const ours = isNew ? INSTALLED : [...INSTALLED, APPS_LOCK];
    // The same goes for its own apps.
    const isOwnApp = (file: string) => !isNew && /^apps\/[^/]+\//.test(file) && fs.existsSync(join(REPO, ...file.split("/").slice(0, 2)));
    const isOurs = (file: string) => (ours.includes(file) && fs.existsSync(join(DEPLOY, file))) || isOwnApp(file);
    await git("checkout", "FETCH_HEAD", "--", ...saved.filter((file) => !isOurs(file)));
    const { lines, lost } = await fetchApps(readIfThere<AppsLock>(join(DEPLOY, APPS_LOCK)) ?? {});
    if (lost.length > 0) write(join(DEPLOY, APPS_LOCK), lines);
    const stateFile = join(DEPLOY, "state.json");
    type State = {
      apps: Record<string, { enabled?: boolean; running?: boolean; folders?: unknown; variables?: unknown }>;
      folders?: Record<string, unknown>;
      drives?: Record<string, unknown>;
      backup?: { places?: Record<string, PlaceSetting> };
      uids?: unknown;
    };
    const current = readJson<State>(join(REPO, "state.json"));
    const { state: old, leftOut } = isNew ? { state: readJson<State>(stateFile), leftOut: [] } : foldersAsNow(readJson<State>(stateFile), current);
    // This erf can be newer than the backup, and refuses a state.json that wants an app it doesn't have.
    const isGone = (id: string) => !fs.existsSync(join(DEPLOY, "apps", id)) && (lost.includes(id) || (!(id in readConf().apps) && !(id in lines)));
    const gone = Object.keys(old.apps).filter((id) => old.apps[id]!.enabled && isGone(id));
    // Nobody may remember what was open to everyone back then.
    const state = { ...old, apps: Object.fromEntries(Object.entries(withoutPublic(old.apps)).map(([id, entry]) => [id, gone.includes(id) ? { ...entry, enabled: false } : entry])) };
    // Someone may have had to enter the way to the backups on this box.
    const { places } = current.backup ?? {};
    // A drive that has files for apps since is no place for backups any more.
    const taken = Object.values(foldersIn(state.drives)).map((drive) => foldersIn(drive).uuid);
    const allowed = Object.entries({ ...state.backup?.places, ...places }).filter(([, place]) => !("disk" in place && taken.includes(place.disk)));
    const choices = { ...state.backup, places: Object.fromEntries(allowed) };
    const withData = new Set(
      (await savedAt(name, "data", code)).flatMap((backup) => [...tagged(backup, "app"), ...tagged(backup, `${INCOMPLETE}app`)]),
    );
    const stillWaiting = fs.existsSync(join(dir, WAITING)) ? readJson<string[]>(join(dir, WAITING)) : [];
    // 0.1.0 had it in state.json.
    const savedStops = join(dir, STOPPED_APPS);
    const wasRunning = (id: string) => (fs.existsSync(savedStops) ? !fs.existsSync(join(savedStops, id)) : (state.apps[id]!.running ?? true));
    // Also one that is not in the backups, like films: the apps that use it knew what was in there.
    const inBackups = new Set(
      (await savedAt(name, "shared", code)).flatMap((backup) => [...tagged(backup, "folder"), ...tagged(backup, `${INCOMPLETE}folder`)]),
    );
    const usedBy = (id: string) =>
      Object.values(foldersIn(state.apps[id]!.enabled && state.apps[id]!.folders)).flatMap((value) => (accessIn(value) ? [idIn(accessIn(value)!)] : []));
    const used = Object.keys(state.apps).flatMap(usedBy);
    const awaitedFolders = !isNew ? [] : Object.keys(foldersIn(state.folders)).filter(
      (id) => foldersIn(foldersIn(state.folders)[id]).drive === undefined && !fs.existsSync(folderDir(id)) && (inBackups.has(id) || used.includes(id) || stillWaiting.includes(keyOf(id))),
    );
    const waiting = !isNew ? [] : Object.entries(state.apps).flatMap(([id, { enabled }]) => {
      if (!enabled) return [];
      if ((wasRunning(id) && withData.has(id)) || stillWaiting.includes(id)) return [id];
      const isHeld = usedBy(id).some((folder) => awaitedFolders.includes(folder));
      return isHeld && (wasRunning(id) || stillWaiting.includes(`${STARTS_AFTER}${id}`)) ? [`${STARTS_AFTER}${id}`] : [];
    });
    // The files in the backup are of these users. Apps that came after it keep theirs.
    const uidsThen = uidsIn(state);
    const since = Object.entries(uidsIn(current)).filter(([, uid]) => !Object.values(uidsThen).includes(uid));
    const uids = { ...Object.fromEntries(since), ...uidsThen };
    fs.writeFileSync(stateFile, `${JSON.stringify({ ...state, backup: choices, uids }, null, 2)}\n`);
    await git("add", "-A");
    await git("commit", "-q", "--allow-empty", "-m", `box: restored from the backup of ${dateOf(backup)}`);
    const system = `git+file://${DEPLOY}#nixosConfigurations.box.config.system.build.toplevel`;
    await exec("nix", ["build", "--out-link", `${DEPLOY}-system`, system], { maxBuffer: 2 ** 28 }).catch((error: { stderr: string }) => {
      throw new Problem("unknown", "the settings from the backup do not work on this machine", error.stderr);
    });

    if (isNew) {
      write(WAITING, [...waiting, ...awaitedFolders.map(keyOf)]);
      addHistory(join(dir, HISTORY));
      if (fs.existsSync(savedStops)) await exec("cp", ["-a", `${savedStops}/.`, STOPPED_APPS]);
      for (const entry of waiting) setStopped(entry.replace(STARTS_AFTER, ""), true);
      const timeZone = timeZoneIn(dir);
      // Not where host.nix says it.
      if (timeZone) await exec("timedatectl", ["set-timezone", timeZone]).catch((error: unknown) => console.log(`the time zone stays as it is: ${messageOf(error)}`));
      fs.rmSync(join(dir, CODE), { force: true });
      writeSecret(RESTORED_CODE, `${code}\n`);
    }
    await exec("cp", ["-a", "--update=none", `${join(dir, SECRETS)}/.`, SECRETS]);
    addVariables(join(dir, SECRETS), state.apps);
    // Only once the rest works, and not on the box that they are of: it would let in whoever was removed since.
    fs.rmSync(dirname(RESTORED_PEOPLE), { recursive: true, force: true });
    const copy = join(dir, PEOPLE_COPY);
    if (fs.existsSync(copy)) {
      const [here, then] = [await idsIn(PEOPLE), await idsIn(copy)];
      if (here.length > 0 ? !here.some((id) => then.includes(id)) : isNew) {
        await exec("cp", ["-a", dirname(copy), dirname(RESTORED_PEOPLE)]);
        const keys = join(dirname(RESTORED_PEOPLE), "ssh");
        if (fs.existsSync(join(dir, SSH))) await exec("cp", ["-a", join(dir, SSH), keys]);
        else fs.mkdirSync(keys);
        fs.copyFileSync(INSTALLED_KEYS, join(keys, "installed"));
      }
    }
    if (gone.length > 0) console.log(`not installed, as this version doesn't have them or GitHub doesn't any more; what they stored stays in the backups: ${gone.join(", ")}`);
    if (!isNew) console.log("the shared folders stay as they are now");
    if (leftOut.length > 0) console.log(`not given back, as these apps have less access now; erf folders share can do that:\n  ${leftOut.join("\n  ")}`);
    const own = waiting.filter((entry) => !entry.startsWith(STARTS_AFTER));
    console.log(own.length > 0 ? `waiting for their data: ${own.join(", ")}` : "no app is waiting for its data");
    for (const id of awaitedFolders) {
      const { name: title } = foldersIn(foldersIn(state.folders)[id]);
      const how = inBackups.has(id) ? "" : `. It is not in the backups in ${name}; if no other place has it, to go on with an empty one: erf backup start-empty ${keyOf(id)}`;
      console.log(`waiting for its files, and the apps that use it with it: ${keyOf(id)} "${title ?? id}"${how}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const linesFrom = async (file: string, sql: string) => (await sqlite(file, sql, "-readonly")).trim().split("\n").filter(Boolean);
const idsIn = async (file: string): Promise<string[]> => (fs.existsSync(file) ? linesFrom(file, "select id from user") : []);

/** Puts who can sign in here with those of the backup. By the same name they are that person, with the password that they have here. */
async function addPeopleHere() {
  const attach = `attach '${PEOPLE}' as here`;
  // The backup can be of an older version, which knew less about people.
  const columnsOf = async (table: string) => {
    const [then, now] = [await linesFrom(RESTORED_PEOPLE, `select name from pragma_table_info('${table}')`), await linesFrom(PEOPLE, `select name from pragma_table_info('${table}')`)];
    return then.filter((name) => now.includes(name));
  };
  const add = async (table: string, person: string) => {
    const columns = await columnsOf(table);
    if (columns.length === 0) return "";
    const quoted = columns.map((name) => `"${name}"`).join(", ");
    return `insert into ${table} (${quoted}) select ${quoted} from here.${table} where ${person} not in (select mine from same)`;
  };
  const chosen = "here.account a join same on a.userId = mine where a.providerId = 'credential' and a.password is not null";
  const statements = [
    attach,
    "create temp table same as select h.id as mine, u.id as theirs from here.user h join main.user u on u.username = h.username",
    "begin",
    `delete from main.account where providerId = 'credential' and userId in (select theirs from ${chosen})`,
    `insert into main.account (id, accountId, providerId, userId, password, createdAt, updatedAt)
      select a.id, theirs, 'credential', theirs, a.password, a.createdAt, a.updatedAt from ${chosen}`,
    await add("user", "id"),
    await add("account", "userId"),
    await add("passkey", "userId"),
    "commit",
    "select mine || ' ' || theirs from same",
  ];
  return new Map((await sqlite(RESTORED_PEOPLE, statements.filter(Boolean).join("; "))).trim().split("\n").filter(Boolean).map((line) => line.split(" ") as [string, string]));
}

async function restorePeople() {
  if (!fs.existsSync(RESTORED_PEOPLE)) return;
  await exec("systemctl", ["stop", "erf-dashboard.service"]);
  const names = await linesFrom(RESTORED_PEOPLE, "select name || ' (' || role || ')' from user order by name");
  const same = (await idsIn(PEOPLE)).length > 0 ? await addPeopleHere() : new Map<string, string>();
  await bringBackKeys(join(dirname(RESTORED_PEOPLE), "ssh"), await linesFrom(RESTORED_PEOPLE, "select id from user where role = 'admin'"), (id) => same.get(id) ?? id);
  fs.mkdirSync(dirname(PEOPLE), { recursive: true, mode: 0o700 });
  // With its journal: that belongs to the one before.
  for (const file of [`${PEOPLE}-journal`, `${PEOPLE}-wal`, `${PEOPLE}-shm`]) fs.rmSync(file, { force: true });
  fs.copyFileSync(RESTORED_PEOPLE, `${PEOPLE}.new`);
  fs.chmodSync(`${PEOPLE}.new`, 0o600);
  fs.renameSync(`${PEOPLE}.new`, PEOPLE);
  await exec("chown", ["-R", "erf:erf", dirname(PEOPLE)]);
  await exec("systemctl", ["start", "erf-dashboard.service"]);
  console.log(`These people are back, with the passwords they had; who had none yet needs a new invite. Remove who should not be here:\n  ${names.join("\n  ")}`);
  const kept = await linesFrom(PEOPLE, `select name from user where id in (${[...same.values()].map((id) => `'${id}'`).join(", ")})`);
  if (kept.length > 0) console.log(`With the password chosen on this box: ${kept.join(", ")}`);
  fs.rmSync(dirname(RESTORED_PEOPLE), { recursive: true, force: true });
  return true;
}

/** Once the restored system runs: from now on this box adds to the backups it came from. */
async function finishRestore() {
  const hasPeople = await restorePeople();
  record({ what: "restore-box", by: "root", ...(hasPeople && { hasPeople }) });
  if (fs.existsSync(RESTORED_CODE)) {
    // Whoever restored had it.
    write(SHEET_SHOWN, now());
    fs.renameSync(RESTORED_CODE, CODE);
  }
  // Not `start`: one that already runs began without the code, and its complaint would stay until the next change.
  await exec("systemctl", ["restart", "--no-block", "erf-backup-config.service"]);
}

// --- command line ---

/** Fails when something needs attention. */
async function printStatus() {
  const { places, config, apps, folders, running, next } = await backupInfo(() => false);
  const at = (time: number | null) => (time ? new Date(time * 1000).toLocaleString("sv").slice(0, 16) : "never");
  const note = (warning: BackupWarning | null) => (warning ? `  ! ${warning.text}` : "");
  const megabytes = (size: number | null) => (size === null ? "" : `${Math.ceil(size / 1e6)} MB`);
  const line = (name: string, { backups: [newest], warning }: BackupState) =>
    `${name.padEnd(12)} ${at(newest?.time ?? null).padEnd(17)} ${megabytes(newest?.size ?? null)}${note(warning)}`;
  const placeLines = Object.entries(places).map(
    ([name, { warning, checked, used }]) => `to ${name.padEnd(9)} checked ${at(checked)}, uses ${megabytes(used)}${note(warning)}`,
  );
  const appLines = Object.entries(apps).flatMap(([id, app]) => [
    line(id, app),
    ...app.shared.map(({ folder, id, inside, isOnDrive }) => isOnDrive ? `  its ${folder} is on a drive, which has no backups` : `  its ${folder} is not in there, but in ${nameOf(keyOf(id))}${inside ? `/${inside}` : ""}, ${keyOf(id)}`),
  ]);
  const folderLines = Object.entries(folders).map(([id, folder]) => `${line(keyOf(id), folder)}${folder.on ? "" : "  not backed up"}  "${folder.name}"`);
  console.log([line("the box", config), ...appLines, ...folderLines, ...placeLines].join("\n"));
  console.log(running ? "a backup is running" : `next backup: ${at(next)}`);
  if ([config, ...Object.values(apps), ...Object.values(folders), ...Object.values(places)].some(({ warning }) => warning)) process.exitCode = 1;
}

const USAGE = `For people there is erf backup. This is for timers, services and erf on another computer:

erf-backup config | data | check                          what the timers do
erf-backup list <app>                                     backups of an app
erf-backup restore <app> [place] [backup]                 restore an app's data
erf-backup list | restore folder:<name or id> ...         the same for a shared folder; the apps that use it stop for it
erf-backup list folders                                   shared folders in the backups, also deleted ones
erf-backup start-empty folder:<name or id>                go on without the files that it waits for; backups stay
erf-backup status                                         is everything backed up
erf-backup code | replace-code                            show the recovery sheet, or replace the recovery code first`;

async function main([command, ...args]: string[]) {
  const [asked, second, third] = args.map((arg) => arg || undefined);
  const first = asked && keyFrom(asked);
  // Whoever has the lock does this first: `undo` itself does not wait for it. See modules/backup.nix.
  if (["check", "restore-config", "replace-code"].includes(command ?? "")) await undoUnfinished();
  switch (command) {
    case "config":
      return backUpConfig();
    case "data":
      fs.mkdirSync(WORK, { recursive: true, mode: 0o700 });
      return backUpData();
    case "check":
      return check();
    case "undo":
      return undoUnfinished();
    case "setup":
      return setUp();
    case "list": {
      for (const name of Object.keys(readConf().places)) {
        await open(name);
        if (first === "folders") {
          const all = (await savedAt(name, "shared")).toSorted(byAge).toReversed();
          // Complete ones last, as the last one of a folder counts.
          const newest = new Map([`${INCOMPLETE}folder`, "folder"].flatMap((tag) => all.flatMap((backup) => tagged(backup, tag).map((id) => [id, { backup, tag }] as const))));
          for (const [id, { backup, tag }] of newest) {
            console.log(`${keyOf(id)}  ${dateOf(backup)}  "${decodeURIComponent(tagged(backup, "name")[0] ?? "")}"  ${name}${tag === "folder" ? "" : "  incomplete"}`);
          }
          continue;
        }
        const tag = first === "config" ? first : tagOf(first ?? "");
        const [complete, incomplete] = [await savedAt(name, tag), await savedAt(name, `${INCOMPLETE}${tag}`)];
        for (const backup of [...complete, ...incomplete].toSorted(byAge)) {
          console.log(`${backup.id.slice(0, 8)}  ${dateOf(backup)}  ${Math.ceil(sizeIn(backup) / 1e6)} MB  ${name}${incomplete.includes(backup) ? "  incomplete: some files could not be read" : ""}`);
        }
      }
      return;
    }
    case "restore":
      if (!first) break;
      return carryOut({ what: "restore", key: first, place: second, backup: third }, "root");
    case "start-empty":
      if (!first) break;
      return carryOut({ what: "start-empty", key: first }, "root");
    case "ask":
      return ask(asked ?? "");
    case "restore-asked": {
      const { wish, by } = readJson<{ wish: Wish; by: By }>(ASKED);
      return carryOut(wish, by);
    }
    case "restore-config":
      return restoreConfig(first, second, fs.readFileSync(0, "utf8").trim());
    case "finish-restore":
      return finishRestore();
    case "status":
      return printStatus();
    case "answer":
      return answer(first, second);
    case "code":
      record({ what: "code-show", by: "root" });
      return console.log(sheet());
    case "replace-code":
      await replaceCode();
      record({ what: "code-replace", by: "root" });
      return console.log(sheet());
  }
  throw new Problem("unknown", USAGE);
}

if (import.meta.main) {
  await main(process.argv.slice(2)).catch((error: unknown) => {
    if (!(error instanceof Problem)) throw error;
    console.error([error.message, error.log].filter(Boolean).join("\n"));
    process.exit(1);
  });
}
