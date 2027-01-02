# The front door: Caddy, in front of the dashboard. And the box's own address with HTTPS, with one below it for each app:
# https://<address> and https://<app>.<address>. Caddy answers there too; the ports stay open beside it. packages/box/address.ts
# gets the certificate and sets `address` in state.json.
{
  config,
  lib,
  pkgs,
  programs,
  ...
}:
let
  cfg = config.erf;
  inherit (cfg) address;
  inherit (import ../lib/app-file.nix { inherit lib; }) signInDoor;

  inherit (cfg) outsidePort;
  # The folder, not the file: a box that was put back from a backup has no certificate yet, and has to start and reload.
  site = name: what: ''
    https://${name} {
      tls {
        load /var/lib/erf/tls
      }
      ${what}
    }
  '';
  sites = [
    # Every name: the dashboard looks at those itself. While it starts again, a page waits for it.
    ''
      http://:${toString cfg.dashboardPort} {
        # MAX_TILE_BODY in packages/server/tiles.ts. There it ends the connection, and people wouldn't hear why.
        request_body {
          max_size 1500000
        }
        reverse_proxy unix//run/erf-https/http.sock {
          lb_try_duration 5s
        }
      }
    ''
  ]
  ++ lib.optionals (address != null) ownSites;
  ownSites = [
    (site address dashboard)
    # For apps that sign people in with the box, see egress.nix.
    (site "${address}:${toString signInDoor.httpsPort}" ''
      bind 127.0.0.1
      reverse_proxy 127.0.0.1:${toString signInDoor.port}
    '')
    (site "*.${address}" "respond 404")
    (site "${address}:${toString outsidePort}" dashboard)
    (site "*.${address}:${toString outsidePort}" "respond 404")
  ]
  ++ lib.optionals (public != { }) (
    [ (strangers "http://" "respond 404") ]
    ++ lib.mapAttrsToList (_: app: strangers "http://${app.publicName}" (forStrangers app)) public
  )
  ++ lib.concatLists (
    lib.mapAttrsToList (id: app: [
      # Or each change to another app would end what people are watching. With the box's sign-in in front it has to: see
      # endStreams in packages/server/address.ts.
      (site "${id}.${address}" (
        if app.page.from == "apps" then
          onlyForApps app
        else
          proxied app (lib.optionalString (!app.hasDoor) "stream_close_delay 24h")
      ))
      (site "${id}.${address}:${toString outsidePort}" (
        if app.page.from == "apps" then
          onlyForApps app
        else if app.page.from == "lan" then
          onlyAtHome app
        else
          proxied app ""
      ))
    ]) (lib.filterAttrs (_: app: app.enable && app.page != null) cfg.apps)
  );
  # What is open to everyone. Only cloudflared gets to this socket, and nothing but these apps is there.
  public = lib.filterAttrs (_: app: app.publicName != null && app.public != null) cfg.apps;
  strangers = name: what: ''
    ${name} {
      bind unix/${publicSocket}|0220
      ${what}
    }
  '';
  publicSocket = "/run/erf-public/caddy.sock";
  forStrangers =
    app:
    let
      under = lib.concatMapStringsSep " " (path: if lib.hasSuffix "/" path then "${path}*" else path);
      # Many apps take /login/ for /login.
      signIn = under (lib.concatMap (path: [ path ] ++ lib.optional (!lib.hasSuffix "/" path) "${path}/") app.public.signIn);
      # Cloudflare says who it is, and replaces what a visitor put there.
      visitor = "header_up X-Forwarded-For {header.CF-Connecting-IP}";
      toApp = ''
        reverse_proxy 127.0.0.1:${toString app.page.port} {
          ${visitor}
          header_up X-Forwarded-Proto https
          header_up -Cf-*
        }
      '';
      # See packages/server/strangers.ts.
      ask = what: ''
        forward_auth ${socket} {
          uri ${what}
          ${visitor}
        }
      '';
      links = lib.optionalString (app.public.paths != [ ]) ''
        @open {
          path ${under app.public.paths}
          ${lib.optionalString (app.public.except != [ ]) "not path ${under app.public.except}"}
        }
        handle @open {
          ${toApp}
        }
      '';
      whole = ''
        @trap path ${toString (lib.subtractLists app.public.signIn traps)}
        handle @trap {
          ${ask "/trap"}
        }
        @password {
          not method GET HEAD OPTIONS
          path ${signIn}
        }
        handle @password {
          ${ask "/try"}
          ${toApp}
        }
        @basic header_regexp Authorization (?i)^\s*basic
        handle @basic {
          ${ask "/basic"}
          ${toApp}
        }
        handle {
          ${toApp}
        }
      '';
    in
    # In this order; Caddy would put `respond` last.
    ''
      route {
        # Ways to write a path that an app may read as another one than Caddy does.
        @odd expression `{http.request.uri}.matches("^[^?]*(?i:%2e|%2f|%5c|\\\\|//|/\\.\\.?([/?]|$))")`
        respond @odd 404
        # Or Cloudflare keeps copies of people's pictures.
        header CDN-Cache-Control no-store
        ${if app.ingress.whole == true && app.canOpenWhole then whole else links}
        respond 404
      }
    '';
  # Only bots ask for these.
  traps = [
    "/wp-login.php"
    "/xmlrpc.php"
    "/.env"
    "/.git/config"
    "/phpmyadmin/"
  ];
  socket = "unix//run/erf-https/dashboard.sock";
  dashboard = "reverse_proxy ${socket}";
  # With `door` the box's sign-in is in front, but for the paths in `open`; see packages/server/door.ts.
  proxied =
    app: options:
    let
      to = options: ''
        reverse_proxy 127.0.0.1:${toString app.page.port} {
          ${options}
          ${
            # Home Assistant refuses all that has it, unless it was told of the proxy.
            lib.optionalString (app.runtime == "vm") "header_up -X-Forwarded-For"
          }
        }
      '';
      withoutCookie = to ''
        ${options}
        header_up Cookie `(^|;\s*)__Host-erf-door=[^;]*` ""
        header_up Cookie `^;\s*` ""
      '';
      paths = map (path: if lib.hasSuffix "/" path then "${path}*" else path) app.signIn.open;
    in
    if !app.hasDoor then
      to options
    else
      ''
        handle /.erf/door {
          ${dashboard}
        }
        ${lib.optionalString (paths != [ ]) ''
          @open {
            path ${toString paths}
            # Only as app.toml can write it: another way of writing a path may be another page for the app.
            expression `{http.request.uri}.matches("^(/[A-Za-z0-9_~-][A-Za-z0-9._~-]*)+/?([?].*)?$")`
          }
          handle @open {
            ${withoutCookie}
          }
        ''}
        handle {
          forward_auth ${socket} {
            uri /
          }
          ${withoutCookie}
        }
      '';
  closed =
    app: what:
    let
      # Caddy would fill in what is between { and }.
      name = lib.replaceStrings [ "{" "`" ] [ "&#123;" "&#96;" ] (lib.escapeXML app.name);
    in
    ''
      header Content-Type "text/html; charset=utf-8"
      respond `<!doctype html><meta name="viewport" content="width=device-width"><title>${name}</title><p>${name} ${what}</p>` 403
    '';
  onlyAtHome = app: closed app ''is only open at home.</p><p><a href="https://${address}/#/settings/remote">Remote access</a>'';
  onlyForApps = app: closed app "is only open to your other apps.";
  caddyfile = pkgs.writeText "Caddyfile" ''
    {
      admin unix//run/caddy/admin.sock
      auto_https off
      persist_config off
      servers {
        # Not HTTP/3: the firewall has no port open for it.
        protocols h1 h2
      }
      servers :${toString cfg.dashboardPort} {
        protocols h1 h2
        timeouts {
          read_body 1m
        }
      }
    }
    ${lib.concatStrings sites}
  '';
  # Read here, so that a mistake in it stops the build. Only the box has the certificate.
  configuration = pkgs.runCommand "caddy" { nativeBuildInputs = [ pkgs.caddy pkgs.jq ]; } ''
    export HOME=$TMPDIR
    mkdir $out; cd $out
    caddy adapt --adapter caddyfile --config ${caddyfile} > all.json
    jq 'del(.apps.tls.certificates)' all.json > without-certificate.json
    caddy validate --config without-certificate.json
  '';

  tunnelConfig = (pkgs.formats.yaml { }).generate "cloudflared.yml" {
    no-autoupdate = true;
    management-diagnostics = false;
    edge-ip-version = "4";
    loglevel = "warn";
    grace-period = "1s";
    ingress = [ { service = "unix:${publicSocket}"; } ];
  };

  bun = "${lib.getExe pkgs.bun} --no-install ${programs.box}/address.ts";
  # Not 1.1.1.1, also not as the last one: it answers with an error in Belgium, and lego believes the last server when the
  # others have no such record.
  resolvers = [
    "9.9.9.9"
    "8.8.8.8"
  ];
  # The unit's, which a check can change.
  environment = {
    LEGO_DNS_RESOLVERS = lib.concatMapStringsSep "," (server: "${server}:53") resolvers;
    # Or lego waits until every one of them knows the record. It still asks the name servers of the domain itself.
    LEGO_DNS_PROPAGATION_DISABLE_RNS = "true";
  };
