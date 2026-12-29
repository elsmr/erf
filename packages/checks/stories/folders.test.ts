// Ann has photos and films in shared folders. The photos are saved by themselves; she throws some away, deletes the whole
// folder, loses its disk and then the box, and gets them back each time, as they were. 8 minutes, so not for each pull request.
// Needs a box that checks/01 has been on. Backups of apps: the story backup, and packages/checks/backups.
import { expect, setDefaultTimeout, test } from "bun:test";
import type { Access, SharedFolder } from "@erf/contract/request.ts";
import { cutPowerDuring, onBox, until } from "../box.ts";
import { claims } from "../person.ts";
import { choosesPlace } from "./place.ts";

setDefaultTimeout(400_000);
type App = "camera" | "frame" | "player";
const CODE = "/var/lib/erf/secrets/recovery-code";
const REPORT = "/var/lib/erf/backup/data.json";
/** There from the moment that a restore moves things until it has seen that the apps work with them. */
const MOVING = "/var/lib/erf/backup/moving.json";
/** Of the shared folders. */
const id = { photos: "", films: "" };
const before = { state: "" };

await onBox(`port=9981
  for app in camera frame player; do write_app /etc/nixos/apps/$app $port $(image busybox) "exec httpd -f -p $port -h /etc"; port=$((port + 1)); done
  switch`);
const ann = await claims("Ann");

const sharedFolders = () => ann.sees("folders") as Promise<SharedFolder[]>;
const backupsOf = async (folder: keyof typeof id) => (await ann.seesBackups()).folders[id[folder]]!;
const app = async (name: App) => (await ann.seesBox()).apps[name]!;

async function shares(name: string, kind: SharedFolder["kind"]) {
  const added = await ann.does("folders/add", { name, kind });
  await until(`${name} is there`, async () => (await sharedFolders()).some((one) => one.id === added.id && one.name === name && one.busy === null));
  for (const one of await sharedFolders()) expect(one.failure, one.name).toBeNull();
  return added.id as string;
}
async function gives(name: App, use: string, can: Access["can"]) {
  await ann.confirms();
  await ann.does(`apps/${name}/folders`, { data: { use, can } });
  expect((await ann.app(name)).failure, name).toBeNull();
}
/** Chooses whether a shared folder is backed up. */
async function switches(folder: keyof typeof id, to: "on" | "off") {
  await ann.does(`backups/folders/${id[folder]}/${to}`, to === "off" ? { understood: true } : {});
  await until(`backups of ${folder} are ${to}`, async () => {
    const { busy, on } = await backupsOf(folder);
    return !busy && on === (to === "on");
  });
}
async function backsUp() {
  await onBox("settled");
  await until("no backup is running", async () => !(await ann.seesBackups()).running);
  await onBox("systemctl start erf-backup");
  return ann.seesBackups();
}
const restores = (what: string) => onBox(`erf-backup restore ${what} 2>&1`);

const fileIn = (name: App, path: string) => onBox(`in_app ${name} cat /data/${path}`);
const shows = (name: App, path: string, text: string) => until(`${name} shows ${path}`, async () => (await fileIn(name, path)) === text);
const bothShowPhotos = async () => {
  await shows("camera", "cat", "cat");
  await shows("frame", "2026/beach", "beach");
};
const containersOf = (name: App) => onBox(`d ${name} ps -q 2> /dev/null || true`);
const startOfPlayer = () => onBox("d player inspect -f '{{.State.StartedAt}}' player-web-1");
const isThere = async (path: string) => (await onBox(`[ -e ${path} ] && echo yes || echo no`)) === "yes";
/** All owners, rights and names, as it is on the disk. Not of the folder itself, whose date changes. */
const stateOfPhotos = () =>
  onBox(`getfacl=$(nix build --no-link --print-out-paths nixpkgs#acl.bin)/bin/getfacl; cd /data/folders/${id.photos}
    find . -mindepth 1 -printf "%p %U:%G %m %y %l\\n" | sort; $getfacl -Rnp --skip-base . | grep -v "^# file: .$"`);
const arePhotosAsBefore = async () => expect(await stateOfPhotos()).toBe(before.state);

const restic = (command: string) =>
  onBox(`AWS_ACCESS_KEY_ID=key AWS_SECRET_ACCESS_KEY=secret RESTIC_PASSWORD=$(cat ${CODE}) \
    $(nix build --no-link --print-out-paths nixpkgs#restic^out)/bin/restic -r s3:http://127.0.0.1:9024/box ${command}`);
const snapshots = async (tag: string) => JSON.parse(await restic(`snapshots --json --tag ${tag}`)) as { id: string }[];

