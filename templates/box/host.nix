{ erf, ... }:
{
  imports = [ erf.nixosModules.disk ];

  networking.hostName = "erf";
  # Required: without a key nobody can log in.
  erf.admin.authorizedKeys = [ ];
  nixpkgs.hostPlatform = "x86_64-linux";
  erf.disk.device = "/dev/nvme0n1";
  hardware.cpu.intel.updateMicrocode = true;

  boot.loader.systemd-boot.enable = true;
  boot.loader.efi.canTouchEfiVariables = true;

  system.stateVersion = "26.11";
}
