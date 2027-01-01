// Drives with files for apps: what modules/drives.nix keeps about them, and what is plugged in.
import * as fs from "node:fs";
import { join } from "node:path";
import type { Drive, DriveSetting, DriveTrouble } from "@erf/contract/request.ts";
import { exec, readIfThere } from "./lib.ts";

const RUN = "/run/erf-drives";
/** By UUID, what was ejected: the host that Linux has to look at again to get it back is there for as long as it is plugged in. */
const EJECTED = join(RUN, "ejected");
/** "<id> <bytes free> <ro or rw>", of those that are here. Written with the use of the box's own disk, every minute. */
const ROOM = "/run/erf/drives";

/** `apps`: the drives that each waits for. `folders`: where the shared ones are that are on one, as "<its id>/<path>". */
type Drives = { dataDir: string; drives: Record<string, DriveSetting>; folders: Record<string, string>; apps: Record<string, string[]> };
// Read every time: switching to a new system replaces it. Missing on a box that has not switched to this version yet.
export const readDrives = (): Drives => readIfThere<Drives>("/etc/erf/drives.json") ?? { dataDir: "/data", drives: {}, folders: {}, apps: {} };
export const uuidsIn = ({ drives }: Pick<Drives, "drives">) => Object.values(drives).map(({ uuid }) => uuid);
export const folderOfDrive = (id: string) => `/mnt/drives/${id}`;
export const mountOfDrive = (id: string) => `mnt-drives-${id}.mount`;
/** Mounted, and apps can use it. */
export const isHere = (id: string) => fs.existsSync(join(RUN, "here", id));
/** Its Docker was started without the drive, for a download. */
export const runsWithout = (app: string) => fs.existsSync(join(RUN, "without", app));
export const cantMount = (id: string) => fs.existsSync(join(RUN, "failed", id));

// --- plugged in ---

type Block = {
  name: string;
  type: string;
  uuid: string | null;
  label: string | null;
  model: string | null;
  size: number;
  tran: string | null;
  fstype: string | null;
  parttype: string | null;
  mountpoints: (string | null)[];
  children?: Block[];
};
/** One partition, or a disk without any. `parent`: the disk, as `sda`. */
export type Plugged = Pick<Drive, "uuid" | "label" | "model" | "format"> & {
  size: number;
  parent: string;
  isUsb: boolean;
  isEfi: boolean;
  /** The box itself runs on that disk. */
  isOwn: boolean;
};

/** Of a small partition that only starts computers; Macs put one on each drive. */
const EFI = ["c12a7328-f81f-11d2-ba4b-00a0c93ec93b", "0xef"];
const mountsOf = ({ mountpoints, children = [] }: Block): (string | null)[] => [...mountpoints, ...children.flatMap(mountsOf)];

export async function plugged(): Promise<Plugged[]> {
  // Without NAME it doesn't say which partitions are on which disk.
  const { stdout } = await exec("lsblk", ["-bJ", "-o", "NAME,TYPE,UUID,LABEL,MODEL,SIZE,TRAN,FSTYPE,PARTTYPE,MOUNTPOINTS"]);
  const { blockdevices } = JSON.parse(stdout) as { blockdevices: Block[] };
  const own = ["/", "/boot", "/nix/store", "[SWAP]", readDrives().dataDir];
  // Not a card reader without a card, nor the small CD with programs that some drives say they have.
  return blockdevices.filter(({ type, size }) => type !== "rom" && size > 0).flatMap((disk) => {
    const isOwn = !disk.tran || mountsOf(disk).some((path) => path !== null && own.includes(path));
    return (disk.children ?? [disk]).map(({ uuid, label, size, fstype, parttype }) => ({
      uuid,
      label,
      model: disk.model?.trim() || null,
      size,
      format: fstype,
      parent: disk.name,
      isUsb: disk.tran === "usb",
      isEfi: EFI.includes(parttype ?? ""),
      isOwn,
    }));
  });
}

/** Those that mount.erf-drive repairs, and that apps can write in. */
const FORMATS = ["exfat", "ext4", "ntfs", "vfat"];
/** Why apps can't have their files on it. `taken`: the UUIDs of places for backups. */
export function troubleOf({ uuid, format, isUsb, isEfi, isOwn }: Plugged, all: Plugged[], taken: string[]): DriveTrouble | null {
  if (isEfi) return "starts-computers";
  if (!format) return "empty";
  if (!isUsb || isOwn) return "not-usb";
  if (!uuid || !FORMATS.includes(format)) return "format";
  if (taken.includes(uuid)) return "backups";
  return all.filter((one) => one.uuid === uuid).length > 1 ? "twins" : null;
}

/** For the user. */
export function troubleText(trouble: DriveTrouble | null, format: string | null) {
  const texts: Record<DriveTrouble, string> = {
    format: `the box can't use a drive with ${format}, only with exFAT, NTFS, FAT or ext4`,
    empty: "that drive has no file system. Format it on a computer first",
    "starts-computers": "that part of the drive only starts computers",
    "not-usb": "only a USB drive can be used",
    backups: "the backups are on that drive",
    twins: "there are two drives with the same number (UUID); unplug the other one",
  };
  return trouble && texts[trouble];
}

// --- ejected ---

export type Ejected = Pick<Plugged, "uuid" | "label" | "model" | "size" | "format"> & { host: string; /** Another drive can get a host of the same name. */ hostId: number };
export const hostPath = (host: string) => join("/sys/class/scsi_host", host);
export const hostIdOf = (host: string) => fs.statSync(hostPath(host), { throwIfNoEntry: false })?.ino;
export const isStillIn = ({ host, hostId }: Ejected) => hostIdOf(host) === hostId;
export const ejectedPath = (uuid: string) => join(EJECTED, `${uuid}.json`);
/** As long as it is still plugged in. */
export const ejected = (all: Plugged[]): Ejected[] =>
  (fs.existsSync(EJECTED) ? fs.readdirSync(EJECTED) : [])
    .flatMap((name) => readIfThere<Ejected>(join(EJECTED, name)) ?? [])
    .filter((one) => isStillIn(one) && !all.some(({ uuid }) => uuid === one.uuid));

export const roomOn = (): Record<string, { free: number; isReadOnly: boolean }> =>
  Object.fromEntries(
    (fs.existsSync(ROOM) ? fs.readFileSync(ROOM, "utf8").split("\n") : []).flatMap((line) => {
      const [id, free, rights] = line.split(" ");
      return id && isHere(id) ? [[id, { free: Number(free), isReadOnly: rights === "ro" }]] : [];
    }),
  );
