#!/usr/bin/env bun
// Sets up and looks after boxes from the admin's computer. Every box has a directory in the fleet repo; the box itself
// runs from its own copy in /etc/nixos.

import { spawnSync, type SpawnSyncOptions } from "node:child_process";
import * as fs from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const USAGE = `erf new <box> [--apps a,b]              add a box to the fleet
erf iso [--system aarch64-linux]        build the installer for a USB stick
erf install <box> --target <host>       ERASE the machine running the installer and install the box on it
erf check <box>                         is it reachable, are its apps up
erf pull <box>                          copy the box's apps (state.json) into the fleet
erf deploy <box>                        apply the fleet's host.nix and flake.lock on the box
erf handover <box>                      ERASE what the apps stored while testing; the family starts fresh

check, pull, deploy and handover take --target too, for when <box>.local does not resolve. A target is <host[:port]>.`;

const HOME = homedir();
const ERF = resolve(import.meta.dirname, "..");
const FLEET = process.env.ERF_FLEET ?? join(HOME, "projects/github/elsmr/erf-fleet");
const KEY = process.env.ERF_KEY ?? join(HOME, ".ssh/erf_admin");
const SECRETS = process.env.ERF_SECRETS ?? join(HOME, ".config/erf/secrets");
const KNOWN_HOSTS = join(FLEET, "known_hosts");
const NO_DISK = "/dev/disk/by-id/CHANGE-ME";
// What modules/disk.nix takes for the system, and some room for data.
const MIN_DISK = 80e9;
const BOX_FILES = ["flake.nix", "flake.lock", "host.nix", "facter.json"];

type Target = { host: string; port: string };
type Disk = { name: string; size: number; model: string | null; type: string };
type Api = {
  stuck: boolean;
  full: boolean;
  apps: Record<string, { enabled: boolean; running: boolean; healthy: boolean | null; failure: { reason?: string } | string | null }>;
};

class Stop extends Error {}
const stop = (message: string): never => {
  throw new Stop(message);
};

// --- running things ---

// Apple's ssh first: macOS keeps other programs off the local network when a background process started them.
const ENV = { ...process.env, PATH: `/usr/bin:${process.env.PATH}` };

function run(command: string, args: string[], options: SpawnSyncOptions = {}) {
  const { status, stdout, error } = spawnSync(command, args, {
    env: ENV,
    stdio: ["ignore", "pipe", "inherit"],
    maxBuffer: 2 ** 28,
    ...options,
  });
  if (error) throw new Stop(`${command}: ${error.message}`);
  return { ok: status === 0, out: String(stdout ?? "").trim() };
}

function must(command: string, args: string[], options: SpawnSyncOptions = {}) {
  const { ok, out } = run(command, args, options);
  return ok ? out : stop(`${command} ${args[0]} failed`);
}

const git = (dir: string, ...args: string[]) => must("git", ["-C", dir, ...args]);

/** Without what macOS would add to it. */
function tar(dir: string, files: string[]) {
  const env = { ...ENV, COPYFILE_DISABLE: "1" };
  const { status, stdout } = spawnSync("tar", ["-c", "--no-xattrs", "-C", dir, ...files], { env, maxBuffer: 2 ** 28 });
  return status === 0 ? stdout : stop(`cannot read ${dir}`);
}

/** Nix with access to the platform's private repo. */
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

const sshOptions = (box: string | null, { port }: Target) => [
  "-F",
  "none",
  "-i",
  KEY,
  "-p",
  port,
  ...["IdentitiesOnly=yes", "IdentityAgent=none", "ConnectTimeout=10", "LogLevel=ERROR", "ServerAliveInterval=15"].flatMap((o) => ["-o", o]),
  // The installer makes up a new key on every boot, so there is nothing to compare; a box has the one from its install.
  ...(box
    ? [`UserKnownHostsFile=${KNOWN_HOSTS}`, "StrictHostKeyChecking=yes", `HostKeyAlias=${box}.local`]
    : ["UserKnownHostsFile=/dev/null", "StrictHostKeyChecking=no"]
  ).flatMap((o) => ["-o", o]),
];

/** Runs a script as root on the box. */
const onBox = (box: string, target: Target, script: string, options: SpawnSyncOptions = {}) =>
  run("ssh", [...sshOptions(box, target), `admin@${target.host}`, `sudo bash -euo pipefail -c ${quote(script)}`], options);
