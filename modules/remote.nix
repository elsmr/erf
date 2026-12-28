# Access from outside: the box joins the Tailscale of an Admin, see server/remote.ts. What the devices there can open is up
# to network.nix, whatever that account allows, and apps can't reach them (egress.nix).
{
  config,
  lib,
  pkgs,
  ...
}:
let
  remote = "${lib.getExe pkgs.bun} --no-install ${../server}/remote.ts";
  user = "erf-remote";
  environment = {
    ERF_NAME = config.networking.hostName;
    ERF_SERVER = config.erf.remote.server;
  };
  # Only there while it is on.
  unitConfig.ConditionPathExists = "/var/lib/erf/remote.json";
in
{
  options.erf.remote.server = lib.mkOption {
    type = lib.types.str;
    default = "https://controlplane.tailscale.com";
    description = "Where the account is: Tailscale, or your own Headscale.";
  };

  config = {
    users.users.${user} = {
      isSystemUser = true;
      group = user;
    };
    users.groups.${user} = { };
    # Of versions that had "Ask for help": what that was known by in someone's Tailscale.
    systemd.tmpfiles.rules = [ "R /var/lib/erf-help" ];
    networking.dhcpcd.denyInterfaces = [ "erf-remote" ];

    # Not a polkit rule: that would also let the dashboard run anything as root, in a transient unit with this name, if the
    # unit's own file is ever missing.
    systemd.sockets.erf-remote-ask = {
      wantedBy = [ "sockets.target" ];
      socketConfig = {
        ListenStream = "/run/erf-remote-ask.sock";
        SocketUser = "erf";
        SocketMode = "0600";
        Accept = true;
        MaxConnections = 4;
      };
    };
    systemd.services."erf-remote-ask@" = {
      description = "Turn access from outside on or off";
      restartIfChanged = false;
      # A failed unit would make every `erf deploy` undo itself.
      unitConfig.CollectMode = "inactive-or-failed";
      path = [
        pkgs.tailscale
        pkgs.util-linux
      ];
      inherit environment;
      script = ''
        IFS= read -r -t 10 -n 2000 asked || exit 0
        # One after the other.
        exec 9> /run/erf-remote-ask.lock; flock 9
        exec ${remote} ask "$asked"
      '';
      serviceConfig = {
        StandardInput = "socket";
        StandardOutput = "socket";
        StandardError = "journal";
      };
    };

    systemd.services.erf-remote = {
      description = "Tailscale";
      wantedBy = [ "multi-user.target" ];
      inherit unitConfig;
      requires = [ "firewall.service" ];
      after = [
        "firewall.service"
        "network.target"
      ];
      path = [ pkgs.iproute2 ];
      # What other devices or Tailscale could have it do: files that they send would fill the disk, its SSH takes no key.
      environment.TS_DISABLE_FEATURE = "appconnectors,c2n,capture,clientupdate,conn25,relayserver,remoteconfig,ssh,taildrop,wakeonlan";
      serviceConfig = {
        # Started once it can be asked something.
        Type = "notify";
        User = user;
        ExecStart = "${lib.getExe' pkgs.tailscale "tailscaled"} --tun=erf-remote --port=0 --statedir=/var/lib/erf/remote --socket=/run/erf-remote/socket --no-logs-no-support";
        Restart = "always";
        RestartSec = 5;
        StateDirectory = "erf/remote";
        StateDirectoryMode = "0700";
        RuntimeDirectory = "erf-remote";
        RuntimeDirectoryMode = "0700";
        AmbientCapabilities = [ "CAP_NET_ADMIN" ];
        CapabilityBoundingSet = [ "CAP_NET_ADMIN" ];
        DeviceAllow = [ "/dev/net/tun rw" ];
        DevicePolicy = "closed";
        InaccessiblePaths = config.erf.dataDir;
        LockPersonality = true;
        NoNewPrivileges = true;
        PrivateTmp = true;
        ProtectClock = true;
        ProtectControlGroups = true;
        ProtectHome = true;
        ProtectHostname = true;
        ProtectKernelLogs = true;
        ProtectKernelModules = true;
        ProtectProc = "invisible";
        ProtectSystem = "strict";
        RestrictAddressFamilies = [
          "AF_INET"
          "AF_INET6"
          "AF_NETLINK"
          "AF_UNIX"
        ];
        RestrictNamespaces = true;
        RestrictRealtime = true;
        RestrictSUIDSGID = true;
        SystemCallArchitectures = "native";
        SystemCallFilter = [
          "@system-service"
          "~@privileged"
        ];
      };
    };

    systemd.services.erf-remote-watch = {
      description = "Sign in to Tailscale, and tell the dashboard how that goes";
      wantedBy = [ "erf-remote.service" ];
      partOf = [ "erf-remote.service" ];
      after = [ "erf-remote.service" ];
      inherit unitConfig;
      path = [ pkgs.tailscale ];
      inherit environment;
      serviceConfig = {
        ExecStart = "${remote} watch";
        ExecStopPost = "${lib.getExe' pkgs.coreutils "rm"} -f /run/erf/remote.json";
        Restart = "always";
        RestartSec = 5;
        # For the dashboard only: whoever opens the link gets the box in their account.
        Group = "erf";
        UMask = "0027";
      };
    };
  };
}
