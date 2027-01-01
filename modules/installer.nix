# The USB stick a box is installed from: no screen needed, `erf boxes install` finds it as erf-installer.local.
# Who may log in comes from `erf installer build`.
{
  config,
  lib,
  modulesPath,
  pkgs,
  ...
}:
{
  imports = [
    (modulesPath + "/installer/cd-dvd/installation-cd-minimal.nix")
    ./console.nix
    ./mdns.nix
  ];

  # Rescue tools and ZFS: its lists cannot be shortened one by one.
  disabledModules = [ "profiles/base.nix" ];
  boot.supportedFilesystems = [
    "ext4"
    "vfat"
  ];

  # Its firmware is not on the image, and without it takes over the screen only to leave it black.
  boot.blacklistedKernelModules = [ "nouveau" ];

  # Most of the image is firmware. What goes is for phones, servers, switches and NVIDIA cards; everything else stays, so
  # that new network cards work. A directory that gets another name fails the build.
  hardware.enableRedistributableFirmware = lib.mkForce false;
  hardware.wirelessRegulatoryDatabase = true;
  hardware.firmware = [
    (pkgs.runCommand "installer-firmware" { passthru.compressFirmware = false; } ''
      mkdir -p $out/lib
      cp -r --no-preserve=mode ${pkgs.compressFirmwareZstd pkgs.linux-firmware}/lib/firmware $out/lib/
      cd $out/lib/firmware
      rm -r qcom mellanox nvidia mrvl/prestera mediatek/mt7996
      find . -xtype l -delete
    '')
  ];

  # The box's configuration comes from `erf boxes install` and is built on the new disk.
  system.installer.channel.enable = false;
  system.extraDependencies = lib.mkForce [ ];
  system.tools = {
    nixos-rebuild.enable = false;
    nixos-option.enable = false;
    nixos-build-vms.enable = false;
  };
  documentation.enable = lib.mkForce false;
  programs.git.enable = false;
  programs.nano.enable = false;
  networking.modemmanager.enable = false;
  nix.settings.experimental-features = [
    "nix-command"
    "flakes"
  ];

  networking.hostName = "erf-installer";
  services.openssh.settings = {
    PasswordAuthentication = false;
    KbdInteractiveAuthentication = false;
    PermitRootLogin = "prohibit-password";
  };
  services.openssh.hostKeys = [
    {
      type = "ed25519";
      path = "/etc/ssh/ssh_host_ed25519_key";
    }
  ];
  environment.systemPackages = [
    # Nix reads the box's repo with it.
    pkgs.gitMinimal
    pkgs.nixos-facter
  ];

  erf.screen = ''
    if [ -e /run/erf-install/status ] && [ ! -e /run/erf-install/outcome ] && ! systemctl is-active -q erf-install; then
      echo "The install was cut short. On your computer, run erf boxes install again."
    elif [ -e /run/erf-install/status ]; then
      cat /run/erf-install/status
    else
      echo "Ready to install. There is nothing to do on this screen."
      echo
      echo "On your computer, run:"
      echo "    erf boxes install <name> --target ${config.networking.hostName}.local"
    fi
    echo
    echo "Address:  $(addresses | paste -sd ' ')"
    # To compare with what `erf boxes install` shows.
    echo "Key:      $(ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub | cut -d ' ' -f 2)"
  '';
  systemd.services.erf-screen.path = [ config.services.openssh.package ];
  # Long enough to get to the options for difficult screens and memory, too short to look like a question.
  boot.loader.timeout = lib.mkForce 2;

  image.baseName = lib.mkForce config.networking.hostName;
  # The default level takes far longer than it saves on a stick.
  isoImage.squashfsCompression = "zstd -Xcompression-level 6";
}