const onInstaller = (target: Target, script: string) =>
  must("ssh", [...sshOptions(null, target), `root@${target.host}`, script]);

const quote = (text: string) => `'${text.replaceAll("'", `'\\''`)}'`;

function confirm(question: string, answer: string) {
  if (prompt(`${question}\nType ${answer} to continue:`) !== answer) stop("nothing was changed");
}

// --- the fleet ---

const dirOf = (box: string) => {
  const dir = join(FLEET, "boxes", box);
  return fs.existsSync(join(dir, "host.nix")) ? dir : stop(`there is no box ${box} in ${FLEET}`);
};

function commitFleet(message: string, ...paths: string[]) {
  git(FLEET, "config", "core.hooksPath", "hooks");
  git(FLEET, "add", "--", ...paths);
  if (run("git", ["-C", FLEET, "diff", "--cached", "--quiet", "--", ...paths]).ok) return;
  git(FLEET, "commit", "-q", "-m", message, "--", ...paths);
  console.log(`fleet: ${message}`);
}

function replaceOnce(text: string, from: string, to: string) {
  if (text.split(from).length !== 2) stop(`expected exactly one \`${from}\` in host.nix`);
  return text.replace(from, () => to);
}

function create(box: string, apps: string[]) {
  // What a host name can be; it ends up in <box>.local.
  if (!/^[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/.test(box)) stop("a box's name has only a-z, 0-9 and -, and starts with a letter");
  if (box === "erf-installer") stop("that is the installer's name");
  const unknown = apps.filter((app) => !/^[a-z0-9]+$/.test(app) || !fs.existsSync(join(ERF, "apps", app)));
  if (unknown.length > 0) stop(`not in the catalog: ${unknown.join(", ")}`);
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
    replaceOnce(template("host.nix"), 'hostName = "erf"', `hostName = "${box}"`),
    "authorizedKeys = [ ]",
    `authorizedKeys = [ "${key}" ]`,
  );
  const state = { version: 1, apps: Object.fromEntries(apps.map((app) => [app, { enabled: true }])) };
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(join(dir, "flake.nix"), template("flake.nix"));
  fs.writeFileSync(join(dir, "host.nix"), host);
  fs.writeFileSync(join(dir, "state.json"), `${JSON.stringify(state, null, 2)}\n`);
  commitFleet(`${box}: new`, dir);
  console.log(`${dir}\nNext: start the machine from the installer, then erf install ${box} --target erf-installer.local`);
}

// --- installer ---

/** Built in the Lima box: a Mac cannot build for Linux itself. */
function iso(system: string) {
  const key = fs.readFileSync(`${KEY}.pub`, "utf8").trim();
  const vm = (script: string, options: SpawnSyncOptions = {}) =>
    must("limactl", ["shell", "--workdir", "/", "erf", "--", "bash", "-eo", "pipefail", "-c", script], options);
  const source = vm("mktemp -d /var/tmp/erf-iso.XXXXXX");
  const file = join(HOME, "Downloads", `erf-installer-${system.split("-")[0]}.iso`);
  try {
    vm(`tar -x -C ${source}`, { input: tar(ERF, git(ERF, "ls-files").split("\n")), stdio: ["pipe", "pipe", "inherit"] });
    const expression = `
      let erf = builtins.getFlake "path:${source}"; in
      (erf.inputs.nixpkgs.lib.nixosSystem {
        modules = [
          erf.nixosModules.installer
          { nixpkgs.hostPlatform = "${system}"; users.users.root.openssh.authorizedKeys.keys = [ "${key}" ]; }
        ];
      }).config.system.build.isoImage`;
    const image = vm(`nix build --impure --no-link --print-out-paths --expr ${quote(expression)}`);
    const fd = fs.openSync(file, "w");
    vm(`cat ${image}/iso/*.iso`, { stdio: ["ignore", fd, "inherit"] });
    fs.closeSync(fd);
  } finally {
    vm(`rm -rf ${source}`);
  }
  console.log(`${file}
Write it to a USB stick with balenaEtcher, or find the stick with \`diskutil list external\` and then (this erases it):
  diskutil unmountDisk /dev/diskN && sudo dd if=${file} of=/dev/rdiskN bs=4m && diskutil eject /dev/diskN`);
}

