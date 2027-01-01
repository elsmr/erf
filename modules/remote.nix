# Access from outside, see packages/box/remote.ts: the box joins the Tailscale of an Admin, or lets devices in with WireGuard. One
# of the two, so both call their interface erf-remote. What the devices there can open is up to network.nix, whatever a
# Tailscale account allows, and apps can't reach them (egress.nix).
{
  config,
  lib,
  pkgs,
  programs,
  ...
}:
let
  remote = "${lib.getExe pkgs.bun} --no-install ${programs.box}/remote.ts";
  user = "erf-remote";
  inherit (config.networking) hostName;
  cfg = config.erf.remote;
  environment = {
    ERF_NAME = hostName;
    ERF_SERVER = cfg.server;
    ERF_ADDRESS = cfg.address;
    ERF_PORT = toString cfg.port;
  };
  # Only there while it is on.
  unitConfig.ConditionPathExists = "/var/lib/erf/remote.json";
  wireguardOn.ConditionPathExists = "/var/lib/erf/wireguard.json";

  # Everywhere else these lead to where the box is at home.
  httpsNames = lib.optionals (config.erf.address != null) (
    [ config.erf.address ]
    ++ map (id: "${id}.${config.erf.address}") (
      lib.attrNames (lib.filterAttrs (_: app: app.enable) config.erf.apps)
    )
  );
  names = pkgs.writeText "erf-wireguard-names.conf" ''
    listen-address=${cfg.address}
    bind-interfaces
    no-hosts
    # Not address=: that says the name doesn't exist to who also asks for IPv6.
    host-record=${hostName}.internal,${hostName}.local,${cfg.address}
    ${lib.concatMapStringsSep "\n" (name: "host-record=${name},${cfg.address}") httpsNames}
    # Phones ask it for every name while they are connected. Not for those at home, and which devices there are: what routers
    # call their network, and no IPv6, as an address at home looks like any other there.
    domain-needed
    bogus-priv
    stop-dns-rebind
    local=/lan/local/internal/home.arpa/home/localdomain/intranet/private/corp/fritz.box/easy.box/o2.box/speedport.ip/
    local=/ip6.arpa/
    filter-AAAA
  '';
in
{
  options.erf.remote = {
    server = lib.mkOption {
      type = lib.types.str;
      default = "https://controlplane.tailscale.com";
      description = "Where the account is: Tailscale, or your own Headscale.";
    };
    address = lib.mkOption {
      type = lib.types.str;
      default = "10.213.77.1";
      readOnly = true;
      description = "Of the box, for devices that come through WireGuard. Theirs are in the same /24.";
    };
    port = lib.mkOption {
      type = lib.types.port;
      default = 51820;
      readOnly = true;
      description = "Where WireGuard listens, over UDP.";
    };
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
    networking.firewall = {
      allowedUDPPorts = [ cfg.port ];
      interfaces.erf-remote = {
        allowedTCPPorts = [ 53 ];
        allowedUDPPorts = [ 53 ];
      };
    };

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
      # A failed unit would make every `erf boxes deploy` undo itself.
      unitConfig.CollectMode = "inactive-or-failed";
      path = [
        pkgs.tailscale
        pkgs.util-linux
        pkgs.wireguard-tools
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

    systemd.services.erf-wireguard = {
      description = "WireGuard";
      wantedBy = [ "multi-user.target" ];
      unitConfig = wireguardOn;
      requires = [ "firewall.service" ];
      after = [ "firewall.service" ];
      path = [
        pkgs.iproute2
        pkgs.wireguard-tools
      ];
      inherit environment;
      serviceConfig = {
        ExecStartPre = "${remote} up";
        ExecStopPost = [
          "-${lib.getExe' pkgs.iproute2 "ip"} link delete erf-remote"
          "${lib.getExe' pkgs.coreutils "rm"} -f /run/erf/wireguard"
        ];
        Restart = "always";
        RestartSec = 5;
        Group = "erf";
        UMask = "0027";
      };
      # The kernel does the rest. For the dashboard, which may not ask it: when each device was last there.
      script = ''
        while :; do
          wg show erf-remote latest-handshakes > /run/erf/wireguard.tmp
          mv /run/erf/wireguard.tmp /run/erf/wireguard
          sleep 5
        done
      '';
    };

    # <hostName>.local is only for the network that a device is in.
    systemd.services.erf-wireguard-names = {
      description = "Names for devices that come through WireGuard";
      wantedBy = [ "erf-wireguard.service" ];
      bindsTo = [ "erf-wireguard.service" ];
      after = [ "erf-wireguard.service" ];
      unitConfig = wireguardOn;
      serviceConfig = {
        ExecStart = "${lib.getExe pkgs.dnsmasq} --keep-in-foreground --user= --conf-file=${names}";
        DynamicUser = true;
        AmbientCapabilities = [ "CAP_NET_BIND_SERVICE" ];
        CapabilityBoundingSet = [ "CAP_NET_BIND_SERVICE" ];
        RestrictAddressFamilies = [
          "AF_INET"
          "AF_INET6"
          "AF_NETLINK"
          "AF_UNIX"
        ];
        SystemCallFilter = "@system-service";
        MemoryDenyWriteExecute = true;
        Restart = "always";
        RestartSec = 5;
      };
    };

    # For the code that a phone scans.
    systemd.services.erf-dashboard = {
      path = [ pkgs.qrencode ];
      inherit environment;
    };
  };
}
