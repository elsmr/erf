# Dev box: a Lima VM from the nixos-lima image, with /data on a second disk.
{
  config,
  lib,
  modulesPath,
  ...
}:
{
  imports = [ (modulesPath + "/profiles/qemu-guest.nix") ];

  services.lima.enable = true;
  # lima-init adds the login user imperatively at boot.
  users.mutableUsers = true;
  security.sudo.wheelNeedsPassword = false;
  nix.settings.trusted-users = [ "@wheel" ];
  services.openssh.enable = true;

  boot.loader.grub = {
    device = "nodev";
    efiSupport = true;
    efiInstallAsRemovable = true;
  };
  fileSystems."/boot" = {
    device = "/dev/disk/by-label/ESP";
    fsType = "vfat";
  };
  fileSystems."/" = {
    device = "/dev/disk/by-label/nixos";
    autoResize = true;
    fsType = "ext4";
    options = [ "noatime" ];
  };
  fileSystems.${config.erf.dataDir} = {
    device = "/dev/disk/by-label/erf-data";
    fsType = "ext4";
    options = [
      "prjquota"
      "noatime"
      "nofail"
    ];
  };
}
