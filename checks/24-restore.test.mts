// Restoring an app, killed before every change it makes to files. The real packages/box/backup.ts on
// this computer: paths moved into a temporary directory; btrfs, systemctl and restic faked. Needs GNU's cp and du (on a
// Mac coreutils from Homebrew), and RESTIC_BIN, the directory with restic.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { join } from "node:path";

const PACKAGES = join(import.meta.dir, "../packages");
const TMP = fs.realpathSync("/tmp");
const GNU = process.platform === "darwin" ? "g" : "/usr/bin/";
const boxes: string[] = [];
setDefaultTimeout(60_000);
// A process of its own: spawnSync keeps this one from answering.
const web = { port: 20_000 + (process.pid % 10_000) };
const server = Bun.spawn(["bun", "-e", `Bun.serve({ port: ${web.port}, fetch: () => new Response("ok") })`]);
while (!(await fetch(`http://127.0.0.1:${web.port}`).catch(() => null))) await Bun.sleep(50);
afterAll(() => { server.kill(); for (const box of boxes) fs.rmSync(box, { recursive: true, force: true }); });

const CRASH_FS = `
import * as real from "node:fs";
let left = Number(process.env.CRASH_AT ?? 0);
const log = (line: string) => real.appendFileSync(process.env.OPS!, line + "\\n");
const opened = new Map<number, string>();
const changing = ["renameSync", "rmSync", "writeFileSync", "mkdirSync", "copyFileSync"];
export const fs: typeof real = { ...real, ...Object.fromEntries(changing.map((name) => [name, (...args: any[]) => {
  if (--left === 0) process.kill(process.pid, "SIGKILL");
  log(name + " " + args.filter((arg) => typeof arg === "string").slice(0, name === "writeFileSync" ? 1 : 2).join(" "));
  return (real as any)[name](...args);
}])), openSync: (path: string, ...rest: any[]) => { const fd = (real.openSync as any)(path, ...rest); opened.set(fd, path); return fd; },
  fsyncSync: (fd: number) => { log("sync " + opened.get(fd)); real.fsyncSync(fd); } } as any;
`;

const APP_TIMEOUT = "const APP_TIMEOUT = 180 * PATIENCE;";
if (!fs.readFileSync(join(PACKAGES, "box/backup.ts"), "utf8").includes(APP_TIMEOUT)) throw new Error(`backup.ts has no ${APP_TIMEOUT}`);

