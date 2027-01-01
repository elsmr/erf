// Ann has a drive with files, from her laptop, that apps use. It gets pulled out while one writes, and is ejected; nothing that
// was on it changes. Needs a box that checks/01 has been on. 20 minutes.
import { expect, setDefaultTimeout, test } from "bun:test";
import type { Access, BoxInfo, Drive, SharedFolder } from "@erf/contract/request.ts";
import { onBox, restart, until } from "../box.ts";
import { claims } from "../person.ts";
import { breaks, type Format, makesDrive, mends, onComputer, plugsIn, plugsInUntil, plugsInWithCd, pullsOut, removesDrive } from "../usb.ts";

setDefaultTimeout(600_000);
type App = "camera" | "frame" | "player" | "shelf";

// The camera and the shelf run as another user than the frame, and as most apps with films do.
await onBox(`port=9981
  for app in camera frame player shelf; do write_app /etc/nixos/apps/$app $port $(image busybox) "exec httpd -f -p $port -h /etc"; port=$((port + 1)); done
  cd /etc/nixos/apps; sed -i 's/restart:/user: "1000:1000"\\n    restart:/' camera/compose.yml; sed -i 's/restart:/user: "33:33"\\n    restart:/' shelf/compose.yml
  sed -i 's/manifestVersion = 1/manifestVersion = 3/' shelf/app.toml; printf '[folders.media]\\nkind = "media"\\nmany = true\\n' >> shelf/app.toml; sed -i 's|"./data:/data"|"./data:/data", "./media:/media"|' shelf/compose.yml
  switch`);
const ann = await claims("Ann");
for (const name of ["camera", "frame", "player", "shelf"]) await ann.installs(name);

const drives = () => ann.sees("drives") as Promise<Drive[]>;
const folders = () => ann.sees("folders") as Promise<SharedFolder[]>;
const app = async (name: App) => ((await ann.seesBox()) as BoxInfo).apps[name]!;
const inApp = (name: App, script: string) => onBox(`in_app ${name} sh -c '${script}'`);
const fails = (work: Promise<unknown>) => work.then(() => false, () => true);
const done = () => onBox("settled");
const works = (name: App) => until(`${name} works`, async () => {
  const { healthy, running, failure, waitsForDrives } = await app(name);
  expect(failure, name).toBeNull();
  return running && healthy && !waitsForDrives;
});
/** What the page says that an app has itself in a folder for any number of shared ones. */
const taken = async () => {
  await onBox("systemctl start erf-disk-usage");
  return (await ann.sees("apps/shelf")).sharing.folders.find(({ path }: { path: string }) => path === "media").taken;
};
const driveOf = async (id: string) => (await drives()).find((one) => one.id === id);

async function adds(uuid: string, name: string) {
  const { id } = await ann.does("drives/add", { uuid, name });
  await done();
  const drive = await until(`${name} is there`, async () => {
    const found = await driveOf(id);
    expect(found?.failure).toBeNull();
    return found?.state === "here" && found.free !== undefined && found;
  });
  return { id: id as string, drive };
}
async function shares(name: string, drive: string, path?: string) {
  const { id } = await ann.does("folders/add", { name, kind: "media", drive, path });
  return id as string;
}
async function gives(name: App, folder: string, access: Access | null) {
  if (access) await ann.confirms();
  await ann.does(`apps/${name}/folders`, { [folder]: access });
}
/** Of what was on it from the start: what is in it, whose it is, and when it changed. */
const OLD = `{ find . -path './System Volume*' -prune -o -path './lost+found' -prune -o ! -path . ! -path ./Films ! -path './New*' ! -path './Films/new*' -printf '%p %U:%G %m %s %T@\\n' | sort; find Films/Kids Films/heat notes.txt -type f | sort | xargs -d '\\n' sha256sum; }`;
const onTheBox = (id: string) => onBox(`cd /mnt/drives/${id}; ${OLD}`);
const nothingLeft = (id: string) =>
  onBox(`! grep -E '/mnt/drives/${id}|/data/given/(camera|frame|shelf)/' /proc/*/mountinfo 2> /dev/null || fail "it is still mounted"
    [ -z "$(ls -A /mnt/drives/${id} 2> /dev/null)" ] || fail "something was written where the drive was"`);
