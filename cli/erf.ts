#!/usr/bin/env bun
// Sets up and looks after boxes from the admin's computer. Every box has a directory in the fleet repo; the box itself
// runs from its own copy in /etc/nixos.

import { spawnSync, type SpawnSyncOptions } from "node:child_process";
import * as fs from "node:fs";
import { lookup } from "node:dns/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const USAGE = `erf new <box> [--apps a,b]              add a box to the fleet
erf iso [--system aarch64-linux]        build the installer for a USB stick
erf install <box> --target <host>       ERASE the machine running the installer and install the box on it
erf check <box>                         is it reachable, are its apps up
erf pull <box>                          copy the box's apps (state.json) into the fleet
erf deploy <box>                        apply the fleet's configuration on the box
erf claim <box>                         a code that connects one phone or computer to the dashboard, within an hour
erf handover <box>                      ERASE what the apps stored while testing and disconnect everyone, to give the
                                        box to someone else; they start with a code that works for 30 days

A box is found as <box>.internal where the network knows that name, else as <box>.local. check, pull, deploy, claim
and handover take --target too, for when neither works. A target is <host[:port]>.`;

const HOME = homedir();
const ERF = resolve(import.meta.dirname, "..");
const FLEET = process.env.ERF_FLEET ?? join(HOME, "projects/github/elsmr/erf-fleet");
const KEY = process.env.ERF_KEY ?? join(HOME, ".ssh/erf_admin");
const SECRETS = process.env.ERF_SECRETS ?? join(HOME, ".config/erf/secrets");
const KNOWN_HOSTS = join(FLEET, "known_hosts");
const NO_DISK = "/dev/disk/by-id/CHANGE-ME";
// What modules/disk.nix takes for the system, and some room for data.
const MIN_DISK = 80e9;
// Longer than a deploy waits for the box to be well. checks/13 does not have the time.
const UNDO_MINUTES = Number(process.env.ERF_UNDO_MINUTES ?? 10);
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
  disks: { device: string; destroy: boolean }[];
  secrets: Record<string, { enable: boolean; secret: string | null }>;
};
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

function confirm(question: string, answer: string) {
  console.log(question);
  if (ask(`Type ${answer} to continue:`) !== answer) stop("nothing was changed");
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

/** What makes up a box, without files git ignores. */
const filesOf = (dir: string) =>
  git(dir, "ls-files", "-z", "--cached", "--others", "--exclude-standard")
    .split("\0")
    .filter((file) => file && fs.existsSync(join(dir, file)));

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
  console.log(`${file} (${git(ERF, "describe", "--always", "--dirty")})
Write it to a USB stick with balenaEtcher, or find the stick with \`diskutil list external\` and then (this erases it):
  diskutil unmountDisk /dev/diskN && sudo dd if=${file} of=/dev/rdiskN bs=4m && diskutil eject /dev/diskN`);
}

// --- install ---

const allOf = (block: Block): Block[] => [block, ...(block.children ?? []).flatMap(allOf)];

function describe(disk: Block) {
  const holds = allOf(disk).flatMap(({ fstype, label }) => (fstype ? [label ? `${fstype} "${label}"` : fstype] : []));
  const contents = holds.length > 0 ? `holds ${holds.join(", ")}` : disk.children ? "has partitions" : "looks empty";
  return `${disk.model?.trim() || "unknown model"}, ${Math.round(disk.size / 1e9)} GB${disk.tran === "usb" ? ", USB" : ""}, ${contents}`;
}

/** What disko and the box will really use, whichever way host.nix says it. Fails when the configuration does not evaluate. */
const planOf = (dir: string): Plan & { system: string } =>
  JSON.parse(
    nix(["eval", "--json", `path:${dir}#nixosConfigurations.box.config`, "--apply", `config: {
      disks = map (disk: { inherit (disk) device destroy; }) (builtins.attrValues config.disko.devices.disk);
      secrets = builtins.mapAttrs (_: app: { inherit (app) enable; secret = app.login.secret or null; }) config.erf.apps;
      system = config.system.build.toplevel.drvPath;
    }`]),
  );

