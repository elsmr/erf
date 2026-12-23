# The USB stick a box is installed from: no screen needed, `erf install` finds it as erf-installer.local.
# Who may log in comes from `erf iso`.
{
  config,
  lib,
  modulesPath,
  pkgs,
  ...
}:
{
  imports = [ (modulesPath + "/installer/cd-dvd/installation-cd-minimal.nix") ];

  networking.hostName = "erf-installer";
  services.avahi = {
    enable = true;
    settings.publish = {
      disable-publishing = false;
      publish-addresses = true;
    };
  };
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
  # To compare with what `erf install` shows.
  systemd.services.show-host-key = {
    wantedBy = [ "multi-user.target" ];
    after = [ "sshd-keygen.service" ];
    serviceConfig.Type = "oneshot";
    path = [ config.services.openssh.package ];
    script = ''
      mkdir -p /run/issue.d
      echo "Key:       $(ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub | cut -d ' ' -f 2)" > /run/issue.d/key.issue
      ${pkgs.util-linux}/bin/agetty --reload
    '';
  };
  environment.systemPackages = [ pkgs.nixos-facter ];

  services.getty = {
    # Logging in would freeze the addresses on screen as they were at boot, which is none.
    autologinUser = lib.mkForce null;
    greetingLine = "Installer";
    helpLine = lib.mkForce ''
      Name:      ${config.networking.hostName}.local
      Addresses: \a
    '';
  };

  image.baseName = lib.mkForce config.networking.hostName;
  # The default level takes far longer than it saves on a stick.
  isoImage.squashfsCompression = "zstd -Xcompression-level 6";
}
