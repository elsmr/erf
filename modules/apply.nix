# The only way desired state changes at runtime: requests in a spool, applied by root (see server/apply.ts).
{
  config,
  lib,
  pkgs,
  utils,
  ...
}:
let
  cfg = config.erf;
  conf = pkgs.writeText "erf-apply.json" (
    builtins.toJSON {
      inherit (cfg) dashboardPort;
      # Only a release has a number.
      version = if builtins.pathExists ../VERSION then lib.fileContents ../VERSION else null;
      # Unit that must be active -> what its absence means to a user.
      platformUnits = {
        "${utils.escapeSystemdPath cfg.dataDir}.mount" = "the data disk is not available";
        "erf-egress.service" = "the rules for what apps can reach do not load";
        "erf-data.service" = "the data disk has to be set up again for this version, by reinstalling the box";
      };
      apps = lib.mapAttrs (_: app: {
        inherit (app)
          target
          slice
          login
          uid
          realmDir
          engineGid
          port
          path
          ;
        compose = "${app.compose}";
      }) cfg.apps;
    }
  );
in
{
  # For erf-apply of the previous version: what an update brings, before switching to it.
  environment.etc."erf/apply.json".source = conf;

  # What the dashboard's API runs as. Not a DynamicUser: polkit needs to resolve its groups.
  users.users.erf = {
    isSystemUser = true;
    group = "erf";
  };
  users.groups.erf = { };

  systemd.tmpfiles.rules = [
    "d /run/erf/requests 0770 root erf"
    "d /var/lib/erf/apply 0750 root erf"
    "d /var/lib/erf/secrets 0700 root root"
    # At boot only. A power cut can damage Nix's cache, and then no change can be built any more; Nix makes a new one.
    "R! /root/.cache/nix"
  ];

  systemd.services.erf-apply = {
    description = "Apply queued app changes";
    # It runs switch-to-configuration, which must not restart or stop it halfway.
    restartIfChanged = false;
    unitConfig.X-StopOnRemoval = false;
    # Every request is a start, and hitting the limit would also stop erf-apply.path from watching.
    startLimitIntervalSec = 0;
    # Resuming after a reboot: let boot finish starting the apps before judging them.
    after = [ "multi-user.target" ];
    path = [
      config.nix.package
      pkgs.gitMinimal
      pkgs.btrfs-progs
      pkgs.cosign
      pkgs.docker-client
      pkgs.nftables
      pkgs.util-linux
    ];
    environment.HOME = "/root";
    serviceConfig = {
      Type = "oneshot";
      ExecStart = "${lib.getExe pkgs.bun} ${../server}/apply.ts ${conf}";
      Restart = "on-failure";
      # A rollback that keeps failing is a full switch every time.
      RestartSec = 30;
      RestartSteps = 5;
      RestartMaxDelaySec = "10min";
    };
  };

  # Not started by the dashboard: a start while the service is about to exit would be lost, this looks again afterwards.
  systemd.paths.erf-apply = {
    wantedBy = [ "multi-user.target" ];
    pathConfig = {
      PathExistsGlob = "/run/erf/requests/*.json";
      PathExists = [
        "/var/lib/erf/inflight.json"
        "/var/lib/erf/update"
      ];
    };
  };

  # Downloads missing images. Again and again, because at boot the router may not be up yet.
  systemd.timers.erf-apply = {
    wantedBy = [ "timers.target" ];
    timerConfig = {
      OnActiveSec = 0;
      OnUnitInactiveSec = "10min";
    };
  };

  # Looks for a new version, and hands it to erf-apply when someone asked for that; see server/updates.ts.
  systemd.services.erf-updates = {
    description = "Look for a new version of erf";
    # Every request is a start, as with erf-apply.
    startLimitIntervalSec = 0;
    path = [ pkgs.cosign ];
    serviceConfig = {
      Type = "oneshot";
      ExecStart = "${lib.getExe pkgs.bun} --no-install ${../server}/updates.ts";
      # The list is from the internet: only what this needs, though it is root.
      CapabilityBoundingSet = "";
      NoNewPrivileges = true;
      PrivateDevices = true;
      PrivateTmp = true;
      ProtectControlGroups = true;
      ProtectHome = true;
      ProtectKernelModules = true;
      ProtectKernelTunables = true;
      ProtectSystem = "strict";
      ReadWritePaths = [
        "/run/erf/requests"
        "/var/lib/erf"
      ];
      RestrictAddressFamilies = [
        "AF_INET"
        "AF_INET6"
        "AF_UNIX"
      ];
    };
  };
  systemd.paths.erf-updates = {
    wantedBy = [ "multi-user.target" ];
    pathConfig.PathExists = [
      "/run/erf/requests/look-for-updates"
      "/run/erf/requests/install-newest"
    ];
  };
  systemd.timers.erf-updates = {
    wantedBy = [ "timers.target" ];
    # It only looks when the last time is a day ago. Counted from the start of the box, so not all boxes at once.
    timerConfig = {
      OnActiveSec = "5min";
      OnUnitInactiveSec = "1h";
    };
  };

  security.polkit.enable = true;
  # try-restart: a plain restart would also start an app that is meant to be stopped.
  security.polkit.extraConfig = ''
    polkit.addRule(function(action, subject) {
      if (action.id == "org.freedesktop.systemd1.manage-units" && subject.isInGroup("erf")
        && /^erf-app-[a-z0-9]+\.target$/.test(action.lookup("unit")) && action.lookup("verb") == "try-restart")
        return polkit.Result.YES;
    });
  '';
}
