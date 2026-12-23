{ config, lib, ... }:
{
  options.erf.disk = {
    device = lib.mkOption {
      type = lib.types.str;
      example = "/dev/nvme0n1";
    };
    rootSize = lib.mkOption {
      type = lib.types.str;
      default = "64G";
      description = "Nix store and logs; apps, with their images, are on the data partition.";
    };
  };

  config.disko.devices.disk.main = {
    type = "disk";
    inherit (config.erf.disk) device;
    content = {
      type = "gpt";
      partitions = {
        ESP = {
          size = "1G";
          type = "EF00";
          content = {
            type = "filesystem";
            format = "vfat";
            mountpoint = "/boot";
            mountOptions = [ "umask=0077" ];
          };
        };
        root = {
          size = config.erf.disk.rootSize;
          content = {
            type = "filesystem";
            format = "ext4";
            mountpoint = "/";
            extraArgs = [ "-L" "nixos" ];
          };
        };
        data = {
          size = "100%";
          content = {
            type = "btrfs";
            mountpoint = config.erf.dataDir;
            # A subvolume per app (realms.nix): snapshots for backups. Simple quotas count and limit what each one uses.
            extraArgs = [ "-L" "erf-data" "-O" "squota" ];
            # nofail: a missing data disk stops apps (RequiresMountsFor) instead of stranding the box in emergency mode.
            mountOptions = [ "noatime" "nofail" ];
          };
        };
      };
    };
  };
}
