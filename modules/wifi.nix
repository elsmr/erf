# Wi-Fi, for homes without a cable where the box stands. Networks are not in the configuration or in git: only the box has
# them, from `erf boxes install`, `erf wifi`, the dashboard or a phone on its own <hostName>-setup network.
{
  config,
  lib,
  pkgs,
  programs,
  ...
}:
{
  # dhcpcd prefers a cable when both are there.
  networking.wireless = {
    enable = true;
    allowAuxiliaryImperativeNetworks = true;
    userControlled = true;
    # Wi-Fi Direct: nothing here uses it, and it listens to strangers.
    extraConfig = "p2p_disabled=1";
  };
  # NixOS makes the file with the passwords readable for everyone.
  systemd.tmpfiles.rules = [ "d /etc/wpa_supplicant 0700 wpa_supplicant wpa_supplicant" ];

  systemd.services.wpa_supplicant = {
    startLimitIntervalSec = 0;
    serviceConfig = {
      Restart = "always";
      RestartSec = 2;
    };
  };

  systemd.services.erf-wifi = {
    description = "Wi-Fi: changes, trying again, and the box's own network for a phone";
    wantedBy = [ "multi-user.target" ];
    after = [ "wpa_supplicant.service" ];
    startLimitIntervalSec = 0;
    path = [
      pkgs.coreutils
      pkgs.dhcpcd
      pkgs.dnsmasq
      pkgs.iproute2
      pkgs.iptables
      pkgs.wpa_supplicant
    ];
    serviceConfig = {
      # On no network for 3 minutes before it opens its own, then 5 minutes between looks around, and 90 seconds to join one.
      ExecStart = "${lib.getExe pkgs.bun} --no-install ${programs.box}/wifi-service.ts ${config.networking.hostName} 180 300 90";
      Restart = "always";
      RestartSec = 10;
      RuntimeDirectory = "erf-wifi";
      # Tells the next start that there is something to clean up.
      RuntimeDirectoryPreserve = true;
      # It reads the names of all networks around, and a form.
      CapabilityBoundingSet = [
        "CAP_CHOWN"
        "CAP_DAC_OVERRIDE"
        "CAP_KILL"
        "CAP_NET_ADMIN"
        "CAP_NET_BIND_SERVICE"
        "CAP_NET_RAW"
        "CAP_SETGID"
        "CAP_SETUID"
      ];
      NoNewPrivileges = true;
      PrivateDevices = true;
      PrivateTmp = true;
      ProtectClock = true;
      ProtectControlGroups = true;
      ProtectHome = true;
      ProtectHostname = true;
      ProtectKernelLogs = true;
      ProtectKernelModules = true;
      ProtectSystem = "strict";
      ReadWritePaths = [
        "/run"
        "/var/lib/erf"
      ];
      RestrictAddressFamilies = [
        "AF_INET"
        "AF_INET6"
        "AF_NETLINK"
        "AF_PACKET"
        "AF_UNIX"
      ];
      RestrictNamespaces = true;
      RestrictRealtime = true;
      RestrictSUIDSGID = true;
      SystemCallArchitectures = "native";
    };
  };
}