in
{
  options.erf.address = lib.mkOption {
    type = lib.types.nullOr lib.types.str;
    readOnly = true;
    default = cfg.state.address or null;
    description = "Where the box answers with HTTPS, chosen in the dashboard.";
  };
  options.erf.outsidePort = lib.mkOption {
    internal = true;
    readOnly = true;
    type = lib.types.port;
    default = 65444;
    description = "Where port 443 leads for devices that come through a VPN: they don't get every app.";
  };

  config = lib.mkMerge [
    {
      users.groups.caddy.gid = config.ids.gids.caddy;
      users.users.caddy = {
        isSystemUser = true;
        uid = config.ids.uids.caddy;
        group = "caddy";
        home = "/var/lib/caddy";
      };
      # Not services.caddy: its unit waits for a network, and stops trying after a mistake.
      environment.etc."erf/caddy".source = configuration;
      systemd.services.caddy = {
        description = "The proxy in front of the dashboard and the apps";
        # Up to 0.6 the dashboard had port 80 itself, and has to let go of it first. Without the first of these, a switch would
        # start this only when all apps are done.
        wantedBy = [
          "erf-dashboard.service"
          "multi-user.target"
        ];
        after = [ "erf-dashboard.service" ];
        # The only way to the dashboard.
        startLimitIntervalSec = 0;
        stopIfChanged = false;
        reloadTriggers = [ configuration ];
        path = [ pkgs.caddy ];
        # A damaged certificate must not take http along. A reload fails on one, and the proxy goes on with what it had.
        script = ''
          config=/etc/erf/caddy/all.json
          caddy validate --config $config || config=/etc/erf/caddy/without-certificate.json
          exec caddy run --config $config
        '';
        serviceConfig = {
          Type = "notify";
          ExecReload = "${lib.getExe pkgs.caddy} reload --config /etc/erf/caddy/all.json --force";
          Restart = "always";
          RestartSec = 1;
          # At once: pages keep a request open, and it would wait for those.
          KillSignal = "SIGQUIT";
          SuccessExitStatus = 2;
          User = "caddy";
          Group = "caddy";
          StateDirectory = "caddy";
          RuntimeDirectory = "caddy";
          AmbientCapabilities = [ "CAP_NET_BIND_SERVICE" ];
          CapabilityBoundingSet = [ "CAP_NET_BIND_SERVICE" ];
          LimitNOFILE = 1048576;
          NoNewPrivileges = true;
          PrivateDevices = true;
          PrivateTmp = true;
          ProtectHome = true;
          ProtectSystem = "full";
        };
      };
      # Sockets that only the proxy gets to: with a port, anyone on the box could say which visitor they are.
      systemd.services.erf-dashboard.serviceConfig = {
        ExecStartPre = "+${pkgs.coreutils}/bin/install -d -m 0750 -o erf -g caddy /run/erf-https";
        ReadWritePaths = [ "-/run/erf-https" ];
      };
      systemd.tmpfiles.rules = [
        "d /var/lib/erf/address 0700 root root"
        "d /var/lib/erf/tls 2750 root caddy"
      ];

      # Also to take the rule away again. After it, what is below adds it.
      networking.firewall.extraCommands = lib.mkBefore ''
        iptables -w -t nat -N erf-outside 2>/dev/null || iptables -w -t nat -F erf-outside
        iptables -w -t nat -C PREROUTING -j erf-outside 2>/dev/null || iptables -w -t nat -A PREROUTING -j erf-outside
      '';

      systemd.sockets.erf-address-ask = {
        wantedBy = [ "sockets.target" ];
        socketConfig = {
          ListenStream = "/run/erf-address-ask.sock";
          SocketUser = "erf";
          SocketMode = "0600";
          Accept = true;
          MaxConnections = 4;
        };
      };
      systemd.services."erf-address-ask@" = {
        description = "Set up or remove the box's own address";
        restartIfChanged = false;
        # A failed unit would make every `erf boxes deploy` undo itself.
        unitConfig.CollectMode = "inactive-or-failed";
        path = [
          pkgs.iproute2
          pkgs.util-linux
        ];
        inherit environment;
        # Not as an argument: there is a key in it, and everyone can see those.
        script = ''
          IFS= read -r -t 10 -n 2000 asked || exit 0
          # One after the other.
          exec 9> /run/erf-address-ask.lock; flock 9
          printf %s "$asked" | ${bun} ask
        '';
        serviceConfig = {
          StandardInput = "socket";
          StandardOutput = "socket";
          StandardError = "journal";
        };
      };

      systemd.services.erf-address = {
        description = "Keep the records and the certificate of the box's own address right";
        # It asks for a switch, and waits for how that goes.
        restartIfChanged = false;
        unitConfig = {
          ConditionPathExists = "/var/lib/erf/secrets/address.json";
          CollectMode = "inactive-or-failed";
        };
        startLimitIntervalSec = 0;
        path = [
          pkgs.iproute2
          pkgs.lego
        ];
        inherit environment;
        serviceConfig = {
          Type = "oneshot";
          ExecStart = "${bun} keep";
          UMask = "0022";
        };
      };
      # Not at the start of the box: erf-apply, which it can wait for, comes after that.
      systemd.timers.erf-address = {
        wantedBy = [ "timers.target" ];
        timerConfig = {
          OnBootSec = 120;
          OnCalendar = "hourly";
          RandomizedDelaySec = 600;
        };
      };
    }
    (lib.mkIf (address == null) {
      # Browsers try https first, and wait for as long as nothing says no. After the ports that are open.
      networking.firewall.extraCommands = lib.mkAfter "ip46tables -A nixos-fw -p tcp --dport 443 -j REJECT --reject-with tcp-reset";
    })
    (lib.mkIf (address != null) {
      networking.firewall.allowedTCPPorts = [ 443 ];
      # By where they come from, not by the address they say they have: network.nix lets nothing else through to 443.
      networking.firewall.interfaces.erf-remote.allowedTCPPorts = [ outsidePort ];
      networking.firewall.extraCommands = "iptables -w -t nat -A erf-outside -i erf-remote -p tcp --dport 443 -j REDIRECT --to-ports ${toString outsidePort}";

      users.groups.erf-public = { };
      systemd.tmpfiles.rules = [ "d /run/erf-public 2710 caddy erf-public" ];
      # address.ts starts it when an app is open to everyone, and stops it: a switch must not wait for the internet.
      systemd.services.erf-tunnel = {
        description = "Cloudflare Tunnel, for apps that are open to everyone";
        restartIfChanged = false;
        startLimitIntervalSec = 0;
        unitConfig = {
          ConditionPathExists = "/var/lib/erf/secrets/tunnel.json";
          CollectMode = "inactive-or-failed";
        };
        script = ''
          id=$(${lib.getExe pkgs.jq} -r .TunnelID "$CREDENTIALS_DIRECTORY/tunnel.json")
          exec ${lib.getExe pkgs.cloudflared} tunnel --config ${tunnelConfig} --credentials-file "$CREDENTIALS_DIRECTORY/tunnel.json" run "$id"
        '';
        serviceConfig = {
          # Ready once it is connected.
          Type = "notify";
          NotifyAccess = "all";
          TimeoutStartSec = 120;
          ExecStartPost = "+${pkgs.coreutils}/bin/touch /run/erf/tunnel-up";
          ExecStopPost = "+${pkgs.coreutils}/bin/rm -f /run/erf/tunnel-up";
          Restart = "always";
          RestartSec = 10;
          LoadCredential = "tunnel.json:/var/lib/erf/secrets/tunnel.json";
          DynamicUser = true;
          SupplementaryGroups = [ "erf-public" ];
          # Whoever has the Cloudflare account can send it other settings: it gets to nothing on the box or at home, only to
          # the proxy's socket.
          IPAddressDeny = [
            "localhost"
            "link-local"
            "multicast"
            "10.0.0.0/8"
            "100.64.0.0/10"
            "172.16.0.0/12"
            "192.168.0.0/16"
          ];
          RestrictAddressFamilies = [
            "AF_INET"
            "AF_NETLINK"
            "AF_UNIX"
          ];
          # Not the router, for the same reason.
          BindReadOnlyPaths = [ "${pkgs.writeText "resolv.conf" (lib.concatMapStrings (server: "nameserver ${server}\n") resolvers)}:/etc/resolv.conf" ];
          InaccessiblePaths = [
            "-/run/erf"
            "-/run/erf-dashboard"
            "-/run/erf-https"
            "-/run/nscd"
            "-/run/dbus"
          ];
          CapabilityBoundingSet = "";
          LockPersonality = true;
          MemoryDenyWriteExecute = true;
          PrivateDevices = true;
          ProtectClock = true;
          ProtectControlGroups = true;
          ProtectHome = true;
          ProtectHostname = true;
          ProtectKernelLogs = true;
          ProtectKernelModules = true;
          ProtectKernelTunables = true;
          ProtectProc = "invisible";
          RestrictNamespaces = true;
          RestrictRealtime = true;
          SystemCallArchitectures = "native";
          SystemCallFilter = "@system-service";
        };
      };
      # Runs again when something opens or closes.
      systemd.services.erf-open = {
        description = "Tell Cloudflare what is open to everyone";
        wantedBy = [ "multi-user.target" ];
        restartTriggers = lib.mapAttrsToList (_: app: app.publicName) public;
        serviceConfig = {
          Type = "oneshot";
          RemainAfterExit = true;
          ExecStart = "${config.systemd.package}/bin/systemctl restart --no-block erf-address.service";
        };
      };

      systemd.services.erf-dashboard.environment.ERF_OWN_ADDRESS = address;
    })
  ];
}
