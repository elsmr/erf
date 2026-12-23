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
  nix.settings.trusted-users = [ "@wheel" ];
  # Where lima-init puts its login user's key so that the user can read it.
  services.openssh.authorizedKeysInHomedir = lib.mkForce true;
  # lima-init makes it root-only for its own user's key; sshd reads the admin's as the admin.
  systemd.tmpfiles.rules = [ "z /etc/ssh/authorized_keys.d 0755 root root" ];

  # The image comes with GRUB; real boxes use systemd-boot.
  boot.loader.systemd-boot.enable = true;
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
  disko.devices.disk.data = {
    type = "disk";
    device = "/dev/vdb";
    content = {
      type = "gpt";
      partitions.data = {
        size = "100%";
        content = import ./data-disk.nix config.erf.dataDir;
      };
    };
  };
}