test("Ann has photos that two apps use, and films", async () => {
  for (const name of ["camera", "frame", "player"]) await ann.installs(name);
  await onBox('in_app camera sh -c "echo mine > /data/own"');
  await choosesPlace(ann);
  id.photos = await shares("Photos", "data");
  id.films = await shares("Films", "media");
  await gives("camera", id.photos, "change");
  await onBox(`in_app camera sh -c 'cd /data; mkdir -p Kids/2026; echo beach > Kids/2026/beach; chmod 600 Kids/2026/beach
    echo cat > cat; chown 1234:1234 cat; ln cat cat-too; ln -s /etc/shadow link; mkfifo pipe'`);
  await gives("frame", `${id.photos}/Kids`, "read");
  await gives("player", id.films, "change");
  await onBox('in_app player sh -c "echo heat > /data/heat"');
  expect(await fileIn("frame", "2026/beach"), "control: the frame shows the photo").toBe("beach");
});

test("Ann finds the photos saved once, and the films not", async () => {
  await onBox(`d camera exec -d camera-web-1 sh -c 'i=0; while :; do i=$((i + 1)); echo $i > /data/count; done'`);
  const { apps, folders } = await backsUp();
  expect(folders[id.photos]).toMatchObject({ on: true, warning: null, backups: [expect.anything()] });
  expect(folders[id.films]).toMatchObject({ on: false, policy: "optional", warning: null, backups: [] });
  expect(await snapshots("shared")).toHaveLength(1);
  expect(apps.camera!.shared).toEqual([{ folder: "data", id: id.photos, inside: null, name: null }]);
  expect(apps.frame!.shared[0]!.inside).toBe("Kids");
  const own = (await restic("ls latest --tag app=camera")).split("\n").filter((path) => /beach|\/own/.test(path));
  expect(own, "only its own file").toEqual([expect.stringMatching(/\/own$/)]);
  const status = await onBox("erf-backup status");
  expect(status).toContain('not backed up  "Films"');
  expect(status).toContain("its data is not in there, but in Photos/Kids");
});

test("Ann chooses otherwise per folder, and hears what is not saved", async () => {
  const refused = await ann.ask(`backups/folders/${id.photos}/off`, {});
  expect([refused.status, JSON.stringify(refused.body)]).toEqual([409, expect.stringContaining("gone for good")]);
  await switches("photos", "off");
  expect((await backupsOf("photos")).warning).toMatchObject({ code: "off" });
  await switches("photos", "on");

  await onBox("erf folder backup Films on");
  expect((await backsUp()).folders[id.films]!.backups).toHaveLength(1);
  await onBox(`btrfs subvolume create /data/folders/${id.films}/special > /dev/null`);
  expect((await backsUp()).folders[id.films]!.warning).toMatchObject({ code: "incomplete" });
  await onBox(`btrfs subvolume delete /data/folders/${id.films}/special > /dev/null`);

  await onBox(`jq '.places[].backups[][].time -= 260000' ${REPORT} > /tmp/data.json; cp /tmp/data.json ${REPORT}`);
  expect((await backupsOf("photos")).warning).toMatchObject({ code: "old" });
  expect((await ann.seesBox()).notices!.map(({ kind }) => kind)).toContain("backup-late");
  await onBox("systemctl start erf-backup-check");
  expect((await ann.seesBackups()).places.away).toMatchObject({ checked: expect.any(Number), warning: null });
  expect((await snapshots(`folder=${id.photos}`)).length, "after the weekly check").toBeGreaterThanOrEqual(1);
});

test("Ann throws photos away by mistake, and gets the folder back", async () => {
  await onBox("d camera restart -t 1 camera-web-1 > /dev/null");
  await shows("camera", "cat", "cat");
  // With a path as long as it can be to be backed up, so longer than it can be once there is /data/.backup/restore before it.
  await onBox(`in_app camera rm -f /data/count
    in_app camera sh -c 'cd /data; mkdir x; echo far > x/f; long=$(printf "%0200d" 0); left=4073
      while [ $left -gt 201 ]; do mkdir n; mv x n/$long; mv n x; left=$((left - 201)); done; mkdir n; mv x n/$(printf "%0\${left}d" 0); mv n deep'`);
  await backsUp();
  before.state = await stateOfPhotos();
  expect(Number(await onBox(`cd /data/folders/${id.photos}; find deep | wc -L`)), "control: a long path").toBeGreaterThanOrEqual(4070);
  expect(before.state, "control: Kids is the box's own").toContain("524287:524287 1777");
  await onBox('in_app camera sh -c "rm -r /data/cat /data/Kids/2026; echo new > /data/new"');
  const start = await startOfPlayer();
  expect(await containersOf("camera"), "control: the camera runs").not.toBe("");

  const stopsCamera = async () => {
    // While the box still looks whether both work.
    await onBox(`looks() { [ -e ${MOVING} ] && [ ! -e /run/erf-backup-stopped/camera ]; }
      for _ in $(seq 2400); do ! looks || break; sleep 0.05; done; looks || fail "the box never looks whether they work"`);
    await ann.does("apps/camera/stop");
    return onBox(`for _ in $(seq 600); do [ ! -e /var/lib/erf/stopped/camera ] || break; sleep 0.05; done; [ -e /var/lib/erf/stopped/camera ] && [ -e ${MOVING} ] && echo in time || echo too late`);
  };
  const [, when] = await Promise.all([restores("folder:Photos"), stopsCamera()]);
  expect(when, "control: she stopped the camera before the restore was done").toBe("in time");
  await until("the camera is stopped, as she wanted", async () => (await containersOf("camera")) === "", 20);
  await ann.does("apps/camera/start");
  expect((await ann.app("camera")).failure).toBeNull();
  await arePhotosAsBefore();
  await bothShowPhotos();
  expect(await onBox("in_app camera stat -c %h /data/cat"), "two names of one file").toBe("2");
  expect(await startOfPlayer(), "the player runs on").toBe(start);
  expect(await onBox(`cat /data/.backup/replaced/folder:${id.photos}-*/new`), "what was there is kept").toBe("new");
  expect(await onBox("cat /data/apps/camera/data/own"), "the camera's own files").toBe("mine");
});

