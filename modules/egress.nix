# The network of each app: who can open it (ingress), and what it can reach (egress), which is nothing unless something
# here says so. The rules are on the box, out of reach of root in a container, and match the app's whole range of users:
# a published port or a bridge container is `pasta` as the app's user, a container on the box's network can be any of it.
#
# The box itself is closed as well, the dashboard above all: an app gets to see the cookie of a signed-in device that opens
# it (see packages/server/people.ts), and must not control the others with that.
{
  config,
  lib,
  pkgs,
  ...
}:
let
  inherit (import ../lib/app-file.nix { inherit lib; })
    boxPorts
    signInDoor
    appNetwork
    inAppNetwork
    ;
  cfg = config.erf;
  apps = cfg.apps;

  # Of what an app with a network card of its own sends, nothing says whose it is but the card: see `onBridge` below.
  taps = lib.filterAttrs (_: app: app.enable && app.tap != null) apps;
  marks = what: lib.concatStringsSep ", " (lib.mapAttrsToList (id: app: "${toString app.uid} : ${what}${id}") taps);

  # On the box's network an app may open any port on 127.0.0.1, and reach those it opened itself: `input` sees who listens.
  # Such connections have this as their mark, which is no app's uid. Only over `lo`: a program can also send to 127.0.0.1 over
  # a network card, which `input` never sees.
  onBoxNetwork = lib.filterAttrs (_: app: app.hostNetwork != null) apps;
  toItself = app: toString (app.uid + 65536);

  range = app: "${toString app.subidBase}-${toString (app.subidBase + 65535)}";

  # The other apps that it may use. The ports of one that is not installed can be another app's.
  usable = app: lib.filterAttrs (id: other: other.enable && app.egress.apps ? ${id}) apps;

  # An app that may look up names has a resolver of its own: it logs what the app talks to, knows the other apps it may use
  # and opens the firewall for the names it may reach. Its address is on loopback, computed from the uid like everything else.
  # The one that answers the home looks up what devices ask it: anything, and as it is.
  answers = id: id == cfg.homeDnsApp;
  withNames = lib.filterAttrs (id: app: app.egress.internet.mode != "none" || usable app != { } || answers id) apps;
  resolver =
    app: "127.53.${toString ((app.uid - 31000) / 256)}.${toString (lib.mod (app.uid - 31000) 256)}";
  # The same one, for who isn't on the box's loopback: the other half of the addresses of apps.
  resolverForTap =
    app: "198.19.${toString ((app.uid - 31000) / 256)}.${toString (lib.mod (app.uid - 31000) 256)}";
  # Another list is another set: what was opened for a site that people took off the list closes at once.
  setOf =
    id: app:
    "names_${id}_${lib.substring 0 8 (builtins.hashString "sha256" (toString app.egress.internet.names))}";
  resolverConfig =
    id: app:
    pkgs.writeText "erf-names-${id}.conf" (
      ''
        listen-address=${resolver app}${lib.optionalString (app.tap != null) ",${resolverForTap app}"}
        bind-interfaces
        no-hosts
      ''
      # Without a log: that would be of everyone at home.
      + lib.optionalString (answers id) ''
        no-resolv
        server=127.0.0.1#${toString cfg.homeDnsPort}
        cache-size=0
      ''
      + lib.optionalString (!answers id) ''
        # With a number, that says which answer belongs to which question.
        log-queries=extra
        log-facility=-
        # IPv6 is closed anyway, and HTTPS records can hide which name a connection is for.
        filter-AAAA
        filter-rr=HTTPS,SVCB
      ''
      # Names at home, and which devices there are.
      + lib.optionalString (app.egress.lan.mode == "none" && !answers id) ''
        domain-needed
        bogus-priv
        stop-dns-rebind
        local=/lan/local/internal/home.arpa/
      ''
      # As an answer for IPv6 the name exists as well, or some programs give up on it.
      + lib.concatStrings (
        lib.mapAttrsToList (name: other: ''
          host-record=${name},${inAppNetwork other.uid}
          local=/${name}/
        '') (usable app)
      )
      # Every other name does not exist.
      + lib.optionalString (app.egress.internet.mode != "open" && !answers id) "address=/#/\n"
      + lib.optionalString (app.egress.internet.mode == "listed") (
        lib.concatMapStrings (name: ''
          ${lib.optionalString (!answers id) "server=/${name}/#"}
          nftset=/${name}/4#inet#erf#${setOf id app}
        '') app.egress.internet.names
      )
    );

  # Filling sets takes the right to change every rule, and it reads what apps and the internet send it.
  capabilities =
    app:
    [ "CAP_NET_BIND_SERVICE" ] ++ lib.optional (app.egress.internet.mode == "listed") "CAP_NET_ADMIN";

  # Someone can have written state.json by hand: what is not right there closes, and must not keep the box from changes.
  readIngress =
    chosen:
    let
      ingress = if lib.isAttrs chosen then chosen else { from = null; };
      oneOf = words: value: if lib.elem value words then value else "apps";
      levels = [
        "apps"
        "lan"
        "private"
      ];
    in
    lib.filterAttrs (name: value: name == "whole" && value == true || name == "name" && lib.isString value) ingress
    // lib.optionalAttrs (ingress ? from) { from = oneOf (levels ++ [ "public" ]) ingress.from; }
    // lib.optionalAttrs (lib.isAttrs (ingress.ports or null)) { ports = lib.mapAttrs (_: oneOf levels) ingress.ports; };

  readMdns =
    chosen:
    lib.genAttrs [ "query" "respond" ] (what: lib.mkForce (lib.isAttrs chosen && chosen.${what} or false == true));

  # Of installed apps, only for others: the firewall has them closed too (network.nix).
  onlyForApps = lib.concatMap (app: lib.filter (port: port.from == "apps") (lib.attrValues app.opens)) (
    lib.filter (app: app.enable) (lib.attrValues apps)
  );

  withSignIn = lib.filterAttrs (_: app: app.enable && app.signsIn) apps;

  portsOf =
    protocol: app:
    map (one: one.port) (lib.filter (one: one.protocol == protocol && one.type != "dns") (lib.attrValues app.ports));

  # Of the box: its own ones, and those of the apps it may use.
  reachable =
    protocol: app:
    lib.unique (portsOf protocol app ++ lib.concatMap (portsOf protocol) (lib.attrValues (usable app)));

  toPorts =
    protocol: ports: rule:
    lib.optionalString (ports != [ ]) "${protocol} dport { ${lib.concatMapStringsSep ", " toString ports} } ${rule}";

  # Who answers over mDNS has a name at home that ends in .local, and says first which one it wants (RFC 6762, 8.1). Both show in
  # the head of the message. LLMNR and NetBIOS give names too, and no app gets those. What someone sends as one packet and the
  # kernel cuts up (UDP_SEGMENT) is judged by its first part, so `query` alone only holds who doesn't try to get around it.
  namesAtHome =
    app: no:
    let
      mdns = mdnsOf app;
    in
    lib.concatStringsSep "\n    " (
      [
        "udp sport { 137, 5355 } ${no}"
        "udp dport { 137, 5355 } ${no}"
      ]
      ++ lib.optionals (!mdns.respond) (
        if mdns.query then
          [
            "udp sport 5353 udp dport != 5353 ${no}"
            "udp dport 5353 @th,80,1 1 ${no}"
            "udp dport 5353 @th,128,16 != 0 ${no}"
          ]
        else
          [
            "udp sport 5353 ${no}"
            "udp dport 5353 ${no}"
          ]
      )
    );
  # An app in a network of its own hears no answers, also not that a name is taken.
  mdnsOf =
    app:
    if app.hostNetwork != null || app.runtime == "vm" then
      app.mdns
    else
      {
        query = false;
        respond = false;
      };
  # To all at home. Whoever may respond has to ask as well, whether its name is free.
  asks = app: (mdnsOf app).query || (mdnsOf app).respond;

  chain =
    id: app:
    let
      inherit (app.egress) internet lan;
    in
    ''
      set ${setOf id app} { type ipv4_addr; flags timeout; timeout 24h; }
      counter sent_${id} { }
      counter received_${id} { }
      chain refuse_${id} {
        limit rate 1/second burst 30 packets log prefix "${id}" group ${toString refusedGroup}
        counter goto refuse
      }
      ${lib.optionalString (onBoxNetwork ? ${id}) ''
        # Filled by systemd: see NFTSet in realms.nix.
        set own_${id} { type cgroupsv2; }
        chain own_${id} {
          # Once it is open. Every new one is judged, also between the same two ports as one before.
          tcp flags & (syn | ack) != syn ct state established accept
          socket cgroupv2 level 3 @own_${id} accept
          goto refuse_${id}
        }
      ''}
      chain app_${id} {
        ${lib.optionalString (onBoxNetwork ? ${id}) "oifname \"lo\" ct mark ${toItself app} accept"}
        # For counting, below.
        ct mark set ${toString app.uid}
        # Before answers to visitors: a device can ask it for its name.
        ${namesAtHome app "goto refuse_${id}"}
        # Answers to visitors. What the app itself opens is judged on every packet, or it would outlive a grant.
        ct direction reply ct state established,related accept
        ${lib.optionalString (taps ? ${id} && withNames ? ${id}) "ip daddr ${resolverForTap app} meta l4proto { tcp, udp } th dport 53 accept"}
        # Where that app has nothing: the rest got another address in `resolve`.
        ip daddr ${appNetwork} goto refuse_${id}
        ${lib.concatMapStringsSep "\n    " (
          protocol: toPorts protocol (reachable protocol app) "fib daddr type local accept"
        ) [ "tcp" "udp" ]}
        ${lib.optionalString (withSignIn ? ${id})
          "ip daddr 127.0.0.1 tcp dport { ${toString signInDoor.port}, ${toString signInDoor.httpsPort} } accept"
        }
        # Devices outside, which are in the ranges for home.
        oifname "erf-remote" goto refuse_${id}
        meta skgid @downloading meta skgid ${toString app.engineGid} jump internet
        ${lib.optionalString (withNames ? ${id}) "ip daddr ${resolver app} meta l4proto { tcp, udp } th dport 53 accept"}
        ${lib.optionalString (onBoxNetwork ? ${id})
          "oifname \"lo\" ip daddr 127.0.0.1 meta l4proto { tcp, udp } ct state new ct mark set ${toItself app} accept"
        }
        fib daddr type local goto refuse_${id}
        # Link-local addresses of the box itself.
        oifname "lo" goto refuse_${id}
        ${lib.optionalString (asks app) ''
          ip daddr 224.0.0.251 udp dport 5353 accept
          ip6 daddr ff02::fb udp dport 5353 accept
        ''}
        # The router looks up names for anyone, which is a way out to the internet.
        ${lib.optionalString (internet.mode == "none")
          "ip daddr @dns meta l4proto { tcp, udp } th dport 53 goto refuse_${id}"
        }
        ${lib.optionalString (lan.mode == "all") ''
          ip daddr @home accept
          ip daddr 224.0.0.0/4 accept
          ip6 daddr { fe80::/10, fc00::/7, ff00::/8 } accept
        ''}
        # Only at home: people type these, and an address elsewhere would open the internet.
        ${lib.optionalString (lan.mode == "listed" && lan.devices != [ ])
          "ip daddr @home ip daddr { ${lib.concatMapStringsSep ", " (device: device.id) lan.devices} } accept"
        }
        ${lib.optionalString (internet.mode == "listed") "ip daddr @${setOf id app} jump internet"}
        ${lib.optionalString (internet.mode == "open") "jump internet"}
        goto refuse_${id}
      }
    '';

  # For who has a network card of its own, on the bridge (vm.nix): what may pass there to a device at home does. All else comes
  # to the box, whatever gateway it was meant for, with the app's uid as its mark, and is judged by the same chain as that of
  # any app. What that allows, the box sends on under its own address.
  onBridge = ''
    table bridge erf
    flush table bridge erf
    table bridge erf {
      set home { type ipv4_addr; flags interval; auto-merge; }
      chain prerouting {
        type filter hook prerouting priority filter; policy accept;
        iifname vmap { ${lib.concatStringsSep ", " (lib.mapAttrsToList (id: app: "\"${app.tap}\" : jump from_${id}") taps)} }
      }
      chain forward {
        type filter hook forward priority filter; policy accept;
        oifname vmap { ${lib.concatStringsSep ", " (lib.mapAttrsToList (id: app: "\"${app.tap}\" : jump to_${id}") taps)} }
      }
      ${lib.concatStrings (
        lib.mapAttrsToList (
          id: app:
          let
            inherit (app.egress) lan;
            devices = lib.concatMapStringsSep ", " (device: device.id) lan.devices;
          in
          ''
            chain from_${id} {
              meta mark set ${toString app.uid}
              # Nothing in a VLAN: the lines below would look past that.
              ether type != { ip, ip6, arp } drop
              ether type arp accept
              # Its address at home, from the router. Only to all: to one address it would be a way out.
              ip daddr 255.255.255.255 udp sport 68 udp dport 67 accept
              # What answers it, even with a refusal, would send that elsewhere.
              ip saddr != @home drop
              # Of a part of a packet, the lines below don't see all that they judge.
              exthdr frag exists drop
              ${lib.optionalString (!(mdnsOf app).respond) "ip frag-off & 0x3fff != 0 udp dport 5353 drop"}
              ${namesAtHome app "goto turned"}
              ${lib.optionalString (asks app) ''
                ip daddr 224.0.0.251 udp dport 5353 accept
                ip6 saddr { fe80::/10, fc00::/7 } ip6 daddr ff02::fb udp dport 5353 accept
              ''}
              ${lib.optionalString (lan.mode != "none") "meta l4proto { tcp, udp } th dport 53 goto turned"}
              ${lib.optionalString (lan.mode == "all") ''
                ip daddr @home accept
                ip daddr { 224.0.0.0/4, 255.255.255.255 } accept
                ip6 saddr { ::, fe80::/10, fc00::/7 } ip6 daddr { fe80::/10, fc00::/7, ff00::/8 } accept
                # From any address, or it would wait for the router instead of being refused.
                icmpv6 type nd-neighbor-solicit ip6 daddr { fe80::/10, fc00::/7, ff00::/8 } accept
              ''}
              ${lib.optionalString (lan.mode == "listed" && lan.devices != [ ])
                "ip daddr @home ip daddr { ${devices} } accept"
              }
              goto turned
            }
            # Others at home open its ports on the box, like those of any app.
            chain to_${id} {
              ${
                if lan.mode == "all" then
                  "accept"
                else
                  ''
                    ether type arp accept
                    udp sport 67 udp dport 68 accept
                    ${lib.optionalString (asks app) "udp dport 5353 accept"}
                    ${lib.optionalString (lan.mode == "listed" && lan.devices != [ ]) "ip saddr { ${devices} } accept"}
                    drop
                  ''
              }
            }
          ''
        ) taps
      )}
      # vm.nix gives it the box's own address (MAC). IPv6 only at home, as for all apps.
      chain turned {
        ether type ip meta pkttype set host accept
        meta l4proto tcp reject with tcp reset
        reject with icmpx admin-prohibited
      }
    }
  '';
  forTaps = ''
    chain resolve_taps {
      type nat hook prerouting priority dstnat; policy accept;
      ${lib.concatStringsSep "\n    " (
        lib.mapAttrsToList (_: app: "meta mark ${toString app.uid} meta l4proto { tcp, udp } th dport 53 dnat ip to ${resolverForTap app}") (
          lib.intersectAttrs withNames taps
        )
      )}
      # As in `resolve`, but not to the loopback, where nothing from outside should get.
      ${lib.concatStringsSep "\n    " (
        lib.mapAttrsToList (_: app: ''
          ${lib.optionalString (app.page != null) "meta mark { ${markList} } ip daddr ${inAppNetwork app.uid} tcp dport 80 redirect to :${toString app.page.port}"}
          ${lib.concatMapStringsSep "\n    " (
            protocol: toPorts protocol (portsOf protocol app) "meta mark { ${markList} } ip daddr ${inAppNetwork app.uid} redirect"
          ) [ "tcp" "udp" ]}
        '') (lib.filterAttrs (_: app: app.enable) apps)
      )}
    }
    chain forward {
      type filter hook forward priority filter; policy accept;
      meta mark vmap { ${marks "jump app_"} }
      # What comes back. The rest is refused in vm.nix.
      counter name ct mark map { ${counters "received"} }
    }
    # QEMU passes on who visits, and the machine would answer them over its card at home, from an address that they didn't ask.
    # So it sees all of them as the box. After `input` and the firewall, which judge the real address.
    chain as_box {
      ${toPorts "tcp" (lib.concatMap (portsOf "tcp") (lib.attrValues taps)) "ip saddr != 127.0.0.0/8 snat ip to 127.0.0.1"}
    }
    chain visit {
      type nat hook input priority srcnat; policy accept;
      jump as_box
    }
    chain leave {
      type nat hook postrouting priority srcnat; policy accept;
      # The same for the box and its apps, at its address at home: for what stays on the box, `visit` is too late.
      oifname "lo" jump as_box
      meta mark { ${markList} } masquerade
    }
  '';
  markList = lib.concatMapStringsSep ", " (app: toString app.uid) (lib.attrValues taps);

  counters = kind: lib.concatStringsSep ", " (lib.mapAttrsToList (id: app: "${toString app.uid} : \"${kind}_${id}\"") apps);

  homes = "10.0.0.0/8, 100.64.0.0/10, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16";

  # Of nflog: what was refused goes to a program that writes it down, instead of to the kernel's log.
  refusedGroup = 1;
  refusedConfig = pkgs.writeText "erf-refused.conf" ''
    [global]
    logfile="syslog"
    loglevel=7
    stack=log1:NFLOG,base1:BASE,ifi1:IFINDEX,ip2str1:IP2STR,print1:PRINTPKT,sys1:SYSLOG
    [log1]
    group=${toString refusedGroup}
    [sys1]
    facility=LOG_DAEMON
    level=LOG_INFO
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
        ${lib.concatStringsSep "\n    " (
          lib.mapAttrsToList (
            _: app:
            "meta skuid { ${toString app.uid}, ${range app} } ip daddr ${signInDoor.address} tcp dport { 80, 443 } dnat ip to 127.0.0.1 : tcp dport map { 80 : ${toString signInDoor.port}, 443 : ${toString signInDoor.httpsPort} }"
          ) withSignIn
        )}
        # What an app is called for the others. Whether one may reach it is up to the chain below.
        ${lib.concatStringsSep "\n    " (
          lib.mapAttrsToList (_: app: ''
            ${lib.optionalString (app.page != null) "ip daddr ${inAppNetwork app.uid} tcp dport 80 dnat ip to 127.0.0.1:${toString app.page.port}"}
            ${lib.concatMapStringsSep "\n    " (
              protocol: toPorts protocol (portsOf protocol app) "ip daddr ${inAppNetwork app.uid} dnat ip to 127.0.0.1"
            ) [ "tcp" "udp" ]}
          '') (lib.filterAttrs (_: app: app.enable) apps)
        )}
      }
      chain output {
        type filter hook output priority filter; policy accept;
        # The proxy goes on for a day with what someone had open at an https address.
        ${toPorts "tcp" (map (one: one.port) (lib.filter (one: one.protocol == "tcp") onlyForApps)) "meta skuid ${toString config.ids.uids.caddy} ct direction original goto refuse"}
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
      # What really comes and goes. By mark: a packet that comes in belongs to no user yet.
      chain input {
        type filter hook input priority filter; policy accept;
        ${lib.optionalString (taps != { }) "meta mark vmap { ${marks "jump app_"} }"}
        ${lib.optionalString (onBoxNetwork != { })
          "ct mark vmap { ${lib.concatStringsSep ", " (lib.mapAttrsToList (id: app: "${toItself app} : jump own_${id}") onBoxNetwork)} }"
        }
        ${lib.optionalString (apps != { }) "iifname != \"lo\" counter name ct mark map { ${counters "received"} }"}
      }
      chain postrouting {
        type filter hook postrouting priority filter; policy accept;
        ${lib.optionalString (apps != { }) "oifname != \"lo\" counter name ct mark map { ${counters "sent"} }"}
      }
      ${lib.optionalString (taps != { }) forTaps}
    }
    ${lib.optionalString (taps != { }) ''
      ${onBridge}
      flush set bridge erf home
      add element bridge erf home { ${homes} }
    ''}
    flush set inet erf dns
    flush set inet erf home
    add element inet erf home { ${homes} }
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
    # On the box itself, so that nothing for these addresses ever leaves it, also without a network.
    ip route replace local ${appNetwork} dev lo src 127.0.0.1
    servers=$(sed -nE 's/^nameserver ([0-9.]+)$/add element inet erf dns { \1 }/p' /etc/resolv.conf || true)
    networks=$(ip -4 -o route show scope link | sed -nE 's|^([0-9.]+(/[0-9]+)?) .*|add element inet erf home { \1 }|p')
    ${lib.optionalString (taps != { }) ''
      networks+=$'\n'$(sed -n 's/ inet erf / bridge erf /p' <<< "$networks")
    ''}
    new=$(cat ${rules} && echo "$servers" && echo "$networks")
    # A set of an older version that can't become one of this version: then without what resolvers opened.
    # Not `<<<`: above 64 KB it takes a temporary file, and a full disk would keep new rules out.
    printf '%s\n' "$new" | nft -f - || {
      printf '%s\n' "table inet erf" "delete table inet erf" "$new" | nft -f -
      # They only open what they look up, not what they still know.
      systemctl kill --signal=HUP 'erf-names-*'
    }
    # Of apps that run already, for when the sets are new.
    ${lib.concatStringsSep "\n" (
      lib.mapAttrsToList (id: app: ''
        group=user.slice/user-${toString app.uid}.slice/user@${toString app.uid}.service
        # It can stop in between.
        [ ! -e /sys/fs/cgroup/$group ] || nft add element inet erf own_${id} "{ \"$group\" }" || true
      '') onBoxNetwork
    )}
  '';