function makeBox({ port = web.port, folders = { ".": true, cache: false } as Record<string, boolean>, restic = "", others = false } = {}) {
  const T = fs.mkdtempSync(`${TMP}/erf-24.`);
  boxes.push(T);
  const at = (path: string) => join(T, path);
  const put = (path: string, text: string, mode = 0o644) => { fs.mkdirSync(join(at(path), ".."), { recursive: true }); fs.writeFileSync(at(path), text, { mode }); };
  put("packages/tsconfig.json", fs.readFileSync(join(PACKAGES, "tsconfig.json"), "utf8"));
  for (const file of ["contract", "common", "box"].flatMap((dir) => fs.readdirSync(join(PACKAGES, dir)).filter((name) => name.endsWith(".ts")).map((name) => `${dir}/${name}`))) {
    put(`packages/${file}`, fs.readFileSync(join(PACKAGES, file), "utf8")
      .replace(/(["`])(?=\/(var\/lib\/erf|etc\/nixos|etc\/erf|run\/erf|sys\/fs))/g, `$1${T}`)
      .replace('import * as fs from "node:fs";', file === "box/backup.ts" || file === "common/lib.ts" ? 'import { fs } from "@erf/common/crashfs.ts";' : 'import * as fs from "node:fs";')
      .replace(APP_TIMEOUT, "const APP_TIMEOUT = 1;")
      .replace("const FROZEN_AT_MOST = 20_000;", "const FROZEN_AT_MOST = 1_000;"));
  }
  put("packages/common/crashfs.ts", CRASH_FS);
  const app = { name: "App", port, path: "/", target: "erf-app-app.target", slice: "user-39025.slice", uid: 39025, dataDir: at("data/apps/app"),
    secretsFile: at("var/lib/erf/secrets/apps/app.env"), shouldRun: true,
    folders: Object.fromEntries(Object.entries(folders).map(([name, on]) => [name, { name: null, policy: "optional", on }])), shared: {} };
  const place = { repository: at("repo"), kind: "disk", chosen: false, hasPreset: true, disk: null, secretFile: null, mount: null, device: null };
  put("etc/erf/backup.json", JSON.stringify({ hostName: "t", dataDir: at("data"), uploadLimit: null, places: { usb: place }, folders: {}, apps: { app, ...(others ? { other: { ...app, name: "Other", dataDir: at("data/apps/other"), secretsFile: at("var/lib/erf/secrets/apps/other.env") } } : {}) } }));
  put("data/apps/app/db", "old"); put("data/apps/app/cache/c", "kept");
  put("var/lib/erf/secrets/apps/app.env", "TOKEN=old\n", 0o600);
  put("var/lib/erf/secrets/recovery-code", "code\n", 0o600);
  put("backup/data/db", "new"); put("backup/secrets.env", "TOKEN=new\n");
  for (const dir of ["backup", "history"]) fs.mkdirSync(at(`var/lib/erf/${dir}`), { recursive: true });
  fs.mkdirSync(at("run"), { recursive: true });
  put("sys/fs/cgroup/user.slice/user-39025.slice/cgroup.events", "populated 1\nfrozen 1\n");
  put("sys/fs/cgroup/user.slice/user-39025.slice/cgroup.freeze", "0");
  put("active", "active");
  const bin = (name: string, text: string) => put(`bin/${name}`, `#!/bin/bash\nT=${T}\n${text}\n`, 0o755);
  bin("btrfs", `echo "btrfs $*" >> $T/ops; case "$1 $2" in "subvolume create") mkdir "\${@: -1}" ;; "subvolume snapshot") sleep "\${SNAPSHOT_TAKES:-0}"; ${GNU}cp -a "$4" "$5" ;; "subvolume delete") rm -rf "\${@: -1}" ;; esac`);
  // Starting does what prepareRealm and makeSecrets in modules/realms.nix do.
  bin("systemctl", `case "$*" in "show -p ActiveState"*) cat $T/active ;; stop*) echo inactive > $T/active ;; start*erf-app*) echo active > $T/active; mkdir -p $T/data/apps/app; [ -e $T/var/lib/erf/secrets/apps/app.env ] || (umask 077; echo TOKEN=made > $T/var/lib/erf/secrets/apps/app.env) ;; esac`);
  bin("cp", `[ -z "$STARTED_MEANWHILE" ] || echo active > $T/active; exec ${GNU}cp "$@"`);
  bin("du", `exec ${GNU}du "$@"`);
  // unshare --mount /bin/sh -c <script> sh <next> restic ...: what restic writes in /tmp ends up in `next`.
  bin("unshare", `next=$6; shift 6; exec "\${@/#--target=\\/tmp/--target=$next}"`);
  if (!restic) bin("restic", `case " $* " in *" snapshots "*incomplete*) echo '[]' ;; *" snapshots "*) echo '[{"id":"abc","time":"2026-01-01T00:00:00Z","tags":["data","secrets","app=app","path=.","without=cache"]}]' ;;
 *" restore "*) to=$(printf '%s\\n' "$@" | sed -n 's/^--target=//p'); ${GNU}cp -a $T/backup/data/. $to/ ;; *" dump "*) cat $T/backup/secrets.env; exit \${DUMP_EXIT:-0} ;; esac`);
  const run = (args: string[], env: Record<string, string> = {}) => spawnSync("bun", ["--no-install", at("packages/box/backup.ts"), ...args],
    { cwd: "/", encoding: "utf8", env: { ...process.env, PATH: `${T}/bin:${restic ? `${restic}:` : ""}${process.env.PATH}`, OPS: at("ops"), RESTIC_CACHE_DIR: at("rcache"), RESTIC_HOST: "t", ...env } });
  const read = (path: string) => (fs.existsSync(at(path)) ? fs.readFileSync(at(path), "utf8").trim() : null);
  const start = () => spawnSync(at("bin/systemctl"), ["start", "erf-app-app.target"]);
  const state = () => `${read("data/apps/app/db")} data, ${read("var/lib/erf/secrets/apps/app.env")}`;
  const replaced = () => { const dir = at("data/.backup/replaced"); return fs.existsSync(dir) ? fs.readdirSync(dir).map((name) => read(`data/.backup/replaced/${name}/db`)) : []; };
  return { T, at, put, run, read, start, state, replaced, ops: () => (read("ops") ?? "").split("\n").map((line) => line.replaceAll(T, "")) };
}
const OLD = "old data, TOKEN=old", NEW = "new data, TOKEN=new";

test("control: a restore swaps data and passwords, keeps what is not in the backup and what it replaced", () => {
  const box = makeBox(); const { status, stderr } = box.run(["restore", "app"]);
  expect(stderr).toBe(""); expect(status).toBe(0);
  expect(box.state()).toBe(NEW); expect(box.read("data/apps/app/cache/c")).toBe("kept"); expect(box.replaced()).toEqual(["old"]);
  expect(fs.statSync(box.at("var/lib/erf/secrets/apps/app.env")).mode & 0o777).toBe(0o600);
});

test("the variables that people chose stay as they are now", () => {
  const box = makeBox();
  box.put("var/lib/erf/secrets/apps/app.env", 'TOKEN=old\nERF_VAR_1="now"\n', 0o600); box.put("backup/secrets.env", 'ERF_VAR_1="then"\nERF_VAR_2="gone"\nTOKEN=new\n');
  expect(box.run(["restore", "app"]).status).toBe(0);
  expect(box.read("var/lib/erf/secrets/apps/app.env")).toBe('TOKEN=new\nERF_VAR_1="now"');
});

test("control: an app that does not work with the backup gets everything back", () => {
  const box = makeBox({ port: 1 }); expect(box.run(["restore", "app"]).status).toBe(1); expect(box.state()).toBe(OLD);
});

for (const [title, isStarted, port] of [["killed", false, web.port], ["killed, and the app started before the undo", true, web.port],
  ["killed, with data that does not work", false, 1], ["killed, with data that does not work, and the app started before the undo", true, 1]] as const) {
  test(`${title} at every step: data and passwords belong together, nothing is lost or left lying around`, () => {
    const whole = makeBox({ port }); whole.run(["restore", "app"]);
    const steps = whole.ops().filter((line) => /^\w+Sync /.test(line)).length;
    const wrong: string[] = [];
    for (let step = 1; step <= steps; step++) {
      const box = makeBox({ port }); const died = box.run(["restore", "app"], { CRASH_AT: String(step) });
      expect(died.signal).toBe("SIGKILL");
      const last = box.ops().at(-1);
      if (isStarted) box.start();
      const undone = box.run(["undo"]);
      const beside = fs.readdirSync(box.at("var/lib/erf/secrets/apps")).filter((name) => /^app\.env\.(new|old)$/.test(name));
      const isGood = undone.status === 0 && (box.state() === OLD || (box.state() === NEW && box.replaced().includes("old"))) && beside.length === 0;
      if (!isGood) wrong.push(`step ${step}, after "${last}": ${box.state()}; replaced: ${box.replaced()}; beside: ${beside}; ${undone.stderr.slice(0, 200)}`);
    }
    console.log(`${title}: ${steps} steps`); expect(wrong).toEqual([]);
  }, 300_000);
}

test("the journal is gone for good before anything it names is removed or moved", () => {
  for (const port of [web.port, 1]) {
    const box = makeBox({ port }); box.run(["restore", "app"]);
    const ops = box.ops(); const gone = ops.findIndex((line) => line === "rmSync /var/lib/erf/backup/moving.json");
    expect(gone).toBeGreaterThan(0); expect(ops[gone + 1]).toBe("sync /var/lib/erf/backup");
  }
});

test("a journal that a power cut brings back after its undo takes nothing away", () => {
  const box = makeBox({ port: 1 }); const journal = box.at("var/lib/erf/backup/moving.json");
  const whole = makeBox({ port: 1 }); whole.run(["restore", "app"]);
  const swap = whole.ops().filter((line) => /^\w+Sync /.test(line)).findIndex((line) => line.startsWith("renameSync /data/apps/app "));
  box.run(["restore", "app"], { CRASH_AT: String(swap + 2) }); const text = fs.readFileSync(journal, "utf8");
  box.run(["undo"]); expect(box.state()).toBe(OLD);
  fs.writeFileSync(journal, text); box.run(["undo"]); expect(box.state()).toBe(OLD);
});

test("a journal that a power cut brings back after a restore leaves data that belongs with its passwords", () => {
  const box = makeBox(); const journal = box.at("var/lib/erf/backup/moving.json"), secrets = box.at("var/lib/erf/secrets/apps/app.env");
  // Killed at the first step after everything of the restore itself, which is what tidies up.
  const whole = makeBox(); whole.run(["restore", "app"]);
  const steps = whole.ops().filter((line) => /^\w+Sync /.test(line)); const swapped = steps.findIndex((line) => line === `renameSync /var/lib/erf/secrets/apps/app.env.new /var/lib/erf/secrets/apps/app.env`);
  const tidying = steps.findIndex((line, index) => index > swapped && line === "rmSync /var/lib/erf/restored");
  const early = makeBox(); early.run(["restore", "app"], { CRASH_AT: String(swapped + 2) });
  box.run(["restore", "app"], { CRASH_AT: String(tidying + 1) }); expect(box.state()).toBe(NEW); expect(fs.existsSync(journal)).toBe(false);
  // The box's own disk is as it was before the journal went; the data disk is not.
  const text = fs.readFileSync(early.at("var/lib/erf/backup/moving.json"), "utf8").replaceAll(early.T, box.T);
  const kept = fs.readdirSync(box.at("data/.backup/replaced"))[0]!;
  fs.writeFileSync(journal, text.replace(/replaced\/app-\d+/g, `replaced/${kept}`)); fs.writeFileSync(`${secrets}.old`, "TOKEN=old\n", { mode: 0o600 });
  box.run(["undo"]); expect([OLD, NEW]).toContain(box.state());
});

test("undone renames are on the disk before the journal goes", () => {
  const box = makeBox({ port: 1 }); box.run(["restore", "app"]); const ops = box.ops();
  const gone = ops.findIndex((line) => line === "rmSync /var/lib/erf/backup/moving.json");
  const back = ops.findLastIndex((line, index) => index < gone && /^renameSync \S+ \/data\/apps\/app$/.test(line));
  expect(ops.slice(back, gone)).toContain("sync /data/apps");
});

test("without the data disk, a restore that was cut off is not forgotten", () => {
  const box = makeBox();
  box.put("var/lib/erf/backup/moving.json", JSON.stringify({ app: "app", moves: [[box.at("gone/app"), box.at("gone/old")], [box.at("gone/next"), box.at("gone/app")]] }));
  box.run(["undo"]); expect(box.read("var/lib/erf/backup/moving.json")).not.toBeNull();
});

test("an app that starts while its data is put together keeps its data", () => {
  const box = makeBox(); const { status } = box.run(["restore", "app"], { STARTED_MEANWHILE: "1" });
  expect(status).toBe(1); expect(box.state()).toBe(OLD);
});

test("passwords are not printed when reading them from the backup fails", () => {
  const { stdout, stderr } = makeBox().run(["restore", "app"], { DUMP_EXIT: "1" });
  expect(stdout + stderr).toContain("restic dump failed"); expect(stdout + stderr).not.toContain("TOKEN=new");
});

test("an app does not stand still for as long as a slow snapshot takes", async () => {
  const box = makeBox(); const freeze = "sys/fs/cgroup/user.slice/user-39025.slice/cgroup.freeze";
  const child = Bun.spawn(["bun", "--no-install", box.at("packages/box/backup.ts"), "data"], { cwd: "/", stdout: "ignore", stderr: "ignore",
    env: { ...process.env, PATH: `${box.T}/bin:${process.env.PATH}`, OPS: box.at("ops"), SNAPSHOT_TAKES: "5" } });
  for (let i = 0; i < 100 && box.read(freeze) !== "1"; i++) await Bun.sleep(20);
  expect(box.read(freeze)).toBe("1"); await Bun.sleep(3000);
  const during = box.read(freeze); await child.exited;
  expect(during).toBe("0"); expect(box.read(freeze)).toBe("0");
}, 20_000);

test("the weekly check, which `undo` does not wait for, thaws an app first", () => {
  const box = makeBox(); const freeze = "sys/fs/cgroup/user.slice/user-39025.slice/cgroup.freeze";
  box.put(freeze, "1"); box.run(["check"]); expect(box.read(freeze)).toBe("0");
});

test("a link above a backup folder does not lead the backup out of the app's data", () => {
  const restic = process.env.RESTIC_BIN; if (!restic) throw new Error("set RESTIC_BIN");
  const box = makeBox({ folders: { ".": false, "files/big": true }, restic });
  const env = { ...process.env, RESTIC_REPOSITORY: box.at("repo"), RESTIC_PASSWORD: "code", RESTIC_CACHE_DIR: box.at("rcache") };
  execFileSync(`${restic}/restic`, ["init", "-q"], { env });
  box.put("other/big/private", "of another app"); fs.symlinkSync(box.at("other"), box.at("data/apps/app/files"));
  const { stderr } = box.run(["data"]);
  const list = execFileSync(`${restic}/restic`, ["snapshots", "--json"], { env, encoding: "utf8" });
  const files = JSON.parse(list).length ? execFileSync(`${restic}/restic`, ["ls", "latest"], { env, encoding: "utf8" }) : "";
  console.log(files || stderr.split("\n")[0]); expect(files).not.toContain("private");
});

test("control: links, hardlinks and pipes in a folder that is not backed up are copied as they are", () => {
  const box = makeBox(); box.put("outside", "of the box"); const cache = box.at("data/apps/app/cache");
  fs.symlinkSync(box.at("outside"), join(cache, "link")); fs.symlinkSync(box.at("."), join(cache, "up")); fs.linkSync(join(cache, "c"), join(cache, "c2")); execFileSync("mkfifo", [join(cache, "pipe")]);
  expect(box.run(["restore", "app"]).status).toBe(0);
  expect(fs.readlinkSync(join(cache, "link"))).toBe(box.at("outside")); expect(fs.lstatSync(join(cache, "up")).isSymbolicLink()).toBe(true);
  expect(fs.lstatSync(join(cache, "pipe")).isFIFO()).toBe(true); expect(fs.statSync(join(cache, "c")).ino).toBe(fs.statSync(join(cache, "c2")).ino);
  expect(box.read("outside")).toBe("of the box");
});

test("a restore that can't be undone doesn't stop the backups of the other apps, and is not forgotten", () => {
  const box = makeBox({ others: true }); box.put("data/apps/other/db", "x");
  const control = makeBox({ others: true }); control.put("data/apps/other/db", "x"); control.run(["data"]);
  const saved = (b: typeof box) => b.ops().filter((l) => l.startsWith("btrfs subvolume snapshot")).map((l) => l.split("/").at(-1 - 1));
  expect(saved(control)).toEqual(["app", "other"]);
  box.put("var/lib/erf/backup/moving.json", JSON.stringify({ app: "app", moves: [[box.at("gone/app"), box.at("gone/old")]] }));
  const { status, stderr } = box.run(["data"]);
  console.log(status, stderr.slice(0, 300), box.read("var/lib/erf/backup/data.json")?.slice(0, 600));
  expect(box.read("var/lib/erf/backup/moving.json")).not.toBeNull(); expect(saved(box)).toEqual(["other"]);
});

// Killed during the restore, then again during the undo, with the app started before each undo. Takes 10 minutes, so only
// with SLOW=1.
for (const isStarted of [false, true]) test.if(!!process.env.SLOW)(`undo killed as well, started=${isStarted}`, () => {
  const whole = makeBox({ port: 1 }); whole.run(["restore", "app"]);
  const lines = whole.ops().filter((line) => /^\w+Sync /.test(line));
  const journal = lines.findIndex((line) => line.startsWith("renameSync /var/lib/erf/backup/.moving"));
  const last = lines.findIndex((line) => line.startsWith("rmSync /var/lib/erf/backup/moving.json"));
  const wrong: string[] = []; let runs = 0;
  for (let first = journal + 2; first <= last + 1; first++) for (let second = 1; second < 40; second++) {
    const box = makeBox({ port: 1 }); box.run(["restore", "app"], { CRASH_AT: String(first) });
    if (isStarted) box.start();
    if (box.run(["undo"], { CRASH_AT: String(second) }).signal !== "SIGKILL") break;
    runs++;
    if (isStarted) box.start();
    const undone = box.run(["undo"]);
    if (undone.status !== 0 || box.state() !== OLD) wrong.push(`${first}/${second}: ${box.state()} ${undone.stderr.slice(0, 200)}`);
  }
  console.log(`runs ${runs}`); expect(wrong).toEqual([]);
}, 1_800_000);