test("Ann deletes the films, and gets them back too", async () => {
  await ann.does("apps/player/folders", { data: null });
  await ann.app("player");
  await ann.confirms();
  const refused = await ann.ask(`folders/${id.films}/remove`, {});
  expect([refused.status, JSON.stringify(refused.body)]).toEqual([409, expect.stringContaining("Only what is in the backups by now stays")]);
  await ann.does(`folders/${id.films}/remove`, { understood: true });
  await until("the films are deleted", async () => (await sharedFolders()).every((one) => one.id !== id.films));
  await onBox("settled");
  expect(await isThere(`/data/folders/${id.films}`), "control: the films are gone").toBe(false);
  expect(await onBox("erf-backup list folders")).toMatch(new RegExp(`folder:${id.films} .*"Films"`));
  const { last } = await until("they are listed as deleted", async () => {
    const { deleted, folders } = await ann.seesBackups();
    return !folders[id.films] && deleted?.[id.films]?.name === "Films" && deleted[id.films];
  });
  await ann.does(`backups/folders/${id.films}/restore`, { place: last.place, backup: last.id });
  await until("the films are restored", async () => {
    const { deleted, folders } = await ann.seesBackups();
    return folders[id.films]?.restore?.state === "done" && Object.keys(deleted!).length === 0;
  });
  expect(await onBox(`cat /data/folders/${id.films}/heat`)).toBe("heat");
  expect((await sharedFolders()).find((one) => one.id === id.films)).toMatchObject({ name: "Films", kind: "media", uses: [] });
  await gives("player", id.films, "change");
  expect(await fileIn("player", "heat")).toBe("heat");
});

test("Ann loses power halfway: nothing is lost, and the next time it works", async () => {
  await onBox('in_app camera sh -c "echo newer > /data/newer"; sync');
  await ann.confirms();
  const { place, id: backup } = (await backupsOf("photos")).backups[0]!;
  await ann.does(`backups/folders/${id.photos}/restore`, { place, backup });
  await cutPowerDuring(`for _ in $(seq 6000); do [ -e /data/folders/${id.photos}/newer ] || break; sleep 0.01; done
    [ ! -e /data/folders/${id.photos}/newer ] || fail "the restore replaces nothing"
    sync; [ -e ${MOVING} ] || fail "control: it was done already"
    echo cue; sleep 60`);
  await shows("camera", "newer", "newer");
  await shows("frame", "2026/beach", "beach");
  expect(await isThere(MOVING), "still busy with it").toBe(false);
  await until("it says that it was cut off", async () => {
    const { restore } = await backupsOf("photos");
    return restore?.state === "failed" && restore.warning?.code === "cut-off";
  });

  await onBox("serves_place");
  await restores("folder:Photos");
  await shows("camera", "cat", "cat");
  await arePhotosAsBefore();
  await ann.confirms();
  await ann.does(`backups/folders/${id.photos}/put-back`);
  await until("what was there is put back", async () => {
    const { restore } = await backupsOf("photos");
    return restore?.state === "done" && restore.backup === null;
  });
  await shows("camera", "newer", "newer");
  await restores(`folder:${id.photos}`);
  await arePhotosAsBefore();
});