// --- install ---

function chooseDisk(target: Target, configured: string | undefined) {
  const { blockdevices } = JSON.parse(onInstaller(target, "lsblk -dbJ -o NAME,SIZE,MODEL,TYPE")) as { blockdevices: Disk[] };
  const stick = onInstaller(target, "stick=$(findmnt -no SOURCE /iso) && lsblk -no PKNAME,NAME $stick | head -n 1").split(/\s+/);
  const links = onInstaller(target, "find /dev/disk/by-id -type l -printf '%f %l\\n'")
    .split("\n")
    .map((line) => line.split(" ") as [string, string])
    // These also exist, but say nothing to whoever reads host.nix.
    .filter(([id]) => !/^(wwn-|nvme-eui\.|nvme-nvme\.|dm-|md-)|-part\d+$/.test(id))
    // An NVMe disk has one with and one without its namespace.
    .toSorted(([a], [b]) => a.length - b.length);
  const disks = blockdevices
    .filter(({ name, size, type }) => type === "disk" && size >= MIN_DISK && !/^(loop|zram|fd|sr)/.test(name) && !stick.includes(name))
    .flatMap(({ name, size, model }) => {
      const link = links.find(([, to]) => to.endsWith(`/${name}`));
      return link ? [{ device: `/dev/disk/by-id/${link[0]}`, label: `${model?.trim() ?? "unknown"}, ${Math.round(size / 1e9)} GB` }] : [];
    });
  if (configured && configured !== NO_DISK) {
    return disks.find(({ device }) => device === configured) ?? stop(`${configured} from host.nix is not in this machine`);
  }
  if (disks.length === 0) stop(`found no disk of at least ${MIN_DISK / 1e9} GB`);
  if (disks.length === 1) return disks[0]!;
  console.log(disks.map(({ device, label }, i) => `${i + 1}. ${label}  ${device}`).join("\n"));
  return disks[Number(prompt("Which disk?")) - 1] ?? stop("nothing was changed");
}

/** Copies the token of every app that needs one: the family can install the app later, without the admin. */
function placeSecrets(dir: string, to: string) {
  const apps = JSON.parse(
    nix(["eval", "--json", `path:${dir}#nixosConfigurations.box.config.erf.apps`, "--apply",
      "builtins.mapAttrs (_: app: { inherit (app) enable; secret = app.login.secret or null; })"]),
  ) as Record<string, { enable: boolean; secret: string | null }>;
  fs.mkdirSync(to, { recursive: true });
  fs.chmodSync(to, 0o700);
  for (const [app, { enable, secret }] of Object.entries(apps)) {
    if (!secret) continue;
    const file = join(SECRETS, secret);
    if (fs.existsSync(file)) {
      fs.copyFileSync(file, join(to, secret));
      fs.chmodSync(join(to, secret), 0o600);
    } else if (enable) stop(`${app} needs a token in ${file}`);
    else console.log(`note: no token in ${file}, so ${app} cannot be installed on this box`);
  }
}

