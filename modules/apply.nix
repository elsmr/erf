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
      platformUnits = [ "${utils.escapeSystemdPath cfg.dataDir}.mount" ];
      apps = lib.mapAttrs (_: app: {
        inherit (app) target slice;
        inherit (app.meta) port path;
      }) cfg.apps;
    }
  );
in
{
  # What the dashboard's API runs as. Not a DynamicUser: polkit needs to resolve its groups.
  users.users.erf = {
    isSystemUser = true;
    group = "erf";
  };
  users.groups.erf = { };

  systemd.tmpfiles.rules = [
    "d /run/erf/requests 0770 root erf"
    "d /var/lib/erf/apply 0750 root erf"
  ];

  systemd.services.erf-apply = {
    description = "Apply queued app changes";
    # It runs switch-to-configuration, which must not restart or stop it halfway.
    restartIfChanged = false;
    unitConfig.X-StopOnRemoval = false;
    # Resuming after a reboot: let boot finish starting the apps before judging them.
    after = [ "multi-user.target" ];
    path = [
      config.nix.package
      pkgs.gitMinimal
    ];
    environment.HOME = "/root";
    serviceConfig = {
      Type = "oneshot";
      ExecStart = "${lib.getExe pkgs.bun} ${../server}/apply.ts ${conf}";
      # A delay also keeps a crash loop below the start limit, which would disable erf-apply.path.
      Restart = "on-failure";
      RestartSec = 30;
    };
  };

  # A start request while the service is about to exit is lost; the path unit looks again once it has.
  systemd.paths.erf-apply = {
    wantedBy = [ "multi-user.target" ];
    pathConfig = {
      PathExistsGlob = "/run/erf/requests/*.json";
      PathExists = "/var/lib/erf/inflight.json";
    };
  };

  security.polkit.enable = true;
  security.polkit.extraConfig = ''
    polkit.addRule(function(action, subject) {
      if (action.id != "org.freedesktop.systemd1.manage-units" || !subject.isInGroup("erf")) return;
      var unit = action.lookup("unit"), verb = action.lookup("verb");
      if (unit == "erf-apply.service" && verb == "start") return polkit.Result.YES;
      if (/^erf-app-[a-z0-9]+\.target$/.test(unit) && verb == "restart") return polkit.Result.YES;
    });
  '';
}
