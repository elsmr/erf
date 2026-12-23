# The spike's own dev box; checks/23-realms.sh copies the sources in, so nothing of the Mac is mounted.
{ erf, ... }:
{
  imports = [ erf.nixosModules.lima ];

  networking.hostName = "erf-b";
  erf.admin.authorizedKeys = [
    "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFTfrmoPUlu9P8I5vviYOO3zHn4oYn3CCgXWgHePILI6 erf-admin"
  ];
  nixpkgs.hostPlatform = "aarch64-linux";
  # x86-only images; needs `vmOpts.vz.rosetta.enabled: true` in lima.yaml.
  virtualisation.rosetta = {
    enable = true;
    mountTag = "vz-rosetta";
  };
  # Images for checks/23-realms.sh, so that dozens of downloads don't need the internet.
  services.dockerRegistry = {
    enable = true;
    listenAddress = "127.0.0.1";
    port = 5999;
  };
  system.stateVersion = "26.05";
}
