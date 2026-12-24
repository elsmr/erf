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
  pkgs,
  ...
}:
let
  cfg = config.erf;
  inherit (lib) mkOption types;

  inherit (import ../lib/app-file.nix { inherit lib; }) fields;
  published = import ../lib/apps.nix { inherit lib; } ../apps;
  inOwnRepo = lib.optionalAttrs (cfg.ownApps != null) (
    import ../lib/apps.nix {
      inherit lib;
      mayBreak = true;
    } cfg.ownApps
  );
  broken = lib.filterAttrs (_: app: app.isBroken or false) inOwnRepo;
  # Not with a uid of ours: NixOS never changes that of a user, so it would keep it when the file is right again.
  leftOut = lib.filterAttrs (_: app: !(app ? uid)) broken;
  own = removeAttrs inOwnRepo (lib.attrNames leftOut);
  mistake = "there is a mistake in its app.toml, or it is made for another version";
  ownUids = lib.mapAttrsToList (_: app: app.uid or null) own;
  inherit (cfg) catalog;
  # app.toml only says what an app starts with: host.nix can change every value, and state.json wins from both.
  defaults = lib.mapAttrs (
    _: value: if lib.isAttrs value then lib.mapAttrs (_: lib.mkDefault) value else lib.mkDefault value
  );

  appOptions =
    { name, config, ... }:
    {
      imports = [ fields ];
      options = {
        icon = mkOption {
          type = types.nullOr types.str;
          default = null;
          description = "A file in its directory.";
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
        isBroken = mkOption {
          type = types.bool;
          internal = true;
          default = false;
          description = "Its app.toml has a mistake: it stays off, with its data, and most of these options are not what the file says.";
        };
        # Made in realms.nix. As with a compose.yml that is refused: nothing of the app runs, and the dashboard says why.
        compose = mkOption {
          apply =
            made: if config.isBroken then pkgs.writeTextDir "refused" "${name} can't run: ${mistake}" else made;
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
        # The admin puts the token there: it must not end up in git or the store.
        login = mkOption {
          type = types.nullOr (
            types.submodule (
              { config, ... }:
              {
                options.passwordFile = mkOption {
                  type = types.str;
                  readOnly = true;
                  default = "/var/lib/erf/secrets/${config.secret}";
                };
              }
            )
          );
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
      # Also when it is left out, or the published one would run on its data.
      # One that isn't installed makes way for an own app with its uid, or a new one in the catalog would stop the update.
      default =
        lib.filterAttrs (
          id: app: cfg.state.apps.${id}.enabled or false || !lib.elem (app.uid or (30000 + app.port)) ownUids
        ) (removeAttrs published (lib.attrNames leftOut))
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
        assertion = catalog ? ${id} || leftOut ? ${id} || !(app.enabled or false);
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
            message = "erf: app '${id}' has uid ${toString app.uid}, outside 31000-${if app.isOwn then "59999" else "49999"}; set `uid` in its app.toml";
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
            message = "erf: own app '${id}' needs a `uid` in its app.toml, from 50000-59999; a copy of a catalog app keeps that one's, 30000 + its port";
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
    warnings =
      lib.concatLists (
        lib.mapAttrsToList (
          id: app:
          lib.optional (
            !(catalog ? ${id}) && !(app.enabled or false)
          ) "erf: ignoring unknown app '${id}' in state.json"
        ) cfg.state.apps
      )
      ++ lib.mapAttrsToList (id: _: "erf: app '${id}' is off: ${mistake}") broken;
  };
}