in
{
  config = {
    assertions =
      let
        # Not all there are: a new one in the catalog must not get in the way of an own app.
        used =
          protocol:
          lib.concatMap (app: portsOf protocol app ++ lib.optional (app.dnsPort != null) app.dnsPort) (
            lib.filter (app: app.enable && app.mistake == null) (lib.attrValues apps)
          );
      in
      [
        {
          assertion =
            lib.allUnique (
              used "tcp"
              ++ boxPorts.tcp
              ++ [ cfg.dashboardPort ]
              ++ config.services.openssh.ports
              ++ lib.optionals (cfg.address != null) [
                443
                signInDoor.httpsPort
                cfg.outsidePort
              ]
            )
            && lib.allUnique (used "udp" ++ boxPorts.udp);
          message = "erf: two apps, or an app and the box itself, use the same port";
        }
      ];

    # Each part that people chose replaces that of app.toml as a whole.
    erf.apps = lib.mapAttrs (
      _: chosen:
      lib.mapAttrs (
        _:
        lib.mapAttrs (
          part: value: lib.mkForce (if part == "apps" then lib.genAttrs value (_: { }) else value)
        )
      ) (lib.intersectAttrs { egress = null; } chosen // lib.optionalAttrs (chosen ? ingress) { ingress = readIngress chosen.ingress; })
      // lib.optionalAttrs (chosen ? mdns) { mdns = readMdns chosen.mdns; }
    ) (lib.intersectAttrs cfg.catalog cfg.state.apps);

    networking.firewall =
      let
        open =
          protocol:
          lib.concatMap (
            app:
            lib.subtractLists (lib.optional (app.signIn.door or false) app.page.port) (
              map (one: one.port) (lib.filter (one: one.protocol == protocol && one.from != "apps") (lib.attrValues app.opens))
            )
          ) (lib.filter (app: app.enable) (lib.attrValues apps));
      in
      {
        allowedTCPPorts = open "tcp";
        allowedUDPPorts = open "udp";
        # Of apps that can have the box's sign-in in front: erf-app-<id> opens them, see realms.nix.
        extraPackages = [ pkgs.ipset ];
        extraCommands = ''
          ipset create -exist erf-ports bitmap:port range 0-65535
          iptables -w -A nixos-fw -p tcp -m set --match-set erf-ports dst -j nixos-fw-accept
        ''
        # Judged by the rules above already.
        + lib.concatMapStrings (app: "iptables -w -A nixos-fw -m mark --mark ${toString app.uid} -j nixos-fw-accept\n") (lib.attrValues taps);
      };

    systemd.services =
      lib.mapAttrs' (
        id: app:
        lib.nameValuePair "erf-names-${id}" {
          # Comes and goes with what runs the app. A switch starts what a target newly wants, but not what a service does that
          # goes on running, as a virtual machine does.
          wantedBy = [ (if app.tap == null then "user@${toString app.uid}.service" else app.target) ];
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
        # In the same journal as the names, and in lines like the kernel's own.
        erf-refused = {
          wantedBy = [ "multi-user.target" ];
          serviceConfig = {
            ExecStart = "${lib.getExe pkgs.ulogd} --configfile ${refusedConfig}";
            DynamicUser = true;
            AmbientCapabilities = [ "CAP_NET_ADMIN" ];
            CapabilityBoundingSet = [ "CAP_NET_ADMIN" ];
            RestrictAddressFamilies = [
              "AF_NETLINK"
              "AF_UNIX"
            ];
            SystemCallFilter = "@system-service";
            MemoryDenyWriteExecute = true;
            Restart = "always";
            RestartSec = 5;
            LogNamespace = "erf-names";
          };
        };
        # Reading counters takes a right that the dashboard must not have. Lines of "<app>,<bytes received>,<bytes sent>", just
        # before the dashboard measures, every whole 10 seconds.
        erf-traffic = {
          wantedBy = [ "multi-user.target" ];
          after = [ "erf-egress.service" ];
          path = [
            pkgs.nftables
            pkgs.gawk
          ];
          serviceConfig = {
            Restart = "always";
            RestartSec = 10;
            CapabilityBoundingSet = [ "CAP_NET_ADMIN" ];
            ProtectSystem = "strict";
            ReadWritePaths = [ "/run/erf" ];
            ProtectHome = true;
            NoNewPrivileges = true;
          };
          script = ''
            while :; do
              now=''${EPOCHREALTIME//[!0-9]/}
              left=$(((19500 - now / 1000 % 10000) % 10000))
              sleep "$((left / 1000)).$(printf %03d $((left % 1000)))"
              nft list counters table inet erf | awk '
                $1 == "counter" { split($2, name, "_"); kind = name[1]; app = substr($2, length(kind) + 2) }
                $1 == "packets" { bytes[app, kind] = $4; apps[app] }
                END { for (app in apps) print app "," bytes[app, "received"] "," bytes[app, "sent"] }
              ' > /run/erf/traffic.csv.tmp
              mv /run/erf/traffic.csv.tmp /run/erf/traffic.csv
            done
          '';
        };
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
        erf-egress-dns = {
          # With a loose cable that file changes many times in a row, and after a limit the path unit would never look again.
          startLimitIntervalSec = 0;
          serviceConfig = {
            Type = "oneshot";
            ExecStart = "${pkgs.systemd}/bin/systemctl reload erf-egress.service";
          };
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
    # The dashboard shows it; see packages/server/network-log.ts.
    systemd.tmpfiles.rules = [
      "d /var/log/journal/%m.erf-names 2755 root systemd-journal -"
      # Also what is there from before.
      "A+ /var/log/journal/%m.erf-names - - - - u:erf:r-x,d:u:erf:r-x"
    ];
  };
}
