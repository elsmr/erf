# The network of each app: who can open it (ingress), and what it can reach (egress), which is nothing unless something
# here says so. The rules are on the box, out of reach of root in a container, and match the app's whole range of users:
# a published port or a bridge container is `pasta` as the app's user, a container on the box's network can be any of it.
#
# The box itself is closed as well, the dashboard above all: an app gets to see the cookie of a signed-in device that opens
# it (see server/people.ts), and must not control the others with that.
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.erf;
  inherit (lib) mkOption types;
  apps = cfg.apps;

  range = app: "${toString app.subidBase}-${toString (app.subidBase + 65535)}";

  # An app that may look up names has a resolver of its own: it logs what the app talks to and opens the firewall for the
  # names it may reach. Its address is on loopback, computed from the uid like everything else.
  withNames = lib.filterAttrs (_: app: app.egress.internet.mode != "none") apps;
  resolver =
    app: "127.53.${toString ((app.uid - 31000) / 256)}.${toString (lib.mod (app.uid - 31000) 256)}";
  # Another list is another set: what was opened for a site that people took off the list closes at once.
  setOf =
    id: app:
    "names_${id}_${lib.substring 0 8 (builtins.hashString "sha256" (toString app.egress.internet.names))}";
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
      # Names at home, and which devices there are.
      + lib.optionalString (app.egress.lan.mode == "none") ''
        domain-needed
        bogus-priv
        stop-dns-rebind
        local=/lan/local/internal/home.arpa/
      ''
      + lib.optionalString (app.egress.internet.mode == "listed") (
        # Every other name does not exist.
        "address=/#/\n"
        + lib.concatMapStrings (name: ''
          server=/${name}/#
          nftset=/${name}/4#inet#erf#${setOf id app}
        '') app.egress.internet.names
      )
    );

  # Filling sets takes the right to change every rule, and it reads what apps and the internet send it.
  capabilities =
    app:
    [ "CAP_NET_BIND_SERVICE" ] ++ lib.optional (app.egress.internet.mode == "listed") "CAP_NET_ADMIN";

  chain =
    id: app:
    let
      inherit (app.egress) internet lan;
    in
    ''
      set ${setOf id app} { type ipv4_addr; flags timeout; timeout 24h; }
      chain app_${id} {
        # Answers to visitors. What the app itself opens is judged on every packet, or it would outlive a grant.
        ct direction reply ct state established,related accept
        fib daddr type local tcp dport { ${
          lib.concatMapStringsSep ", " toString (
            [ app.meta.port ] ++ app.ports ++ map (other: apps.${other}.meta.port) (
              # The port of one that is not installed can be another app's.
              lib.filter (other: apps.${other}.enable or false) app.egress.apps
            )
          )
        } } accept
        meta skgid @downloading meta skgid ${toString app.engineGid} jump internet
        ${lib.optionalString (internet.mode != "none") "ip daddr ${resolver app} meta l4proto { tcp, udp } th dport 53 accept"}
        fib daddr type local counter goto refuse
        # Link-local addresses of the box itself.
        oifname "lo" counter goto refuse
        ${lib.optionalString (lan.mode == "all") ''
          ip daddr @home accept
          ip daddr 224.0.0.0/4 accept
          ip6 daddr { fe80::/10, fc00::/7, ff00::/8 } accept
        ''}
        ${lib.optionalString (lan.mode == "listed" && lan.devices != [ ])
          "ip daddr { ${lib.concatMapStringsSep ", " (device: device.id) lan.devices} } accept"
        }
        ${lib.optionalString (internet.mode == "listed") "ip daddr @${setOf id app} jump internet"}
        ${lib.optionalString (internet.mode == "open") "jump internet"}
        counter goto refuse
      }
    '';

  rules = pkgs.writeText "erf-egress.nft" ''
    table inet erf
    # Not `delete`: the addresses that resolvers opened stay in their sets.
    flush table inet erf
    table inet erf {
      # And the networks the box is on, whatever their addresses; see below.
      set home { type ipv4_addr; flags interval; auto-merge; }
      set dns { type ipv4_addr; }
      # Filled by erf-apply while it downloads an app.
      set downloading { typeof meta skgid; flags timeout; }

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
        fib daddr type local return
        accept
      }
      ${lib.concatStrings (lib.mapAttrsToList chain apps)}
      # Whatever server an app asks, its own resolver answers. Not during a download, which needs the registry's names.
      chain resolve {
        type nat hook output priority dstnat; policy accept;
        ${lib.concatStringsSep "\n    " (
          lib.mapAttrsToList (
            _: app:
            "meta skuid { ${toString app.uid}, ${range app} } meta skgid != @downloading meta l4proto { tcp, udp } th dport 53 dnat ip to ${resolver app}"
          ) withNames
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
              ]) apps
            )
          )
        } }
        # An app that these rules don't know, because newer ones did not load.
        meta skuid { 31000-59999, 524288-1901068287 } counter goto refuse
      }
    }
    flush set inet erf dns
    flush set inet erf home
    add element inet erf home { 10.0.0.0/8, 100.64.0.0/10, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16 }
  '';

  load = pkgs.writeShellScript "erf-egress" ''
    # Failing must show: apps start only if this succeeds.
    set -euo pipefail
    PATH=${
      lib.makeBinPath [
        pkgs.coreutils
        pkgs.gnused
        pkgs.iproute2
        pkgs.nftables
        pkgs.systemd
      ]
    }
    servers=$(sed -nE 's/^nameserver ([0-9.]+)$/add element inet erf dns { \1 }/p' /etc/resolv.conf || true)
    networks=$(ip -4 -o route show scope link | sed -nE 's|^([0-9.]+(/[0-9]+)?) .*|add element inet erf home { \1 }|p')
    new=$(cat ${rules} && echo "$servers" && echo "$networks")
    # A set of an older version that can't become one of this version: then without what resolvers opened.
    # Not `<<<`: above 64 KB it takes a temporary file, and a full disk would keep new rules out.
    printf '%s\n' "$new" | nft -f - || {
      printf '%s\n' "table inet erf" "delete table inet erf" "$new" | nft -f -
      # They only open what they look up, not what they still know.
      systemctl kill --signal=HUP 'erf-names-*'
    }
  '';

  name = types.strMatching "([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]";
  address = types.strMatching "((25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])\\.){3}(25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])";
