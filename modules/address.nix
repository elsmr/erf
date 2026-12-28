# The box's own address with HTTPS, and one below it for each app: https://<address> and https://<app>.<address>. Caddy
# answers there; the ports stay open beside it. server/address.ts gets the certificate and sets `address` in state.json.
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.erf;
  inherit (cfg) address;
  inherit (import ../lib/app-file.nix { inherit lib; }) signInDoor;

  tls = "/var/lib/erf/tls/box.pem";
  inherit (cfg) outsidePort;
  site = name: what: ''
    https://${name} {
      tls ${tls} ${tls}
      ${what}
    }
  '';
  sites = [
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
  ++ lib.concatLists (
    lib.mapAttrsToList (id: app: [
      # Or each change to another app would end what people are watching. With the box's sign-in in front it has to: see
      # endStreams in server/address.ts.
      (site "${id}.${address}" (proxied app (lib.optionalString (!app.hasDoor) "stream_close_delay 24h")))
      (site "${id}.${address}:${toString outsidePort}" (
        if app.ingress.from == "private" then proxied app "" else onlyAtHome app
      ))
    ]) (lib.filterAttrs (_: app: app.enable) cfg.apps)
  );
  socket = "unix//run/erf-https/dashboard.sock";
  dashboard = "reverse_proxy ${socket}";
  # With `door` the box's sign-in is in front, but for the paths in `open`; see server/door.ts.
  proxied =
    app: options:
    let
      to = options: ''
        reverse_proxy 127.0.0.1:${toString app.ports.web.port} {
          ${options}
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
          @open path ${toString paths}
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
  onlyAtHome =
    app:
    let
      # Caddy would fill in what is between { and }.
      name = lib.replaceStrings [ "{" "`" ] [ "&#123;" "&#96;" ] (lib.escapeXML app.name);
    in
    ''
      header Content-Type "text/html; charset=utf-8"
      respond `<!doctype html><meta name="viewport" content="width=device-width"><title>${name}</title><p>${name} is only open at home.</p><p><a href="https://${address}/#/settings/remote">Remote access</a></p>` 403
    '';
  caddyfile = pkgs.writeText "Caddyfile" ''
    {
      admin unix//run/caddy/admin.sock
      auto_https off
      persist_config off
      servers {
        # Not HTTP/3: the firewall has no port open for it.
        protocols h1 h2
      }
    }
    ${lib.concatStrings sites}
  '';

  bun = "${lib.getExe pkgs.bun} --no-install ${../server}/address.ts";
  # The unit's, which a check can change.
  environment.LEGO_DNS_RESOLVERS = "1.1.1.1:53";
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
      # Also without an address: the certificate is there before that.
      users.groups.caddy.gid = config.ids.gids.caddy;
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
        # A failed unit would make every `erf deploy` undo itself.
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
    (lib.mkIf (address != null) {
      services.caddy = {
        enable = true;
        # Read here, so that a mistake in it stops the build.
        configFile = pkgs.runCommand "caddy.json" { } ''
          ${lib.getExe pkgs.caddy} adapt --adapter caddyfile --config ${caddyfile} > $out
        '';
        adapter = null;
      };
      systemd.services.caddy = {
        # On a box that was put back from a backup it is not there yet.
        unitConfig.ConditionPathExists = tls;
        serviceConfig.RuntimeDirectory = "caddy";
      };
      networking.firewall.allowedTCPPorts = [ 443 ];
      # By where they come from, not by the address they say they have: network.nix lets nothing else through to 443.
      networking.firewall.interfaces.erf-remote.allowedTCPPorts = [ outsidePort ];
      networking.firewall.extraCommands = "iptables -w -t nat -A erf-outside -i erf-remote -p tcp --dport 443 -j REDIRECT --to-ports ${toString outsidePort}";

      # A socket that only the proxy gets to: with a port, anyone on the box could say which visitor they are.
      systemd.services.erf-dashboard = {
        environment.ERF_OWN_ADDRESS = address;
        serviceConfig = {
          ExecStartPre = "+${pkgs.coreutils}/bin/install -d -m 0750 -o erf -g caddy /run/erf-https";
          ReadWritePaths = [ "-/run/erf-https" ];
        };
      };
    })
  ];
}