async function install(box: string, target: Target) {
  const dir = dirOf(box);
  if (!/^VARIANT_ID="?installer"?$/m.test(onInstaller(target, "cat /etc/os-release"))) {
    stop(`${target.host} does not run the installer; not touching it`);
  }
  const host = fs.readFileSync(join(dir, "host.nix"), "utf8");
  const configured = host.match(/erf\.disk\.device = "(.*)"/)?.[1];
  const disk = chooseDisk(target, configured);
  if (configured === NO_DISK) fs.writeFileSync(join(dir, "host.nix"), replaceOnce(host, NO_DISK, disk.device));
  fs.writeFileSync(join(dir, "facter.json"), `${onInstaller(target, "nixos-facter")}\n`);
  console.log("Checking the configuration");
  nix(["flake", "lock", `path:${dir}`]);

  const stage = fs.mkdtempSync(join(tmpdir(), "erf-install-"));
  try {
    // Its modes end up on the box's own directories.
    fs.chmodSync(stage, 0o755);
    for (const path of ["etc", "etc/ssh", "etc/nixos", "var", "var/lib", "var/lib/erf"]) {
      fs.mkdirSync(join(stage, path));
      fs.chmodSync(join(stage, path), 0o755);
    }
    placeSecrets(dir, join(stage, "var/lib/erf/secrets"));
    nix(["eval", "--raw", `path:${dir}#nixosConfigurations.box.config.system.build.toplevel.drvPath`]);

    const hostKey = join(stage, "etc/ssh/ssh_host_ed25519_key");
    must("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", box, "-f", hostKey]);
    const nixos = join(stage, "etc/nixos");
    fs.cpSync(dir, nixos, { recursive: true });
    git(nixos, "init", "-q", "-b", "master");
    git(nixos, "add", "-A");
    git(nixos, "-c", "user.name=erf", "-c", "user.email=erf@localhost", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "box: install");

    confirm(`\nThis ERASES ${disk.label} (${disk.device}) in ${target.host} and installs ${box} on it.`, box);

    const known = fs.existsSync(KNOWN_HOSTS) ? fs.readFileSync(KNOWN_HOSTS, "utf8").split("\n").filter(Boolean) : [];
    const [type, publicKey] = fs.readFileSync(`${hostKey}.pub`, "utf8").split(" ");
    const others = known.filter((line) => !line.startsWith(`${box}.local `));
    fs.writeFileSync(KNOWN_HOSTS, `${[...others, `${box}.local ${type} ${publicKey}`].join("\n")}\n`);

    // Without the kexec phase it can only install where the installer runs.
    nix(
      ["run", "--inputs-from", `path:${dir}`, "nixpkgs#nixos-anywhere", "--", "--flake", `path:${dir}#box`,
        "--target-host", `root@${target.host}`, "-p", target.port, "-i", KEY, "--build-on", "remote",
        "--extra-files", stage, "--phases", "disko,install,reboot"],
      { stdio: "inherit" },
    );
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
  commitFleet(`${box}: installed`, dir, KNOWN_HOSTS);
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
  // From here when possible: that is how the family gets to it.
  const get = "-sf -m 10";
  const { ok, out } = direct
    ? run("/usr/bin/curl", [...get.split(" "), `http://${target.host}/api/apps`], quiet)
    : onBox(box, target, `curl ${get} http://localhost/api/apps`, quiet);
  if (!ok) return "the dashboard does not answer";
  const { apps, stuck, full } = JSON.parse(out) as Api;
  if (stuck) return "a change that could not be undone is stuck, see journalctl -u erf-apply";
  if (full) return "the disk is full";
  const down = Object.entries(apps).filter(([, app]) => app.enabled && app.running && !app.healthy);
  if (down.length > 0) return `not up: ${down.map(([id, { failure }]) => `${id}${failure ? ` (${JSON.stringify(failure)})` : ""}`).join(", ")}`;
  const failed = onBox(box, target, "systemctl --failed --plain --no-legend | cut -d' ' -f1", quiet).out;
  return failed ? `failed units: ${failed.replaceAll("\n", ", ")}` : null;
}

