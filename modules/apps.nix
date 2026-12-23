# Apps from the catalog (apps/<id>), switched on and off by state.json: what is the same for every app, whatever runs it.
# What runs them is realms.nix. It gives the app
#   erf-app-<id>.target   the handle: start, stop, restart
#   erf-app-<id>.service  active only while every part of the app is healthy
#   <slice>               everything the app runs; usage, limits and freezing go by it
# and keeps in dataDir what must survive, and nothing that can be downloaded again.
{
  config,
  lib,
  ...
}:
let
  cfg = config.erf;
  inherit (lib) mkOption types;

  catalog = lib.mapAttrs (id: _: import ../apps/${id} // { source = ../apps + "/${id}"; }) (
    lib.filterAttrs (_: type: type == "directory") (builtins.readDir ../apps)
  );
  # The catalog only says what an app starts with: host.nix can change every value, and state.json wins from both.
  defaults = lib.mapAttrs (
    _: value: if lib.isAttrs value then lib.mapAttrs (_: lib.mkDefault) value else lib.mkDefault value
  );

  appOptions =
    { name, config, ... }:
    {
      options = {
        meta = {
          name = mkOption { type = types.str; };
          description = mkOption { type = types.str; };
          icon = mkOption { type = types.path; };
          port = mkOption { type = types.port; };
          path = mkOption {
            type = types.str;
            default = "/";
          };
        };
        source = mkOption {
          type = types.path;
          description = "The app's directory, with compose.yml.";
        };
        enable = mkOption {
          type = types.bool;
          readOnly = true;
          default = cfg.state.apps.${name}.enabled or false;
        };
        running = mkOption {
          type = types.bool;
          readOnly = true;
          default = cfg.state.apps.${name}.running or true;
        };
        target = mkOption {
          type = types.str;
          readOnly = true;
          default = "erf-app-${name}.target";
        };
        slice = mkOption {
          type = types.str;
          readOnly = true;
          # The one place where systemd says whose a program is, which Docker goes by to make its containers.
          default = "user-${toString config.uid}.slice";
        };
        dataDir = mkOption {
          type = types.str;
          readOnly = true;
          default = "${cfg.dataDir}/apps/${name}";
        };
        uid = mkOption {
          type = types.int;
          default = 30000 + config.meta.port;
          defaultText = "30000 + meta.port";
          description = "Its user on the box. Never changes: the app's files belong to it.";
        };
        # Sign-in for downloading the app's images. The admin puts the token in passwordFile: it must not end up in git
        # or the store.
        login = mkOption {
          default = null;
          type = types.nullOr (
            types.submodule (
              { config, ... }:
              {
                options = {
                  registry = mkOption {
                    type = types.str;
                    example = "docker.io";
                  };
                  username = mkOption { type = types.str; };
                  secret = mkOption { type = types.strMatching "[a-z0-9-]+"; };
                  passwordFile = mkOption {
                    type = types.str;
                    readOnly = true;
                    default = "/var/lib/erf/secrets/${config.secret}";
                  };
                };
              }
            )
          );
        };
        limits = {
          memory = mkOption {
            type = types.str;
            default = "25%";
            description = "Ceiling for all of the app together, not a reservation.";
          };
          disk = mkOption {
            type = types.strMatching "[0-9]+[KMGT%]";
            # So that one app alone can't take the last space from the others' databases.
            default = "90%";
            example = "50G";
            description = "Its data and its images together.";
          };
        };
      };
    };
in
{
  options.erf.apps = mkOption {
    type = types.attrsOf (types.submodule appOptions);
    default = { };
    description = "The app catalog; enable/running come from state.json.";
  };

  config = {
    erf.apps = lib.mapAttrs (_: defaults) catalog;

    systemd.slices = {
      # What the box itself needs stays free, however many apps there are; and when it is busy, it goes first.
      user.sliceConfig = {
        MemoryMax = "85%";
        CPUWeight = 20;
      };
    }
    // lib.mapAttrs' (
      _: app:
      lib.nameValuePair (lib.removeSuffix ".slice" app.slice) {
        sliceConfig = {
          MemoryMax = app.limits.memory;
          # Compressed memory (zram); without a limit one app would fill it.
          MemorySwapMax = app.limits.memory;
          # A fork bomb.
          TasksMax = 4096;
        };
      }
    ) cfg.apps;

    assertions =
      lib.mapAttrsToList (id: app: {
        assertion = catalog ? ${id} || !(app.enabled or false);
        message = "erf: state.json enables unknown app '${id}'";
      }) cfg.state.apps
      ++ lib.concatLists (
        lib.mapAttrsToList (id: app: [
          {
            assertion = builtins.match "[a-z0-9]+" id != null;
            # What the polkit rule in apply.nix lets the dashboard restart.
            message = "erf: app id '${id}' must match [a-z0-9]+";
          }
          {
            # Below: people (1000-29999), nixbld (30001-30032). Above: systemd's dynamic users, nobody.
            assertion = app.uid >= 31000 && app.uid <= 59999;
            message = "erf: app '${id}' has uid ${toString app.uid}, outside 31000-59999; set `uid` in its default.nix";
          }
        ]) cfg.apps
      )
      ++ [
        {
          assertion = lib.allUnique (lib.mapAttrsToList (_: app: app.uid) cfg.apps);
          message = "erf: two apps in the catalog share a uid";
        }
      ];

    # Not an assertion: a platform update that drops an app must not break boxes that once had it.
    warnings = lib.concatLists (
      lib.mapAttrsToList (
        id: app:
        lib.optional (
          !(catalog ? ${id}) && !(app.enabled or false)
        ) "erf: ignoring unknown app '${id}' in state.json"
      ) cfg.state.apps
    );
  };
}
