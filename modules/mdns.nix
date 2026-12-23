# <hostName>.local on the home network, for boxes and for the installer.
{ pkgs, ... }:
{
  services.avahi = {
    enable = true;
    # Not nssmdns6: it returns link-local addresses without the interface they need.
    nssmdns4 = true;
    settings.publish = {
      disable-publishing = false;
      publish-addresses = true;
    };
  };

  # openresolv sends it a SIGHUP when DNS changes, which is also at boot, and that kills it while it starts. It cannot
  # remove the PID file such a one leaves either, so it would never start again.
  systemd.services.avahi-daemon = {
    startLimitIntervalSec = 0;
    serviceConfig = {
      ExecStartPre = "+${pkgs.coreutils}/bin/rm -f /run/avahi-daemon/pid";
      Restart = "always";
      RestartSec = 1;
    };
  };
}
