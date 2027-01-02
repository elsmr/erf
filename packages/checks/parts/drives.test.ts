// A USB drive that Ann also uses on her laptop: with files for two apps, and another one for the backups. Both get pulled out
// while they are written on, and are ejected; and the box starts without the first. After a change to drives.nix, folders.nix or drives.ts. The box's own kernel plays
// the drives (usb.ts). Needs a box that checks/01 has been on.
import { expect, setDefaultTimeout, test } from "bun:test";
import type { Drive, SharedFolder } from "@erf/contract/request.ts";
import { onBox, restart, until } from "../box.ts";
import { claims } from "../person.ts";
import { makesDrive, onComputer, plugsIn, pullsOut } from "../usb.ts";

setDefaultTimeout(240_000);
type App = "camera" | "frame" | "player";
const APPS: App[] = ["camera", "frame", "player"];
const ON_IT: App[] = ["camera", "frame"];

// The camera runs as most apps with films do, and the frame as root in its containers. The player has nothing on the drive.
await onBox(`port=9981; for app in ${APPS.join(" ")}; do write_app /etc/nixos/apps/$app $port $(image busybox) "exec httpd -f -p $port -h /etc"; port=$((port + 1)); done
  sed -i 's/restart:/user: "1000:1000"\\n    restart:/' /etc/nixos/apps/camera/compose.yml; switch`);
const ann = await claims("Ann");

const done = () => onBox("settled");
/** In one go, or the box makes a change for each. */
async function atOnce(asks: () => Promise<unknown>) {
  await onBox("settled; systemctl stop erf-apply.path");
  await asks();
  await onBox("systemctl start erf-apply.path; settled");
}
const drives = () => ann.sees("drives") as Promise<Drive[]>;
const folders = () => ann.sees("folders") as Promise<SharedFolder[]>;
const app = async (name: App) => (await ann.seesBox()).apps[name]!;
const inApp = (name: App, script: string) => onBox(`in_app ${name} sh -c '${script}'`);
const works = (name: App) => until(`${name} works`, async () => {
  const { healthy, running, failure, waitsForDrives } = await app(name);
  expect(failure, name).toBeNull();
  // The dashboard still says so for ten seconds after the app last answered, also when it has to start again since.
  return running && healthy && !waitsForDrives && (await onBox(`curl -s -m 5 -o /dev/null localhost:${9981 + APPS.indexOf(name)} && echo yes || echo no`)) === "yes";
});
const usbDisks = () => onBox("lsblk -rno TRAN | grep -c usb || true");

const films = { uuid: "", drive: "", folder: "", before: "" };
const theDrive = async () => (await drives()).find(({ id }) => id === films.drive);
/** Of what was on it from the start: what is in it, whose it is, and when it changed. */
const OLD = `{ find . -path './System Volume*' -prune -o ! -path . ! -path ./Films ! -path './Films/new*' -printf '%p %U:%G %m %s %T@\\n' | sort; find Films/Kids Films/heat notes.txt -type f | sort | xargs -d '\\n' sha256sum; }`;
const onTheBox = () => onBox(`cd /mnt/drives/${films.drive}; ${OLD}`);
const nothingLeft = () =>
  // What it prints, not how it ends: that is an error too when a process goes meanwhile, whatever it found.
  onBox(`[ -z "$(grep -hE '/mnt/drives/${films.drive}|/data/given/(camera|frame)/' /proc/[0-9]*/mountinfo 2> /dev/null || true)" ] || fail "it is still mounted"
    [ -z "$(ls -A /mnt/drives/${films.drive} 2> /dev/null)" ] || fail "something was written where the drive was"`);
/** For as long as the drive is there. */
const cameraWrites = () => onBox(`rm -f /mnt/drives/${films.drive}/Films/new[0-4]
  d camera exec -d camera-web-1 sh -c 'n=0; while :; do n=$((n + 1)); head -c 20000000 /dev/zero > /data/new$((n % 5)) || exit; done'
  until_true [ -s /mnt/drives/${films.drive}/Films/new2 ]`);
/** How many of the two really run: for the dashboard an app that waits counts as stopped, whatever it does. */
const serving = async () => Number(await onBox("pgrep -fc 'httpd -f -p 998[12]' || true"));
async function theyWait() {
  for (const name of ON_IT) {
    await until(`${name} waits for it`, async () => (await app(name)).waitsForDrives);
    expect(await app(name)).toMatchObject({ enabled: true, running: false, failure: null, waitsForDrives: [{ id: films.drive, name: "Arjan extra" }] });
  }
  await until("both have stopped", async () => (await serving()) === 0, 60);
  await until("nothing has it any more", async () => (await nothingLeft(), true), 60);
}

