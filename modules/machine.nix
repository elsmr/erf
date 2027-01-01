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
    # XHCI_HW_LPM_DISABLE: some USB 2 disks don't wake from the link's power saving, and are then reset without end. Not a
    # udev rule for disks, because each reset turns it on again. What USB 3 has for this is something else, and stays on.
    "xhci_hcd.quirks=0x20000000"
  ];
  systemd.settings.Manager.RuntimeWatchdogSec = "30s";
}
