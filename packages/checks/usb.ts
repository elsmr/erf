// A USB drive that is none: the box's own kernel plays one, from a file, and can have it pulled out.
import { onBox } from "./box.ts";

const DIR = "/var/lib/check-usb";
const LIB = `
load() { modprobe -d /run/booted-system/kernel-modules "$@"; }
disk() { lsblk -rno PATH,TRAN | awk '$2 == "usb" { print $1 }'; }
has_disk() { [ -n "$(disk)" ]; }
# At the speed of USB 3 this stand-in resets itself while it is read.
# plug <name> [with a CD and an empty card reader beside it]
plug() {
  [ -z "\${2:-}" ] || head -c 2M /dev/zero > ${DIR}/cd.iso
  load dummy_hcd is_super_speed=0 is_high_speed=1
  load g_mass_storage file=${DIR}/$1.img\${2:+,${DIR}/cd.iso luns=3 cdrom=0,1,0 ro=0,1,0} removable=1\${2:+,1,1} iManufacturer=Check iProduct="$1" iSerialNumber=5758553141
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
export const plugsInWithCd = (name: string) => onBox(`${LIB}plug ${name} cd; until_true eval 'lsblk -rno TYPE,TRAN | grep -q "rom usb"'`);
/** So that it can't be repaired; what it was before is kept for `mends`. While it is out. */
export const breaks = (name: string) => onBox(`cd ${DIR}; cp --sparse=always ${name}.img ${name}.whole; dd if=/dev/urandom of=${name}.img bs=4096 seek=$((201 * 256 + 1)) count=48000 conv=notrunc status=none`);
export const mends = (name: string) => onBox(`mv ${DIR}/${name}.whole ${DIR}/${name}.img`);
/** In and out again at once when that is so, for the shell. */
export const plugsInUntil = (name: string, when: string) => onBox(`${LIB}plug ${name}; until ${when}; do sleep 0.01; done; rmmod dummy_hcd g_mass_storage; udevadm settle`);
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
    case $(blkid -p -s TYPE -o value \${part}p2) in
      ext4) mount \${part}p2 $at ;;
      ntfs) mount -i -t ntfs3 -o uid=1000,gid=1000,umask=000 \${part}p2 $at ;;
      *) mount -o uid=1000,gid=1000,umask=000 \${part}p2 $at ;;
    esac
    cd $at; ${text}`);
/** For the drive itself: not even a file system that nobody sees any more has it. */
export const removesDrive = (name: string) => onBox(`! lsmod | grep -q g_mass_storage || rmmod dummy_hcd g_mass_storage; rm -f ${DIR}/${name}.img; fstrim / || true`);
