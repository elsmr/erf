# Disposable x86 test box: a VM on lab (dev/lab-vm.sh) with the disk layout of a real one.
{
  config,
  lib,
  modulesPath,
  pkgs,
  ...
}:
{
  imports = [
    ./test-registry.nix
    (modulesPath + "/profiles/qemu-guest.nix")
  ];

  networking.hostName = "erf";
  erf.admin.authorizedKeys = [ "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFTfrmoPUlu9P8I5vviYOO3zHn4oYn3CCgXWgHePILI6 erf-admin" ];
  nixpkgs.hostPlatform = "x86_64-linux";

  erf.disk = {
    device = "/dev/vda";
    rootSize = "24G";
  };
  disko.devices.disk.main.imageSize = "40G";
  disko.imageBuilder.imageFormat = "qcow2";

  # Its image is made on a machine that has none.
  boot.loader.efi.canTouchEfiVariables = false;
  # Ends up in the journal of the VM's unit on lab.
  boot.kernelParams = [ "console=ttyS0" ];
  # A box goes back past all of them, three starts each: packages/checks/updates waits for that.
  boot.loader.systemd-boot.configurationLimit = 3;

  # Nobody else has its address; asking around for that takes 5 seconds at each start. Not for other cards, as those that
  # checks/11 makes: without it they give themselves no address. Last, or it would be the box's own lines that only go for a card.
  networking.dhcpcd.extraConfig = lib.mkOrder 2000 ''
    interface enp0s*
    noarp
    interface lan
    noarp
  '';
  # It begins right after the first start, and slows down what a check does then.
  nix.optimise.automatic = false;

  # The box has nixpkgs in a registry of its own; the one of the internet is fetched again after each start.
  nix.settings.flake-registry = "";

  # A quarter of the image, for hardware that a VM doesn't have.
  hardware.enableRedistributableFirmware = false;

  # What lab needs to run it.
  system.build.testVm = pkgs.linkFarm "erf-test-vm" {
    image = config.system.build.diskoImages;
    qemu = pkgs.qemu_kvm;
    firmware = pkgs.OVMF.fd;
  };

  system.stateVersion = "26.11";
}
