// A USB drive that is none: the box's own kernel plays one, from a file, and can have it pulled out.
import { onBox } from "./box.ts";

const DIR = "/var/lib/check-usb";
const LIB = `
load() { modprobe -d /run/booted-system/kernel-modules "$@"; }
disk() { lsblk -rno PATH,TRAN | awk '$2 == "usb" { print $1 }'; }
has_disk() { [ -n "$(disk)" ]; }
# At the speed of USB 3 this stand-in resets itself while it is read.
plug() {
  load dummy_hcd is_super_speed=0 is_high_speed=1
  load g_mass_storage file=${DIR}/$1.img removable=1 iManufacturer=Check iProduct="$1" iSerialNumber=5758553141
  until_true has_disk
  udevadm settle
}
`;
const tools = (names: string) => `for tool in $(nix build --no-link --print-out-paths ${names.split(" ").map((name) => `nixpkgs#${name}`).join(" ")}); do PATH=$PATH:$tool/bin:$tool/sbin; done`;

const MAKES = { exfat: "mkfs.exfat -L", ntfs: "mkfs.ntfs -Q -L", ext4: "mkfs.ext4 -q -L" };
export type Format = keyof typeof MAKES;

/** As a Mac makes one: a small partition that only starts computers, and the one with the files. Plugged in; resolves to the id of the second. */
export async function makesDrive(name: string, format: Format, size = "3G"): Promise<string> {
  return onBox(`${LIB}${tools("exfatprogs ntfs3g^out parted^out dosfstools")}
    mkdir -p ${DIR}; truncate -s ${size} ${DIR}/${name}.img; plug ${name}; disk=$(disk)
    parted -s $disk mklabel gpt mkpart EFI fat32 1MiB 201MiB set 1 esp on mkpart ${name} 201MiB 100%; udevadm settle
    { mkfs.vfat -n EFI \${disk}1; ${MAKES[format]} ${name} \${disk}2; } > /dev/null 2>&1
    udevadm trigger --settle \${disk}1 \${disk}2
    blkid -p -s UUID -o value \${disk}2`);
}
export const plugsIn = (name: string) => onBox(`${LIB}plug ${name}`);
/** Without a word to the box. */
export const pullsOut = () => onBox("rmmod dummy_hcd g_mass_storage; udevadm settle");
