# Who can reach the box: devices on the home network by <hostName>.local (or <hostName>.internal, where the router makes
# that from the name dhcpcd tells it), and the admin over SSH. "On the home network"
# means a private address: a VPN router that hides where its traffic comes from lets its users in as well. And devices that
# come through Tailscale or WireGuard (remote.nix), to what is let in here. Before that, tailscaled itself answers them on a
# port of its own: who they are, and within the same account it looks up names.
{
  config,
  lib,
  pkgs,
  ...
}:
let
  inherit (config.networking) hostName;

  # What devices outside can open.
  outside =
    map (port: {
      protocol = "tcp";
      inherit port;
    }) ([ config.erf.dashboardPort ] ++ lib.optional (config.erf.address != null) config.erf.outsidePort ++ config.services.openssh.ports)
    ++ lib.filter (port: port.from == "private" || port.from == "public") ports;

  installed = lib.filter (app: app.enable) (lib.attrValues config.erf.apps);
  ports = lib.concatMap (app: lib.attrValues app.opens) installed;

  lanOnly =
    ranges:
    pkgs.writeText "erf-lan" ''
      *filter
      :erf-lan - [0:0]
      -A erf-lan -i lo -j RETURN
      # Of a virtual machine, judged in egress.nix like those of any app, which come over lo.
      ${lib.concatMapStringsSep "\n" (app: "-A erf-lan -m mark --mark ${toString app.uid} -j RETURN") (
        lib.filter (app: app.tap != null) installed
      )}
      # Before what is open already, so that closing one ends that. ORIGINAL: not an answer to the box itself.
      ${lib.concatMapStringsSep "\n" (
        { protocol, port, ... }:
        "-A erf-lan -p ${protocol} --dport ${toString port} -m conntrack --ctdir ORIGINAL -j ${
          if protocol == "tcp" then "REJECT --reject-with tcp-reset" else "DROP"
        }"
      ) (lib.filter (port: port.from == "apps") ports)}
      -A erf-lan ! -i erf-remote -m conntrack --ctstate ESTABLISHED,RELATED,UNTRACKED -j RETURN
      # From outside only answers to the box itself: closing an app there also ends what is open.
      -A erf-lan -i erf-remote -m conntrack --ctstate RELATED -j RETURN
      -A erf-lan -i erf-remote -m conntrack --ctstate ESTABLISHED --ctdir REPLY -j RETURN
      ${lib.concatMapStringsSep "\n" (
        { protocol, port, ... }: "-A erf-lan -i erf-remote -p ${protocol} --dport ${toString port} -j RETURN"
      ) outside}
      -4 -A erf-lan -i erf-remote -d ${config.erf.remote.address} -p udp --dport 53 -j RETURN
      -4 -A erf-lan -i erf-remote -d ${config.erf.remote.address} -p tcp --dport 53 -j RETURN
      # Before the ranges: theirs are among those.
      -A erf-lan -i erf-remote -p tcp -j REJECT --reject-with tcp-reset
      -A erf-lan -i erf-remote -j DROP
      # From anywhere: WireGuard doesn't answer who has no key.
      -A erf-lan -p udp --dport ${toString config.erf.remote.port} -j RETURN
      ${lib.concatMapStringsSep "\n" (range: "-A erf-lan -s ${range} -j RETURN") ranges}
      -A erf-lan -p tcp -j REJECT --reject-with tcp-reset
      -A erf-lan -j DROP
      COMMIT
    '';
