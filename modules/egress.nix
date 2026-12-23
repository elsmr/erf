# What realms may talk to: nothing, unless the app's `network` says so. The rules are on the box, out of reach of root in
# a container, and match the app's whole range of users: a published port or a bridge container is `pasta` as the app's
# user, a container on the host's network can be any of the range.
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.erf;
  inherit (lib) mkOption types;
  realms = lib.filterAttrs (_: app: app.driver == "realm") cfg.apps;
  ports = app: [ app.meta.port ] ++ app.network.ports;

  range = app: "${toString app.subidBase}-${toString (app.subidBase + 65535)}";
  # What erf-engine runs Docker as: gid 65535 in the realm.
  engineGid = app: app.subidBase + 65534;

  # An app that may look up names has a resolver of its own: it logs what the app talks to and opens the firewall for the
  # names it may reach. Its address is on loopback, computed from the uid like everything else.
  hasNames = app: app.network.internet || app.network.domains != [ ];
  resolver =
    app: "127.53.${toString ((app.uid - 31000) / 256)}.${toString (lib.mod (app.uid - 31000) 256)}";
  resolverConfig =
    id: app:
    pkgs.writeText "erf-names-${id}.conf" (
      ''
        listen-address=${resolver app}
        bind-interfaces
        no-hosts
        log-queries
        log-facility=-
        # IPv6 is closed anyway, and HTTPS records can hide which name a connection is for.
        filter-AAAA
        filter-rr=HTTPS,SVCB
      ''
      + lib.optionalString (!app.network.internet) (
        # Every other name does not exist.
        "address=/#/\n"
        + lib.concatMapStrings (domain: ''
          server=/${domain}/#
          nftset=/${domain}/4#inet#erf#names_${id}
        '') app.network.domains
      )
    );

  chain = id: app: ''
    set names_${id} { type ipv4_addr; flags timeout; timeout 24h; }
    chain app_${id} {
      ct state established,related accept
      fib daddr type local tcp dport { ${
        lib.concatMapStringsSep ", " toString (
          ports app ++ lib.concatMap (other: ports cfg.apps.${other}) app.network.apps
        )
      } } accept
      meta skgid @downloading meta skgid ${toString (engineGid app)} jump internet
      meta skuid @building jump internet
      ${lib.optionalString (hasNames app) ''
        ip daddr ${resolver app} meta l4proto { tcp, udp } th dport 53 accept
        ip daddr @names_${id} ip daddr != @home accept
      ''}
      ${lib.concatMapStringsSep "\n  " (
        rule: "ip daddr ${rule.to} ${rule.protocol} dport ${toString rule.port} accept"
      ) app.network.allow}
      fib daddr type local counter goto refuse
      ${lib.optionalString app.network.lan ''
        ip daddr @home accept
        ip daddr 224.0.0.0/4 accept
        ip6 daddr { fe80::/10, fc00::/7, ff00::/8 } accept
      ''}
      ${lib.optionalString app.network.internet "jump internet"}
      counter goto refuse
    }
  '';

  rules = pkgs.writeText "erf-egress.nft" ''
    table inet erf
    # Not `delete`: the addresses that resolvers opened stay in their sets.
    flush table inet erf
    table inet erf {
      set home {
        type ipv4_addr; flags interval
        elements = { 10.0.0.0/8, 100.64.0.0/10, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16 }
      }
      set dns { type ipv4_addr; }
      # Filled by erf-apply while it downloads or builds an app.
      set downloading { typeof meta skgid; flags timeout; }
      set building { typeof meta skuid; flags timeout; }

      # Refused rather than dropped: programs then move on at once.
      chain refuse {
        meta l4proto tcp reject with tcp reset
        reject with icmpx admin-prohibited
      }
      chain internet {
        # IPv6 stays closed: devices at home can have public addresses there.
        meta nfproto ipv6 goto refuse
        ip daddr @dns meta l4proto { tcp, udp } th dport 53 accept
        ip daddr @home return
        ip daddr { 0.0.0.0/8, 127.0.0.0/8, 224.0.0.0/3 } return
        accept
      }
      ${lib.concatStrings (lib.mapAttrsToList chain realms)}
      # Whatever server an app asks, its own resolver answers. Not during a download, which needs
      # the registry's names.
      chain resolve {
        type nat hook output priority dstnat; policy accept;
        ${lib.concatStringsSep "\n        " (
          lib.mapAttrsToList (
            _: app:
            "meta skuid { ${toString app.uid}, ${range app} } meta skgid != @downloading meta skuid != @building meta l4proto { tcp, udp } th dport 53 dnat ip to ${resolver app}"
          ) (lib.filterAttrs (_: hasNames) realms)
        )}
      }
      chain output {
        type filter hook output priority filter; policy accept;
        meta skuid vmap { ${
          lib.concatStringsSep ", " (
            lib.concatLists (
              lib.mapAttrsToList (id: app: [
                "${toString app.uid} : jump app_${id}"
                "${range app} : jump app_${id}"
              ]) realms
            )
          )
        } }
      }
    }
  '';

  load = pkgs.writeShellScript "erf-egress" ''
    # Failing must show: realms start only if this succeeds.
    set -euo pipefail
    PATH=${
      lib.makeBinPath [
        pkgs.coreutils
        pkgs.nftables
        pkgs.gnused
      ]
    }
    servers=$(sed -nE 's/^nameserver ([0-9.]+)$/add element inet erf dns { \1 }/p' /etc/resolv.conf || true)
    { cat ${rules}; echo "flush set inet erf dns"; echo "$servers"; } | nft -f -
  '';
