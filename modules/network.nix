# Who can reach the box: devices on the home network by <hostName>.local (or <hostName>.internal, where the router makes
# that from the name dhcpcd tells it), and the admin over SSH. "On the home network"
# means a private address: a VPN router that hides where its traffic comes from lets its users in as well.
{
  config,
  lib,
  pkgs,
  ...
}:
let
  inherit (config.networking) hostName;

  # The podman rule: only published ports. Anyone on the LAN could otherwise route to an app's database.
  lanOnly =
    ranges:
    pkgs.writeText "erf-lan" ''
      *filter
      :erf-lan - [0:0]
      -A erf-lan -i lo -j RETURN
      -A erf-lan -m conntrack --ctstate ESTABLISHED,RELATED,UNTRACKED -j RETURN
      -A erf-lan ! -i podman+ -o podman+ -m conntrack ! --ctstate DNAT -j DROP
      ${lib.concatMapStringsSep "\n" (range: "-A erf-lan -s ${range} -j RETURN") ranges}
      -A erf-lan -p tcp -j REJECT --reject-with tcp-reset
      -A erf-lan -j DROP
      COMMIT
    '';
in
{
  options.erf.admin.authorizedKeys = lib.mkOption {
    type = lib.types.listOf lib.types.str;
    default = [ ];
    description = "SSH public keys of whoever looks after the box; they log in as `admin`.";
  };

  config = {
    services.avahi = {
      enable = true;
      # Not nssmdns6: it returns link-local addresses without the interface they need.
      nssmdns4 = true;
      settings.publish = {
        disable-publishing = false;
        publish-addresses = true;
      };
    };

    # dhcpcd falls back to a link-local address on its own. Not on containers' interfaces: that would add routes for it.
    networking.dhcpcd.denyInterfaces = [
      "podman*"
      "veth*"
    ];

    # FORWARD too: podman publishes ports by DNAT, which never gets to INPUT. A refusal rather than silence, because a
    # laptop may try the box's public IPv6 address first and should move on to the next one at once.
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
        for chain in INPUT FORWARD; do
          $iptables -w -C $chain -j erf-lan 2>/dev/null || $iptables -w -I $chain -j erf-lan
        done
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

    services.getty = {
      greetingLine = hostName;
      # agetty fills in \a, the addresses, and redraws when they change.
      helpLine = lib.mkForce ''
        Dashboard: http://${hostName}.local
        Addresses: \a
      '';
    };
  };
}
