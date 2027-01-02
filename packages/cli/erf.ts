#!/usr/bin/env bun
// Sets up and looks after boxes from your own computer. Every box has a directory in the fleet repo; the box itself
// runs from its own copy in /etc/nixos.

import { spawn, spawnSync, type SpawnSyncOptions } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import * as fs from "node:fs";
import { lookup } from "node:dns/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { isatty } from "node:tty";
import { BOX_PORTS, type Checked, checkAll, ownApps, PUSHED, readSmall, uidsIn, wishIn, withUids } from "@erf/common/app-file.ts";
import { asJson, type Command, columns, complete, EXIT_CODES, execute, find, fromJson, helpFor, overview, parse, quoted, renamed, type Result, subjectOf, tell, wordsIn, WrongUse } from "@erf/common/commands.ts";
import { OF_A_BOX, OF_A_COMPUTER } from "@erf/common/renamed.ts";
import { Refused } from "@erf/common/release.ts";
import type { ApplyStatus } from "@erf/contract/request.ts";
import { asksOf, filesFor, idOf, mountedFrom } from "./push.ts";

const HOME = homedir();
const ERF = resolve(import.meta.dirname, "../..");
const FLEET = process.env.ERF_FLEET ?? join(HOME, "projects/github/elsmr/erf-fleet");
const KEY = process.env.ERF_KEY ?? join(HOME, ".ssh/erf_admin");
const SECRETS = process.env.ERF_SECRETS ?? join(HOME, ".config/erf/secrets");
const KNOWN_HOSTS = join(FLEET, "known_hosts");
const NO_DISK = "/dev/disk/by-id/CHANGE-ME";
// What modules/disk.nix takes for the system, and some room for data.
const MIN_DISK = 60e9;
// Longer than a deploy waits for the box to be well. checks/13 does not have the time.
const UNDO_MINUTES = Number(process.env.ERF_UNDO_MINUTES ?? 10);
/** In a box's directory: the box's commit that the fleet's copy goes on from. Not one of the box's files. */
const PULLED = ".pulled";
/** What only the box writes: what people chose, and which erf and which versions of apps it has. The rest is merged. */
const THE_BOXS = ["state.json", "flake.lock", "apps.lock"];
const PROFILE = "/nix/var/nix/profiles/system";

type Target = { host: string; port: string };
type Block = {
  name: string;
  size: number;
  model: string | null;
  type: string;
  tran: string | null;
  fstype: string | null;
  label: string | null;
  children?: Block[];
};
type Plan = {
  hostName: string;
  disks: { device: string; destroy: boolean }[];
  secrets: Record<string, { enable: boolean; secret: string | null }>;
};
type Api = {
  stuck: boolean;
  full: boolean;
  apps: Record<string, { enabled: boolean; running: boolean; healthy: boolean | null; failing?: string[]; failure: { reason?: string } | string | null }>;
};

class Stop extends Error {}
/** Ends with 4. */
class Unreachable extends Error {}
const stop = (message: string): never => {
  throw new Stop(message);
};

/** Where what happens meanwhile goes: with --json only the result is on stdout. */
const OUT = process.argv.includes("--json") ? 2 : 1;
const say = OUT === 2 ? tell : console.log;

// --- running things ---

// Apple's ssh first: macOS keeps other programs off the local network when a background process started them.
// Nix last: only login shells have it.
const ENV = { ...process.env, PATH: `/usr/bin:${process.env.PATH}:/nix/var/nix/profiles/default/bin` };

function run(command: string, args: string[], options: SpawnSyncOptions = {}) {
  const { status, stdout, error } = spawnSync(command, args, {
    env: ENV,
    stdio: ["ignore", "pipe", "inherit"],
    maxBuffer: 2 ** 28,
    ...options,
  });
  if (error) throw new Stop(`${command}: ${error.message}`);
  return { ok: status === 0, status, out: String(stdout ?? "").trim() };
}

function must(command: string, args: string[], options: SpawnSyncOptions = {}) {
  const { ok, out } = run(command, args, options);
  return ok ? out : stop(`${command} ${args[0]} failed`);
}

/** What a box says must not be able to redraw this screen. */
const plain = (text: string) => text.replace(/[^\P{C}\n]/gu, "?");

const git = (dir: string, ...args: string[]) => must("git", ["-C", dir, ...args]);

/** For pull, and first in what changes something before it pulls. Since 2.45 merge-tree takes trees that are no commits. */
function needGit() {
  const version = must("git", ["version"]);
  if (version.localeCompare("git version 2.45", "en", { numeric: true }) >= 0) return;
  stop(`erf needs git 2.45 or newer, and found ${version}. It takes the one in /usr/bin first, so on a Mac one from Homebrew does not help:
update Apple's Command Line Tools in System Settings, General, Software Update, or Xcode if xcode-select -p names that. Nothing was changed`);
}

/** Without what macOS would add to it. `./`: a box can name a file like one of tar's options. */
function tar(dir: string, files: string[]) {
  const env = { ...ENV, COPYFILE_DISABLE: "1" };
  const { status, stdout } = spawnSync("tar", ["-c", "--no-xattrs", "-C", dir, ...files.map((file) => `./${file}`)], { env, maxBuffer: 2 ** 28 });
  return status === 0 ? stdout : stop(`cannot read ${dir}`);
}

/** Nix with the GitHub token of gh: for private inputs, and because GitHub limits requests without one. */
const nixEnv = () => {
  const token = spawnSync("gh", ["auth", "token"], { env: ENV, encoding: "utf8" });
  return {
    ...ENV,
    NIX_CONFIG: [
      process.env.NIX_CONFIG ?? "",
      "extra-experimental-features = nix-command flakes",
      ...(token.status === 0 ? [`extra-access-tokens = github.com=${token.stdout.trim()}`] : []),
    ].join("\n"),
  };
};
const nix = (args: string[], options: SpawnSyncOptions = {}) => must("nix", args, { env: nixEnv(), ...options });

const sshOptions = ({ port }: Target, hostKey: string[]) => [
  "-F",
  "none",
  "-i",
  KEY,
  "-p",
  port,
  ...["IdentitiesOnly=yes", "IdentityAgent=none", "ConnectTimeout=10", "LogLevel=ERROR", "ServerAliveInterval=15"].flatMap((o) => ["-o", o]),
  ...hostKey.flatMap((o) => ["-o", o]),
];
// Known by its directory: more than one can have the same name at home.
const boxOptions = (box: string, target: Target) =>
  sshOptions(target, [`UserKnownHostsFile=${KNOWN_HOSTS}`, "StrictHostKeyChecking=yes", `HostKeyAlias=${box}.local`]);

/** Runs a script as root on the box. */
const onBox = (box: string, target: Target, script: string, options: SpawnSyncOptions = {}) =>
  run("ssh", [...boxOptions(box, target), `admin@${target.host}`, `sudo bash -euo pipefail -c ${quote(script)}`], options);

const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

// Ctrl-C ends the step that is running, and that failing ends this command, after cleaning up. For that it must not end
// this process at once, so questions are a step as well.
for (const signal of ["SIGINT", "SIGHUP"] as const) process.on(signal, () => process.exit(130));
const ask = (question: string) =>
  run("bash", ["-c", 'read -rp "$1 " answer; printf %s "$answer"', "-", question], { stdio: ["inherit", "pipe", "inherit"] }).out;
/** Without showing what is typed. */
const askSecret = (question: string) =>
  String(
    spawnSync("bash", ["-c", 'IFS= read -rsp "$1 " answer; echo >&2; printf %s "$answer"', "-", question], {
      stdio: ["inherit", "pipe", "inherit"],
    }).stdout,
  );

/** `yes`: the option, of a command that has it. */
function confirm(question: string, answer: string, yes = false) {
  say(question);
  if (yes || ask(`Type ${answer} to continue:`) === answer) return;
  if (!process.stdin.isTTY) throw new WrongUse(`Nobody agreed to that, so nothing was changed. Do it in a terminal`);
  stop("nothing was changed");
}

// --- Wi-Fi ---

/** What the box's Wi-Fi service takes (packages/box/wifi-service.ts). */
function wifiNetwork(name: string) {
  if (name.includes("/") || Buffer.byteLength(name) > 32) stop(`not a Wi-Fi network's name: ${name}`);
  const file = join(SECRETS, `wifi-${name}`);
  const password = fs.existsSync(file) ? fs.readFileSync(file, "utf8").replace(/\r?\n$/, "") : askSecret(`Password of ${name}:`);
  if (!/^[\x20-\x7e]{8,63}$/.test(password)) stop(`the password of ${name} must be 8 to 63 plain characters`);
  return JSON.stringify({ name, password });
}

// --- the fleet ---

const boxes = () => {
  const dir = join(FLEET, "boxes");
  return fs.existsSync(dir) ? fs.readdirSync(dir).toSorted().filter((box) => fs.existsSync(join(dir, box, "host.nix"))) : [];
};
const yourBoxes = () => (boxes().length > 0 ? `Your boxes: ${boxes().join(", ")}` : `There are none yet in ${FLEET}; to add one: erf boxes add <box>`);

const dirOf = (box: string) => (boxes().includes(box) ? join(FLEET, "boxes", box) : stop(`there is no box called ${box}. ${yourBoxes()}`));

/**
 * dirOf, and stops when the box doesn't answer, or another one does. Asked first, as some commands hide what ssh says, and it
 * makes the second look like an attack. With `isPatient` the command itself waits for a box that doesn't answer.
 */
function reach(box: string, target: Target, isPatient = false) {
  const dir = dirOf(box);
  const { status, stderr } = spawnSync("ssh", [...boxOptions(box, target), `admin@${target.host}`, "true"], { env: ENV, stdio: ["ignore", "ignore", "pipe"], encoding: "utf8" });
  if (/host key is known for/i.test(stderr)) throw new Unreachable(`${KNOWN_HOSTS} has no key for ${box}, so it is not sure that ${target.host} is that box. Nothing was done to it`);
  if (/host key verification failed/i.test(stderr)) {
    throw new Unreachable(`${target.host} is not ${box}: it has another key than ${box} in ${KNOWN_HOSTS}. Nothing was done to it.
It may be another box with the same name. If you know the address of ${box}, put --target <address> right behind erf`);
  }
  if (status !== 255 || isPatient) return dir;
  throw new Unreachable(`${box} can't be reached: ${plain(stderr.trim().split("\n").at(-1) || `no answer from ${target.host}`)}
Is it on, and is this computer on its network or its Tailscale? If only the name doesn't work, put --target <address> right behind erf.
Its screen shows the address, and what is wrong. More: ${join(ERF, "docs/debugging.md")}`);
}

/** What the box is called in its own home, where it is <name>.local. In the fleet it is always its directory. */
function homeOf(box: string) {
  const file = join(FLEET, "boxes", box, "host.nix");
  const host = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  // Further to the right it would be a container's.
  const names = [...new Set([...host.matchAll(/^ {0,2}networking\.hostName\s*=\s*"([a-z0-9-]+)"\s*;/gm)].map(([, name]) => name!))];
  if (names.length === 0 || names.includes(box)) return box;
  return names.length === 1 ? names[0]! : stop(`${file} has more than one networking.hostName, so it is not sure what ${box} is called at home; use --target`);
}

function commitFleet(message: string, ...paths: string[]) {
  git(FLEET, "config", "core.hooksPath", "hooks");
  git(FLEET, "add", "--", ...paths);
  if (run("git", ["-C", FLEET, "diff", "--cached", "--quiet", "--", ...paths]).ok) return;
  git(FLEET, "commit", "-q", "-m", message, "--", ...paths);
  say(`fleet: ${message}`);
}

/** What makes up a box, without files git ignores. */
const filesOf = (dir: string) =>
  git(dir, "ls-files", "-z", "--cached", "--others", "--exclude-standard")
    .split("\0")
    .filter((file) => file && file !== PULLED && fs.existsSync(join(dir, file)));

const pulledOf = (dir: string) => {
  const file = join(dir, PULLED);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim() : null;
};

function replaceOnce(text: string, from: string, to: string) {
  if (text.split(from).length !== 2) stop(`expected exactly one \`${from}\` in host.nix`);
  return text.replace(from, () => to);
}

