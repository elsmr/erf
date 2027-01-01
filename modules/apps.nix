# Apps from the catalog (apps/<id>) and the box's own, switched on and off by state.json: what is the same for every app,
# whatever runs it.
# What runs them is realms.nix, or vm.nix for one that is a virtual machine. It gives the app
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

  inherit (import ../lib/app-file.nix { inherit lib; }) fields boxPorts;
  apps = import ../lib/apps.nix { inherit lib; };
  lock = lib.optionalAttrs (cfg.appsLock != null && builtins.pathExists cfg.appsLock) (
    lib.importJSON cfg.appsLock
  );
  listed = apps.published ../apps lock;
  published = lib.filterAttrs (_: app: app != null) listed;
  isOn = id: cfg.state.apps.${id}.enabled or false;
  found = lib.optionalAttrs (cfg.ownApps != null) (
    apps.own {
      inherit pkgs;
      known = cfg.checkedApps;
      asked = {
        given = cfg.state.uids or { };
        catalog = lib.mapAttrs (_: app: app.uid) published;
        taken = lib.mapAttrsToList (_: app: app.uid) (
          lib.filterAttrs (id: _: isOn id && !builtins.pathExists (cfg.ownApps + "/${id}")) published
        );
        ports = {
          tcp = boxPorts.tcp ++ [ cfg.dashboardPort ] ++ config.services.openssh.ports;
          inherit (boxPorts) udp;
        };
      };
    } cfg.ownApps
  );
  # Without a uid the box doesn't have it: NixOS never changes that of a user, so one of ours would stay.
  leftOut =
    lib.mapAttrs (_: _: { isNewer = true; }) (
      lib.filterAttrs (id: app: app == null && isOn id && !(found ? ${id})) listed
    )
    // lib.filterAttrs (_: app: !(app ? uid)) found;
  own = lib.mapAttrs (
    id: checked:
    {
      inherit (checked) uid;
    }
    // checked.files
    // checked.app or {
      name = checked.name or id;
      folders = checked.folders or { };
      # Or something no other app has.
      ports.web.port = checked.port or checked.uid;
      mistake = whyOff id checked;
    }
  ) (removeAttrs found (lib.attrNames leftOut));
  whyOff =
    id: checked:
    if checked.isNewer or false then
      "${id} needs a newer version of ${config.networking.hostName}"
    else
      "${id} can't run: ${
        checked.mistake or "it has no uid yet. Run `systemctl start erf-apply`, then build again"
      }";
  ownUids = lib.mapAttrsToList (_: app: app.uid) own;
  inherit (cfg) catalog;
  # app.toml only says what an app starts with: host.nix can change every value, and state.json wins from both.
  # A port keeps its other fields when host.nix changes one; hostNetwork as a whole, for null to turn it off.
  defaults = lib.mapAttrs (
    field: value:
    if field == "ports" then
      lib.mapAttrs (_: lib.mapAttrs (_: lib.mkDefault)) value
    else if lib.isAttrs value && field != "hostNetwork" then
      lib.mapAttrs (_: lib.mkDefault) value
    else
      lib.mkDefault value
  );

  appOptions =
    { name, config, ... }:
    {
      imports = [ fields ];
      options = {
        # Besides what app.toml can say.
        ingress.from = mkOption {
          type = types.enum [
            "private"
            "public"
          ];
        };
        ingress.ports = mkOption { type = types.attrsOf (types.enum [ "private" ]); };
        ingress.whole = mkOption {
          type = types.nullOr (types.enum [ true ]);
          default = null;
          description = "While it is public: all of it, not only the links that people share.";
        };
        ingress.name = mkOption {
          type = types.nullOr types.str;
          default = null;
          description = "Where it is for everyone, while it is public; see packages/box/address.ts.";
        };
        publicName = mkOption {
          type = types.nullOr types.str;
          readOnly = true;
          default = if config.enable && cfg.address != null && config.page.from or null == "public" then config.ingress.name else null;
          description = "The same, or null while it is closed.";
        };
        icon = mkOption {
          type = types.nullOr types.str;
          default = null;
          description = "A file in its directory.";
        };
        source = mkOption {
          type = types.path;
          description = "The app's directory, with app.toml.";
        };
        isOwn = mkOption {
          type = types.bool;
          readOnly = true;
          default = own ? ${name};
          description = "From the box's own repo, not from the catalog.";
        };
        mistake = mkOption {
          type = types.nullOr types.str;
          internal = true;
          default = null;
          description = "What is wrong in its folder: it stays off, with its data, and most of these options are not what the file says.";
        };
        opens = mkOption {
          internal = true;
          type = types.raw;
          readOnly = true;
          # Its page is as open as `ingress.from`. Someone can have said something else in state.json: then the most closed.
          default = lib.mapAttrs (
            name: port:
            let
              inherit (config.ingress) from;
              own = config.ingress.ports.${name} or from;
            in
            port // { from = if port.type == "web" && own != "apps" then from else own; }
          ) (lib.filterAttrs (_: port: port.type != "dns") config.ports);
          description = "Its ports, each with who can open it in `from`. `apps`: only other apps, and nothing else of the box lets anyone in.";
        };
        dnsPort = mkOption {
          internal = true;
          type = types.nullOr types.port;
          readOnly = true;
          default = (lib.findFirst (port: port.type == "dns") { port = null; } (lib.attrValues config.ports)).port;
          description = "Where it answers lookups. Not in `opens`: see home-dns.nix.";
        };
        page = mkOption {
          internal = true;
          type = types.raw;
          readOnly = true;
          default = lib.findFirst (port: port.type == "web") null (lib.attrValues config.opens);
          description = "The one of `opens` that is its page, null for an app without. `signIn`, `public` and `needs.https` are only for one with a page.";
        };
        # Made in realms.nix or vm.nix. As with a compose.yml that is refused: nothing of the app runs, and the dashboard says why.
        compose = mkOption {
          apply = made: if config.mistake != null then pkgs.writeTextDir "refused" config.mistake else made;
        };
        enable = mkOption {
          type = types.bool;
          readOnly = true;
          default = isOn name;
        };
        signsIn = mkOption {
          type = types.bool;
          readOnly = true;
          # packages/box/apply.ts turns it on, for an app without accounts of its own.
          default = config.signIn.callbacks or [ ] != [ ] && cfg.state.apps.${name}.signIn or false;
          description = "Whether people sign in to it with their account of the box.";
        };
        hasDoor = mkOption {
          type = types.bool;
          readOnly = true;
          # Not for one that takes a name in a header yet: another app that may reach it could say any name.
          default = cfg.address != null && config.signIn.door or false && config.signIn.header == null;
          description = "Whether the box's sign-in is in front of it, at its https address, and its port is closed.";
        };
        canOpenWhole = mkOption {
          type = types.bool;
          readOnly = true;
          # With the box's sign-in in front its own can be off, and the box's only works at home.
          default = config.public.signIn or [ ] != [ ] && !config.hasDoor;
          description = "Whether all of it can be open to everyone: the box knows where to limit guessing.";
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
        mayStart = mkOption {
          internal = true;
          type = types.listOf types.str;
          readOnly = true;
          description = "ConditionPathExists of what runs it.";
          default = [
            # See erf-hold in apply.nix.
            "!/run/erf-held/${name}"
            # Someone stopped it: see STOPPED_APPS in packages/common/lib.ts.
            "!/var/lib/erf/stopped/${name}"
            # A drive that it uses is away: see drives.nix.
            "!/run/erf-drives/waiting/${name}"
          ];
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
    appsLock = mkOption {
      internal = true;
      type = types.nullOr types.path;
      default = null;
      description = "Which version the box has of the apps in the catalog: apps.lock in its repo, that only packages/box/apply.ts writes.";
    };
    catalog = mkOption {
      internal = true;
      type = types.attrsOf types.raw;
      readOnly = true;
      # An own app with the id of a published one takes its place: also how a box keeps an old version of that one.
      # Also when it is left out, or the published one would run on its data.
      # One that isn't installed makes way for an own app with its uid, or a new one in the catalog would stop the update.
      default =
        lib.filterAttrs (id: app: isOn id || !lib.elem app.uid ownUids) (
          removeAttrs published (lib.attrNames leftOut)
        )
        // own;
      description = "What each app starts with.";
    };
    apps = mkOption {
      type = types.attrsOf (types.submodule appOptions);
      default = { };
      # What host.nix says about one that is left out would be all there is of it.
      apply =
        apps:
        removeAttrs apps (
          lib.attrNames leftOut
          ++ lib.attrNames (lib.filterAttrs (id: app: app == null && !(own ? ${id})) listed)
        );
      description = "All apps that the box can have; `enable` comes from state.json.";
    };
    checkedApps = mkOption {
      internal = true;
      type = types.nullOr types.raw;
      default = null;
      description = "What packages/common/app-file.ts makes of `ownApps`, when it was asked already; see planOf in packages/cli/erf.ts.";
    };
    broken = mkOption {
      internal = true;
      readOnly = true;
      type = types.attrsOf types.raw;
      default = lib.mapAttrs (id: checked: {
        name = checked.name or checked.app.name or id;
        why = whyOff id checked;
      }) (leftOut // lib.filterAttrs (_: checked: checked ? mistake) found);
      description = "Apps that are off because of a mistake or as they need a newer erf, also those that are not in `apps`.";
    };
  };

  config = {
    erf.apps = lib.mapAttrs (_: defaults) catalog;

    # Or the box could not be built without internet once they are cleaned up.
    system.extraDependencies = apps.sourcesOf lock;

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
            # The rest is for own apps, so that a new one in the catalog never meets them.
            assertion = app.isOwn || app.uid <= 49999;
            message = "erf: app '${id}' has uid ${toString app.uid}, outside 31000-49999; set `uid` in its app.toml";
          }
          {
            # In an app.toml packages/common/app-file.ts sees this; host.nix can say more.
            assertion =
              lib.count (port: port.type == "web") (lib.attrValues app.ports) <= 1
              && (app.page != null || app.signIn == null && app.public == null && app.needs.https == null);
            message = "erf: app '${id}' can have one port with type = \"web\", and has to for signIn, public and needs.https";
          }
          {
            # The registry gets to see it, and in the same folder are the backups' sign-ins and the recovery code.
            assertion =
              app.login == null
              ||
                app.login.secret == id && !lib.any (place: place.secret == id) (lib.attrValues cfg.backup.active);
            message = "erf: app '${id}' can only sign in with the secret '${id}'";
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
      ++ lib.mapAttrsToList (_: app: "erf: ${app.why}") cfg.broken;
  };
}
