// A USB drive that is none: the box's own kernel plays one, from a file, and can have it pulled out.
import { onBox } from "./box.ts";

const DIR = "/var/lib/check-usb";
const LIB = `
load() { modprobe -d /run/booted-system/kernel-modules "$@"; }
disk() { lsblk -rno PATH,TRAN | awk '$2 == "usb" { print $1 }'; }
has_disk() { [ -n "$(disk)" ]; }
# At the speed of USB 3 this stand-in resets itself while it is read.
# plug <name>
plug() {
  load dummy_hcd is_super_speed=0 is_high_speed=1
  load g_mass_storage file=${DIR}/$1.img removable=1 iManufacturer=Check iProduct="$1" iSerialNumber=5758553141
  until_true has_disk
  udevadm settle
}
`;
const tools = (names: string) => `for tool in $(nix build --no-link --print-out-paths ${names.split(" ").map((name) => `nixpkgs#${name}`).join(" ")}); do PATH=$PATH:$tool/bin:$tool/sbin; done`;

/** As a Mac makes one, with exFAT: a small partition that only starts computers, and the one with the files. Plugged in; resolves to the id of the second. */
export async function makesDrive(name: string): Promise<string> {
  return onBox(`${LIB}${tools("exfatprogs parted^out dosfstools")}
    mkdir -p ${DIR}; truncate -s 1G ${DIR}/${name}.img; plug ${name}; disk=$(disk)
    parted -s $disk mklabel gpt mkpart EFI fat32 1MiB 201MiB set 1 esp on mkpart ${name} 201MiB 100%; udevadm settle
    { mkfs.vfat -n EFI \${disk}1; mkfs.exfat -L ${name} \${disk}2; } > /dev/null 2>&1
    udevadm trigger --settle \${disk}1 \${disk}2
    blkid -p -s UUID -o value \${disk}2`);
}
export const plugsIn = (name: string) => onBox(`${LIB}plug ${name}`);
/** Without a word to the box. */
export const pullsOut = () => onBox("rmmod dummy_hcd g_mass_storage; udevadm settle");
/** Runs that in the drive while nothing else has it, as if on the computer that it came from: $at is where its files are. */
export const onComputer = (name: string, text: string) =>
  onBox(`${LIB}at=/run/check-usb; mkdir -p $at
    load loop; udevadm settle
    # Or the box takes it for the drive that is back.
    udevadm control --stop-exec-queue
    trap 'cd /; ! mountpoint -q /run/check-usb || umount /run/check-usb; losetup -d $part; udevadm control --start-exec-queue; udevadm settle' EXIT
    part=$(losetup -Pf --show ${DIR}/${name}.img); until [ -e \${part}p2 ]; do sleep 0.1; done
    mount -o uid=1000,gid=1000,umask=000 \${part}p2 $at; cd $at; ${text}`);
