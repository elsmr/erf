# Apps from the catalog (apps/<id>) and the box's own, switched on and off by state.json: what is the same for every app,
# whatever runs it.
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

  appsIn = import ../lib/apps.nix { inherit lib; };
  published = appsIn ../apps;
  own = lib.optionalAttrs (cfg.ownApps != null) (appsIn cfg.ownApps);
  ownUids = lib.mapAttrsToList (_: app: app.uid or null) own;
  inherit (cfg) catalog;
  # app.json only says what an app starts with: host.nix can change every value, and state.json wins from both.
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
          icon = mkOption {
            type = types.nullOr types.str;
            default = null;
            description = "A file in its directory.";
          };
          port = mkOption { type = types.port; };
          path = mkOption {
            # It follows the port in an address, where anything but a slash could make it another host.
            type = types.strMatching "/[!-~]*";
            default = "/";
          };
        };
        source = mkOption {
          type = types.path;
          description = "The app's directory, with compose.yml.";
        };
        isOwn = mkOption {
          type = types.bool;
          readOnly = true;
          default = own ? ${name};
          description = "From the box's own repo, not from the catalog.";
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
            type = types.strMatching "[0-9]+[KMGT%]";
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
  options.erf = {
    ownApps = mkOption {
      internal = true;
      type = types.nullOr types.path;
      default = null;
      description = "A folder of apps like the catalog's, in the box's repo.";
    };
    catalog = mkOption {
      internal = true;
      type = types.attrsOf types.raw;
      readOnly = true;
      # An own app with the id of a published one takes its place: also how a box keeps an old version of that one.
      # One that isn't installed makes way for an own app with its uid, or a new one in the catalog would stop the update.
      default =
        lib.filterAttrs (
          id: app: cfg.state.apps.${id}.enabled or false || !lib.elem (app.uid or (30000 + app.meta.port)) ownUids
        ) published
        // own;
      description = "What each app starts with.";
    };
    apps = mkOption {
      type = types.attrsOf (types.submodule appOptions);
      default = { };
      description = "All apps that the box can have; enable/running come from state.json.";
    };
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
            # What the polkit rule in apply.nix lets the dashboard restart. erf-realms is the group of all apps.
            assertion = builtins.match "[a-z0-9]+" id != null && id != "realms";
            message = "erf: app id '${id}' must match [a-z0-9]+, and not be realms";
          }
          {
            # Below: people (1000-29999), nixbld (30001-30032). Above: systemd's dynamic users, nobody. The last part is
            # for own apps, so that a new one in the catalog never meets them.
            assertion = app.uid >= 31000 && app.uid <= (if app.isOwn then 59999 else 49999);
            message = "erf: app '${id}' has uid ${toString app.uid}, outside 31000-${if app.isOwn then "59999" else "49999"}; set `uid` in its app.json";
          }
          {
            # The registry gets to see it, and in the same folder are the backups' sign-ins and the recovery code.
            assertion =
              app.login == null
              || app.login.secret == id && !lib.any (place: place.secret == id) (lib.attrValues cfg.backup.active);
            message = "erf: app '${id}' can only sign in with the secret '${id}'";
          }
          {
            # From its port it could be the one of another app, now or after an update, and so own that one's data.
            assertion = app.isOwn -> own.${id} ? uid;
            message = "erf: own app '${id}' needs a `uid` in its app.json, from 50000-59999; a copy of a catalog app keeps that one's, 30000 + its port";
          }
        ]) cfg.apps
      )
      ++ [
        {
          assertion = lib.allUnique (lib.mapAttrsToList (_: app: app.uid) cfg.apps);
          message = "erf: two apps share a uid";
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
