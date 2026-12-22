{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.erf;

  # What the dashboard reads; generated from Nix so the UI never parses Nix.
  data = pkgs.linkFarm "erf-site-data" (
    [
      {
        name = "apps.json";
        path = pkgs.writeText "apps.json" (
          builtins.toJSON {
            inherit (cfg.state) version;
            inherit (config.networking) hostName;
            apps = lib.mapAttrs (id: app: {
              enabled = app.enable;
              inherit (app) running;
              inherit (app.meta) name description port;
              icon = "apps/${id}/${baseNameOf app.meta.icon}";
              url = "http://${config.networking.hostName}.local:${toString app.meta.port}${app.meta.path}";
            }) cfg.apps;
          }
        );
      }
    ]
    ++ lib.mapAttrsToList (id: app: {
      name = "apps/${id}/${baseNameOf app.meta.icon}";
      path = app.meta.icon;
    }) cfg.apps
  );

  site = pkgs.symlinkJoin {
    name = "erf-site";
    paths = [
      (pkgs.callPackage ../dashboard { })
      data
    ];
  };
in
{
  imports = [
    ./apps.nix
    ./apply.nix
  ];

  options.erf = {
    stateFile = lib.mkOption {
      type = lib.types.path;
      description = "state.json, the apps' desired state; only erf-apply writes it.";
    };
    state = lib.mkOption {
      type = lib.types.attrs;
      readOnly = true;
      default = builtins.fromJSON (builtins.readFile cfg.stateFile);
    };
    dataDir = lib.mkOption {
      type = lib.types.str;
      default = "/data";
      description = "All app data lives here, on its own filesystem; everything else is reproducible from config.";
    };
    dashboardPort = lib.mkOption {
      type = lib.types.port;
      default = 80;
    };
  };

  config = {
    assertions = [
      {
        assertion = cfg.state.version or null == 1;
        message = "erf: unsupported state.json version ${toString (cfg.state.version or "missing")}";
      }
      {
        assertion = config.fileSystems ? ${cfg.dataDir};
        message = "erf: ${cfg.dataDir} must be its own filesystem so data stays separate from config";
      }
    ];

    # Not tmpfiles: it can run before the mount and write onto the root fs underneath it.
    systemd.services.erf-data = {
      wantedBy = [ "multi-user.target" ];
      unitConfig = {
        RequiresMountsFor = cfg.dataDir;
        ConditionPathIsMountPoint = cfg.dataDir;
      };
      serviceConfig = {
        Type = "oneshot";
        RemainAfterExit = true;
        ExecStart = "${pkgs.coreutils}/bin/install -d -m 0755 ${cfg.dataDir}/apps";
      };
    };

    systemd.services.erf-dashboard = {
      wantedBy = [ "multi-user.target" ];
      serviceConfig = {
        DynamicUser = true;
        AmbientCapabilities = [ "CAP_NET_BIND_SERVICE" ];
        ExecStart = "${pkgs.python3Minimal}/bin/python3 -m http.server ${toString cfg.dashboardPort} --directory ${site}";
        Restart = "on-failure";
      };
    };

    networking.firewall.allowedTCPPorts = [ cfg.dashboardPort ];

    # A box updates itself for years; old generations must not fill /boot or /.
    boot.loader.systemd-boot.configurationLimit = lib.mkDefault 10;
    nix.gc = {
      automatic = lib.mkDefault true;
      options = lib.mkDefault "--delete-older-than 30d";
    };
    nix.optimise.automatic = lib.mkDefault true;
    hardware.enableRedistributableFirmware = lib.mkDefault true;

    nix.settings = {
      experimental-features = [
        "nix-command"
        "flakes"
      ];
      # Nix does not fsync what it builds here: a power cut left the new system registered as valid with an empty init,
      # so it could neither boot nor be rebuilt. fsync-store-paths does not cover local builds.
      sync-before-registering = true;
    };
    environment.systemPackages = [ pkgs.gitMinimal ];
  };
}
