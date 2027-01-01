# Drives that people plug in, with whatever file system and in whatever state: `mount -t erf-drive`.
{ pkgs, ... }:
let
  # mount(8) calls it as <device> <folder> [-o options], and mount -i is the kernel's own.
  helper = pkgs.writeShellApplication {
    name = "mount.erf-drive";
    runtimeInputs = [
      pkgs.coreutils
      pkgs.e2fsprogs
      pkgs.exfatprogs
      pkgs.gnused
      pkgs.ntfs3g
      pkgs.util-linux
    ];
    text = ''
      device=$1 folder=$2; shift 2
      options=rw
      while [ $# -gt 0 ]; do
        case $1 in -o) options=$2; shift 2 ;; *) shift ;; esac
      done
      type=$(blkid -p -s TYPE -o value "$device")
      mounts() { mount -i -t "$1" -o "$2" "$device" "$folder"; }
      # One owner for all files is for file systems that don't know of owners.
      owned=$(sed -E 's/(^|,)(uid|gid|umask)=[0-9]+//g; s/^,//' <<< "$options")

      # A drive that was pulled out, or lost its power, needs it. By itself Linux writes on as if nothing was wrong, or not at all.
      case $type in
        exfat)
          # Bit 1 of its flags: not put away properly. The check takes long on a full drive.
          (( $(od -An -tu2 -j106 -N2 "$device") & 2 )) && { fsck.exfat -p "$device" || echo "$device: not all of it could be repaired" >&2; }
          mounts exfat "$options"
          ;;
        ext4)
          e2fsck -p "$device" || [ $? -lt 4 ] || echo "$device: it needs a check by hand" >&2
          mounts ext4 "$owned"
          ;;
        ntfs)
          mounts ntfs3 "$options,windows_names" && exit
          # 14: Windows sleeps, and counts on finding everything as it was.
          code=0; ntfs-3g.probe --readwrite "$device" 2>/dev/null || code=$?
          [ $code = 14 ] || { ntfsfix -d "$device" && mounts ntfs3 "$options,windows_names" && exit; }
          echo "$device: only Windows can repair it. Until then it can only be read" >&2
          mounts ntfs3 "$options,ro"
          ;;
        vfat) mounts vfat "$options" ;;
        *) mounts "$type" "$owned" ;;
      esac
    '';
  };
in
{
  system.fsPackages = [ helper ];
}