/** For as long as the drive is there. */
const writesOn = () => onBox(`d camera exec -d camera-web-1 sh -c 'n=0; while :; do n=$((n + 1)); head -c 20000000 /dev/zero > /data/new$((n % 5)) || exit; done'; sleep 3`);

for (const format of ["exfat", "ntfs", "ext4"] as Format[]) {
  test(`a drive with ${format}, from before erf to after it`, async () => {
    const uuid = await makesDrive(format, format, "1G");
    await pullsOut();
    await onComputer(format, `[ ${format} != ext4 ] || chown 1000:1000 .
      mkdir -p Films/Kids; echo up > Films/Kids/up; echo heat > Films/heat; echo mine > notes.txt; echo closed > Films/Kids/closed
      head -c 5000000 /dev/urandom > "Films/Kids/Amélie été.mkv"
      [ ${format} = exfat ] || { chown -R 1000:1000 Films notes.txt; chown 1001:1001 Films/Kids/closed; chmod 600 Films/Kids/closed; }`);
    const before = await onComputer(format, OLD);
    await plugsIn(format);

    await until("both parts of it are in the list", async () => {
      const troubles = (await drives()).filter((one) => one.model?.startsWith("File")).map(({ trouble = "fine" }) => trouble);
      return troubles.toSorted().join() === "fine,starts-computers";
    });
    const { id, drive } = await adds(uuid, "Arjan extra");
    expect(drive).toMatchObject({ name: "Arjan extra", uuid, format, folders: [], state: "here", inside: ["Films"] });
    expect(drive.isReadOnly).toBeUndefined();
    expect((await ann.ask("drives/add", { uuid, name: "Again" })).status, "twice").toBe(409);
    await ann.confirms();
    expect((await ann.ask("backups/places/usb/save", { place: { kind: "disk", disk: uuid } })).status).toBe(202);
    await until("the box doesn't take it for backups too", async () => (await ann.seesBackups()).setup?.state === "failed");
    expect(await ann.sees("backups/disks")).toEqual([]);

    const films = await shares("Films", id, "Films");
    const tooMuch = await shares("All of it", id);
    const recordings = await shares("Recordings", id, "New/Recordings");
    await done();
    expect((await folders()).find((one) => one.id === tooMuch), "Films was first").toMatchObject({ gone: "not-made" });
    expect((await driveOf(id))!.folders.map(({ name }) => name).toSorted()).toEqual(["Films", "Recordings"]);
    const mine = (await folders()).filter(({ gone }) => !gone).map(({ name, failure, on }) => ({ name, failure, on }));
    expect(mine.toSorted((a, b) => (a.name < b.name ? -1 : 1))).toEqual([
      { name: "Films", failure: null, on: { drive: id, name: "Arjan extra", path: "Films", isHere: true } },
      { name: "Recordings", failure: null, on: { drive: id, name: "Arjan extra", path: "New/Recordings", isHere: true } },
    ]);
    for (const path of [undefined, "Films/Kids", "films", "Films"]) expect((await ann.ask("folders/add", { name: "x", drive: id, path })).status, path).toBe(409);
    expect((await ann.ask("folders/add", { name: "x", drive: id, path: "../x" })).status).toBe(400);
    expect((await ann.ask(`drives/${id}/remove`, {})).body.error).toContain("first remove the shared folders on it");

    await ann.confirms();
    await inApp("shelf", "mkdir -p /media/Movies /media/Series; echo own > /media/Movies/own");
    await gives("shelf", "media/movies", { use: films, can: "read" });
    await done();
    expect((await app("shelf")).failure, "it has that itself").toMatchObject({ reason: 'the app has a "movies" of its own there; choose another name' });
    const both = await ann.ask("apps/shelf/folders", { media: { use: films, can: "read" }, "media/Old films": { use: films, can: "read" } });
    expect(both).toMatchObject({ status: 400, body: { error: '"media" can be one shared folder as a whole, or have some in it by name, but not both' } });
    expect((await ann.ask("apps/shelf/folders", { "media/a/b": { use: films, can: "read" } })).status).toBe(400);
    await gives("camera", "data", { use: films, can: "change" });
    await gives("frame", "data", { use: `${films}/Kids`, can: "read" });
    await gives("shelf", "media/Arjan extra", { use: recordings, can: "change" });
    await gives("shelf", "media/Old films", { use: films, can: "read" });
    await done();
    for (const name of ["camera", "frame", "shelf"] as App[]) await works(name);
    expect(await inApp("frame", "cat /data/up")).toBe("up");
    expect(await inApp("shelf", 'cat "/media/Old films/heat"; ls /media')).toBe("heat\nArjan extra\nMovies\nOld films\nSeries");
    expect((await ann.sees("apps/shelf")).sharing.folders.map(({ path, many }: { path: string; many?: true }) => [path, many ?? false])).toEqual([["data", false], ["media", true], ["media/Arjan extra", false], ["media/Old films", false]]);
    expect(await onBox(`cd /data/apps/shelf/media; find . -mindepth 1 | sort | paste -sd,`), "nothing of the drive is in what backups and sizes see").toBe("./Arjan extra,./Movies,./Movies/own,./Old films,./Series");
    expect(await taken(), "not what it was given").toEqual(["Movies", "Series"]);
    expect(await onTheBox(id)).toBe(before);

    await inApp("camera", "echo x > /data/newest; mkdir /data/newer; echo y > /data/newer/y; stat -c %u /data/newest /data/heat");
    await inApp("shelf", 'umask 077; echo mine > "/media/Arjan extra/mine"');
    expect(await inApp("shelf", 'cat "/media/Old films/newest" "/media/Old films/newer/y"')).toBe("x\ny");
    expect(await inApp("camera", "stat -c %u /data/newest /data/heat"), "both are its own").toBe("1000\n1000");
    expect(await fails(inApp("frame", "echo x > /data/x")), "it can only read").toBe(true);
    // The frame is root in its containers, which is nobody special on the drive.
    const closed = { camera: !(await fails(inApp("camera", "cat /data/Kids/closed"))), shelf: !(await fails(inApp("shelf", 'cat "/media/Old films/Kids/closed"'))), frame: !(await fails(inApp("frame", "cat /data/closed"))) };
    console.log(`${format}: who reads a file with mode 600 of someone else: ${JSON.stringify(closed)}`);

    // What Linux still has in memory is lost with a drive that is pulled out.
    await onBox("sync");
    const startOfPlayer = await onBox("d player inspect -f '{{.State.StartedAt}}' player-web-1");
    await writesOn();
    await pullsOut();
    for (const name of ["camera", "frame", "shelf"] as App[]) {
      await until(`${name} waits for it`, async () => (await app(name)).waitsForDrives);
      expect(await app(name)).toMatchObject({ enabled: true, running: false, failure: null, waitsForDrives: [{ id, name: "Arjan extra" }] });
    }
    await until("nothing has it any more", async () => (await nothingLeft(id), true), 60);
    expect(await driveOf(id)).toMatchObject({ state: "away" });
    expect((await ann.sees("backups")).running).toBe(false);
    await ann.confirms();
    await ann.does("folders/add", { name: "Meanwhile" });
    await ann.does("apps/frame/stop");
    await done();
    expect((await app("frame")).waitsForDrives, "it doesn't start by itself any more").toBeUndefined();
    const meanwhile = (await folders()).find(({ name }) => name === "Meanwhile")!;
    expect(meanwhile, "another change to the box").toMatchObject({ busy: null, failure: null });
    await ann.does(`folders/${meanwhile.id}/remove`, { understood: true });
    await done();
    expect(await onBox("d player inspect -f '{{.State.StartedAt}}' player-web-1"), "the other app goes on").toBe(startOfPlayer);
    await nothingLeft(id);
    expect(await onBox("systemctl --failed --no-legend")).toBe("");

    await plugsIn(format);
    for (const name of ["camera", "shelf"] as App[]) await works(name);
    expect(await app("frame"), "someone stopped it").toMatchObject({ running: false, failure: null });
    await ann.does("apps/frame/start");
    await works("frame");
    expect(await onTheBox(id), "after it was pulled out").toBe(before);

    await writesOn();
    const answer = await ann.ask(`drives/${uuid}/eject`, {});
    expect(answer).toMatchObject({ status: 200, body: {} });
    expect(await onBox("lsblk -rno TRAN | grep -c usb || true"), "Linux let it go").toBe("0");
    expect(await onBox("dmesg | tail -n 20 | grep -c 'Stopping disk' || true"), "it stopped turning").toBe("1");
    expect(await driveOf(id)).toMatchObject({ state: "ejected" });
    expect(await app("camera")).toMatchObject({ running: false, failure: null, waitsForDrives: [{ id, name: "Arjan extra" }] });
    await nothingLeft(id);
    const back = await onBox("date +%s");
    await ann.does(`drives/${uuid}/back`);
    for (const name of ["camera", "frame", "shelf"] as App[]) await works(name);
    expect(await onBox(`journalctl -q -u 'mnt-drives-*' --since=@${back} -o cat`), "it was put away properly, so there is nothing to repair").not.toMatch(/recover|repair|dirty|fix/i);

    await onBox(`mount -o remount,ro /mnt/drives/${id}; systemctl start erf-disk-usage`);
    expect(await driveOf(id)).toMatchObject({ isReadOnly: true });
    // Before the box is done with stopping its apps.
    await pullsOut();
    await plugsIn(format);
    await until("the box noticed", async () => (await app("camera")).waitsForDrives);
    for (const name of ["camera", "frame", "shelf"] as App[]) await works(name);
    expect(await onTheBox(id), "after it was out for a moment").toBe(before);

    await restart();
    for (const name of ["camera", "frame", "shelf"] as App[]) await until(`${name} waits for it from the start`, async () => (await app(name)).waitsForDrives);
    await works("player");
    await nothingLeft(id);
    expect((await ann.ask("apps/frame/folders", { data: { use: films, can: "read" } })).body.error).toBe('first plug in the drive "Arjan extra"');

    await plugsInUntil(format, `[ -e /run/erf-drives/here/${id} ]`);
    await until("they wait again, whatever was starting", async () => (await app("camera")).waitsForDrives && nothingLeft(id).then(() => true));

    await onComputer(format, "mv Films Renamed");
    await plugsIn(format);
    await until("it says what is missing", async () => (await app("camera")).failure?.reason.startsWith('there is no folder "Films" on the drive any more'));
    expect(await onBox(`ls /mnt/drives/${id} | grep -c Films || true; d camera ps -q 2> /dev/null || true`), "nothing took its place").toBe("0");
    await pullsOut();
    await onComputer(format, "mv Renamed Films");
    await plugsIn(format);
    for (const name of ["camera", "frame", "shelf"] as App[]) await works(name);

    // All of it can go as well with the drive lost, or broken.
    if (format !== "exfat") await pullsOut();
    if (format === "ext4") {
      await breaks(format);
      await plugsIn(format);
      await until("the box can't read it", async () => (await driveOf(id))?.state === "failed");
    }
    if (format !== "exfat") await until("they wait for it", async () => (await app("camera")).waitsForDrives && (await app("shelf")).waitsForDrives);
    await gives("camera", "data", null);
    await done();
    await works("camera");
    await inApp("camera", "echo own > /data/own");
    if (format !== "exfat") expect(await app("frame"), "another one still waits").toMatchObject({ running: false, waitsForDrives: [{ id, name: "Arjan extra" }] });
    await gives("frame", "data", null);
    await gives("shelf", "media/Arjan extra", null);
    await done();
    expect(await taken(), "also while the app is stopped for the other one").toEqual(["Movies", "Series"]);
    await gives("shelf", "media/Old films", null);
    await done();
    for (const name of ["camera", "frame", "shelf"] as App[]) await works(name);
    expect(await inApp("shelf", "ls /media"), "no empty folder that looks as if the films are gone").toBe("Movies\nSeries");
    if (format === "exfat") {
      await gives("shelf", "media", { use: films, can: "read" });
      await done();
      await works("shelf");
      expect(await inApp("shelf", "cat /media/heat"), "all of it from one shared folder, as before there was \"many\"").toBe("heat");
      await gives("shelf", "media", null);
      await done();
      await works("shelf");
      expect(await inApp("shelf", "cat /media/Movies/own")).toBe("own");
    }
    expect(await onBox("erf folders remove Recordings"), "nothing is lost, so it doesn't ask").toContain("still on the drive Arjan extra");
    await ann.does(`folders/${films}/remove`);
    await ann.does(`drives/${id}/remove`).catch(() => undefined);
    await done();
    if (await driveOf(id)) await ann.does(`drives/${id}/remove`);
    await done();
    expect((await folders()).filter(({ gone }) => !gone)).toEqual([]);
    expect((await drives()).map(({ id }) => id)).not.toContain(id);
    expect(await onBox("journalctl -q -b -u erf-disk-usage _TRANSPORT=stdout -o cat"), "no errors").toBe("");
    await onBox(`! mountpoint -q /mnt/drives/${id}; [ -z "$(ls /data/folders)" ]`);
    if (format !== "ntfs") await pullsOut();
    if (format === "ext4") await mends(format);
    expect(await onComputer(format, OLD), "all as it was").toBe(before);
    expect(await onComputer(format, "cat New/Recordings/mine Films/newer/y")).toBe("mine\ny");
    await removesDrive(format);
  });
}

