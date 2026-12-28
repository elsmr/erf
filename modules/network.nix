# Who can reach the box: devices on the home network by <hostName>.local (or <hostName>.internal, where the router makes
# that from the name dhcpcd tells it), and the admin over SSH. "On the home network"
# means a private address: a VPN router that hides where its traffic comes from lets its users in as well. And devices that
# come through Tailscale (remote.nix), to what is let in here. Before that, tailscaled itself answers them on a port of its
# own: who they are, and within the same account it looks up names.
{
  config,
  lib,
  pkgs,
  ...
}:
let
  inherit (config.networking) hostName;

  # What Tailscale's devices can open.
  outside =
    map (port: {
      protocol = "tcp";
      inherit port;
    }) ([ config.erf.dashboardPort ] ++ config.services.openssh.ports)
    ++ lib.concatMap (app: lib.attrValues app.ports) (
      lib.filter (app: app.enable && app.ingress.from == "private") (lib.attrValues config.erf.apps)
    );

  lanOnly =
    ranges:
    pkgs.writeText "erf-lan" ''
      *filter
      :erf-lan - [0:0]
      -A erf-lan -i lo -j RETURN
      -A erf-lan -m conntrack --ctstate ESTABLISHED,RELATED,UNTRACKED -j RETURN
      ${lib.concatMapStringsSep "\n" (
        { protocol, port, ... }: "-A erf-lan -i erf-remote -p ${protocol} --dport ${toString port} -j RETURN"
      ) outside}
      # Before the ranges: Tailscale's own are among those for IPv6.
      -A erf-lan -i erf-remote -p tcp -j REJECT --reject-with tcp-reset
      -A erf-lan -i erf-remote -j DROP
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
    ./wifi.nix
  ];

  options.erf.admin.authorizedKeys = lib.mkOption {
    type = lib.types.listOf lib.types.str;
    default = [ ];
    description = "SSH public keys of the person who set up the box, or of a helper; they log in as `admin`.";
  };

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
      done
    '';

    users.mutableUsers = lib.mkDefault false;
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
      # Only keys from host.nix, so that taking one out there is enough.
      authorizedKeysInHomedir = false;
      settings = {
        PasswordAuthentication = false;
        KbdInteractiveAuthentication = false;
        PermitRootLogin = "no";
      };
    };

    # For the other screens (Alt+F2) and a serial console.
    services.getty = {
      greetingLine = hostName;
      # agetty fills in \a, the addresses, and redraws when they change.
      helpLine = lib.mkForce ''
        Dashboard: http://${hostName}.local
        Addresses: \a
        New here, or can't sign in? Type code and press Enter.
      '';
    };
    erf.screen = ''
      # avahi picks another name when a device on the network already has this one.
      name=$(busctl call org.freedesktop.Avahi / org.freedesktop.Avahi.Server GetHostName 2>/dev/null | cut -d '"' -f 2)
      name=''${name:-${hostName}}
      echo "${hostName}"
      echo
      if [ "$name" != ${lib.escapeShellArg hostName} ]; then
        echo "Another device on this network is already called ${hostName}. Give one of them another name."
        echo
      fi
      found=$(addresses)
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
        code=$(${lib.getExe pkgs.curl} -s -m 2 --unix-socket /run/erf-dashboard/admin.sock http://localhost/api/first-code | ${lib.getExe pkgs.jq} -r '.code // empty' || true)
        [ -z "$code" ] || printf '\nCode for the first visit: %s\n' "$code"
      else
        echo "Not connected. Plug in a network cable, or wait: in a few minutes this shows how to use Wi-Fi."
      fi
      failed=$(systemctl --failed --plain --no-legend | cut -d ' ' -f 1 | paste -sd ' ')
      [ -z "$failed" ] || printf '\nNot working: %s\n' "$failed"
      printf "\nCan't sign in? Press Enter.\n"
    '';
  };
}