function checkName(box: string) {
  // What a host name can be; it ends up in <name>.local.
  if (!/^[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/.test(box)) stop("a box's name has only a-z, 0-9 and -, and starts with a letter");
  if (box === "erf-installer") stop("that is the installer's name");
}

function create(box: string, home: string, apps: string[]): Result {
  const unknown = apps.filter((app) => !/^[a-z0-9]+$/.test(app) || !fs.existsSync(join(ERF, "apps", app)));
  if (unknown.length > 0) stop(`not in the catalog: ${unknown.join(", ")}`);
  const locked = apps.filter((app) => (Bun.TOML.parse(fs.readFileSync(join(ERF, "apps", app, "app.toml"), "utf8")) as { needs?: { https?: object } }).needs?.https);
  if (locked.length > 0) stop(`only works with HTTPS, so install it once the box has an address: ${locked.join(", ")}`);
  const dir = join(FLEET, "boxes", box);
  if (fs.existsSync(dir)) stop(`${dir} exists already`);

  if (!fs.existsSync(FLEET)) {
    fs.cpSync(join(ERF, "templates/fleet"), FLEET, { recursive: true });
    git(FLEET, "init", "-q", "-b", "master");
    commitFleet("fleet: start", ".");
  }
  const template = (file: string) => fs.readFileSync(join(ERF, "templates/box", file), "utf8");
  const key = fs.readFileSync(`${KEY}.pub`, "utf8").trim();
  const host = replaceOnce(
    replaceOnce(template("host.nix"), 'hostName = "erf"', `hostName = "${home}"`),
    "authorizedKeys = [ ]",
    `authorizedKeys = [ "${key}" ]`,
  );
  const state = { version: 1, apps: Object.fromEntries(apps.map((app) => [app, { enabled: true }])) };
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(join(dir, "flake.nix"), template("flake.nix"));
  fs.writeFileSync(join(dir, "host.nix"), host);
  fs.writeFileSync(join(dir, "state.json"), `${JSON.stringify(state, null, 2)}\n`);
  commitFleet(`${box}: new`, dir);
  return { text: `${dir}\nNext: start the machine from the installer, then erf boxes install ${box} --target erf-installer.local`, json: { box, name: home, folder: dir } };
}

// --- installer ---

/** Built on lab: a Mac cannot build for Linux itself. */
function iso(system: string): Result {
  const file = join(HOME, "Downloads", `erf-installer-${system.split("-")[0]}.iso`);
  const fd = fs.openSync(`${file}.part`, "w");
  must(join(ERF, "dev/lab-vm.sh"), ["iso", `${KEY}.pub`, system], { stdio: ["ignore", fd, "inherit"] });
  fs.closeSync(fd);
  fs.renameSync(`${file}.part`, file);
  const text = `${file} (${git(ERF, "describe", "--always", "--dirty")})
Write it to a USB stick with balenaEtcher, or find the stick with \`diskutil list external\` and then (this erases it):
  diskutil unmountDisk /dev/diskN && sudo dd if=${file} of=/dev/rdiskN bs=4m && diskutil eject /dev/diskN`;
  return { text, json: { file } };
}

// --- install ---

const allOf = (block: Block): Block[] => [block, ...(block.children ?? []).flatMap(allOf)];

function describe(disk: Block) {
  const holds = allOf(disk).flatMap(({ fstype, label }) => (fstype ? [label ? `${fstype} "${label}"` : fstype] : []));
  const contents = holds.length > 0 ? `holds ${holds.join(", ")}` : disk.children ? "has partitions" : "looks empty";
  const text = `${disk.model?.trim() || "unknown model"}, ${Math.round(disk.size / 1e9)} GB${disk.tran === "usb" ? ", USB" : ""}, ${contents}`;
  // It comes from a machine nobody has confirmed yet, and must not be able to redraw this screen.
  return text.replace(/[^\x20-\x7e]/g, "?");
}

/** The box's own apps, as it will see them. Stops when one has a mistake. */
function checkedApps(dir: string): Record<string, Checked> {
  const apps = join(dir, "apps");
  const folders = fs.existsSync(apps) ? fs.readdirSync(apps, { withFileTypes: true }).filter((entry) => entry.isDirectory()) : [];
  const isFile = (path: string) => fs.lstatSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
  const asked = folders.map(({ name }) => {
    const file = join(apps, name, "app.toml");
    return [name, { file: isFile(file) ? file : null, hasCompose: isFile(join(apps, name, "compose.yml")) }];
  });
  const checked = checkAll({ schema: join(ERF, "apps/manifest-4.schema.json"), ports: BOX_PORTS, apps: Object.fromEntries(asked) });
  const mistakes = Object.entries(checked).flatMap(([app, { mistake }]) => (mistake ? [`${app} can't run: ${mistake}`] : []));
  if (mistakes.length > 0) stop(`${plain(mistakes.join("\n"))}\nNothing was changed on the box`);
  return checked;
}

/**
 * What disko and the box will really use, whichever way host.nix says it. Fails when the configuration does not evaluate.
 * With its own apps as this computer sees them: it can be a Mac, which can't build what the box looks at them with.
 */
function planOf(dir: string): Plan & { system: string } {
  const uids = uidsIn(JSON.parse(fs.readFileSync(join(dir, "state.json"), "utf8")));
  const checked = Object.fromEntries(Object.entries(checkedApps(dir)).map(([app, one]) => [app, { ...one, uid: uids[app] }]));
  const known = `builtins.fromJSON "${JSON.stringify(checked).replace(/[\\"$]/g, "\\$&")}"`;
  return JSON.parse(
    nix(["eval", "--json", `path:${dir}#nixosConfigurations.box`, "--apply", `box: let
      # An older erf doesn't know this.
      config = (if box.options.erf ? checkedApps then box.extendModules { modules = [ { erf.checkedApps = ${known}; } ]; } else box).config;
    in {
      inherit (config.networking) hostName;
      disks = map (disk: { inherit (disk) device destroy; }) (builtins.attrValues config.disko.devices.disk);
      secrets = builtins.mapAttrs (_: app: { inherit (app) enable; secret = app.login.secret or null; }) config.erf.apps
        // builtins.listToAttrs (map (name: {
          name = "the backup to \${name}";
          value = let to = config.erf.backup.places.\${name}; in { enable = true; secret = if to.disk == null then to.secret else null; };
        }) (builtins.attrNames (builtins.intersectAttrs config.erf.backup.active
          (removeAttrs config.erf.backup.places (builtins.attrNames config.erf.backup.chosen)))));
      system = config.system.build.toplevel.drvPath;
    }`]),
  );
}

/** Sign-ins for the backups, and the tokens of every app that needs one: the box's people can install it later, without this computer. */
const tokensFor = (box: string, { hostName, secrets }: Plan) =>
  Object.entries(secrets).flatMap(([app, { enable, secret }]) => {
    if (!secret) return [];
    // A box can change its own host.nix, and here are those of all boxes. A Mac finds a file in any case.
    if (/-recovery-code$/i.test(secret)) stop(`${app} asks for ${secret}, which is no sign-in`);
    // The box names its backups' sign-ins after itself, and here another box can have that name.
    const own = `${hostName}-backup-`;
    const file = join(SECRETS, secret.startsWith(own) ? `${box}-backup-${secret.slice(own.length)}` : secret);
    if (fs.existsSync(file)) return [{ name: secret, value: fs.readFileSync(file) }];
    if (enable) stop(`${app} needs a token in ${file}`);
    say(`note: no token in ${file}, so ${app} cannot be installed on this box`);
    return [];
  });

async function install(box: string, target: Target, wifiName: string | undefined, version: string | undefined) {
  const dir = dirOf(box);
  // Not through a symlink, which Nix refuses. Nothing secret ends up here.
  const work = fs.mkdtempSync(join(fs.realpathSync(tmpdir()), "erf-install-"));
  // Not `finally`: Ctrl-C while waiting ends this process without it.
  process.on("exit", () => fs.rmSync(work, { recursive: true, force: true }));
  return installFrom(work, box, dir, target, wifiName ? wifiNetwork(wifiName) : null, version);
}

async function installFrom(work: string, box: string, dir: string, target: Target, firstWifi: string | null, version: string | undefined) {
  const home = homeOf(box);
  // The installer has a new key on every boot: whatever answers first is what we stay with, and its screen shows the same.
  const installerKey = join(work, "known_hosts");
  const options = sshOptions(target, [`UserKnownHostsFile=${installerKey}`, "StrictHostKeyChecking=accept-new"]);
  const onInstaller = (script: string, input?: Buffer) =>
    must("ssh", [...options, `root@${target.host}`, script], input ? { input, stdio: ["pipe", "pipe", "inherit"] } : {});

  if (!/^VARIANT_ID="?installer"?$/m.test(onInstaller("cat /etc/os-release"))) {
    stop(`${target.host} does not run the installer; not touching it`);
  }
  const fingerprint = must("ssh-keygen", ["-lf", installerKey]).split(" ")[1]!;
  // Of the installer that was confirmed for this box; see below.
  const installer = fs.readFileSync(installerKey, "utf8").split("\n")[0]!.split(" ").slice(1, 3).join(" ");
  const [busyWith, outcome] = onInstaller("cat /run/erf-install/name 2>/dev/null || echo; cat /run/erf-install/outcome 2>/dev/null || systemctl is-active erf-install || true").split("\n");
  if (busyWith && (outcome === "active" || outcome === "done")) {
    if (busyWith !== box) stop(`${target.host} says that it is installing ${JSON.stringify(busyWith)}`);
    const confirmed = keyOf(`${box}.installing`);
    if (confirmed && confirmed !== installer) {
      stop(`${target.host} says that it is installing ${box}, but its key ${fingerprint} is not the one you confirmed. It is another machine, or someone in between`);
    }
    if (!confirmed) {
      confirm(`\n${target.host} says that it is installing ${box}, but that was not started here. Only go on if its screen shows this key:\n  ${fingerprint}`, box);
      saveKey(`${box}.installing`, installer);
    }
    say(`${target.host} is installing ${box} already (key ${fingerprint}); watching that`);
    if (firstWifi) say(`note: it goes on with the Wi-Fi it was started with, not the one from now; to add that one later: erf wifi add <name> --box ${box}`);
    collectKeys(box, home, onInstaller, confirmed !== null);
    return watchInstall(box, dir, target, options);
  }
  // A copy: what is shown below is what gets installed, whatever happens to the fleet meanwhile. And nothing from the
  // machine gets into the fleet before someone has confirmed its key.
  const source = join(work, "box");
  fs.mkdirSync(source);
  must("tar", ["-x", "-C", source], { input: tar(dir, filesOf(dir)), stdio: ["pipe", "pipe", "inherit"] });
  fs.writeFileSync(join(source, "facter.json"), `${JSON.stringify(JSON.parse(onInstaller("nixos-facter")), null, 2)}\n`);
  const state = withUidsFor(source);
  if (state) fs.writeFileSync(join(source, "state.json"), state);
  say("Checking the configuration");
  nix(["flake", "lock", `path:${source}`, ...overrideFor(version)]);

  const { blockdevices } = JSON.parse(onInstaller("lsblk -bJ -o NAME,SIZE,MODEL,TYPE,TRAN,FSTYPE,LABEL")) as { blockdevices: Block[] };
  const stick = onInstaller("stick=$(findmnt -no SOURCE /iso) && lsblk -no PKNAME,NAME $stick | head -n 1").split(/\s+/);
  const disks = blockdevices.filter(({ name, type }) => type === "disk" && !/^(loop|zram|fd|sr)/.test(name) && !stick.includes(name));

  const chooseDisk = () => {
    const links = onInstaller("find /dev/disk/by-id -type l -printf '%f %l\\n'")
      .split("\n")
      .map((line) => line.split(" ") as [string, string])
      // It ends up in host.nix.
      .filter(([id]) => /^[A-Za-z0-9._:+@=-]+$/.test(id))
      // These also exist, but say nothing to whoever reads host.nix.
      .filter(([id]) => !/^(wwn-|nvme-eui\.|nvme-nvme\.|dm-|md-)|-part\d+$/.test(id))
      // An NVMe disk has one with and one without its namespace.
      .toSorted(([a], [b]) => a.length - b.length);
    // Someone's backup drive must not be the obvious choice.
    const candidates = disks
      .filter(({ size, tran }) => size >= MIN_DISK && tran !== "usb")
      .flatMap((disk) => {
        const link = links.find(([, to]) => to.endsWith(`/${disk.name}`));
        return link ? [{ device: `/dev/disk/by-id/${link[0]}`, label: describe(disk) }] : [];
      });
    if (candidates.length === 0) {
      stop(`found no disk of at least ${MIN_DISK / 1e9} GB inside the machine; to use another one, set erf.disk.device in host.nix`);
    }
    if (candidates.length === 1) return candidates[0]!.device;
    say(candidates.map(({ device, label }, i) => `${i + 1}. ${label}  ${device}`).join("\n"));
    return candidates[Number(ask("Which disk?")) - 1]?.device ?? stop("nothing was changed");
  };

  const first = planOf(source);
  if (first.hostName !== home) stop(`the box would be called ${first.hostName} at home, but erf reads ${home} in host.nix; write it there as networking.hostName = "${first.hostName}";`);
  const undecided = first.disks.some(({ device }) => device === NO_DISK);
  if (undecided) {
    const host = join(source, "host.nix");
    fs.writeFileSync(host, replaceOnce(fs.readFileSync(host, "utf8"), NO_DISK, chooseDisk()));
  }
  const plan = undecided ? planOf(source) : first;
  const tokens = tokensFor(box, plan);

  const lines = plan.disks.map(({ device, destroy }) => {
    const name = onInstaller(`readlink -f -- ${quote(device)}`).split("/").at(-1);
    const disk = disks.find((candidate) => candidate.name === name) ?? stop(`${device} from the configuration is not a disk in this machine`);
    return `  ${destroy ? "ERASES" : "Partitions, without erasing first,"} ${describe(disk)}\n    ${device}`;
  });
  if (lines.length === 0) stop("the configuration names no disk to install on");

  // Not with this computer's git settings (signing, hooks), and nothing that keeps running in a directory about to go.
  const env = { ...ENV, GIT_CONFIG_GLOBAL: "/dev/null" };
  const identity = ["-c", "user.name=erf", "-c", "user.email=erf@localhost", "-c", "maintenance.auto=false"];
  for (const args of [["init", "-q", "-b", "master"], ["add", "-A"], ["commit", "-q", "-m", "box: install"]]) {
    must("git", ["-C", source, ...identity, ...args], { env });
  }

  confirm(
    `\nInstalling ${box} on ${target.host} (key ${fingerprint}, also on its screen):\n${lines.join("\n")}`,
    box,
  );
  for (const file of ["facter.json", "flake.lock", "host.nix"]) fs.copyFileSync(join(source, file), join(dir, file));
  fs.writeFileSync(join(dir, PULLED), `${git(source, "rev-parse", "HEAD")}\n`);
  saveKey(`${box}.installing`, installer);
  // Of the box that was on this disk, if any.
  saveKey(`${box}.local,${box}.internal`, null);

  // Everything it needs, in its memory. After this it goes on by itself, and this computer only watches.
  const input = (value: Buffer): SpawnSyncOptions => ({ input: value, stdio: ["pipe", "pipe", "inherit"] });
  onInstaller("systemctl stop erf-install 2>/dev/null; rm -rf /run/erf-install; umask 077; mkdir -p /run/erf-install/tokens /run/erf-install/box");
  must("ssh", [...options, `root@${target.host}`, "tar -x --no-same-owner -C /run/erf-install/box"], input(tar(source, ["."])));
  for (const { name, value } of tokens) onInstaller(`umask 077; cat > /run/erf-install/tokens/${name}`, value);
  if (firstWifi) onInstaller("umask 077; cat > /run/erf-install/first-wifi.json", Buffer.from(firstWifi));
  // The platform comes from this computer, the rest the machine downloads.
  const { inputs } = JSON.parse(nix(["flake", "archive", "--json", `path:${source}`])) as { inputs: { erf: { path: string } } };
  nix(["copy", "--no-check-sigs", "--to", `ssh-ng://root@${target.host}`, inputs.erf.path], {
    env: { ...nixEnv(), NIX_SSHOPTS: options.join(" ") },
    stdio: ["inherit", OUT, "inherit"],
  });
  onInstaller(`echo ${inputs.erf.path} > /run/erf-install/platform; cat > /run/erf-install/install.sh`, fs.readFileSync(join(ERF, "packages/cli/install.sh")));
  const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
  // A computer on UTC is often a server, which says nothing about the home: then the box gets it from a browser there.
  onInstaller("cat > /run/erf-install/time-zone", Buffer.from(timeZone === "UTC" ? "" : timeZone));
  // Its keys first: known here before the install starts, they cannot get lost when this computer goes away.
  onInstaller(`cd /run/erf-install && bash install.sh keys ${box}`);
  collectKeys(box, home, onInstaller, false);
  onInstaller(`systemd-run --quiet --collect --unit=erf-install --setenv=PATH=/run/current-system/sw/bin --setenv=HOME=/root \
    --property=OOMScoreAdjust=-500 bash /run/erf-install/install.sh install ${box} ${home}`);
  say("The machine now installs itself, which takes 10 to 20 minutes. Its screen shows how far it is.");
  return watchInstall(box, dir, target, options);
}

const knownKeys = () => (fs.existsSync(KNOWN_HOSTS) ? fs.readFileSync(KNOWN_HOSTS, "utf8").split("\n").filter(Boolean) : []);
/** "<type> <key>" of a name in the fleet's known_hosts. */
const keyOf = (name: string) =>
  knownKeys().map((line) => line.split(" ")).find(([names]) => names!.split(",").includes(name))?.slice(1, 3).join(" ") ?? null;
/** `names`: with commas. null: forget it. */
function saveKey(names: string, key: string | null) {
  const others = knownKeys().filter((line) => !line.split(" ")[0]!.split(",").includes(names.split(",")[0]!));
  fs.writeFileSync(KNOWN_HOSTS, [...others, ...(key ? [`${names} ${key}`] : [])].map((line) => `${line}\n`).join(""));
}

/** `again`: they were collected before, so they have to be the same. */
function collectKeys(box: string, home: string, onInstaller: (script: string) => string, again: boolean) {
  const [publicKey = "", setupCode = ""] = onInstaller("cat /run/erf-install/host-key.pub /run/erf-install/setup-code").split("\n");
  const key = publicKey.split(" ").slice(0, 2).join(" ");
  if (!/^ssh-ed25519 [A-Za-z0-9+/=]+$/.test(key) || !/^[0-9A-Z]{5}-[0-9A-Z]{5}$/.test(setupCode)) stop("the machine did not give the keys of the box");
  const before = keyOf(`${box}.local`);
  if (again && before && before !== key) stop(`the machine gives another key for ${box} than when the install started; do not use it`);
  saveKey(`${box}.local,${box}.internal`, key);
  say(`\n${stickerOf(home, setupCode)}\n`);
}

const stickerOf = (home: string, setupCode: string) => `For a sticker on the box:
  ${home}.local
  No network? After 3 minutes it opens its own Wi-Fi: connect a phone to ${`${home}-setup`.slice(-32)}, password ${setupCode}`;

/** Also for an install that was started before. Ctrl-C ends the watching, not the install. */
async function watchInstall(box: string, dir: string, target: Target, options: string[]): Promise<Result> {
  const ssh = (script: string, stdio: SpawnSyncOptions["stdio"] = ["ignore", "pipe", "pipe"]) => {
    const { status, stdout, stderr } = spawnSync("ssh", [...options, `root@${target.host}`, script], { env: ENV, stdio, encoding: "utf8" });
    return { ok: status === 0, out: stdout?.trim() ?? "", problem: stderr ?? "" };
  };
  commitFleet(`${box}: installing`, dir, KNOWN_HOSTS);

  const isOver = "[ -e /run/erf-install/outcome ] || ! systemctl is-active -q erf-install";
  const quiet = 3 * 60_000;
  for (let lines = "all", answered = Date.now(); ; lines = "0") {
    // Each round ends when the install does, or the connection. The pause also lets Ctrl-C through.
    const started = Date.now();
    ssh(`journalctl -fqu erf-install -n ${lines} -o cat & until ${isOver}; do sleep 1; done; sleep 1; kill $!`, ["ignore", OUT, "ignore"]);
    // It was there all that time.
    if (Date.now() - started > 10_000) answered = Date.now();
    await sleep(2);
    const { ok, out, problem } = ssh(`{ ${isOver}; } && { cat /run/erf-install/outcome 2>/dev/null || echo it was cut short; } || echo busy`);
    if (/host key verification failed|identification has changed/i.test(problem)) {
      stop("the machine started again in the middle of it, so the install was cut short; run this again");
    }
    if (ok) answered = Date.now();
    if (ok && out === "done") break;
    if (ok && out !== "busy") stop(`the install failed: ${out}. The machine still runs the installer; fix it and run this again`);
    if (Date.now() - answered > quiet) {
      stop(`the machine does not answer any more. If its screen said that it was done, and it is off now: take the USB stick out, turn it on, then erf boxes check ${box}. Else run this again`);
    }
  }
  saveKey(`${box}.installing`, null);
  commitFleet(`${box}: installed`, KNOWN_HOSTS);
  const address = `http://${homeOf(box)}.local`;
  const text = `
Done. The machine turns itself off within a minute: then take the USB stick out and turn it on. After a minute, erf boxes check ${box}
shows the code to open ${address} with`;
  return { text, json: { box, address } };
}

// --- a running box ---

const sleep = (seconds: number) => new Promise((done) => setTimeout(done, seconds * 1000));

/** Null when all is well. Waits up to `patience` seconds for that. */
async function problem(box: string, target: Target, direct: boolean, patience: number): Promise<string | null> {
  const end = Date.now() + patience * 1000;
  for (;;) {
    const found = problemNow(box, target, direct);
    if (!found || Date.now() > end) return found;
    await sleep(5);
  }
}

function problemNow(box: string, target: Target, direct: boolean): string | null {
  const quiet: SpawnSyncOptions = { stdio: ["ignore", "pipe", "ignore"] };
  if (!onBox(box, target, "true", quiet).ok) return `no SSH on ${target.host}:${target.port}`;
  // From here when possible: that is how its users get to it.
  if (direct && !run("/usr/bin/curl", ["-sf", "-m", "10", `http://${target.host}/api/session`], quiet).ok) {
    return `http://${target.host} does not answer`;
  }
  // The rest needs someone who is signed in, or root.
  const { ok, out } = onBox(box, target, "curl -sf -m 10 --unix-socket /run/erf-dashboard/admin.sock http://localhost/api/apps", quiet);
  if (!ok) return "the dashboard does not answer";
  const { apps, stuck, full } = JSON.parse(out) as Api;
  if (stuck) return "a change that could not be undone is stuck, see journalctl -u erf-apply";
  if (full) return "the disk is full";
  const down = Object.entries(apps).filter(([, app]) => app.enabled && app.running && !app.healthy && !app.failing);
  if (down.length > 0) return `not up: ${down.map(([id, { failure }]) => `${id}${failure ? ` (${JSON.stringify(failure)})` : ""}`).join(", ")}`;
  const failed = onBox(box, target, "systemctl --failed --plain --no-legend | cut -d' ' -f1", quiet).out;
  return failed ? `failed units: ${failed.replaceAll("\n", ", ")}` : null;
}

/** Nothing once someone is on it. */
const firstVisit = (box: string, target: Target) => onBox(box, target, `who=$(erf people 2> /dev/null); [ "$who" != nobody ] || erf claim-code`);

async function check(box: string, target: Target, direct: boolean, patience: number): Promise<Result> {
  const found = await problem(box, target, direct, patience);
  if (found) reach(box, target);
  if (found) stop(`${box}: ${found}`);
  const address = direct ? `http://${target.host}` : null;
  const { ok, out } = firstVisit(box, target);
  return { text: `${box}: OK (SSH, dashboard, apps)${address ? `  ${address}` : ""}${out ? `\n\n${out}` : ""}`, json: { box, address, hasPeople: ok ? !out : null } };
}

const RELEASE = /^https:\/\/github\.com\/elsmr\/erf\/releases\/download\/v\d+\.\d+\.\d+\/erf\.tar\.gz$/;

type Locked = Record<string, unknown>;
type Lock = { nodes: Record<string, { inputs?: object; original?: object; flake?: boolean; locked?: Locked }>; root?: string; version?: number };

/** Each version has its own address, and a box that updates itself gets there without the fleet. */
const isRelease = ({ type, url, narHash, lastModified, ...more }: Locked) =>
  type === "tarball" && typeof url === "string" && RELEASE.test(url) && Object.keys(more).length === 0;

/**
 * Has git write a tree to a directory, for what looks at it there. Nix reads files on this computer, and git can make others
 * of a box's tree than it shows: names that are one file on a Mac, a name that is there twice, another encoding.
 */
function writtenOut<T>(tree: string, look: (dir: string) => T): T {
  const scratch = join(git(FLEET, "rev-parse", "--absolute-git-dir"), "erf-scratch");
  const dir = join(scratch, "files");
  fs.rmSync(scratch, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  try {
    // The fleet's hooksPath is relative, so here it would be a directory of the box's.
    must("git", ["-C", FLEET, "-c", "core.hooksPath=/dev/null", `--work-tree=${dir}`, "read-tree", "--reset", "-u", tree], { env: { ...ENV, GIT_INDEX_FILE: join(scratch, "index") } });
    return look(dir);
  } finally {
    fs.rmSync(scratch, { recursive: true });
  }
}

/** What of these is not a file of its own there. */
const clashesIn = (dir: string, files: string[]) => {
  const there = new Set(fs.readdirSync(dir, { recursive: true }) as string[]);
  return [
    ...files.filter((file, at) => !there.has(file) || files.indexOf(file) !== at),
    // Ours, and in the box's place it would say what the box is trusted with.
    ...(fs.existsSync(join(dir, PULLED)) ? [PULLED] : []),
  ];
};

/**
 * Where Nix gets a box's inputs from, whatever their version. Without releases of erf: those are always right. What isn't
 * known here is in it as well, as Nix may know it: it puts a node's "info" over its "locked".
 */
const sourcesIn = (dir: string): string[] => {
  const read = (file: string) => (fs.existsSync(join(dir, file)) ? fs.readFileSync(join(dir, file), "utf8") : null);
  const { nodes, root, version, ...more } = JSON.parse(read("flake.lock") ?? '{ "nodes": {} }') as Lock;
  const directories = ["", ...(fs.readdirSync(dir, { recursive: true }) as string[])].filter((path) => fs.statSync(join(dir, path)).isDirectory());
  return [
    JSON.stringify(["flake.nix", read("flake.nix")]),
    ...directories.map((path) => join(path, ".gitattributes")).flatMap((file) => (read(file) === null ? [] : [JSON.stringify([file, read(file)])])),
    JSON.stringify(more),
    ...Object.values(nodes)
      .filter((node) => Object.keys(node).some((key) => key !== "inputs"))
      .map(({ inputs, original, flake, locked, ...more }) => ({ locked: { ...locked }, more }))
      .filter(({ locked, more }) => !isRelease(locked) || Object.keys(more).length > 0)
      .map(({ locked, more }) => JSON.stringify([{ ...locked, rev: 0, revCount: 0, narHash: 0, lastModified: 0 }, more])),
  ];
};

/**
 * The box is the truth, and changes by itself when someone uses the dashboard; the fleet has a copy. Brings the box's
 * whole repo here, with what the admin changed since the last time on top, like git merges two branches. THE_BOXS are
 * always the box's.
 */
function pull(box: string, target: Target, message = "from the box") {
  needGit();
  const dir = dirOf(box);
  const path = `boxes/${box}`;
  if (git(FLEET, "status", "--porcelain", "--", dir)) stop(`commit your changes to ${path} in the fleet repo first`);
  reach(box, target);
  must("git", ["-C", FLEET, "-c", "fetch.fsckObjects=true", "fetch", "-q", "--no-tags", "--upload-pack=sudo git-upload-pack", `admin@${target.host}:/etc/nixos`, `+HEAD:refs/erf/${box}`], {
    env: { ...ENV, GIT_SSH_COMMAND: ["ssh", ...boxOptions(box, target)].map(quote).join(" "), GIT_SSH_VARIANT: "ssh" },
  });
  const theirs = git(FLEET, "rev-parse", `refs/erf/${box}`);
  const known = pulledOf(dir);
  // Empty when it isn't there, as apps.lock on a new box.
  const objectAt = (tree: string, file: string) => git(FLEET, "ls-tree", "--format=%(objectname)", tree, file);
  const isSame = (file: string) => objectAt(`HEAD:${path}`, file) === objectAt(theirs, file);
  if (known === theirs && THE_BOXS.every(isSame)) return;
  // From before this was written down: the install, which the fleet had as well.
  const base = known ?? git(FLEET, "rev-list", "--max-parents=0", theirs).split("\n").at(-1)!;
  if (!run("git", ["-C", FLEET, "merge-base", "--is-ancestor", base, theirs], { stdio: "ignore" }).ok) {
    stop(`${box}'s repo does not go on from what was pulled last (${base.slice(0, 7)}). Was it installed again or changed by hand?`);
  }

  const index = join(git(FLEET, "rev-parse", "--absolute-git-dir"), "erf-index");
  const inIndex = (...args: string[]) => must("git", ["-C", FLEET, ...args], { env: { ...ENV, GIT_INDEX_FILE: index } });
  fs.rmSync(index, { force: true });
  inIndex("read-tree", `HEAD:${path}`);
  inIndex("update-index", "--force-remove", PULLED);
  for (const file of THE_BOXS) {
    const object = objectAt(theirs, file);
    inIndex("update-index", ...(object ? ["--add", "--cacheinfo", `100644,${object},${file}`] : ["--force-remove", file]));
  }
  const ours = inIndex("write-tree");
  const merge = run("git", ["-C", FLEET, "merge-tree", "--write-tree", "--name-only", `--merge-base=${base}`, ours, theirs]);
  const [tree, ...conflicts] = merge.out.split("\n\n")[0]!.split("\n");
  if (!tree || (!merge.ok && conflicts.length === 0)) stop("cannot merge the box's changes");

  // What the box may bring, while everything is still here: by what gets written, not by what the box's repo shows.
  const entries = git(FLEET, "ls-tree", "-rz", tree!).split("\0").filter(Boolean);
  const nameOf = (entry: string) => entry.slice(entry.indexOf("\t") + 1);
  // Links and other repos could lead out of the fleet.
  const odd = entries.filter((entry) => !entry.startsWith("100"));
  if (odd.length > 0) stop(`${box}'s repo has something else than files: ${plain(odd.map(nameOf).join(", "))}`);
  const { clashes, sources } = writtenOut(tree!, (files) => ({ clashes: clashesIn(files, entries.map(nameOf)), sources: sourcesIn(files) }));
  if (clashes.length > 0) {
    stop(`on this computer these would replace another file, as the names are the same to it: ${plain(clashes.join(", "))}. Rename them in ${path} or on ${box}, and commit`);
  }
  // This computer fetches them, with its own files and GitHub token in reach, and deploy sends them to the box.
  // Without .pulled, where the box's history begins is only the box's word.
  const trusted = [`HEAD:${path}`, ...(known ? [known] : [])].flatMap((from) => writtenOut(git(FLEET, "rev-parse", from), sourcesIn));
  if (sources.some((source) => !trusted.includes(source))) {
    stop(`${box} changed where its software comes from. Look at it: git -C ${FLEET} diff HEAD:${path} refs/erf/${box} -- flake.nix flake.lock ':(glob,icase)**/.gitattributes'
If that is right, put the box's version of these in ${path}, commit, then run this again`);
  }

  // Refuses names that git does not allow.
  inIndex("read-tree", tree!);
  fs.rmSync(index);

  if (known && known !== theirs) say(plain(git(FLEET, "log", "--reverse", "--format=on the box, %ar: %s", `${base}..${theirs}`)));
  // Into the index as well: what git ignores here is still one of the box's files.
  git(FLEET, "rm", "-rq", "--", path);
  git(FLEET, "read-tree", "-u", `--prefix=${path}/`, tree!);
  fs.writeFileSync(join(dir, PULLED), `${theirs}\n`);
  git(FLEET, "add", "--", join(dir, PULLED));
  if (!merge.ok) stop(`you and ${box} both changed ${conflicts.join(", ")}. Both versions are in there now: choose, commit, then erf boxes deploy ${box}`);
  commitFleet(`${box}: ${message}`, dir);
}

/** Where an erf comes from: a release, or a branch or commit. By its own address, as Nix keeps that of "the latest" but not which one it was. */
const sourceOf = (version: string) => {
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(version)) stop(`not a version: ${version}`);
  return /^\d+\.\d+\.\d+$/.test(version)
    ? `https://github.com/elsmr/erf/releases/download/v${version}/erf.tar.gz`
    : `github:elsmr/erf?ref=${version}`;
};

/** The box's state.json with a uid for each of its own apps, or null when they all have one. */
function withUidsFor(dir: string): string | null {
  const state = JSON.parse(fs.readFileSync(join(dir, "state.json"), "utf8")) as { apps: Record<string, { enabled?: boolean }>; uids?: unknown };
  const inCatalog = (app: string) => wishIn(readSmall(join(ERF, "apps", app, "app.toml")) ?? "");
  // Of one with the id of an app in the catalog, the box has the user already: see uidOf in packages/common/app-file.ts.
  const own = ownApps(dir).map(({ app, wish }) => ({ app, wish: inCatalog(app) ?? wish }));
  const catalog = Object.keys(state.apps).filter((app) => state.apps[app]!.enabled && !own.some((one) => one.app === app));
  const taken = catalog.flatMap((app) => inCatalog(app) ?? []);
  const given = uidsIn(state);
  const uids = withUids(given, own.toSorted((a, b) => Number(state.apps[b.app]?.enabled ?? false) - Number(state.apps[a.app]?.enabled ?? false)), taken);
  return Object.keys(uids).length === Object.keys(given).length ? null : `${JSON.stringify({ ...state, uids }, null, 2)}\n`;
}

const overrideFor = (version: string | undefined) => (version === undefined ? [] : ["--override-input", "erf", sourceOf(version)]);

/** For a script on the box: ends it when the fleet does not know all that is there. */
const asPulled = (dir: string) => `[ ! -e /var/lib/erf/inflight.json ] || { echo "the box is busy with an app" >&2; exit 1; }
    [ "$(git -C /etc/nixos rev-parse HEAD)" = ${pulledOf(dir)} ] || { echo "the box changed just now; run this again" >&2; exit 1; }
    git -C /etc/nixos diff --quiet HEAD || { echo "someone changed files in the box's /etc/nixos without committing them" >&2; exit 1; }`;

async function deploy(box: string, target: Target, direct: boolean, version?: string): Promise<Result> {
  needGit();
  const dir = dirOf(box);
  const undecided = filesOf(dir).filter((file) => /^<{7} /m.test(fs.readFileSync(join(dir, file), "utf8")));
  if (undecided.length > 0) stop(`${plain(undecided.join(", "))} still has both versions in it; choose first`);
  // Not every conflict leaves marks: a file that one side removed, or that is not text.
  if (git(FLEET, "status", "--porcelain", "--", join(dir, PULLED))) stop(`what came from ${box} is not committed in the fleet repo yet; look at it and commit it first`);
  checkedApps(dir);
  commitFleet(`${box}: changes to deploy`, dir, ...(fs.existsSync(KNOWN_HOSTS) ? [KNOWN_HOSTS] : []));
  pull(box, target);
  nix(["flake", "lock", `path:${dir}`, ...overrideFor(version)]);
  commitFleet(version === undefined ? `${box}: new inputs` : `${box}: erf ${version}`, dir);
  // The box gets its inputs from this computer.
  nix(["flake", "archive", "--to", `ssh-ng://admin@${target.host}`, `path:${dir}`], {
    env: { ...nixEnv(), NIX_SSHOPTS: boxOptions(box, target).join(" ") },
    stdio: ["inherit", OUT, "inherit"],
  });
  const files = filesOf(dir).filter((file) => file !== "state.json");
  // As pulled, so nothing that the box chose since gets lost.
  const state = withUidsFor(dir);
  const built = onBox(
    box,
    target,
    `cd /var/lib/erf
    ${asPulled(dir)}
    rm -rf deploy; git clone -q /etc/nixos deploy
    find deploy -mindepth 1 -maxdepth 1 ! -name .git ! -name state.json -exec rm -rf {} +
    tar -x --no-same-owner -C deploy
    ${state ? `printf %s ${quote(state)} > deploy/state.json` : ""}
    git -C deploy add -A
    ! git -C deploy diff --cached --quiet || { echo "nothing to deploy"; exit 0; }
    git -C deploy -c user.name=erf -c user.email=erf@localhost commit -qm "box: deploy"
    nix build --out-link deploy-system "git+file:///var/lib/erf/deploy#nixosConfigurations.box.config.system.build.toplevel"`,
    { input: tar(dir, files), stdio: ["pipe", "pipe", "inherit"] },
  );
  if (!built.ok) stop("nothing was changed on the box");
  if (built.out === "nothing to deploy") return { text: built.out, json: { box, commit: pulledOf(dir), changed: false } };
  await tryOut(box, target, direct);
  pull(box, target, "deployed");
  return { text: `${box} has what is in the fleet`, json: { box, commit: pulledOf(dir), changed: true } };
}

/**
 * Runs the system in /var/lib/erf/deploy-system before making it the one that boots, and the commit in deploy the box's
 * own. Until then a timer on the box undoes it, so a configuration that cuts the box off goes away without anyone near it.
 */
async function tryOut(box: string, target: Target, direct: boolean) {
  // Tries again when an app change is switching at that moment. Not the exit code: that is about units that failed.
  const back = `PATH=/run/current-system/sw/bin; system=$(realpath ${PROFILE})
    "$system/bin/switch-to-configuration" test; [ "$(realpath /run/current-system)" = "$system" ]`;
  const switched = onBox(
    box,
    target,
    `cd /var/lib/erf
    systemctl stop erf-deploy-undo.timer erf-deploy-undo.service 2>/dev/null || true
    systemd-run --quiet --collect --unit=erf-deploy-undo --on-active=${UNDO_MINUTES}min --service-type=oneshot \
      --property=Restart=on-failure --property=RestartSec=30 --expand-environment=no /run/current-system/sw/bin/bash -c ${quote(back)}
    systemd-run --quiet --collect --unit=erf-deploy --wait deploy-system/bin/switch-to-configuration test || true
    [ "$(realpath /run/current-system)" = "$(realpath deploy-system)" ]`,
  );
  const found = switched.ok ? await problem(box, target, direct, 180) : "the new configuration does not start";
  if (found) return undo(box, target, direct, found);

  const kept = onBox(
    box,
    target,
    `cd /var/lib/erf; new=$(realpath deploy-system); old=$(realpath ${PROFILE}); head=$(git -C /etc/nixos rev-parse HEAD)
    { [ "$(realpath /run/current-system)" = "$new" ] && [ ! -e inflight.json ] &&
      git -C /etc/nixos -c core.fsync=all pull -q --ff-only /var/lib/erf/deploy HEAD; } || exit 3
    { nix-env -p ${PROFILE} --set "$new" && "$new/bin/switch-to-configuration" boot; } || {
      nix-env -p ${PROFILE} --set "$old"; git -C /etc/nixos reset -q --hard "$head"
      "$old/bin/switch-to-configuration" boot; exit 1
    }
    sync; systemctl stop erf-deploy-undo.timer; rm -rf deploy deploy-system
    # Another version may not know this.
    erf deployed >/dev/null 2>&1 || true`,
  );
  if (kept.status === 3) return undo(box, target, direct, "an app was changed on the box at the same time, or this took too long; run erf boxes deploy again");
  if (!kept.ok) return undo(box, target, direct, "the new configuration could not be kept");
  say((await check(box, target, direct, 60)).text);
}

async function undo(box: string, target: Target, direct: boolean, reason: string) {
  const quiet: SpawnSyncOptions = { stdio: "ignore" };
  say(`${reason}. Going back to the previous configuration; if the box is cut off it does so itself, within ${UNDO_MINUTES} minutes`);
  onBox(box, target, "systemctl start erf-deploy-undo.service", quiet);
  const end = Date.now() + (UNDO_MINUTES + 5) * 60_000;
  while (!onBox(box, target, `[ "$(realpath /run/current-system)" = "$(realpath ${PROFILE})" ]`, quiet).ok) {
    if (Date.now() > end) stop(`${reason}. The box did not come back; switch it off and on`);
    await sleep(10);
  }
  onBox(box, target, "systemctl stop erf-deploy-undo.timer", quiet);
  const left = await problem(box, target, direct, 120);
  stop(`${reason}. Back on the previous configuration${left ? `, but: ${left}` : ""}`);
}

// --- your own code ---

/** /etc/erf/apps.json, what push needs of it. An app without a uid is one that the box can't have yet. */
type BoxApps = {
  hostName: string;
  apps: Record<string, { name: string; enabled: boolean; isOwn?: true; uid?: number; port?: number; url?: string; ports?: Record<string, { port: number }> }>;
};
const appsOf = (box: string, target: Target) => {
  const { ok, out } = onBox(box, target, "cat /etc/erf/apps.json");
  return ok ? (JSON.parse(out) as BoxApps) : stop(`cannot see which apps ${box} has`);
};

/**
 * Asks for a change to an app with what `script` does, and waits until the box is done with it. It goes on when this
 * computer goes away.
 */
function change(box: string, target: Target, id: string, { script, input = "", unasked, undone = "" }: { script: string; input?: string; /** When it could not even ask. */ unasked: string; /** What to add when the box undid it. */ undone?: string }) {
  const asked = onBox(box, target, `date +%s; ${script}`, { input, stdio: ["pipe", "pipe", "inherit"] });
  if (!asked.ok) stop(unasked);
  const [since, answer] = asked.out.split("\n");
  const { error } = JSON.parse(answer || "{}") as { error?: string };
  if (error) stop(plain(`${id} is on ${box}, but not installed yet: ${error}. You can do that on the dashboard`));
  const { ok, out } = onBox(
    box,
    target,
    `while [ -e /var/lib/erf/update ] || [ -e /var/lib/erf/inflight.json ] || [ -n "$(ls /run/erf/requests)" ]; do
      ! grep -qs '"isStuck": true' /var/lib/erf/inflight.json || { echo stuck; exit; }; sleep 1
    done
    found=$(ls -t /var/lib/erf/apply/*.json | xargs grep -l '"app": "${id}"' || true); [ -z "$found" ] || cat "$(head -n 1 <<< "$found")"`,
  );
  if (!ok) stop(`the connection to ${box} is gone. It goes on by itself: look on its dashboard`);
  if (out === "stuck") stop(`${id} doesn't work like this, and undoing it didn't work either: switch ${box} off and on again`);
  const status = out ? (JSON.parse(out) as ApplyStatus) : null;
  if (!status || status.time < Number(since)) return stop(`${box} did not do it. It may need a newer version of erf first; else see journalctl -u erf-apply there`);
  const { state, reason, log } = status;
  if (state === "applied") return;
  const last = log?.trim().split("\n").slice(-20).join("\n");
  stop(plain(`${last ? `The last it said:\n${last}\n\n` : ""}${id} is not on ${box} like this: ${reason}${state === "reverted" ? undone : ""}`));
}

/** Whole or not at all, and never in the place of another one that waits. */
const putApp = (box: string, target: Target, id: string, files: Record<string, string>, isInstalled: boolean) =>
  change(box, target, id, {
    script: `cd /var/lib/erf; umask 077; rm -f .push; cat > .push; sync .push
    ln .push update || { echo "the box is being updated right now; try again when that is done" >&2; exit 1; }; rm .push`,
    input: JSON.stringify({ app: id, files, by: "root" }),
    unasked: `nothing was changed on ${box}`,
    undone: isInstalled ? ". The one before is back, with its data" : "",
  });
/** As on the dashboard. */
const installApp = (box: string, target: Target, id: string) =>
  change(box, target, id, {
    script: `curl -sS -m 60 --unix-socket /run/erf-dashboard/admin.sock -d '{}' http://localhost/api/apps/${id}/install`,
    unasked: `${id} is on ${box}, but not installed yet, as the dashboard does not answer: push it again`,
  });

/** Into the app's own Docker, as its user. That runs with the app, so for one that doesn't run yet it has to start. */
function sendImage(box: string, target: Target, id: string, image: string, uid: number, isNew: boolean) {
  // Of an app that someone stopped, it would start what ran before.
  const load = `asked=/run/erf/engine-${uid}; trap 'rm -f $asked; [ ! -e /var/lib/erf/stopped/${id} ] || systemctl stop user@${uid}' EXIT; touch $asked; systemctl start user@${uid}
    docker=(setpriv --reuid=${uid} --regid=${uid} --clear-groups curl -sSf --unix-socket /run/user/${uid}/docker.sock)
    "\${docker[@]}" -X POST -H 'Content-Type: application/x-tar' -T - -o /dev/null http://docker/images/load
    "\${docker[@]}" -o /dev/null http://docker/images/${image}/json`;
  const ssh = ["ssh", ...boxOptions(box, target), `admin@${target.host}`, `sudo bash -euo pipefail -c ${quote(load)}`];
  const { ok } = run("bash", ["-o", "pipefail", "-c", `docker save ${image} | ${ssh.map(quote).join(" ")}`], { stdio: ["ignore", OUT, "inherit"] });
  if (!ok) stop(isNew ? `${id} is on ${box}, but can't run yet, as not all of it got there: push it again` : `the new ${id} did not get to ${box}, which goes on with the one before`);
}

function push(box: string, target: Target, yes: boolean): Result {
  const project = process.cwd();
  const id = idOf(basename(project));
  const isThere = (name: string) => fs.existsSync(join(project, name));
  const read = (name: string) => (isThere(name) ? (readSmall(join(project, name)) ?? stop(`${name} has to be a file of at most 64 KB`)) : null);
  if (!isThere("Dockerfile")) stop("there is no Dockerfile in this folder, which says how to build the app");
  if (spawnSync("docker", ["version"], { env: ENV, stdio: "ignore" }).status !== 0) stop("Docker does not run on this computer, and builds the app: start it, or install it first");
  const otherName = ["compose.yaml", "docker-compose.yml", "docker-compose.yaml"].find(isThere);
  if (otherName && !isThere("compose.yml")) stop(`rename ${otherName} to compose.yml: the box only takes that one`);
  const CATALOG = `${id} is an app of the catalog: give this folder another name`;
  if (fs.existsSync(join(ERF, "apps", id))) stop(CATALOG);
  reach(box, target);
  const { apps } = appsOf(box, target);
  const { [id]: before, ...others } = apps;
  if (before && !before.isOwn) stop(CATALOG);
  const [machine = "", isPushed, hashThere, ...tomlThere] = onBox(box, target, `uname -m; cd /etc/nixos; grep -qsF ${PUSHED}${id}: apps/${id}/compose.yml && echo yes || echo no
    cat apps/${id}/{app.toml,compose.yml} 2>/dev/null | sha256sum | cut -d' ' -f1 || true
    cat apps/${id}/app.toml 2>/dev/null || true`).out.split("\n");
  if (before && isPushed !== "yes") stop(`${box} has another app called ${id}, which did not come from here: give this folder another name`);
  if (!["x86_64", "aarch64"].includes(machine)) stop(plain(`cannot build for ${box}: it is ${machine || "out of reach"}`));
  const toml = read("app.toml");
  const compose = read("compose.yml");
  for (const path of compose === null ? [] : mountedFrom(compose)) {
    const found = fs.statSync(join(project, path), { throwIfNoEntry: false });
    if (found?.isFile()) stop(`compose.yml mounts ${path}, which doesn't go to the box: put it in the image, with COPY in the Dockerfile`);
    if (found) say(`note: on the box ${path} begins empty: what is in it here doesn't go along`);
  }

  const work = fs.mkdtempSync(join(tmpdir(), "erf-push-"));
  process.on("exit", () => fs.rmSync(work, { recursive: true, force: true }));
  const hash = join(work, "hash");
  // Otherwise the image is a list of two, with how it was made as the second.
  const built = run("docker", ["build", "--platform", `linux/${machine}`, "--iidfile", hash, "."], { cwd: project, env: { ...ENV, BUILDX_NO_DEFAULT_ATTESTATIONS: "1" }, stdio: ["inherit", OUT, "inherit"] });
  if (!built.ok) stop(`it does not build. Nothing was changed on ${box}`);
  const made = fs.readFileSync(hash, "utf8").trim();
  const image = `${PUSHED}${id}:${made.split(":")[1]!.slice(0, 12)}`;
  const config = JSON.parse(must("docker", ["image", "inspect", "-f", "{{json .Config}}", made]));
  const files = filesFor(JSON.parse(fs.readFileSync(join(ERF, "apps/manifest-4.schema.json"), "utf8")), {
    ...{ id, folder: basename(project), image, config },
    ...{ toml, compose },
    taken: [...BOX_PORTS.tcp, ...Object.values(others).flatMap(({ enabled, ports = {} }) => (enabled ? Object.values(ports).map(({ port }) => port) : []))],
    port: before?.port || undefined,
  });

  const { name: title } = Bun.TOML.parse(files["app.toml"]) as { name: string };
  const isOther = before && before.name !== title;
  if (before && !isOther) say(plain(`${before.name} is on ${box} already: this replaces it`));
  const asks = asksOf(before ? tomlThere.join("\n") : "", files["app.toml"], box);
  const question = plain([
    ...(isOther ? [`This puts ${title} in the place of ${before.name} on ${box}, with the data of that one: both are ${id} there.`] : []),
    ...(asks.length > 0 ? [`${title} ${before ? "also asks" : "asks"} for:`, ...asks.map((one) => `- ${one}`)] : []),
  ].join("\n"));
  if (question && !yes && !process.stdin.isTTY) throw new WrongUse(`${question}\nNobody can agree to that here: do it in a terminal, or with --yes. Nothing was changed on ${box}`);
  if (question) confirm(question, id, yes);

  // Then the box has nothing to change, and would throw the image away that no container uses yet: a restored one lacks it.
  const isSame = createHash("sha256").update(files["app.toml"] + files["compose.yml"]).digest("hex") === hashThere;
  must("docker", ["tag", made, image]);
  try {
    // The box makes a user and a Docker for an app once it has its files.
    if (before?.uid === undefined) putApp(box, target, id, files, false);
    const { uid } = appsOf(box, target).apps[id] ?? {};
    if (uid === undefined) stop(`${box} could not make room for ${id}, see journalctl -u erf-apply there`);
    say(`Sending it to ${box}`);
    sendImage(box, target, id, image, uid!, !before?.enabled);
    if (before?.uid !== undefined && !isSame) putApp(box, target, id, files, before.enabled);
  } finally {
    run("docker", ["rmi", image], { stdio: "ignore" });
  }
  if (!before?.enabled) installApp(box, target, id);
  const { hostName, apps: after } = appsOf(box, target);
  const { name, port, url } = after[id]!;
  // The first also downloads what else is missing.
  const { out } = onBox(box, target, `! grep -qsF '"${id}"' /var/lib/erf/backup/waiting.json || { echo waits; exit; }; [ ! -e /var/lib/erf/stopped/${id} ] || { echo stopped; exit; }; ${isSame ? "systemctl start erf-apply; " : ""}systemctl start erf-app-${id}.service
    ${port ? `curl -s -m 5 -o /dev/null --retry 60 --retry-delay 1 --retry-all-errors http://127.0.0.1:${port}/` : ""}
    echo runs`);
  const address = port ? (url ?? `http://${hostName}.local:${port}`) : null;
  const now = (text: string, state: string): Result => ({ text: plain(text), json: { box, app: id, name, address, state } });
  if (out === "waits") return now(`${box} has ${name}, which starts once its data is back from the backups: see its dashboard`, "waits");
  if (out === "stopped") return now(`${box} has the new ${name}, but someone stopped the app: start it on the dashboard`, "stopped");
  if (out !== "runs") stop(plain(`${name} is on ${box}, but does not start or answer: see its page on the dashboard`));
  return now(`${name} runs on ${box}${address ? `: ${address}` : ""}`, "runs");
}

// --- handover ---

/** On the box, from before the first thing goes until after the last: "started", then "erased" until Wi-Fi and logs are gone too. */
const HANDOVER = "/var/lib/erf/handover";

/**
 * Runs a script that ends with a restart, and waits for that if it `comesBack`. As a unit, so that it finishes without this
 * connection; its name is not erf-*, which the script stops.
 */
async function untilRestarted(box: string, target: Target, script: string, comesBack = true) {
  const quiet: SpawnSyncOptions = { stdio: ["ignore", "pipe", "ignore"] };
  const boot = () => onBox(box, target, "cat /proc/sys/kernel/random/boot_id", quiet).out;
  const before = boot();
  const { ok, status } = onBox(
    box,
    target,
    `systemd-run --quiet --collect --wait --unit=handover --expand-environment=no --setenv=PATH=/run/current-system/sw/bin \
      /run/current-system/sw/bin/bash -euo pipefail -c ${quote(script)}`,
  );
  // 255: the connection went away, as it does in a restart.
  if (!ok && status !== 255) stop(`${box} could not erase everything, see journalctl -u handover there; then run it again`);
  if (!comesBack) return;
  for (const end = Date.now() + 10 * 60_000; Date.now() < end; await sleep(5)) {
    const now = boot();
    if (now && now !== before) return;
  }
  stop(`${box} does not come back after its restart. Switch it off and on, then run it again`);
}

/** A repo without history, and the system for it. Nothing of the box itself changes yet, so this may still fail. */
function prepareEmpty(box: string, target: Target, dir: string, isNew: boolean) {
  const state = onBox(box, target, "git -C /etc/nixos show HEAD:state.json");
  if (!state.ok) stop(`cannot read the state of ${box}`);
  const { version, apps } = JSON.parse(state.out) as { version: number; apps: Record<string, { enabled?: boolean }> };
  const installed = Object.entries(apps).flatMap(([id, { enabled }]) => (enabled ? [[id, { enabled }]] : []));
  const built = onBox(
    box,
    target,
    `mountpoint -q /data || { echo "the data disk is not there" >&2; exit 1; }
    ! findmnt -rno TARGET | grep -v '^/data/given/' | grep -E '^/(data|root|home/admin|var/cache|var/lib/erf)/' >&2 || { echo "these are other disks or shares, and would be erased as well: take them out of host.nix, then erf boxes deploy" >&2; exit 1; }
    ${isNew ? asPulled(dir) : ""}
    cd /var/lib/erf; rm -rf new-repo; git clone -q /etc/nixos new-repo; rm -rf new-repo/.git; cat > new-repo/state.json
    git init -q -b master new-repo; git -C new-repo add -Af
    git -C new-repo -c user.name=erf -c user.email=erf@localhost commit -qm "box: handed over"
    nix build --out-link new-system "git+file:///var/lib/erf/new-repo#nixosConfigurations.box.config.system.build.toplevel"
    grep -q '"places":{}' new-system/etc/erf/backup.json || { echo "host.nix has erf.backup.places, which is yours: take it out, then erf boxes deploy" >&2; exit 1; }
    cat new-system/etc/erf/apply.json`,
    { input: `${JSON.stringify({ version, apps: Object.fromEntries(installed) }, null, 2)}\n`, stdio: ["pipe", "pipe", "inherit"] },
  );
  if (!built.ok) stop(isNew ? "nothing was erased" : "the rest was not erased yet; run it again");
  return JSON.parse(built.out) as { apps: Record<string, { login: { passwordFile: string } | null }> };
}

/** All but what is known to be needed, so that what a later version of erf keeps there goes as well. */
const erase = (kept: string[]) => `cd /var/lib/erf; system=$(realpath new-system)
  echo started > ${HANDOVER}; sync
  systemctl stop 'erf-*.timer' 'erf-*.path'
  # The apps' users as well: a target does not wait for its containers, which may still write.
  systemctl stop 'erf-*.service' 'erf-*.target' 'user@[345]????.service' || true
  if systemctl is-active 'erf-*.service' 'user@[345]????.service'; then echo "these do not stop"; exit 1; fi
  mountpoint -q /data
  # Shared folders, where apps have them; see modules/folders.nix.
  findmnt --list --noheadings --output TARGET | { grep '^/data/given/' || true; } | xargs --no-run-if-empty -d '\\n' umount
  # First what starts after a power cut: the old system would make backups in the old place, with a new recovery code.
  mv --exchange -T new-repo /etc/nixos
  nix-env -p ${PROFILE} --set "$system"; nix-env -p ${PROFILE} --delete-generations old
  # The system from before the last update, which has a line of its own in the start menu.
  rm -rf ${PROFILE}-profiles
  "$system/bin/switch-to-configuration" boot; sync
  # 256: a subvolume. Snapshots are read-only, so nothing else removes them.
  find /data -mindepth 1 -type d -inum 256 -prune -exec btrfs -q subvolume delete --recursive {} +
  find /data -mindepth 1 -delete
  find /var/lib/erf -mindepth 1 ${[HANDOVER, "/var/lib/erf/secrets", ...kept].map((path) => `! -path ${quote(path)}`).join(" ")} -delete
  rm -rf /var/lib/systemd/coredump /var/lib/erf-help /etc/localtime
  find /root /home/admin /tmp /var/tmp /var/cache -mindepth 1 -delete
  sync; echo erased > ${HANDOVER}; sync; systemctl reboot`;

/** Last, as the box may be on that Wi-Fi: from here on it is out of reach. The logs name the networks too. */
const FORGET_WIFI = `trap 'systemctl reboot' EXIT
  systemctl stop erf-wifi wpa_supplicant dhcpcd
  rm -f /etc/wpa_supplicant/imperative.conf* /var/lib/dhcpcd/*.lease*
  rmdir /mnt/backup-* 2>/dev/null || true
  # Of a log that is still open, fstrim would skip the space.
  journalctl --sync; journalctl --rotate; for one in erf-names erf-apps; do journalctl --namespace=$one --rotate || true; done
  find /var/log -ignore_readdir_race -type f -delete
  # On an SSD, what was deleted can be read until this.
  sync; fstrim --all --quiet-unsupported || true
  rm ${HANDOVER}; sync`;

async function handover(box: string, target: Target, direct: boolean, yes: boolean): Promise<Result> {
  needGit();
  const dir = reach(box, target);
  const look = onBox(box, target, `! systemctl is-active -q handover || { echo "it is still erasing, and restarts after that" >&2; exit 1; }
    grep -qF ${quote(must("ssh-keygen", ["-yf", KEY]).split(" ")[1]!)} /etc/ssh/authorized_keys.d/admin || { echo "your SSH key is one that was added in the dashboard, which this erases: put it in host.nix, then erf boxes deploy" >&2; exit 1; }
    cat ${HANDOVER} 2>/dev/null || echo new; (cd /data/apps && du -sh -- *; cd /data && du -sh -- folders/*) 2>/dev/null | tr '\\t' ' ' || true`);
  if (!look.ok) stop(`cannot start on ${box} now; run this again in a few minutes`);
  const [stage, ...stored] = look.out.split("\n");
  confirm(
    `${stage === "new" ? "" : `The handover of ${box} was interrupted; this goes on with it.\n`}This ERASES from ${box}, for good:
- everyone on it, everything its apps stored, and its shared folders:
${plain(stored.join("\n")) || "(nothing)"}
- its backup places with their sign-ins, and the recovery code. The backups themselves stay where they are, but only
  open with that code: erf backup code --box ${box} keeps a copy of it here
- the apps' passwords, the Wi-Fi networks it knows, its history and logs`,
    box,
    yes,
  );
  // Also when it says "erased": since then someone may have signed in, or used an app.
  if (stage === "new") pull(box, target);
  const { apps } = prepareEmpty(box, target, dir, stage === "new");
  // Whether these go as well is still open (ERF-154, question 2). For that, make this [].
  const kept = Object.values(apps).flatMap(({ login }) => (login ? [login.passwordFile] : []));
  say("Erasing");
  await untilRestarted(box, target, erase(kept));
  if (onBox(box, target, `cat ${HANDOVER}`).out !== "erased") stop(`${box} was interrupted while erasing; run it again`);

  // Older systems have the backup places in them. Now, as the one that the box started with can't be removed.
  if (!onBox(box, target, "nix-collect-garbage -d > /dev/null 2>&1").ok) stop(`could not remove the older systems of ${box}; run it again`);
  // The box's history starts again, so the fleet's copy does as well.
  if (pulledOf(dir)) {
    fs.rmSync(join(dir, PULLED));
    commitFleet(`${box}: starts again`, dir);
  }
  pull(box, target, "handed over");
  say("Erased, but for its Wi-Fi networks and logs. Its apps are downloaded again, which can take a while");
  const found = await problem(box, target, direct, 30 * 60);
  if (found) {
    stop(`${box}: ${found}
The handover is not done: ${box} still has its Wi-Fi networks and logs. Solve this first, for example by removing that app in the
dashboard (erf claim-code --box ${box}), then run it again. That erases everything once more, also whoever signed in meanwhile`);
  }

  const first = firstVisit(box, target);
  const more = onBox(box, target, `hostname; cat /var/lib/erf/setup-code
    curl -s -m 20 --unix-socket /run/erf-wifi/socket http://box/info | grep -q '"cable":false' && echo wifi || echo cable
    find /var/lib/erf/secrets -maxdepth 1 -type f`);
  if (!first.ok || !more.ok) stop(`${box} does not answer; run it again`);
  if (!first.out) stop(`someone signed in to ${box} meanwhile; run it again, which erases that as well`);
  const [home, setupCode, network, ...signIns] = more.out.split("\n");
  say(plain(`
For whoever gets the box:

${first.out}

${stickerOf(home!, setupCode!)}
  (the password on an older sticker does not work any more)

They still have to choose where its backups go: until then there are none. And without a cable, its Wi-Fi.

Still on the box:
- your SSH key, from host.nix, also if it was removed in the dashboard: you can get in, and the new people should know that
- its name, which apps it has, and the rest of host.nix. Services you added there keep what they stored, such as a VPN's
  sign-in: take those out first${signIns.map((file) => `\n- ${file}, to download that app: whoever has the box can read it`).join("")}
Was it in someone's Tailscale? It has left that, but may still be listed there.
If one of its backup places was a disk, take that out: the backups on it are not erased.
With special tools, some of what was erased may still be read from the disk. If that matters, put in a new one.
`));
  if (network === "wifi") {
    say(`Last, it forgets its Wi-Fi, so ${box} goes off this network now. If it is still there after 5 minutes, run this again`);
    await untilRestarted(box, target, FORGET_WIFI, false);
    return { text: `${box} can go to its new people`, json: { box } };
  }
  say("Last, it forgets its Wi-Fi networks and logs. Leave it on until this says that it is done");
  await untilRestarted(box, target, FORGET_WIFI);
  if (!onBox(box, target, `test ! -e ${HANDOVER}`).ok) stop(`${box} did not forget its Wi-Fi and logs; run it again`);
  say((await check(box, target, direct, 300)).text);
  return { text: `Done: ${box} can go to its new people`, json: { box } };
}

// --- its settings from the backups ---

const codeFile = (box: string) => join(SECRETS, `${box}-recovery-code`);

/** Keeps what was there: it may be the only way into older backups. */
function keepCode(box: string, code: string) {
  const file = codeFile(box);
  if (fs.existsSync(file)) {
    if (fs.readFileSync(file, "utf8").trim() === code) return;
    fs.renameSync(file, `${file}.${Date.now()}`);
  }
  fs.mkdirSync(SECRETS, { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, `${code}\n`, { mode: 0o600 });
}

const LETTERS = /^[a-z0-9-]*$/;
type Which = { from?: string; backup?: string };

/** Of its settings. */
function listBackups(box: string, target: Target): Result {
  const { ok, out } = onBox(box, target, "erf-backup list config");
  if (!ok) stop("cannot list the backups");
  const json = out.split("\n").filter(Boolean).map((line) => {
    const [id, time, size, place, incomplete] = line.split("  ");
    return { id, time, size, place, isIncomplete: incomplete !== undefined };
  });
  return { text: plain(out) || "There are none", json };
}

async function restoreConfig(box: string, target: Target, direct: boolean, { from = "", backup = "" }: Which, yes: boolean): Promise<Result> {
  const file = codeFile(box);
  const typed = fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim() : ask("The recovery code, from the recovery sheet:");
  const letters = typed.toUpperCase().replace(/[^0-9A-Z]/g, "").replaceAll("O", "0").replace(/[IL]/g, "1");
  const code = letters.match(/.{1,4}/g)?.join("-") ?? stop("the recovery code is missing. It is on the recovery sheet; type it, or give it through a pipe");
  confirm(`This gives ${box} the settings, secrets and apps from ${backup ? `backup ${backup}` : "its newest backup"}.`, box, yes);
  const prepared = onBox(box, target, `erf-backup restore-config "${from}" "${backup}"`, {
    input: code,
    stdio: ["pipe", OUT, "inherit"],
  });
  if (!prepared.ok) stop("nothing was changed on the box");
  await tryOut(box, target, direct);
  if (!onBox(box, target, "erf-backup finish-restore", { stdio: ["ignore", OUT, "inherit"] }).ok) stop("the box is restored, but makes no backups yet; run it again");
  keepCode(box, code);
  pull(box, target);
  return { text: `${box} has its settings and apps back. Then what was in each app: erf backup restore <app> --box ${box}`, json: { box, commit: pulledOf(dirOf(box)) } };
}

// --- command line ---

const parseTarget = (text: string): Target => {
  const [, host, port] = text.match(/^([a-zA-Z0-9][a-zA-Z0-9.-]*)(?::(\d+))?$/) ?? stop(`not a host name or IPv4 address: ${text}`);
  return { host: host!, port: port ?? "22" };
};

const addressOf = (name: string) =>
  lookup(name).then(
    ({ address }) => address,
    () => null,
  );

/** The box's name becomes the address people type and bookmark, so it has to be the only one. */
async function claimName(home: string, installing: boolean) {
  say(`${home} will be the box's address in the home: http://${home}.local`);
  const local = await addressOf(`${home}.local`);
  if (local) {
    const taken = `something on this network is already called ${home}.local (${local})`;
    if (installing) stop(`${taken}; switch it off, or give one of them another name`);
    say(`note: ${taken}. Two in one home do not work; choose another name if this box goes on the same network`);
  }
  const internal = await addressOf(`${home}.internal`);
  if (!internal) return;
  // Routers keep the names of devices that are gone, such as this box before it was installed again.
  say(`note: this network's router has a ${home}.internal (${internal}). If that is another device, choose another name`);
}

const nameOf = (home: string) =>
  addressOf(`${home}.internal`).then((address) => (address ? `${home}.internal` : `${home}.local`));

const targetOf = async (box: string, asked: string | undefined) => {
  dirOf(box);
  return parseTarget(asked ?? (await nameOf(homeOf(box))));
};

// --- what a box does itself ---

/** What a box with this version of erf can do. Asked as on a box, as this package may not have that one. */
function ofABox() {
  const all = JSON.parse(must(process.execPath, ["--no-install", join(ERF, "packages/box/erf.ts"), "help", "--json"], { cwd: "/" })) as ReturnType<typeof asJson>;
  return fromJson(all.commands.filter(({ name }) => name !== "erf help"));
}
/** With what this computer has for the same subject, such as `erf apps push`. */
const everything = () => [...ofABox(), ...COMMANDS];

/** What the script below ends with when that erf doesn't know the command. Its own are lower. */
const UNKNOWN = 99;

/**
 * `erf … --box <box>` is `erf …` on that box, as it is typed: what it prints, asks and ends with. First asks whether the box knows
 * it, as an older erf would say that the command is wrong. `words`: the command. `input`: a file instead of what is typed or piped.
 */
async function passOn(box: string, target: Target, argv: string[], words: string[], input?: number, isKnown = false): Promise<number> {
  const erf = (...args: string[]) => ["erf", ...args].map(quote).join(" ");
  const look = isKnown || words.length === 0 ? "" : `${erf("help", ...words)} > /dev/null 2>&1 < /dev/null || exit ${UNKNOWN}; `;
  // Or Ctrl-C would look like a connection that broke off: for both, ssh ends with 255.
  // So would a program in an app that ends with 255, as PHP does.
  const script = `trap "exit 130" INT; ${look}${erf(...argv)}; code=$?; exit $((code == 255 ? 254 : code))`;
  const isCode = words[0] === "backup" && /^(replace-)?code$/.test(words[1] ?? "") && !argv.some((arg) => arg === "--help" || arg === "-h");
  const isTyped = input === undefined && isatty(0);
  const isAllHere = isTyped && isatty(1) && isatty(2) && !isCode;
  // A terminal of ssh makes one of stdout and stderr. So when those go to different places, only questions get a terminal.
  const isApart = isTyped && !isAllHere;
  const apart = `script -qec ${quote(`stty -onlcr; { ${script}; } >&3`)} /dev/null 3>&1 >&2`;
  const command = `sudo bash -c ${quote(isApart ? apart : script)}`;
  // Before this terminal passes on all that is typed, as Ctrl-C does nothing then until there is a connection.
  if (isApart) reach(box, target);
  if (isApart) process.stdin.setRawMode(true);
  const ssh = spawn("ssh", ["-q", ...(isAllHere ? ["-t"] : []), ...boxOptions(box, target), `admin@${target.host}`, command], { env: ENV, stdio: [input ?? "inherit", isCode ? "pipe" : "inherit", "inherit"] });
  const printed: Buffer[] = [];
  ssh.stdout?.on("data", (chunk: Buffer) => {
    printed.push(chunk);
    process.stdout.write(chunk);
  });
  const [status] = (await once(ssh, "close")) as [number | null];
  if (isApart) process.stdin.setRawMode(false);

  if (status === 255) {
    reach(box, target);
    throw new Unreachable(`The connection to ${box} broke off. It may go on there: erf ${[...words.slice(0, 1), "--box", box].join(" ")}`);
  }
  if (status === UNKNOWN && !isKnown) {
    needsUpdate(box, target, words);
    // The command in the app can have ended with that: not once more.
    return words.join(" ") === "apps shell" ? status : passOn(box, target, argv, words, input, true);
  }
  if (isCode && status === 0) {
    keepCode(box, /(?:^Recovery code: +|"code":")([0-9A-Z-]+)/m.exec(Buffer.concat(printed).toString())?.[1] ?? stop("cannot read the recovery code, so there is no copy of it here"));
    tell(`\n(a copy of the recovery code is in ${codeFile(box)})`);
  }
  // Null when something here ended it.
  return status ?? 130;
}

/** Stops when this erf has a command that the one on the box doesn't have. */
function needsUpdate(box: string, target: Target, words: string[]) {
  const command = `erf ${words.join(" ")}`;
  if (!ofABox().some(({ name }) => `erf ${name}` === command)) return;
  // Up to 0.5.0 it has no help as JSON, but says how all of it is used.
  const { out } = onBox(box, target, "erf help --json 2> /dev/null || erf 2>&1 || true");
  const known = out.startsWith("{") ? (JSON.parse(out) as ReturnType<typeof asJson>).commands.map(({ name }) => name) : out.split("\n");
  // Not "erf updates": that it may not have either.
  if (!known.some((line) => `${line} `.startsWith(`${command} `))) stop(`${box} has an older erf, without ${command}. Update it on its dashboard, or with erf boxes deploy ${box} --version <version>`);
}

// --- command line ---

const TARGET = { "target <host[:port]>": "where the box is, when its name doesn't work" };
const BOX = { "box <box>": "which box, when you have more than one; or set ERF_BOX" };

/** The fleet, without asking the boxes. */
function listBoxes(): Result {
  const nameAtHome = (box: string) => {
    try {
      return homeOf(box);
    } catch {
      // Its host.nix has more than one. What is done with that box says so.
      return null;
    }
  };
  const all = boxes().map((box) => ({ box, name: nameAtHome(box), folder: join(FLEET, "boxes", box) }));
  const lines = all.map(({ box, name }) => `${box}${name === box || name === null ? "" : `  (${name} in its own home)`}`);
  return { text: lines.join("\n") || yourBoxes(), json: all };
}

/** Which one is meant, for what a box does itself. */
function chosenBox(asked: string | undefined) {
  // A variable of a script that is not there is not "whichever".
  if (asked === "") throw new WrongUse("What is missing: --box <box>");
  const [named, all] = [asked ?? process.env.ERF_BOX, boxes()];
  if (named) return all.includes(named) ? named : stop(`there is no box called ${named}. ${yourBoxes()}`);
  if (all.length === 0) return stop(`there is no box yet. ${yourBoxes()}`);
  if (all.length > 1) throw new WrongUse(`Which box? Add --box ${all[0]}, or set ERF_BOX. ${yourBoxes()}`);
  return all[0]!;
}

export const COMMANDS: Command[] = [
  { name: "boxes", does: "show the boxes in your fleet; add, install or deploy one", examples: ["erf boxes"], routes: [], run: async () => listBoxes() },
  {
    name: "boxes check",
    args: ["<box>"],
    options: TARGET,
    does: "check whether a box can be reached and its apps are up; shows the code for the first visit while nobody is on it",
    examples: ["erf boxes check home", "erf boxes check home --target 192.168.1.20"],
    routes: [],
    run: async ({ values }, box: string) => {
      const target = await targetOf(box, values.target);
      reach(box, target, true);
      return check(box, target, values.target === undefined, 60);
    },
  },
  {
    name: "boxes deploy",
    args: ["<box>"],
    options: { "version <version>": "give it another erf: a release such as 0.5.0, or a branch or commit", ...TARGET },
    does: "apply what you changed in the fleet on the box, after erf boxes pull",
    more: "It is undone if the box or an app doesn't work with it.",
    examples: ["erf boxes deploy home", "erf boxes deploy home --version 0.5.0"],
    routes: [],
    run: async ({ values }, box: string) => deploy(box, await targetOf(box, values.target), values.target === undefined, values.version),
  },
  {
    name: "boxes pull",
    args: ["<box>"],
    options: TARGET,
    does: "bring what changed on the box into the fleet",
    examples: ["erf boxes pull home"],
    routes: [],
    run: async ({ values }, box: string) => {
      pull(box, await targetOf(box, values.target));
      return { text: `The fleet has all that is on ${box}`, json: { box, commit: pulledOf(dirOf(box)) } };
    },
  },
  {
    name: "apps push",
    options: { ...BOX, yes: "agree to what it asks for, such as the internet", ...TARGET },
    does: "build the project in this folder, and run it on the box as an app",
    more: `The folder needs a Dockerfile, and its name is the name of the app. Again after a change: the box goes to the new one, and back
when that doesn't start.`,
    examples: ["erf apps push", "erf apps push --box home"],
    asks: "the name of the app when it wants something, such as the internet, without --yes",
    routes: [],
    run: async ({ flags, values }) => {
      const box = chosenBox(values.box);
      return push(box, await targetOf(box, values.target), flags.yes ?? false);
    },
  },
  {
    name: "boxes add",
    args: ["<box>"],
    options: { "apps <a,b>": "what it has from the start", "name <name>": "what it is called in its own home, when that is not the same as here" },
    does: "add a box to the fleet",
    more: 'More than one box can be called "home" in its own home. Here each has its own name.',
    examples: ["erf boxes add home", "erf boxes add parents --name home --apps immich,jellyfin"],
    routes: [],
    run: async ({ values }, box: string) => {
      const home = values.name ?? box;
      checkName(box);
      checkName(home);
      await claimName(home, false);
      return create(box, home, values.apps?.split(",").filter(Boolean) ?? []);
    },
  },
  {
    name: "installer build",
    options: { "system <system>": "aarch64-linux for ARM" },
    does: "build the installer for a USB stick",
    examples: ["erf installer build", "erf installer build --system aarch64-linux"],
    routes: [],
    run: async ({ values }) => iso(values.system ?? "x86_64-linux"),
  },
  {
    name: "boxes install",
    args: ["<box>"],
    options: { "target <host[:port]>": "the machine that runs the installer", "wifi <network>": "works without a cable afterwards", "version <version>": "a release such as 0.5.0, or a branch or commit" },
    does: "ERASE the machine that runs the installer, and install the box on it",
    more: `There is no --yes: someone has to compare the key with the one on its screen, and look at the disk. The password of the
Wi-Fi comes from ${SECRETS}/wifi-<network>, if that is there.`,
    examples: ["erf boxes install home --target erf-installer.local --version 0.5.0", "erf boxes install home --target erf-installer.local --wifi Home"],
    asks: "the name of the box, after it has shown the disk and the key; which disk, if there are more; and the password of the Wi-Fi",
    isFinal: true,
    routes: [],
    run: async ({ values }, box: string) => {
      // First, as someone may mean an app, and would go on with the address of a box that is in use.
      if (!boxes().includes(box)) stop(`there is no box called ${box}. ${yourBoxes()}\nTo install an app on a box: erf apps install <app>`);
      if (!values.target) throw new WrongUse("Which machine? --target erf-installer.local, or its address");
      const target = await targetOf(box, values.target);
      await claimName(homeOf(box), true);
      return install(box, target, values.wifi, values.version);
    },
  },
  {
    name: "boxes restore",
    args: ["<box>"],
    options: { list: "only show the backups there are", "from <place>": "another backup place than the first", "backup <id>": "another one than the newest", yes: "don't ask", ...TARGET },
    does: "give a newly installed box its settings and apps back from its backups, without what was in them",
    more: `After that, what was in each app: erf backup restore <app> --box <box>. The recovery code comes from ${SECRETS}/<box>-recovery-code,
if that is there.`,
    examples: ["erf boxes restore home", "erf boxes restore home --list"],
    asks: "the recovery code, if there is no copy of it here; also from a pipe. And for the name of the box, without --yes",
    routes: [],
    run: async ({ flags, values }, box: string) => {
      needGit();
      const { from, backup } = values;
      // They end up in a command for the box.
      if ([from, backup].some((value) => value !== undefined && !LETTERS.test(value))) throw new WrongUse("A place or a backup has only a-z, 0-9 and -");
      const target = await targetOf(box, values.target);
      reach(box, target);
      return flags.list ? listBackups(box, target) : restoreConfig(box, target, values.target === undefined, { from, backup }, flags.yes ?? false);
    },
  },
  {
    name: "boxes handover",
    args: ["<box>"],
    options: { yes: "don't ask", ...TARGET },
    does: "ERASE everything people left on it, to give the box to someone else",
    more: `That is: people, what the apps stored, backup places, passwords, Wi-Fi networks and history. Interrupted? Run it again.`,
    examples: ["erf boxes handover home"],
    asks: "the name of the box, without --yes",
    isFinal: true,
    routes: [],
    run: async ({ flags, values }, box: string) => handover(box, await targetOf(box, values.target), values.target === undefined, flags.yes ?? false),
  },
  {
    name: "help",
    args: ["[subject]", "[verb]"],
    does: "show all commands, or how one is used",
    examples: ["erf help", "erf help boxes deploy", "erf help --json"],
    routes: [],
    run: async (_, ...words) => (words.length > 0 ? helpHere(words) : help()),
  },
  {
    name: "complete",
    args: ["<line>"],
    does: "what Tab can add to that line: docs/setup.md",
    examples: ['erf complete -- "erf boxes d"'],
    isHidden: true,
    routes: [],
    run: async (_, line: string) => {
      const all = ofABox().map((command) => ({ ...command, options: { ...command.options, ...BOX, ...TARGET } }));
      const words = complete([...all, ...COMMANDS], line, { box: boxes() });
      return { text: words.join("\n"), json: words };
    },
  },
];

const OF_ALL = [...OF_A_COMPUTER, ...OF_A_BOX];

/** Of what this version of erf can do, without asking a box. */
function helpHere(words: string[]): Result {
  const all = everything();
  const command = find(all, words);
  const { text, json } = helpFor(all, command);
  return { text: COMMANDS.includes(command) ? text : `${text}\n\nWith more than one box, say which: --box <box>, or set ERF_BOX. When its name doesn't work: --target <host[:port]>. ${yourBoxes()}`, json };
}

function help(): Result {
  const exitCodes = { ...EXIT_CODES, 4: "the box can't be reached" };
  const there = ofABox();
  const others = `
What a box does itself, with --box <box> when you have more than one:

${columns(there.filter(({ name }) => !name.includes(" ")).map(({ name, does }) => [`erf ${name}`, does]))}

${yourBoxes()}
`;
  const here = asJson(COMMANDS);
  return {
    text: overview(COMMANDS, { title: "For your boxes, from this computer:", others, exitCodes }),
    json: { ...here, runAs: "you", exitCodes, everywhere: [...here.everywhere, ...Object.entries({ ...BOX, ...TARGET }).map(([option, does]) => ({ option: `--${option}`, does: `of a box: ${does}` }))], commands: [...here.commands.map((one) => ({ ...one, isOfABox: false })), ...asJson(there).commands.map((one) => ({ ...one, isOfABox: true }))] },
  };
}

/** What is for this computer: which box, and where it is. Anywhere in the line, but not behind `--`. */
function takeBox(argv: string[]) {
  const end = argv.includes("--") ? argv.indexOf("--") : argv.length;
  const take = (args: string[], name: string) => {
    const at = args.findIndex((arg) => arg === `--${name}` || arg.startsWith(`--${name}=`));
    if (at === -1) return { args, value: undefined };
    const isApart = args[at] === `--${name}`;
    const value = isApart ? args[at + 1] : args[at]!.slice(name.length + 3);
    if (!value) throw new WrongUse(`What is missing: --${name} <${name === "box" ? "box" : "host[:port]"}>`);
    return { args: args.toSpliced(at, isApart ? 2 : 1), value };
  };
  const box = take(argv.slice(0, end), "box");
  const target = take(box.args, "target");
  if (target.args.some((arg) => /^--(box|target)(=|$)/.test(arg))) throw new WrongUse("--box and --target go once in a line");
  return { box: box.value, target: target.value, argv: [...target.args, ...argv.slice(end)] };
}

/** A file on this computer goes along as what comes from a pipe. */
function withFile(argv: string[]) {
  const at = argv.findIndex((arg) => /^--picture(=|$)/.test(arg));
  const file = argv[at] === "--picture" ? argv[at + 1] : argv[at]?.slice("--picture=".length);
  if (at === -1 || !file || file === "-") return { argv, input: undefined };
  if (!fs.existsSync(file)) throw new WrongUse(`There is no file ${file}`);
  return { argv: argv.toSpliced(at, argv[at] === "--picture" ? 2 : 1, "--picture", "-"), input: fs.openSync(file, "r") };
}

type Given = ReturnType<typeof takeBox>;
/** What takeBox took out, to put back in a hint. */
const whereOf = ({ box, target }: Given) => [...(box ? [`--box ${quoted(box)}`] : []), ...(target ? [`--target ${quoted(target)}`] : [])];

/** For who begins with the name of a box, as it was before. */
function behindBox(all: Command[], box: string, given: Given) {
  const at = given.argv.indexOf(box);
  const others = given.argv.toSpliced(at, 1);
  const where = whereOf({ ...given, box });
  const now = others.length === 0 ? ["erf", ...where].join(" ") : renamed(OF_A_BOX, all, others, where);
  if (now) return now;
  const end = others.includes("--") ? others.indexOf("--") : others.length;
  try {
    const command = find(all, others);
    parse(command, others).check();
    return ["erf", ...others.slice(0, end).map(quoted), ...where, ...others.slice(end).map(quoted)].join(" ");
  } catch {
    // Not what is wrong with it: that could be a password.
    return ["erf", "…", ...where].join(" ");
  }
}

async function main(argv: string[]) {
  const [word, verb] = wordsIn(COMMANDS, argv);
  if (word === undefined && argv.every((arg) => ["--json", "--help", "-h"].includes(arg))) return execute(COMMANDS, ["help", ...argv.filter((arg) => arg === "--json")]);
  const isHere = word === "boxes" || word === "installer" || word === "complete" || (word === "apps" && verb === "push");
  if (isHere) return execute(COMMANDS, argv, OF_A_COMPUTER);
  const given = takeBox(argv);
  if (word === "help" && given.box === undefined) return execute(COMMANDS, argv, OF_ALL);
  const all = everything();
  // A box can be called as a subject, which goes first.
  if (word !== undefined && boxes().includes(word) && !all.some((command) => subjectOf(command) === word)) throw new WrongUse(`The name of a box goes behind --box now: ${behindBox(all, word, given)}`);
  const command = (() => {
    try {
      return given.argv.every((arg) => arg.startsWith("-")) ? undefined : find(all, given.argv);
    } catch (error) {
      // Who means an app must not be sent to what erases a machine.
      const isApp = word === "install" && verb !== undefined && !boxes().includes(verb);
      const now = isApp ? `erf apps install ${quoted(verb)}` : renamed(OF_ALL, all, given.argv, whereOf(given));
      if (now) throw new WrongUse(`That is now: ${now}`);
      // That box can have a newer erf than this computer.
      if (given.box === undefined) throw error;
      return undefined;
    }
  })();
  const isHelp = given.argv.slice(0, given.argv.includes("--") ? given.argv.indexOf("--") : undefined).some((arg) => arg === "--help" || arg === "-h");
  if (command && isHelp && given.box === undefined) return execute(COMMANDS, ["help", ...command.name.split(" "), ...given.argv.filter((arg) => arg === "--json")]);
  const box = chosenBox(given.box);
  const { argv: passed, input } = command?.name === "apps tile" ? withFile(given.argv) : { argv: given.argv, input: undefined };
  const named = command?.name.split(" ") ?? given.argv.filter((arg) => !arg.startsWith("-")).slice(0, 2);
  process.exit(await passOn(box, await targetOf(box, given.target), passed, named, input));
}

if (import.meta.main) {
  await main(process.argv.slice(2)).catch((error: unknown) => {
    if (!(error instanceof Stop || error instanceof Refused || error instanceof WrongUse || error instanceof Unreachable)) throw error;
    console.error(error.message);
    process.exit(error instanceof Unreachable ? 4 : error instanceof WrongUse ? 2 : 1);
  });
}
