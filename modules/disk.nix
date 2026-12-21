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
      description = "Nix store, container images and logs; everything else goes to the data partition.";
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
            type = "filesystem";
            format = "ext4";
            mountpoint = config.erf.dataDir;
            # Project quotas give per-app disk usage per directory without walking files.
            extraArgs = [ "-L" "erf-data" "-O" "quota,project" ];
            # nofail: a missing data disk stops apps (RequiresMountsFor) instead of stranding the box in emergency mode.
            mountOptions = [ "prjquota" "noatime" "nofail" ];
          };
        };
      };
    };
  };
}