test("Ann loses the folder with its disk: the apps wait for it, and go on once it is back", async () => {
  await onBox(`systemctl stop erf-app-{camera,frame}.target user@499{81,82}
    btrfs subvolume delete /data/folders/${id.photos} > /dev/null
    systemctl start --no-block erf-app-{camera,frame}.target`);
  for (const name of ["camera", "frame"] as const) {
    await until(`${name} waits`, async () => {
      const { waitsFor, running } = await app(name);
      return !running && Bun.deepEquals(waitsFor, [id.photos]);
    });
  }
  expect(await isThere(`/data/folders/${id.photos}`), "an empty folder").toBe(false);
  expect((await backupsOf("photos")).waiting).toBe(true);
  expect((await ann.ask("apps/camera/start", {})).status, "without the photos").toBe(409);
  await restores("folder:Photos");
  await bothShowPhotos();
  for (const [name, info] of Object.entries((await ann.seesBox()).apps)) expect(info, name).not.toHaveProperty("waitsFor");
});

test("Ann has a new box, with the settings of the old one", async () => {
  await ann.confirms();
  const { code } = await ann.does("backup-code/show");
  await switches("films", "off");
  await onBox("settled");
  await restic(`forget ${(await snapshots(`folder=${id.films}`)).map((one) => one.id).join(" ")}`);
  expect(await snapshots(`folder=${id.films}`), "control: the films are not in the backups").toEqual([]);
  await backsUp();
  // Nothing may save the empty box as its newest settings.
  await onBox(`systemctl start erf-backup-config; systemctl stop erf-backup-config.path
    systemctl stop 'erf-app-*.target' 'user@[345]????.service'
    rm -rf /etc/nixos/.git /var/lib/erf/stopped/* /var/lib/erf/backup/* ${CODE} /var/cache/erf-backup
    for dir in /data/folders/* /data/apps/* /data/realms/* /data/.backup/replaced/*; do btrfs subvolume delete -R $dir > /dev/null; done
    rmdir /data/folders
    cd /etc/nixos; jq '{ version, apps: {}, backup }' state.json > /tmp/state.json; cp /tmp/state.json state.json
    git init -q; systemctl start erf-backup-config.path; switch; settled`);
  expect([await isThere(CODE), await isThere("/data/folders")], "control: a new box").toEqual([false, false]);
  const said = await onBox(`erf-backup restore-config <<< ${code} 2>&1`);
  expect(said).toMatch(new RegExp(`folder:${id.photos} "Photos"$`, "m"));
  expect(said).toContain(`folder:${id.films} "Films". It is not in the backups`);
  await onBox(`cd /etc/nixos; git pull -q --ff-only /var/lib/erf/deploy HEAD
    nixos-rebuild switch --flake /etc/nixos#box > /tmp/switch.log 2>&1 || { tail -n 30 /tmp/switch.log; fail "the switch failed"; }
    erf-backup finish-restore > /dev/null; settled`);
  await until("the camera is back", async () => (await app("camera")).enabled);
});

test("Ann has apps that wait for the photos, and say so", async () => {
  await until("both folders wait", async () => (await backupsOf("photos")).waiting && (await backupsOf("films")).waiting);
  expect(await ann.ask("apps/frame/start", {})).toMatchObject({ status: 409, body: { error: expect.stringContaining('waits until the files of "Photos" are back') } });
  expect((await ann.ask("apps/player/start", {})).status, "without its films").toBe(409);
  // Past the dashboard, and past erf-apply.
  await onBox(`runuser -u erf -- sh -c 'echo "{\\"app\\":\\"frame\\",\\"running\\":true}" > /run/erf/requests/check.json'
    until_true grep -qs '"failed"' /var/lib/erf/apply/check.json; settled
    rm -f /var/lib/erf/stopped/frame; ! systemctl start user@49982 2> /dev/null || fail "its Docker starts without the photos"
    touch /var/lib/erf/stopped/frame; systemctl reset-failed`);
  expect(await isThere(`/data/folders/${id.photos}`), "an empty folder").toBe(false);
  expect(await restores("camera")).toContain('camera has its data back, and waits until the files of "Photos"');
  expect(await containersOf("camera"), "it runs without the photos").toBe("");
  await restores("frame");
  await restores("player");
});

test("Ann gets the photos back on it, with who can do what, and goes on without the films", async () => {
  await restores("folder:Photos");
  await arePhotosAsBefore();
  await bothShowPhotos();
  await expect(onBox("in_app frame touch /data/2026/x"), "the frame only reads").rejects.toThrow("/data/2026/x: Read-only file system");
  await onBox('in_app camera sh -c "echo more > /data/more"');
  expect(await containersOf("player"), "it runs without its films").toBe("");
  await onBox("erf-backup start-empty folder:Films");
  expect(await until("the player runs", async () => ({ files: await onBox("in_app player ls /data") }))).toEqual({ files: "" });
  const { apps, folders } = await backsUp();
  for (const [name, { waiting }] of Object.entries({ ...apps, ...folders })) expect(waiting, name).toBe(false);
  expect(folders[id.photos]!.warning).toBeNull();
  expect(folders[id.photos]!.backups.length).toBeGreaterThan(1);
});
