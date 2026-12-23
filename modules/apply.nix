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
      # Unit that must be active -> what its absence means to a user.
      platformUnits."${utils.escapeSystemdPath cfg.dataDir}.mount" = "the data disk is not available";
      apps = lib.mapAttrs (_: app: {
        inherit (app)
          target
          slice
          images
          login
          ;
        inherit (app.meta) port path;
        realm =
          if app.driver == "realm" then
            {
              inherit (app) uid dataDir;
              # What its Docker, and nothing else, talks to the network as; see egress.nix.
              engineGid = app.subidBase + 65534;
              compose = "${app.compose}";
            }
          else
            null;
      }) cfg.apps;
    }
  );
in
{
  # For erf-apply of the previous system: what an update brings, before switching to it.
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
    # At boot. Nix's caches are SQLite without syncing; after a power cut one was damaged, and every build failed from then on.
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
      config.virtualisation.podman.package
      pkgs.btrfs-progs
      pkgs.docker-client
      pkgs.docker-compose
      pkgs.nftables
      pkgs.util-linux
    ];
    environment = {
      HOME = "/root";
      # For apps that are built on the box.
      DOCKER_PLUGINS = "${pkgs.docker-buildx}/libexec/docker/cli-plugins";
    };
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
        # Made by the admin or a timer: fetch a new version of the platform and its apps.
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
