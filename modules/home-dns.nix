# DNS for the home, off until an Admin turns it on: Unbound knows the names of the box and its apps, and asks who the router says
# for all others. Which those are, packages/box/home-dns.ts finds out and writes down for it. The box and its apps never ask
# Unbound, so they go on when this is broken.
{
  config,
  lib,
  pkgs,
  programs,
  ...
}:
let
  cfg = config.erf;
  dir = "/run/erf-home-dns";
  port = cfg.homeDnsPort;
  home = [
    "10.0.0.0/8"
    "172.16.0.0/12"
    "192.168.0.0/16"
    "169.254.0.0/16"
  ];

  unbound = pkgs.unbound-with-systemd;
  toldIp = if cfg.homeDns && lib.isString (cfg.state.homeDns.ip or null) then cfg.state.homeDns.ip else null;
  app = if cfg.homeDnsApp == null then null else cfg.apps.${cfg.homeDnsApp};
  settings = pkgs.writeText "erf-home-dns.conf" ''
    server:
      directory: "${dir}"
      username: ""
      chroot: ""
      pidfile: ""
      use-syslog: no
      # It only passes on what others say, and routers leave out the signatures.
      module-config: "iterator"
      # On all addresses, and from the one that was asked. With this it ignores `interface`.
      interface-automatic: yes
      interface-automatic-ports: "${toString port}"
      # network.nix lets nobody else through; this is for a mistake there.
      ${lib.concatMapStringsSep "\n  " (range: "access-control: ${range} allow") (
        home
        ++ [
          "127.0.0.0/8"
          "fe80::/10"
          "fc00::/7"
        ]
      )}
      deny-any: yes
      # What it still knows, when the internet is down.
      serve-expired: yes
      # Names and addresses at home, which are for the router.
      unblock-lan-zones: yes
      local-zone: "home.arpa." nodefault
    include: "${dir}/*.conf"
    remote-control:
      control-enable: yes
      control-interface: ${dir}/control
  '';
  checked = pkgs.runCommand "erf-home-dns.conf" { } ''
    sed "s|${dir}|$PWD|" ${settings} > conf; ${lib.getExe' unbound "unbound-checkconf"} conf
    cp ${settings} $out
  '';

  rules = pkgs.writeText "erf-home-dns.nft" ''
    table inet erf_home_dns
    delete table inet erf_home_dns
    table inet erf_home_dns {
      # Who asked today.
      set asked { type ipv4_addr; flags timeout; timeout 1d; size 1024; }
      set router { type ipv4_addr; }
      # The app that people picked, for as long as it answers: home-dns.ts says that again every few seconds. Without it, Unbound.
      map app { type inet_service : inet_service; flags timeout; }
      chain home {
        # Before egress.nix, which gives a virtual machine (with a mark) its own resolver.
        type nat hook prerouting priority dstnat - 5; policy accept;
        iifname { "lo", "erf-remote" } return
        meta mark != 0 return
        # Of the page for setting up Wi-Fi, see packages/box/wifi-service.ts.
        ip daddr 10.42.0.1 return
        fib daddr type != local return
        ip saddr { ${lib.concatStringsSep ", " home} } meta l4proto { tcp, udp } th dport 53 update @asked { ip saddr }
        # Not to the app: Unbound knows what not to ask the router back.
        ip saddr @router meta l4proto { tcp, udp } th dport 53 dnat to :${toString port}
        meta l4proto { tcp, udp } dnat to :th dport map @app
        meta l4proto { tcp, udp } th dport 53 dnat to :${toString port}
      }
    }
  '';

  tool = "${lib.getExe pkgs.bun} --no-install ${programs.box}/home-dns.ts";
  nft = lib.getExe pkgs.nftables;
in
{
  options.erf.homeDns = lib.mkOption {
    internal = true;
    readOnly = true;
    type = lib.types.bool;
    default = lib.isAttrs (cfg.state.homeDns or null);
    description = "Whether the box answers DNS for the home, chosen in the dashboard.";
  };

  options.erf.homeDnsPort = lib.mkOption {
    internal = true;
    readOnly = true;
    type = lib.types.port;
    # Not 53, where every resolver of the box has an address of its own. Under 1024: an app on the box's network could take any
    # other port, on just the box's address at home, and answer the whole home.
    default = 54;
    description = "Where Unbound listens, on every address.";
  };
  options.erf.homeDnsApp = lib.mkOption {
    internal = true;
    readOnly = true;
    type = lib.types.nullOr lib.types.str;
    # Someone can have written state.json by hand.
    default =
      let
        picked = cfg.state.homeDns.app or null;
      in
      if cfg.homeDns && lib.isString picked && cfg.apps.${picked}.enable or false && cfg.apps.${picked}.dnsPort != null then picked else null;
    description = "The app that answers in the place of Unbound.";
  };

  config = lib.mkMerge [
    {
      # A router can hand out the box as DNS server, also to the box: it would ask itself, or nobody. Without that one there has to
      # be another. In resolvconf's own shell, which finds nothing but coreutils. Not name_servers_append: that is read before
      # resolvconf has kept what the router said now.
      networking.resolvconf.extraConfig = ''
        erf_own=$(${pkgs.iproute2}/bin/ip -br address show scope global; ${pkgs.iproute2}/bin/ip -br address show scope link)
        erf_own=$(echo "$erf_own" | tr -s ' ' '\n' | ${lib.getExe pkgs.gnugrep} / | cut -d / -f 1)
        # Where it was when someone told the router.
        ${lib.optionalString (toldIp != null) "erf_own=\"$erf_own\"$'\\n'${lib.escapeShellArg toldIp}"}
        name_server_blacklist="0.0.0.0 $(echo "$erf_own" | ${lib.getExe pkgs.gnused} 's/^fe80.*/&*/')"
        if cat /run/resolvconf/keys/* 2>/dev/null | cut -d % -f 1 | ${lib.getExe pkgs.gnugrep} -qxF "$(echo "$erf_own" | ${lib.getExe pkgs.gnused} 's/^/nameserver /')"; then
          append_nameservers="$(${pkgs.iproute2}/bin/ip -4 route show default | cut -d ' ' -f 3 | head -n 1) 9.9.9.9 8.8.8.8"
        fi
      '';
      # Where the box is at home, for the page.
      systemd.services.erf-dashboard.path = [ pkgs.iproute2 ];
    }
    (lib.mkIf cfg.homeDns {
      networking.firewall = {
        allowedTCPPorts = [ port ] ++ lib.optional (app != null) app.dnsPort;
        allowedUDPPorts = [ port ] ++ lib.optional (app != null) app.dnsPort;
      };
      # Apart from Unbound: while that is away, a device hears at once that nobody is there, and asks its second server.
      systemd.services.erf-home-dns-rules = {
        description = "Lead lookups from the home to who answers them";
        wantedBy = [ "multi-user.target" ];
        reloadIfChanged = true;
        serviceConfig = {
          Type = "oneshot";
          RemainAfterExit = true;
          ExecStart = "${nft} -f ${rules}";
          ExecReload = "${nft} -f ${rules}";
          ExecStop = "${nft} delete table inet erf_home_dns";
        };
      };
      systemd.services.erf-home-dns = {
        description = "DNS for the home";
        wantedBy = [ "multi-user.target" ];
        requires = [ "firewall.service" ];
        after = [
          "firewall.service"
          "network.target"
        ];
        startLimitIntervalSec = 0;
        # Or the home is without for as long as a switch takes.
        stopIfChanged = false;
        path = [ pkgs.iproute2 ];
        serviceConfig = {
          Type = "notify";
          ExecStartPre = "+${tool} write";
          ExecStart = "${lib.getExe' unbound "unbound"} -d -p -c ${checked}";
          Restart = "always";
          RestartSec = "200ms";
          # One that hangs doesn't stop by itself either.
          TimeoutStopSec = 2;
          DynamicUser = true;
          RuntimeDirectory = "erf-home-dns";
          AmbientCapabilities = [ "CAP_NET_BIND_SERVICE" ];
          CapabilityBoundingSet = [ "CAP_NET_BIND_SERVICE" ];
          LockPersonality = true;
          MemoryDenyWriteExecute = true;
          MemoryMax = "300M";
          PrivateDevices = true;
          ProtectClock = true;
          ProtectControlGroups = true;
          ProtectHome = true;
          ProtectHostname = true;
          ProtectKernelLogs = true;
          ProtectKernelModules = true;
          ProtectKernelTunables = true;
          ProtectProc = "invisible";
          RestrictAddressFamilies = [
            "AF_INET"
            "AF_INET6"
            "AF_NETLINK"
            "AF_UNIX"
          ];
          RestrictNamespaces = true;
          RestrictRealtime = true;
          SystemCallArchitectures = "native";
          SystemCallFilter = "@system-service";
        };
      };
      systemd.services.erf-home-dns-watch = {
        description = "Whom DNS for the home asks, and whether it answers";
        wantedBy = [ "erf-home-dns.service" ];
        after = [
          "erf-home-dns.service"
          "erf-home-dns-rules.service"
        ];
        startLimitIntervalSec = 0;
        path = [
          pkgs.conntrack-tools
          pkgs.iproute2
          pkgs.nftables
          unbound
        ];
        environment = {
          ERF_DNS_PORT = toString port;
          ERF_DNS_SETTINGS = checked;
          ERF_DNS_APP_PORT = if app == null then "" else toString app.dnsPort;
        };
        serviceConfig = {
          ExecStart = "${tool} watch";
          ExecStopPost = "${lib.getExe' pkgs.coreutils "rm"} -f /run/erf/home-dns.json";
          Restart = "always";
          RestartSec = 2;
          # The rules, and what belongs to Unbound's user.
          CapabilityBoundingSet = [
            "CAP_DAC_OVERRIDE"
            "CAP_NET_ADMIN"
          ];
          NoNewPrivileges = true;
          PrivateDevices = true;
          PrivateTmp = true;
          ProtectHome = true;
          ProtectKernelModules = true;
          ProtectKernelTunables = true;
          ProtectSystem = "strict";
          # Not only its folders: those go and come with Unbound.
          ReadWritePaths = [ "/run" ];
          RestrictAddressFamilies = [
            "AF_INET"
            "AF_INET6"
            "AF_NETLINK"
            "AF_UNIX"
          ];
          SystemCallArchitectures = "native";
        };
      };
    })
  ];
}
