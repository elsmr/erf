{ erf, ... }:
{
  imports = [ erf.nixosModules.lima ];

  networking.hostName = "erf";
  nixpkgs.hostPlatform = "aarch64-linux";

  # lima-init writes this to /etc/fstab at boot; NixOS regenerates fstab on switch and would unmount it.
  fileSystems."/Users/elias/projects/github/elsmr/erf" = {
    device = "lima-1e67972db520c042";
    fsType = "virtiofs";
    options = [ "ro" "nofail" ];
  };

  system.stateVersion = "26.05";
}
