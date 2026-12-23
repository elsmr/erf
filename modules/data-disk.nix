# /data, on real boxes and the dev box. Per app a subvolume (see realms.nix): snapshots for backups, and simple quotas
# count its disk usage without walking files.
mountpoint: {
  type = "btrfs";
  extraArgs = [
    "-L"
    "erf-data"
    "-O"
    "squota"
  ];
  inherit mountpoint;
  # nofail: a missing data disk stops apps (RequiresMountsFor) instead of stranding the box in emergency mode.
  mountOptions = [
    "noatime"
    "nofail"
  ];
}