test("Ann plugs in a drive that she used on her laptop: the box offers the part with files, and nothing of its own", async () => {
  expect(await ann.sees("backups/disks")).toEqual([]);
  films.uuid = await makesDrive("films");
  expect(await onBox("lsblk -rno LABEL,FSTYPE | grep EFI"), "control: it has a part that only starts computers").toBe("EFI vfat");
  expect(await ann.sees("backups/disks")).toMatchObject([{ disk: films.uuid, label: "films" }]);
  await pullsOut();
  expect(await ann.sees("backups/disks")).toEqual([]);
  films.before = await onComputer("films", `mkdir -p Films/Kids; echo up > Films/Kids/up; echo heat > Films/heat; echo mine > notes.txt
    head -c 5000000 /dev/urandom > "Films/Kids/Amélie été.mkv"; ${OLD}`);
  await plugsIn("films");
  await until("both parts of it are in the list", async () => {
    const troubles = (await drives()).filter((one) => one.model?.startsWith("File")).map(({ trouble = "fine" }) => trouble);
    return troubles.toSorted().join() === "fine,starts-computers";
  });
});

test("Ann gives the films on it to two apps: one changes them, the other only reads a part", async () => {
  await atOnce(async () => {
    for (const name of APPS) await ann.does(`apps/${name}/install`);
    films.drive = (await ann.does("drives/add", { uuid: films.uuid, name: "Arjan extra" })).id;
  });
  const drive = await until("the drive is there", async () => {
    const found = await theDrive();
    expect(found?.failure).toBeNull();
    return found?.state === "here" && found.free !== undefined && found;
  });
  expect(drive).toMatchObject({ name: "Arjan extra", uuid: films.uuid, format: "exfat", folders: [], inside: ["Films"] });
  expect(drive.isReadOnly).toBeUndefined();
  expect((await ann.ask("drives/add", { uuid: films.uuid, name: "Again" })).status, "twice").toBe(409);
  expect(await ann.sees("backups/disks"), "not for the backups too").toEqual([]);

  films.folder = (await ann.does("folders/add", { name: "Films", kind: "media", drive: films.drive, path: "Films" })).id;
  await done();
  expect(await folders()).toMatchObject([{ name: "Films", failure: null, on: { drive: films.drive, path: "Films", isHere: true } }]);
  await ann.confirms();
  await atOnce(async () => {
    await ann.does("apps/camera/folders", { data: { use: films.folder, can: "change" } });
    await ann.does("apps/frame/folders", { data: { use: `${films.folder}/Kids`, can: "read" } });
  });
  for (const name of APPS) await works(name);
  expect(await inApp("frame", "cat /data/up")).toBe("up");
  expect(await inApp("frame", "echo x > /data/x || echo refused"), "it can only read").toBe("refused");
  expect(await inApp("camera", "echo x > /data/newest; stat -c %u /data/newest /data/heat"), "both are its own").toBe("1000\n1000");
  expect(await onTheBox()).toBe(films.before);
  // What Linux still has in memory is lost with a drive that is pulled out.
  await onBox("sync");
});

test("Ann pulls it out while the camera writes on it: both apps wait for it, and the rest goes on", async () => {
  const startOfPlayer = () => onBox("d player inspect -f '{{.State.StartedAt}}' player-web-1");
  const started = await startOfPlayer();
  expect(await serving(), "control").toBe(2);
  await cameraWrites();
  await pullsOut();
  await theyWait();
  expect(await theDrive()).toMatchObject({ state: "away" });
  expect(await startOfPlayer(), "the other app goes on").toBe(started);
  await nothingLeft();
  expect(await onBox("systemctl --failed --no-legend")).toBe("");
});

test("Ann plugs it in again: both go on, with every file as it was", async () => {
  await plugsIn("films");
  for (const name of ON_IT) await works(name);
  expect(await onTheBox()).toBe(films.before);
  expect(await inApp("camera", "cat /data/newest")).toBe("x");
});

