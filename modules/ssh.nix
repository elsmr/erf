# Who gets in over SSH, as `admin`: the installer's keys, from host.nix, and those that Admins add for people, which only
# packages/box/ssh.ts writes. It is the only way in for repairs, so whatever is wrong with the files in /var/lib/erf/ssh, a key of
# the installer that nobody removed has to work.
{
  config,
  lib,
  pkgs,
  programs,
  ...
}:
let
  removed = "/run/erf-ssh/removed";
  # sshd refuses all keys when the file that RevokedKeys names is missing or has a mistake in it. So that one is made anew
  # before each start, and only replaced by one that ssh-keygen could make.
  refuseRemoved = pkgs.writeShellScript "erf-ssh-refuse-removed" ''
    PATH=${
      lib.makeBinPath [
        pkgs.coreutils
        config.programs.ssh.package
      ]
    }
    mkdir -p -m 755 /run/erf-ssh
    [ -f ${removed} ] || : > ${removed}
    [ -e /var/lib/erf/ssh/removed ] || exit 0
    ssh-keygen -q -k -f ${removed}.new /var/lib/erf/ssh/removed && mv ${removed}.new ${removed}
  '';
in
{
  options.erf.admin.authorizedKeys = lib.mkOption {
    type = lib.types.listOf lib.types.str;
    default = [ ];
    description = "SSH public keys of the person who set up the box; they log in as `admin`, until an Admin removes them.";
  };

  config = {
    users.users.admin = {
      isNormalUser = true;
      extraGroups = [ "wheel" ];
      openssh.authorizedKeys.keys = config.erf.admin.authorizedKeys;
    };
    # The admin has no password, only a key.
    security.sudo.wheelNeedsPassword = false;

    services.openssh = {
      enable = true;
      # One key, so the one known from the install is the one every client gets to see.
      hostKeys = [
        {
          type = "ed25519";
          path = "/etc/ssh/ssh_host_ed25519_key";
        }
      ];
      # Or removing a key would not be enough.
      authorizedKeysInHomedir = false;
      authorizedKeysFiles = lib.mkAfter [ "/var/lib/erf/ssh/%u" ];
      settings = {
        PasswordAuthentication = false;
        KbdInteractiveAuthentication = false;
        PermitRootLogin = "no";
        RevokedKeys = removed;
      };
    };
    systemd.services.sshd.preStart = "${refuseRemoved} || true";

    # Like that of remote.nix.
    systemd.sockets.erf-ssh-ask = {
      wantedBy = [ "sockets.target" ];
      socketConfig = {
        ListenStream = "/run/erf-ssh-ask.sock";
        SocketUser = "erf";
        SocketMode = "0600";
        Accept = true;
        MaxConnections = 4;
      };
    };
    systemd.services."erf-ssh-ask@" = {
      description = "Add or remove an SSH key";
      restartIfChanged = false;
      # A failed unit would make every `erf boxes deploy` undo itself.
      unitConfig.CollectMode = "inactive-or-failed";
      path = [
        config.programs.ssh.package
        pkgs.util-linux
      ];
      environment.ERF_REFUSE_REMOVED = refuseRemoved;
      script = ''
        IFS= read -r -t 10 -n 8000 asked || exit 0
        # One after the other.
        exec 9> /run/erf-ssh-ask.lock; flock 9
        exec ${lib.getExe pkgs.bun} --no-install ${programs.box}/ssh.ts ssh-ask "$asked"
      '';
      serviceConfig = {
        StandardInput = "socket";
        StandardOutput = "socket";
        StandardError = "journal";
      };
    };
  };
}