in
{
  options.erf.apps = mkOption {
    type = types.attrsOf (
      types.submodule {
        options.network = {
          internet = mkOption {
            type = types.bool;
            default = false;
            description = "Every address outside of the home network.";
          };
          domains = mkOption {
            type = types.listOf types.str;
            default = [ ];
            example = [ "example.com" ];
            description = "Names on the internet, with everything below them, for apps without `internet`.";
          };
          allow = mkOption {
            default = [ ];
            description = "Single destinations, also on the box or at home.";
            type = types.listOf (
              types.submodule {
                options = {
                  to = mkOption {
                    type = types.str;
                    example = "192.0.2.7";
                  };
                  port = mkOption { type = types.port; };
                  protocol = mkOption {
                    type = types.enum [
                      "tcp"
                      "udp"
                    ];
                    default = "tcp";
                  };
                };
              }
            );
          };
          lan = mkOption {
            type = types.bool;
            default = false;
            description = "Devices at home, for casting and discovery. Not the box itself.";
          };
          apps = mkOption {
            type = types.listOf types.str;
            default = [ ];
            description = "Other apps on the box, by their ports.";
          };
          ports = mkOption {
            type = types.listOf types.port;
            default = [ ];
            description = "Published ports besides meta.port.";
          };
          host = mkOption {
            type = types.bool;
            default = false;
            description = "May use the box's network directly (network_mode: host).";
          };
        };
      }
    );
  };

  config = lib.mkIf (realms != { }) {
    systemd.services =
      lib.mapAttrs' (
        id: app:
        lib.nameValuePair "erf-names-${id}" {
          # Comes and goes with the app's user@<uid>.service.
          unitConfig.StopWhenUnneeded = true;
          after = [ "erf-egress.service" ];
          serviceConfig = {
            ExecStart = "${lib.getExe pkgs.dnsmasq} --keep-in-foreground --user= --conf-file=${resolverConfig id app}";
            DynamicUser = true;
            # Binding to port 53, filling sets.
            AmbientCapabilities = [
              "CAP_NET_ADMIN"
              "CAP_NET_BIND_SERVICE"
            ];
            CapabilityBoundingSet = [
              "CAP_NET_ADMIN"
              "CAP_NET_BIND_SERVICE"
            ];
            Restart = "always";
          };
        }
      ) (lib.filterAttrs (_: hasNames) realms)
      // {
        # Realms require it: no rules, no apps. Reloaded in one transaction, so there is never a moment without.
        erf-egress = {
          wantedBy = [ "multi-user.target" ];
          wants = [ "network-pre.target" ];
          before = [ "network-pre.target" ];
          unitConfig.DefaultDependencies = false;
          after = [ "sysinit.target" ];
          reloadIfChanged = true;
          serviceConfig = {
            Type = "oneshot";
            RemainAfterExit = true;
            ExecStart = load;
            ExecReload = load;
          };
        };
        erf-egress-dns.serviceConfig = {
          Type = "oneshot";
          ExecStart = "${pkgs.systemd}/bin/systemctl reload erf-egress.service";
        };
      };
    # The router's address, once DHCP has told it.
    systemd.paths.erf-egress-dns = {
      wantedBy = [ "multi-user.target" ];
      pathConfig = {
        PathChanged = "/etc/resolv.conf";
        Unit = "erf-egress-dns.service";
      };
    };
  };
}
