{ erf, ... }:
{
  imports = [
    erf.nixosModules.lima
    "${erf}/dev/test-registry.nix"
  ];

  networking.hostName = "erf";
  erf.admin.authorizedKeys = [ "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFTfrmoPUlu9P8I5vviYOO3zHn4oYn3CCgXWgHePILI6 erf-admin" ];
  nixpkgs.hostPlatform = "aarch64-linux";

  # lima-init writes this to /etc/fstab at boot; NixOS regenerates fstab on switch and would unmount it.
  fileSystems."/Users/elias/projects/github/elsmr/erf" = {
    device = "lima-1e67972db520c042";
    fsType = "virtiofs";
    options = [ "ro" "nofail" ];
  };

  # x86_64 builds for real boxes; needs `vmOpts.vz.rosetta.enabled: true` in lima.yaml.
  virtualisation.rosetta = {
    enable = true;
    mountTag = "vz-rosetta";
  };

  system.stateVersion = "26.05";
}
