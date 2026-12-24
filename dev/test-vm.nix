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
  boot.loader.efi.canTouchEfiVariables = lib.mkForce false;
  # Ends up in the journal of the VM's unit on lab.
  boot.kernelParams = [ "console=ttyS0" ];

  # What lab needs to run it.
  system.build.testVm = pkgs.linkFarm "erf-test-vm" {
    image = config.system.build.diskoImages;
    qemu = pkgs.qemu_kvm;
    firmware = pkgs.OVMF.fd;
  };

  system.stateVersion = "26.11";
}