test("a drive with the backups on it is ejected, but not while one is made; and the box's own disk never", async () => {
  const uuid = await makesDrive("backups", "exfat", "1G");
  await ann.confirms();
  await ann.does("backups/places/usb/save", { place: { kind: "disk", disk: uuid } });
  await until("the place is set up", async () => (await ann.seesBackups()).setup?.state === "done");
  const drive = async () => (await drives()).find((one) => one.uuid === uuid);
  expect(await drive()).toMatchObject({ state: "plugged", trouble: "backups", place: "usb" });
  expect((await ann.ask("drives/add", { uuid, name: "Films" })).status).toBe(409);

  const places = async () => (await ann.seesBackups()).places.usb!;
  await onBox(`settled; until_true eval '! systemctl is-active -q erf-backup erf-backup-config'
    head -c 200000000 /dev/urandom > /data/apps/player/data/much; systemctl start --no-block erf-backup
    until_true eval 'pgrep -f "restic.* backup" > /dev/null'; systemctl kill -s STOP erf-backup`);
  expect((await ann.ask(`drives/${uuid}/eject`, {})).body.error).toContain("busy with the backups");
  expect(await drive()).toMatchObject({ state: "plugged" });
  await onBox("systemctl kill -s CONT erf-backup; systemctl start erf-backup");
  expect((await places()).warning, "it was not cut off").toBeNull();

  await ann.does(`drives/${uuid}/eject`);
  expect(await drive()).toMatchObject({ state: "ejected", place: "usb" });
  expect(await onBox("lsblk -rno TRAN | grep -c usb || true")).toBe("0");
  await onBox("systemctl start erf-backup || true");
  expect((await places()).warning).toMatchObject({ code: "unplugged" });
  await ann.does(`drives/${uuid}/back`);
  await onBox("systemctl start erf-backup");
  expect((await places()).warning).toBeNull();

  const own = await onBox("findmnt -no UUID /");
  expect((await ann.ask(`drives/${own}/eject`, {})).body.error).toContain("only a USB drive");
  expect((await drives()).some((one) => one.uuid === own)).toBe(false);
  await ann.confirms();
  await ann.does("backups/places/usb/remove", { understood: true });
  await done();

  await pullsOut();
  await plugsInWithCd("backups");
  const ofUsb = async () => (await drives()).filter(({ model }) => model?.startsWith("File")).map(({ uuid, state, trouble }) => (uuid === null ? "?" : trouble ?? state)).sort().join();
  await until("only the parts of the drive are in the list", async () => (await ofUsb()) === "plugged,starts-computers");
  await ann.does(`drives/${uuid}/eject`);
  expect(await ofUsb(), "its CD is still there").toBe("ejected");
  await ann.does(`drives/${uuid}/back`);
  expect(await ofUsb()).toBe("plugged,starts-computers");
  await ann.does(`drives/${uuid}/eject`);
  await pullsOut();
  const other = await makesDrive("other", "exfat", "1G");
  await until("only the other one is there", async () => (await drives()).some((one) => one.uuid === other) && !(await drive()));
  for (const name of ["other", "backups"]) await removesDrive(name);
});
