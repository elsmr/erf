// What the checks of updates begin with, and look at. Their versions are made on the box, and told to erf-apply directly; how a
// box finds one by itself is in list.test.ts.
import { expect } from "bun:test";
import { join } from "node:path";
import type { ApplyStatus } from "@erf/contract/request.ts";
import { goesAway, onBox, onBoxSoon, putFile, until } from "../box.ts";
import { note, SERVE, writeNote } from "../notes.ts";
import { claims } from "../person.ts";
import { goTo, type Image, MADE, makeVersion, type More } from "../versions.ts";

export const APPLIED = { state: "applied" } as const;
export const undone = (reason: string) => ({ state: "reverted", reason }) as const;
export const CRASHES = "notes: the app keeps crashing";
export const NOT_STARTED = "the box didn't start with this version";

/** For the NixOS module of a version. */
export const OTHER_KERNEL = "boot.kernelPackages = lib.mkForce pkgs.linuxPackages_latest;";
export const CANT_START = 'boot.kernelParams = [ "rdinit=/nope" ];';
/** For `also` of a version: an app besides Notes. */
export const OTHER_APP = 'write_app $dir/apps/other 9992 $(image busybox) "exec httpd -f -p 9992 -h /etc"';

export const COPIES = "/data/.backup/before-update";
/** What Notes had before it was put back; there is only one after `anew`. */
export const ASIDE = "/data/.backup/replaced/notes-*";

/** How the last update went, once it is over; also when the box restarts for it, however often. */
export async function ended() {
  await until("the update is over", async () => (await onBoxSoon('[ -e /var/lib/erf/inflight.json ] || [ -e /var/lib/erf/update ] || [ -n "$(ls /run/erf/requests)" ] || echo yes')) === "yes", 900);
  return JSON.parse(await onBox('cat "$(ls -t /var/lib/erf/apply/update-*.json | sed -n 1p)"')) as ApplyStatus;
}
export async function goes(version: string) {
  await onBox(goTo(version));
  return ended();
}

/** What a change became that is handed to erf-apply as the dashboard does it. */
export const statusOf = async (id: string) => JSON.parse(await onBox(`cat /var/lib/erf/apply/${id}.json`)) as ApplyStatus;
export const isApplied = (id: string) => until(`${id} is applied`, async () => (await statusOf(id)).state === "applied");
export const hands = (id: string, request: object) =>
  onBox(`runuser -u erf -- sh -c "cat > /run/erf/requests/.${id}; mv /run/erf/requests/.${id} /run/erf/requests/${id}.json" <<'END'\n${JSON.stringify(request)}\nEND`);
/** Makes that many new systems, without an app that notices. The last one is what `diskOfPlace` tells. */
export async function changesSettings(times: number) {
  for (const _ of Array(times)) {
    const id = `place-${Date.now()}`;
    await hands(id, { app: "backup:unused", place: { disk: `none-${Date.now()}` } });
    await isApplied(id);
    await onBox("settled");
  }
}
export const diskOfPlace = () => onBox("jq -r .backup.places.unused.disk /etc/nixos/state.json");

export const system = () => onBox("readlink -f /run/current-system");
export const versionNow = () => onBox("cat /etc/check-version");
/** The system that git says. */
export const built = () => onBox('nix build --no-link --print-out-paths "git+file:///etc/nixos?rev=$(git -C /etc/nixos rev-parse HEAD)#nixosConfigurations.box.config.system.build.toplevel" 2> /dev/null');
export const hasImage = async () =>
  (await onBox(`[ "$(d notes inspect -f "{{.Config.Image}}" notes-web-1)" != "$(jq -r .services.web.image "$(jq -r .apps.notes.compose /etc/erf/apply.json)/compose.json")" ] || echo yes`)) === "yes";
const PORTS = { notes: 9991, other: 9992, own: 9993, mine: 9993 };
/** Its service too: before that is through, Docker can have started the container of the version from before. */
export const answers = (app: keyof typeof PORTS) => onBox(`until_true systemctl is-active -q erf-app-${app}; until_true curl -s -m 5 -o /dev/null localhost:${PORTS[app]}`);

/** Ann, on that version, with a note in Notes. */
export async function begin(version: string, serve = SERVE, more: More = {}) {
  await makeVersion(version, "busybox", serve, more);
  expect(await goes(version)).toMatchObject(APPLIED);
  const ann = await claims("Ann");
  await ann.installs("notes");
  const last = { note: "" };

  async function writes(text: string) {
    await writeNote(text);
    last.note = text;
  }
  /** That version and nothing else: in git, now, at the next start, and in the app, with what Ann wrote last. */
  async function runs(version: string) {
    expect(await versionNow()).toBe(version);
    expect(await onBox("git -C /etc/nixos show HEAD:flake.lock | jq -r .nodes.erf.locked.url")).toMatch(new RegExp(`/(v${version}/erf|${version})\\.tar\\.gz$`));
    expect(await onBox("git -C /etc/nixos diff --name-only HEAD"), "changes that are not in git").toBe("");
    const wanted = await built();
    expect(await system(), "what runs").toBe(wanted);
    expect(await onBox("readlink -f /nix/var/nix/profiles/system"), "what starts next time").toBe(wanted);
    await answers("notes");
    expect(await hasImage(), "Notes is of that version").toBe(true);
    expect(await note()).toBe(last.note);
    await until("the dashboard answers", ann.seesBox);
  }
  await writes("buy milk");
  await runs(version);
  return { ann, runs, writes };
}