in
{
  imports = [
    ./console.nix
    ./mdns.nix
    ./ssh.nix
    ./wifi.nix
  ];

  config = {
    # Its extra connections come from the kernel, not from a program, so what apps can reach (egress.nix) would not count.
    boot.kernel.sysctl."net.mptcp.enabled" = 0;

    # A refusal rather than silence, because a laptop may try the box's public IPv6 address first and should move on to
    # the next one at once.
    # Nothing takes the chain away again: a stopped or reloading firewall must not open the box.
    networking.firewall.extraCommands = ''
      iptables-restore -w --noflush ${
        lanOnly [
          "10.0.0.0/8"
          "172.16.0.0/12"
          "192.168.0.0/16"
          "169.254.0.0/16"
        ]
      }
      ip6tables-restore -w --noflush ${
        lanOnly [
          "fe80::/10"
          "fc00::/7"
        ]
      }
      for iptables in iptables ip6tables; do
        $iptables -w -C INPUT -j erf-lan 2>/dev/null || $iptables -w -I INPUT -j erf-lan
        # Not into the home, and not to each other, should something turn on forwarding.
        $iptables -w -C FORWARD -i erf-remote -j DROP 2>/dev/null || $iptables -w -I FORWARD -i erf-remote -j DROP
      done
    '';

    users.mutableUsers = lib.mkDefault false;

    # For the other screens (Alt+F2) and a serial console.
    services.getty = {
      greetingLine = hostName;
      # agetty fills in \a, the addresses.
      helpLine = lib.mkForce ''
        Dashboard: http://${hostName}.local
        Addresses: \a
        This shell can do everything on the box; erf lists its own commands. Alt+F1 goes back.
        Wi-Fi: erf wifi add <name>
        Another keyboard: loadkeys be-latin1 for a Belgian one, until the next start.
      '';
    };
    # After that, and at an SSH login. PAM doesn't show it for `ssh <box> <command>`, and so not for what `erf` does from a computer.
    users.motd = lib.mkIf (config.users.motdFile == null) (lib.mkDefault ''
      What you change on ${hostName} lasts once it is in /etc/nixos/host.nix and committed.
      To try it: sudo nixos-rebuild test --flake /etc/nixos#box
      To keep it: https://github.com/elsmr/erf/blob/master/docs/changes.md
    '');
    erf.screen = ''
      # avahi picks another name when a device on the network already has this one.
      name=$(busctl call org.freedesktop.Avahi / org.freedesktop.Avahi.Server GetHostName 2>/dev/null | cut -d '"' -f 2)
      name=''${name:-${hostName}}
      # Without what could move the cursor: this terminal is root's.
      called=$(${lib.getExe pkgs.curl} -s -m 2 --unix-socket /run/erf-dashboard/admin.sock http://localhost/api/session | ${lib.getExe pkgs.jq} -r '.name // empty | gsub("\\p{C}"; "")' || true)
      called=''${called:-${hostName}}
      printf '%s\n\n' "$called"
      if [ "$name" != ${lib.escapeShellArg hostName} ]; then
        echo "Another device on this network is already called ${hostName}. Give one of them another name."
        echo
      fi
      first_code() {
        code=$(${lib.getExe pkgs.curl} -s -m 2 --unix-socket /run/erf-dashboard/admin.sock http://localhost/api/first-code | ${lib.getExe pkgs.jq} -r '.code // empty' || true)
        [ -z "$code" ] || printf '\nCode for the first visit: %s\n' "$code"
      }
      all=$(addresses)
      # What the box gives itself when no router does.
      found=$(grep -v '^169\.254\.' <<<"$all" || true)
      if [ -s /run/erf-wifi/open ]; then
        { read -r network; read -r code; } < /run/erf-wifi/open
        echo "Not connected. Plug in a network cable, or connect it with a phone:"
        echo
        echo "1. On the phone, connect to the Wi-Fi $network"
        echo "   Its password is $code"
        echo "2. Pick your own network on the page that opens. No page? Go to http://10.42.0.1"
      elif [ -n "$found" ]; then
        echo "Open this on a phone or computer in your home:"
        echo
        echo "    http://$name.local"
        echo
        echo "If that does not work:"
        while read -r address; do echo "    http://$address"; done <<<"$found"
        first_code
      elif [ -n "$all" ]; then
        echo "This network gives $called no address. Is the router on, and is the cable in it?"
        echo
        echo "A computer plugged straight into this box can open:"
        echo
        echo "    http://$name.local"
        first_code
      else
        echo "Not connected. Plug in a network cable, or wait: in a few minutes this shows how to use Wi-Fi."
      fi
      failed=$(systemctl --failed --plain --no-legend | cut -d ' ' -f 1 | paste -sd ' ')
      [ -z "$failed" ] || printf '\nNot working: %s\n' "$failed"
      printf "\nCan't sign in? Press Enter.\nFor a shell, press Alt+F2.\n"
    '';
  };
}