test("Ann ejects it while the camera writes on it, and gets it back without a repair", async () => {
  await cameraWrites();
  expect(await ann.ask(`drives/${films.uuid}/eject`, {})).toMatchObject({ status: 200, body: {} });
  expect(await usbDisks(), "Linux let it go").toBe("0");
  expect(await onBox("dmesg | tail -n 20 | grep -c 'Stopping disk' || true"), "it stopped turning").toBe("1");
  expect(await theDrive()).toMatchObject({ state: "ejected" });
  await theyWait();
  const back = await onBox("date +%s");
  await ann.does(`drives/${films.uuid}/back`);
  for (const name of ON_IT) await works(name);
  expect(await onBox(`journalctl -q -u 'mnt-drives-*' --since=@${back} -o cat`), "it was put away properly, so there is nothing to repair").not.toMatch(/recover|repair|dirty|fix/i);
  await ann.does(`drives/${films.uuid}/eject`);
  await pullsOut();
  expect(await onComputer("films", OLD), "on her laptop too").toBe(films.before);
});

test("Ann restarts the box without the drive: both apps wait, and go on with their files once it is back", async () => {
  await restart();
  await works("player");
  await theyWait();
  /** Its Docker starts its containers by itself. */
  const hasStarted = async (name: App) => (await onBox(`for unit in erf-app-${name}.service user@$(id -u erf-${name}).service; do systemctl show -P ActiveEnterTimestampMonotonic $unit; done`)).split("\n").map((time) => time !== "0");
  await until("control: that of the player has", async () => (await hasStarted("player")).every(Boolean), 60);
  for (const name of ON_IT) expect(await hasStarted(name), `${name}, also not for a moment`).toEqual([false, false]);
  await plugsIn("films");
  for (const name of ON_IT) await works(name);
  expect(await serving()).toBe(2);
  expect(await inApp("frame", "cat /data/up")).toBe("up");
  expect(await inApp("camera", "cat /data/newest")).toBe("x");
  expect(await onTheBox()).toBe(films.before);
  await ann.does(`drives/${films.uuid}/eject`);
  await pullsOut();
});

test("Ann has her backups on another drive: not ejected while one is made, and they go on after it was pulled out", async () => {
  const disk = await makesDrive("backups");
  await ann.confirms();
  await ann.does("backups/places/usb/save", { place: { kind: "disk", disk } });
  const setup = await until("the place is set up", async () => {
    const { setup } = await ann.seesBackups();
    return setup?.name === "usb" && ["done", "failed"].includes(setup.state) && setup;
  });
  expect(setup).toMatchObject({ state: "done", warning: null });
  const drive = async () => (await drives()).find(({ uuid }) => uuid === disk);
  expect(await drive()).toMatchObject({ state: "plugged", trouble: "backups", place: "usb" });
  const warnings = async () => {
    const { places, config } = await until("the backup is over", async () => {
      const now = await ann.seesBackups();
      return !now.running && now;
    });
    return { place: places.usb!.warning, config: config.warning };
  };
  const backsUp = async () => (await onBox("settled; systemctl start erf-backup || true"), warnings());

  await onBox(`settled; until_true eval '! systemctl is-active -q erf-backup erf-backup-config'
    head -c 50000000 /dev/urandom > /data/apps/player/data/much; systemctl start --no-block erf-backup
    until_true eval 'pgrep -f "restic.* backup" > /dev/null'; systemctl kill -s STOP erf-backup`);
  expect((await ann.ask(`drives/${disk}/eject`, {})).body.error).toContain("busy with the backups");
  expect(await drive()).toMatchObject({ state: "plugged" });
  await onBox("systemctl kill -s CONT erf-backup; systemctl start erf-backup");
  expect(await warnings(), "it was not cut off").toEqual({ place: null, config: null });

  await onBox("ls /mnt/backup-usb > /dev/null; echo x > /mnt/backup-usb/x; sync -f /mnt/backup-usb; echo y > /mnt/backup-usb/y");
  await pullsOut();
  expect((await backsUp()).place).toMatchObject({ code: "unplugged" });
  await plugsIn("backups");
  expect(await backsUp()).toEqual({ place: null, config: null });

  await ann.does(`drives/${disk}/eject`);
  expect(await drive()).toMatchObject({ state: "ejected", place: "usb" });
  expect(await usbDisks()).toBe("0");
  const own = await onBox("findmnt -no UUID /");
  expect((await ann.ask(`drives/${own}/eject`, {})).body.error, "the box's own disk").toContain("only a USB drive");
});
