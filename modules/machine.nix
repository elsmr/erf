# What every real box has, next to its disk (disk.nix).
{ lib, ... }:
{
  boot.loader.systemd-boot.enable = lib.mkDefault true;
  boot.loader.efi.canTouchEfiVariables = lib.mkDefault true;

  # Nobody stands next to a box: a version that doesn't start gets three tries, then systemd-boot takes the one before it.
  # erf-started (apply.nix) says what counts as a start.
  boot.loader.systemd-boot.bootCounting.enable = true;
  # Those tries only end when the box restarts by itself, instead of waiting for someone with a keyboard.
  boot.kernelParams = [
    "panic=5"
    "boot.panic_on_fail"
  ];
  systemd.settings.Manager.RuntimeWatchdogSec = "30s";
}