/** The tokens of every app that needs one: the family can install the app later, without the admin. */
const tokensFor = ({ secrets }: Plan) =>
  Object.entries(secrets).flatMap(([app, { enable, secret }]) => {
    if (!secret) return [];
    const file = join(SECRETS, secret);
    if (fs.existsSync(file)) return [{ name: secret, value: fs.readFileSync(file) }];
    if (enable) stop(`${app} needs a token in ${file}`);
    console.log(`note: no token in ${file}, so ${app} cannot be installed on this box`);
    return [];
  });

function install(box: string, target: Target) {
  const dir = dirOf(box);
  // Not through a symlink, which Nix refuses. Nothing secret ends up here.
  const work = fs.mkdtempSync(join(fs.realpathSync(tmpdir()), "erf-install-"));
  try {
    installFrom(work, box, dir, target);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
  commitFleet(`${box}: installed`, dir, KNOWN_HOSTS);
}

function installFrom(work: string, box: string, dir: string, target: Target) {
  // The installer has a new key on every boot: whatever answers first is what we stay with, and the admin can compare it.
  const installerKey = join(work, "known_hosts");
  const options = sshOptions(target, [`UserKnownHostsFile=${installerKey}`, "StrictHostKeyChecking=accept-new"]);
  const onInstaller = (script: string, input?: Buffer) =>
    must("ssh", [...options, `root@${target.host}`, script], input ? { input, stdio: ["pipe", "pipe", "inherit"] } : {});

  if (!/^VARIANT_ID="?installer"?$/m.test(onInstaller("cat /etc/os-release"))) {
    stop(`${target.host} does not run the installer; not touching it`);
  }
  const fingerprint = must("ssh-keygen", ["-lf", installerKey]).split(" ")[1];
  fs.writeFileSync(join(dir, "facter.json"), `${onInstaller("nixos-facter")}\n`);
  console.log("Checking the configuration");
  nix(["flake", "lock", `path:${dir}`]);

  const { blockdevices } = JSON.parse(onInstaller("lsblk -bJ -o NAME,SIZE,MODEL,TYPE,TRAN,FSTYPE,LABEL")) as { blockdevices: Block[] };
  const stick = onInstaller("stick=$(findmnt -no SOURCE /iso) && lsblk -no PKNAME,NAME $stick | head -n 1").split(/\s+/);
  const disks = blockdevices.filter(({ name, type }) => type === "disk" && !/^(loop|zram|fd|sr)/.test(name) && !stick.includes(name));

  const chooseDisk = () => {
    const links = onInstaller("find /dev/disk/by-id -type l -printf '%f %l\\n'")
      .split("\n")
      .map((line) => line.split(" ") as [string, string])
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
    console.log(candidates.map(({ device, label }, i) => `${i + 1}. ${label}  ${device}`).join("\n"));
    return candidates[Number(ask("Which disk?")) - 1]?.device ?? stop("nothing was changed");
  };

  // A copy: what is shown below is what gets installed, whatever happens to the fleet meanwhile.
  const source = join(work, "box");
  const evaluate = () => {
    fs.rmSync(source, { recursive: true, force: true });
    fs.mkdirSync(source);
    must("tar", ["-x", "-C", source], { input: tar(dir, filesOf(dir)), stdio: ["pipe", "pipe", "inherit"] });
    return planOf(source);
  };
  const first = evaluate();
  const undecided = first.disks.some(({ device }) => device === NO_DISK);
  if (undecided) {
    const host = join(dir, "host.nix");
    fs.writeFileSync(host, replaceOnce(fs.readFileSync(host, "utf8"), NO_DISK, chooseDisk()));
  }
  const plan = undecided ? evaluate() : first;
  const tokens = tokensFor(plan);

  const lines = plan.disks.map(({ device, destroy }) => {
    const name = onInstaller(`readlink -f -- ${quote(device)}`).split("/").at(-1);
    const disk = disks.find((candidate) => candidate.name === name) ?? stop(`${device} from the configuration is not a disk in this machine`);
    return `  ${destroy ? "ERASES" : "Partitions, without erasing first,"} ${describe(disk)}\n    ${device}`;
  });
  if (lines.length === 0) stop("the configuration names no disk to install on");

  const stage = join(work, "stage");
  const nixos = join(stage, "etc/nixos");
  fs.cpSync(source, nixos, { recursive: true });
  // Their modes end up on the box's own directories.
  for (const path of ["", "etc", "etc/nixos"]) fs.chmodSync(join(stage, path), 0o755);
  // Not with this computer's git settings (signing, hooks), and nothing that keeps running in a directory about to go.
  const env = { ...ENV, GIT_CONFIG_GLOBAL: "/dev/null" };
  const identity = ["-c", "user.name=erf", "-c", "user.email=erf@localhost", "-c", "maintenance.auto=false"];
  for (const args of [["init", "-q", "-b", "master"], ["add", "-A"], ["commit", "-q", "-m", "box: install"]]) {
    must("git", ["-C", nixos, ...identity, ...args], { env });
  }

  confirm(
    `\nInstalling ${box} on ${target.host} (key ${fingerprint}, also on its screen):\n${lines.join("\n")}`,
    box,
  );

  // Without the kexec phase it can only install where the installer runs.
  nix(
    ["run", "--inputs-from", `path:${source}`, "nixpkgs#nixos-anywhere", "--", "--flake", `path:${source}#box`,
      "--target-host", `root@${target.host}`, "-p", target.port, "-i", KEY, "--build-on", "remote",
      "--extra-files", stage, "--phases", "disko,install"],
    { stdio: "inherit" },
  );

  // Straight to the new disk: the box's own key never leaves it, and tokens are not copied around on this computer.
  const publicKey = onInstaller(`set -e; mountpoint -q /mnt; cd /mnt; install -d -m 755 etc/ssh var/lib/erf; install -d -m 700 var/lib/erf/secrets
    rm -f etc/ssh/ssh_host_*; ssh-keygen -q -t ed25519 -N '' -C ${box} -f etc/ssh/ssh_host_ed25519_key; cat etc/ssh/ssh_host_ed25519_key.pub`);
  for (const { name, value } of tokens) onInstaller(`umask 077; cat > /mnt/var/lib/erf/secrets/${name}`, value);

  const known = fs.existsSync(KNOWN_HOSTS) ? fs.readFileSync(KNOWN_HOSTS, "utf8").split("\n").filter(Boolean) : [];
  const others = known.filter((line) => !line.startsWith(`${box}.local,`));
  fs.writeFileSync(KNOWN_HOSTS, `${[...others, `${box}.local,${box}.internal ${publicKey.split(" ").slice(0, 2).join(" ")}`].join("\n")}\n`);
  onInstaller("sync; systemctl --no-block reboot");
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
  // The rest needs a paired device, or root.
  const { ok, out } = onBox(box, target, "curl -sf -m 10 --unix-socket /run/erf-dashboard/admin.sock http://localhost/api/apps", quiet);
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

/**
 * Runs the new system before making it the one that boots. Until then a timer on the box undoes it, so a configuration
 * that cuts the box off goes away without anyone near it.
 */
async function deploy(box: string, target: Target, direct: boolean) {
  const dir = dirOf(box);
  pull(box, target);
  nix(["flake", "lock", `path:${dir}`]);
  commitFleet(`${box}: deploy`, dir, ...(fs.existsSync(KNOWN_HOSTS) ? [KNOWN_HOSTS] : []));
  // The box cannot fetch the platform itself: its repo is private.
  nix(["flake", "archive", "--to", `ssh-ng://admin@${target.host}`, `path:${dir}`], {
    env: { ...nixEnv(), NIX_SSHOPTS: boxOptions(box, target).join(" ") },
    stdio: "inherit",
  });
  const files = filesOf(dir).filter((file) => file !== "state.json");
  const built = onBox(
    box,
    target,
    `cd /var/lib/erf
    [ ! -e inflight.json ] || { echo "the box is busy with an app" >&2; exit 1; }
    rm -rf deploy; git clone -q /etc/nixos deploy
    find deploy -mindepth 1 -maxdepth 1 ! -name .git ! -name state.json -exec rm -rf {} +
    tar -x --no-same-owner -C deploy; git -C deploy add -A
    ! git -C deploy diff --cached --quiet || { echo "nothing to deploy"; exit 0; }
    git -C deploy -c user.name=erf -c user.email=erf@localhost commit -qm "box: deploy"
    nix build --out-link deploy-system "git+file:///var/lib/erf/deploy#nixosConfigurations.box.config.system.build.toplevel"`,
    { input: tar(dir, files), stdio: ["pipe", "pipe", "inherit"] },
  );
  if (!built.ok) stop("nothing was changed on the box");
  if (built.out === "nothing to deploy") return console.log(built.out);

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
    sync; systemctl stop erf-deploy-undo.timer; rm -rf deploy deploy-system`,
  );
  if (kept.status === 3) return undo(box, target, direct, "an app was changed on the box at the same time, or this took too long; run erf deploy again");
  if (!kept.ok) return undo(box, target, direct, "the new configuration could not be kept");
  await check(box, target, direct, 60);
}

async function undo(box: string, target: Target, direct: boolean, reason: string) {
  const quiet: SpawnSyncOptions = { stdio: "ignore" };
  console.log(`${reason}. Going back to the previous configuration; if the box is cut off it does so itself, within ${UNDO_MINUTES} minutes`);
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

async function handover(box: string, target: Target, direct: boolean) {
  dirOf(box);
  const { ok, out } = onBox(box, target, "cd /data/apps; du -sh -- * 2>/dev/null || true");
  if (!ok) stop(`cannot reach ${box}`);
  confirm(`This disconnects every device from ${box} and ERASES everything its apps stored:\n${out || "(nothing)"}`, box);
  const wiped = onBox(
    box,
    target,
    `[ ! -e /var/lib/erf/inflight.json ]; mountpoint -q /data
    # The slice as well: a target does not wait for its containers, which may still write.
    systemctl stop 'erf-app-*.target' erf-app.slice || ! systemctl is-active -q erf-app.slice
    wiped=0; find /data/apps -mindepth 1 -delete || wiped=1
    systemctl show -p Wants --value multi-user.target | tr ' ' '\\n' | sed -n '/^erf-app-.*\\.target$/p' | xargs -r systemctl start
    exit $wiped`,
  );
  if (!wiped.ok) stop("could not erase everything; run it again");
  await check(box, target, direct, 300);
  const code = onBox(box, target, "erf-devices remove --all; erf-devices code 720");
  if (!code.ok) stop("could not disconnect the devices; run it again");
  console.log(`\nFor whoever gets the box:\n\n${code.out}`);
}

function claim(box: string, target: Target) {
  dirOf(box);
  const { ok, out } = onBox(box, target, "erf-devices code");
  if (!ok) stop(`could not get a code from ${box}`);
  console.log(out);
}

// --- command line ---

const parseTarget = (text: string): Target => {
  const [, host, port] = text.match(/^([a-zA-Z0-9][a-zA-Z0-9.-]*)(?::(\d+))?$/) ?? stop(`not a host name or IPv4 address: ${text}`);
  return { host: host!, port: port ?? "22" };
};

const nameOf = (box: string) =>
  lookup(`${box}.internal`).then(
    () => `${box}.internal`,
    () => `${box}.local`,
  );

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: { apps: { type: "string" }, target: { type: "string" }, system: { type: "string" } },
  });
  const [command, box = "", ...rest] = positionals;
  if (rest.length > 0 || (command !== "iso" && !box)) stop(USAGE);
  if (command === "new") return create(box, values.apps?.split(",").filter(Boolean) ?? []);
  if (command === "iso") return iso(values.system ?? "x86_64-linux");
  const target = parseTarget(values.target ?? (await nameOf(box)));
  const direct = values.target === undefined;
  switch (command) {
    case "install":
      if (!values.target) stop("which machine? --target erf-installer.local, or its address");
      install(box, target);
      return console.log(`Installed. Once it has started: erf check ${box}, then erf claim ${box} to open its dashboard`);
    case "check":
      dirOf(box);
      return check(box, target, direct, 60);
    case "pull":
      return pull(box, target);
    case "deploy":
      return deploy(box, target, direct);
    case "claim":
      return claim(box, target);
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