/** github.mts instead of GitHub and Sigstore, for a box with a version that has LOOKS_HERE. */
export async function asGithub() {
  const PATHS = await onBox('nix build --no-link --print-out-paths nixpkgs#{bun,cosign,openssl.bin} | sed "s|$|/bin|" | paste -sd:');
  /** `env`: who signs, when it is not the release workflow. */
  const github = (command: string, env = "") => onBox(`PATH=$PATH:${PATHS}; ${env} bun --no-install ${MADE}/github.mts ${command}`);
  await putFile(`${MADE}/github.mts`, await Bun.file(join(import.meta.dirname, "github.mts")).text());
  await github(`make ${MADE}`);
  const LOOKS_HERE: More = {
    nix: `networking.hosts."127.0.0.1" = [ "raw.githubusercontent.com" "github.com" "release-assets.githubusercontent.com" ]; security.pki.certificateFiles = [ ./web.crt ];
    systemd.services.erf-updates = { path = lib.mkBefore [ "${MADE}" ]; environment.NODE_EXTRA_CA_CERTS = "${MADE}/web.crt"; };`,
    also: `cp ${MADE}/web.crt $dir/modules/`,
  };
  const serves = () =>
    onBox(`systemd-run -q --unit=check-github --collect -E PATH="$PATH:${PATHS}" bash -c 'exec bun --no-install ${MADE}/github.mts serve ${MADE}'
      until_true curl -s --cacert ${MADE}/web.crt -o /dev/null https://github.com`);
  return { PATHS, github, serves, LOOKS_HERE };
}

// --- apps that change their data ---

/** Its Notes changes its data each time that it starts. */
export const makeChanging = (version: string, image: Image, more: More = {}) =>
  makeVersion(version, image, `echo changed > /data/note; echo ${version} >> /data/starts; ${SERVE}`, { also: OTHER_APP, ...more });
export const isChanged = () => until("Notes changed its data", async () => (await note()) === "changed");

/** Ann, on version old, which only adds a line to a file in Notes, and with another app. */
export async function beginWithTwo() {
  const { ann, runs, writes } = await begin("old", `echo old >> /data/starts; ${SERVE}`, { also: OTHER_APP });
  await ann.installs("other");
  await onBox('in_app other sh -c "echo of the other > /data/note"; sync');

  /** Something that no copy has yet; and nothing is kept aside. */
  async function writesAnew() {
    await onBox(`settled; for dir in ${ASIDE}; do [ ! -e $dir ] || btrfs subvolume delete $dir > /dev/null; done`);
    await writes(`note-${Date.now()}`);
  }
  /** The version from before, with its data. */
  async function isBackWithData(reason: string) {
    const status = await ended();
    expect(status).toMatchObject(undone(reason));
    await until("the image is back, which the update removed", hasImage);
    await runs("old");
    await answers("other");
    expect(await onBox("in_app other cat /data/note")).toBe("of the other");
    expect(await onBox("ls -d /data/.backup/replaced/other-* 2> /dev/null || true"), "the data of the other app").toBe("");
    expect(await onBox(`ls -d ${COPIES}/${status.id} 2> /dev/null || true`), "the copies").toBe("");
    return status;
  }
  return { ann, runs, writes, writesAnew, isBackWithData };
}
/** What the new version made of the data. */
export const isKeptAside = async () => expect((await onBox(`cat ${ASIDE}/data/note`)).split("\n")).toContain("changed");

// --- starts ---

/** Whether the box works with what it started is decided a while after that. */
export const isJudged = () => until("the start is judged", async () => !(await onBox("systemctl list-jobs --no-legend")).includes("bless-boot"));
/** Restarts the box, which has to end on `system` without anyone's help. */
export async function goesBackTo(system: string, seconds = 240) {
  await goesAway("on_box systemctl reboot > /dev/null 2>&1 < /dev/null || true");
  await until("the box has gone back", async () => (await onBoxSoon("readlink -f /run/booted-system")) === system, seconds);
  await isJudged();
  await onBox("systemctl start erf-apply");
}
/** The newest line of the start menu for it. At its end, after a +, how many tries it has left, until it has started well. */
export const lineOf = (system: string) => onBox(`cd /boot/loader/entries; basename "$(ls -t $(grep -l "init=${system}/" *.conf) | sed -n 1p)" .conf`);

/** Asks which kernel runs, the first one or another, and how often the box started since the last time that it was asked. */
export async function watchKernel() {
  const kernel = () => onBox("uname -r");
  const start = () => onBox("tr -d - < /proc/sys/kernel/random/boot_id");
  const first = await kernel();
  const last = { start: await start() };
  return async () => {
    expect(await onBox("readlink -f /run/booted-system/kernel"), "the kernel of its version").toBe(await onBox("readlink -f /run/current-system/kernel"));
    const starts = Number(await onBox(`journalctl --list-boots -o json | jq 'map(.boot_id) | length - 1 - index("${last.start}")'`));
    last.start = await start();
    return { kernel: (await kernel()) === first ? "old" : "new", starts };
  };
}

// --- power ---

export const resumed = async () => Number(await onBox('journalctl -b -u erf-apply -o cat | grep -c "resuming an interrupted apply" || true'));
