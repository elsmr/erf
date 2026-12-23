{ erf, lib, ... }:
{
  imports = [ erf.nixosModules.disk ];

  networking.hostName = "erf";
  # Required: without a key nobody can log in.
  erf.admin.authorizedKeys = [ ];
  nixpkgs.hostPlatform = "x86_64-linux";
  # `erf install` fills this in.
  erf.disk.device = "/dev/disk/by-id/CHANGE-ME";
  # What is in the machine: drivers, firmware.
  hardware.facter.reportPath = lib.mkIf (builtins.pathExists ./facter.json) ./facter.json;
  hardware.cpu.intel.updateMicrocode = true;

  boot.loader.systemd-boot.enable = true;
  boot.loader.efi.canTouchEfiVariables = true;

  system.stateVersion = "26.11";
}