in
{
  options.erf.apps = mkOption {
    type = types.attrsOf (
      types.submodule {
        options = {
          ports = mkOption {
            type = types.listOf types.port;
            default = [ ];
            description = "Published ports besides meta.port.";
          };
          hostNetwork = mkOption {
            type = types.bool;
            default = false;
            description = "May use the box's network directly (network_mode: host), for discovery at home.";
          };
          ingress.from = mkOption {
            # "private" takes a VPN and "public" a tunnel, which erf does not have yet.
            type = types.enum [ "lan" ];
            default = "lan";
            description = "Who can open it.";
          };
          egress = {
            internet = mkOption {
              default = { };
              type = types.submodule {
                options = {
                  mode = mkOption {
                    type = types.enum [
                      "none"
                      "listed"
                      "open"
                    ];
                    default = "none";
                  };
                  names = mkOption {
                    type = types.listOf name;
                    default = [ ];
                    example = [ "example.com" ];
                    description = "Sites for `listed`, with everything below them.";
                  };
                };
              };
            };
            lan = mkOption {
              default = { };
              description = "Other devices at home, not the box itself.";
              type = types.submodule {
                options = {
                  mode = mkOption {
                    type = types.enum [
                      "none"
                      "listed"
                      "all"
                    ];
                    default = "none";
                  };
                  devices = mkOption {
                    default = [ ];
                    description = "For `listed`.";
                    type = types.listOf (
                      types.submodule {
                        options = {
                          id = mkOption {
                            type = address;
                            example = "192.168.1.20";
                          };
                          name = mkOption {
                            type = types.str;
                            default = "";
                          };
                        };
                      }
                    );
                  };
                };
              };
            };
            apps = mkOption {
              # Also one that is gone: an update that drops an app must not break boxes where another one may use it.
              type = types.listOf (types.strMatching "[a-z0-9]+");
              default = [ ];
              description = "Other apps on the box, each on the port it answers on.";
            };
          };
        };
      }
    );
  };

  config = {
    assertions =
      let
        # Not all there are: a new one in the catalog must not get in the way of an own app.
        ports = lib.concatMap (app: lib.optionals app.enable ([ app.meta.port ] ++ app.ports)) (lib.attrValues apps);
      in
      [
        {
          assertion = lib.allUnique (ports ++ [ cfg.dashboardPort ] ++ config.services.openssh.ports);
          message = "erf: two apps, or an app and the box itself, use the same port";
        }
      ];

    # Each part that people chose replaces that of app.json as a whole.
    erf.apps = lib.mapAttrs (
      _: chosen: lib.mapAttrs (_: lib.mapAttrs (_: lib.mkForce)) (lib.intersectAttrs { ingress = null; egress = null; } chosen)
    ) (lib.intersectAttrs cfg.catalog cfg.state.apps);

    networking.firewall.allowedTCPPorts = lib.concatLists (
      lib.mapAttrsToList (_: app: [ app.meta.port ] ++ app.ports) (
        lib.filterAttrs (_: app: app.enable && app.ingress.from == "lan") apps
      )
    );

    systemd.services =
      lib.mapAttrs' (
        id: app:
        lib.nameValuePair "erf-names-${id}" {
          # Comes and goes with the app's user@<uid>.service.
          wantedBy = [ "user@${toString app.uid}.service" ];
          unitConfig.StopWhenUnneeded = true;
          after = [ "erf-egress.service" ];
          serviceConfig = {
            ExecStart = "${lib.getExe pkgs.dnsmasq} --keep-in-foreground --user= --conf-file=${resolverConfig id app}";
            DynamicUser = true;
            AmbientCapabilities = capabilities app;
            CapabilityBoundingSet = capabilities app;
            RestrictAddressFamilies = [
              "AF_INET"
              "AF_INET6"
              "AF_NETLINK"
              "AF_UNIX"
            ];
            SystemCallFilter = "@system-service";
            MemoryDenyWriteExecute = true;
            Restart = "always";
            # What the app talks to: `journalctl --namespace=erf-names`.
            LogNamespace = "erf-names";
          };
        }
      ) withNames
      // {
        # Apps require it: no rules, no apps. Reloaded in one transaction, so there is never a moment without.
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
    # The router's address and the box's network, once DHCP has told it.
    systemd.paths.erf-egress-dns = {
      wantedBy = [ "multi-user.target" ];
      pathConfig = {
        PathChanged = "/etc/resolv.conf";
        Unit = "erf-egress-dns.service";
      };
    };

    # It says a lot about the people of the box: kept for 30 days, and apart from the box's own log, which has no such limit.
    environment.etc."systemd/journald@erf-names.conf".text = ''
      [Journal]
      Storage=persistent
      MaxRetentionSec=30day
      # Whole files get deleted.
      MaxFileSec=1day
      SystemMaxUse=500M
    '';
  };
}
