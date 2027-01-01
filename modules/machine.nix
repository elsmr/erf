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
    # XHCI_HW_LPM_DISABLE: some disks on a USB 2 link don't wake from its power saving, and are then reset without end.
    # Not a udev rule for disks, because each reset turns it on again. USB 3 has a power saving of its own, which stays on.
    "xhci_hcd.quirks=0x20000000"
  ];
  systemd.settings.Manager.RuntimeWatchdogSec = "30s";
}
