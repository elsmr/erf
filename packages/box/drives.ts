// Ejecting a drive, and getting it back without pulling it out. Root, for the dashboard: see erf-run in modules/apply.nix.
import * as fs from "node:fs";
import { dirname } from "node:path";
import { readConf } from "@erf/common/backup-api.ts";
import { type Ejected, ejectedPath, hostIdOf, hostPath, isStillIn, mountOfDrive, plugged, type Plugged, readDrives } from "@erf/common/drives.ts";
import { exec, readIfThere, run, wait, write } from "@erf/common/lib.ts";

const EFFORT = 60;
class Refused extends Error {}

/** With `isBackingUp`, something works with the backups, perhaps on this drive. */
async function eject(uuid: string, isBackingUp: boolean) {
  const all = await plugged();
  const found = all.find((one) => one.uuid === uuid);
  if (!found) throw new Refused("that drive is not plugged in");
  if (!found.isUsb || found.isOwn) throw new Refused("only a USB drive can be ejected");
  const parts = all.filter(({ parent }) => parent === found.parent);
  const isPart = (other: string | null) => parts.some((one) => one.uuid === other);

  const places = Object.values(readConf().places).filter(({ disk }) => isPart(disk));
  if (places.length > 0 && isBackingUp) throw new Refused("the box is busy with the backups; try again when that is done");
  for (const { mount } of places) if ((await run("mountpoint", "-q", mount!)).ok && !(await run("umount", mount!)).ok) throw new Refused("the backups on it are in use; try again later");

  const mounts = Object.entries(readDrives().drives).flatMap(([id, drive]) => (isPart(drive.uuid) ? [mountOfDrive(id)] : []));
  // That can be a repair, which has to be whole.
  for (const mount of mounts) if ((await exec("systemctl", ["show", "-P", "ActiveState", mount])).stdout.trim() === "activating") throw new Refused("the box is still checking that drive; try again when that is done");
  // The apps first: see erf-drive-<id> in modules/drives.nix.
  if (mounts.length > 0) await run("systemctl", "stop", ...mounts);
  try {
    if (await wait(async () => (isInUse(`/dev/${found.parent}`) ? "in use" : null), EFFORT)) throw new Refused("something on the box still uses it; try again, or switch the box off first");
    await switchOff(found.parent, parts);
  } catch (error) {
    if (mounts.length > 0) await run("systemctl", "start", "--no-block", ...mounts);
    throw error;
  }
}

/** Linux gives it to one at a time, and a file system keeps it until the last file is closed, also once nobody sees it any more. */
function isInUse(device: string) {
  try {
    fs.closeSync(fs.openSync(device, fs.constants.O_RDONLY | fs.constants.O_EXCL));
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EBUSY") return true;
    throw error;
  }
}

/** Linux then has the drive write out what it still has in its own memory, and stop turning. */
async function switchOff(disk: string, parts: Plugged[]) {
  const device = fs.realpathSync(`/sys/block/${disk}/device`);
  const host = /\/(host\d+)\//.exec(device)![1]!;
  for (const { uuid, label, model, size, format, isEfi } of parts) if (uuid && !isEfi) {
    fs.mkdirSync(dirname(ejectedPath(uuid)), { recursive: true });
    write(ejectedPath(uuid), { uuid, label, model, size, format, host, hostId: hostIdOf(host)! } satisfies Ejected);
  }
  // Without it, it only stops those inside a computer.
  for (const name of fs.readdirSync(`${device}/scsi_disk`)) fs.writeFileSync(`${device}/scsi_disk/${name}/manage_system_start_stop`, "1");
  fs.writeFileSync(`${device}/delete`, "1");
  if (await wait(async () => (fs.existsSync(`/sys/block/${disk}`) ? "there" : null), EFFORT)) throw new Refused("the drive does not stop; switch the box off first");
}

/** What is mounted then comes with the device: see modules/drives.nix. */
async function getBack(uuid: string) {
  const before = readIfThere<Ejected>(ejectedPath(uuid));
  if (!before || !isStillIn(before)) throw new Refused("that drive is not plugged in any more; plug it in again");
  fs.writeFileSync(`${hostPath(before.host)}/scan`, "- - -");
  const isBack = async () => (await plugged()).some((one) => one.uuid === uuid);
  if (await wait(async () => ((await isBack()) ? null : "away"), EFFORT)) throw new Refused("the drive does not come back; pull it out and plug it in again");
}

const [what, uuid = ""] = process.argv.slice(2);
// It becomes part of a path.
const work = !/^[A-Za-z0-9-]{4,40}$/.test(uuid) ? Promise.reject(new Refused("that is not a drive")) : what === "eject" ? eject(uuid, process.env.BACKING_UP === "1") : getBack(uuid);
const answer = await work.then(() => "done", (error: unknown) => {
  if (!(error instanceof Refused)) console.error(error);
  return error instanceof Refused ? error.message : "the box could not do that; its log says why";
});
console.log(`${what} ${uuid}: ${answer}`);
// The socket: what goes to stdout is in the journal.
fs.writeSync(0, answer);