async function check(box: string, target: Target, direct: boolean, patience: number) {
  const found = await problem(box, target, direct, patience);
  if (found) stop(`${box}: ${found}`);
  console.log(`${box}: OK (SSH, dashboard, apps)${direct ? `  http://${target.host}` : ""}`);
}

function pull(box: string, target: Target) {
  const dir = dirOf(box);
  const { ok, out } = onBox(box, target, "git -C /etc/nixos show HEAD:state.json");
  if (!ok) stop(`cannot read the state of ${box}`);
  JSON.parse(out);
  fs.writeFileSync(join(dir, "state.json"), `${out}\n`);
  commitFleet(`${box}: apps from the box`, join(dir, "state.json"));
}

/** Runs the new system before making it the one that boots: if it cuts the box off, a power cycle brings the old one back. */
async function deploy(box: string, target: Target, direct: boolean) {
  const dir = dirOf(box);
  pull(box, target);
  nix(["flake", "lock", `path:${dir}`]);
  commitFleet(`${box}: deploy`, dir);
  // The box cannot fetch the platform itself: its repo is private.
  nix(["flake", "archive", "--to", `ssh-ng://admin@${target.host}`, `path:${dir}`], {
    env: { ...nixEnv(), NIX_SSHOPTS: sshOptions(box, target).join(" ") },
    stdio: "inherit",
  });
  const files = BOX_FILES.filter((file) => fs.existsSync(join(dir, file)));
  const tried = onBox(
    box,
    target,
    `cd /var/lib/erf; rm -rf deploy; git clone -q /etc/nixos deploy
    tar -x --no-same-owner -C deploy; git -C deploy add -A
    ! git -C deploy diff --cached --quiet || { echo "nothing to deploy"; exit 0; }
    git -C deploy -c user.name=erf -c user.email=erf@localhost commit -qm "box: deploy"
    nix build --out-link deploy-system "git+file:///var/lib/erf/deploy#nixosConfigurations.box.config.system.build.toplevel"
    systemd-run --unit=erf-deploy --collect --quiet --wait deploy-system/bin/switch-to-configuration test || true
    [ "$(realpath /run/current-system)" = "$(realpath deploy-system)" ]`,
    { input: tar(dir, files), stdio: ["pipe", "pipe", "inherit"] },
  );
  if (tried.out === "nothing to deploy") return console.log(tried.out);
  const found = tried.ok ? await problem(box, target, direct, 180) : "the new configuration does not start";
  if (found) {
    const undone = onBox(box, target, "/nix/var/nix/profiles/system/bin/switch-to-configuration test");
    stop(`${found}. ${undone.ok ? "Back to the previous configuration" : "Switch the box off and on to get the previous configuration back"}`);
  }
  const kept = onBox(
    box,
    target,
    // Fails when an app changed in the meantime: that went live without this deploy.
    `[ ! -e /var/lib/erf/inflight.json ]; git -C /etc/nixos pull -q --ff-only /var/lib/erf/deploy HEAD
    nix-env -p /nix/var/nix/profiles/system --set "$(realpath /var/lib/erf/deploy-system)"
    /nix/var/nix/profiles/system/bin/switch-to-configuration boot
    rm -rf /var/lib/erf/deploy /var/lib/erf/deploy-system; sync`,
  );
  if (!kept.ok) stop("an app was changed on the box at the same time; run erf deploy again");
  await check(box, target, direct, 60);
}

async function handover(box: string, target: Target, direct: boolean) {
  dirOf(box);
  const { ok, out } = onBox(box, target, "cd /data/apps; du -sh -- * 2>/dev/null || true");
  if (!ok) stop(`cannot reach ${box}`);
  if (!out) return console.log("the apps have not stored anything");
  confirm(`This ERASES everything these apps stored on ${box}:\n${out}`, box);
  const wiped = onBox(
    box,
    target,
    `[ ! -e /var/lib/erf/inflight.json ]; mountpoint -q /data
    systemctl stop 'erf-app-*.target'
    find /data/apps -mindepth 1 -delete
    systemctl show -p Wants --value multi-user.target | tr ' ' '\\n' | sed -n '/^erf-app-.*\\.target$/p' | xargs -r systemctl start`,
  );
  if (!wiped.ok) stop("could not erase everything; run it again");
  await check(box, target, direct, 300);
}

// --- command line ---

const parseTarget = (text: string): Target => {
  const [, host, port] = text.match(/^([a-zA-Z0-9][a-zA-Z0-9.-]*)(?::(\d+))?$/) ?? stop(`not a host name or IPv4 address: ${text}`);
  return { host: host!, port: port ?? "22" };
};

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { apps: { type: "string" }, target: { type: "string" }, system: { type: "string" } },
  });
  const [command, box = "", ...rest] = positionals;
  if (rest.length > 0 || (command !== "iso" && !box)) stop(USAGE);
  if (command === "new") return create(box, values.apps?.split(",").filter(Boolean) ?? []);
  if (command === "iso") return iso(values.system ?? "x86_64-linux");
  const target = parseTarget(values.target ?? `${box}.local`);
  const direct = values.target === undefined;
  switch (command) {
    case "install":
      if (!values.target) stop("which machine? --target erf-installer.local, or its address");
      await install(box, target);
      return console.log(`Installed. Once it has started: erf check ${box}`);
    case "check":
      dirOf(box);
      return check(box, target, direct, 60);
    case "pull":
      return pull(box, target);
    case "deploy":
      return deploy(box, target, direct);
    case "handover":
      return handover(box, target, direct);
    default:
      return stop(USAGE);
  }
}

await main().catch((error: unknown) => {
  if (!(error instanceof Stop)) throw error;
  console.error(error.message);
  process.exit(1);
});
