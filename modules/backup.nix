# Encrypted backups of the box in other places, made by restic; see packages/box/backup.ts. The box itself (settings, secrets,
# which apps it has) is copied after every change, the apps' data every night.
{
  config,
  lib,
  pkgs,
  programs,
  ...
}:
let
  cfg = config.erf;
  inherit (config.networking) hostName;
  inherit (lib) mkOption types;
  places = cfg.backup.active;
  inState = cfg.state.backup.places or { };
  isRemoved = setting: setting.removed or false;

  # required: backed up unless someone turns it off; optional: only when someone turns it on; none: can be made again.
  policyOf = {
    settings = "required";
    data = "required";
    media = "optional";
    cache = "none";
  };
  # With the rest of its data. Too much is safer than too little.
  foldersOf =
    app:
    {
      "." = {
        kind = "data";
        name = null;
      };
    }
    // app.folders;
  # What is in state.json, perhaps written by hand, must not keep the whole box from changes: see sharedProblems in
  # packages/box/compose.ts for what else is not a folder.
  # Nothing here may touch what is on someone's drive, so those are left out.
  sharedFolders =
    lib.filterAttrs (id: folder: builtins.match "[a-z0-9]{4,32}" id != null && !(folder ? drive))
      (
        let
          inherit (cfg.state) folders;
        in
        if cfg.state ? folders && lib.isAttrs folders then folders else { }
      );

  place =
    { name, config, ... }:
    {
      options = {
        repository = mkOption {
          type = types.str;
          example = "sftp://u123-sub1@u123.your-storagebox.de:23/backups";
          description = ''
            Where the backups go, as restic writes it: `sftp://<user>@<host>:<port>/<directory>` or
            `s3:https://<host>/<bucket>`. One per box.
          '';
        };
        disk = mkOption {
          type = types.nullOr (types.strMatching "[A-Za-z0-9-]+");
          default = null;
          description = "Instead: UUID of a filesystem on a disk plugged into the box, from `lsblk -o NAME,SIZE,UUID`.";
        };
        secret = mkOption {
          type = types.strMatching "[a-z0-9-]+";
          default = "${hostName}-backup-${name}";
          description = ''
            Name of the sign-in in /var/lib/erf/secrets: for SFTP a private SSH key or a password, for S3
            `<key id>:<secret key>`.
          '';
        };
        kind = mkOption {
          type = types.enum [
            "ssh"
            "s3"
            "disk"
          ];
          readOnly = true;
          default =
            if config.disk != null then
              "disk"
            else if lib.hasPrefix "s3:" config.repository then
              "s3"
            else
              "ssh";
        };
        mount = mkOption {
          type = types.str;
          readOnly = true;
          default = "/mnt/backup-${name}";
        };
      };
      config.repository = lib.mkIf (config.disk != null) "${config.mount}/${hostName}";
    };

  secretFile = { disk, secret, ... }: if disk == null then "/var/lib/erf/secrets/${secret}" else null;

  # ssh runs it to ask for a password.
  askpass = pkgs.writeShellScript "erf-backup-askpass" ''exec ${pkgs.coreutils}/bin/cat "$ERF_BACKUP_PASSWORD_FILE"'';

  erf-backup = pkgs.writeShellApplication {
    name = "erf-backup";
    runtimeInputs = [
      config.nix.package
      pkgs.btrfs-progs
      pkgs.bun
      pkgs.coreutils
      pkgs.gitMinimal
      pkgs.openssh
      pkgs.restic
      pkgs.sqlite
      pkgs.util-linux
      config.systemd.package
    ];
    # Whoever works with the apps' data has it to themselves; the box's own settings don't wait for that.
    text = ''
      # Nobody ejects a drive meanwhile: see erf-run in apply.nix.
      exec 7>>/run/erf-places.lock; flock -s 7
      # bun runs what a bunfig.toml in the current folder tells it to, and an app can write one in its own.
      cd /
      export RESTIC_CACHE_DIR=/var/cache/erf-backup RESTIC_HOST=${hostName} SSH_ASKPASS=${askpass}
      run() { exec bun --no-install ${programs.box}/backup.ts "$@"; }
      case "''${1:-}" in
        data | check) exec 9>/run/erf-backup.lock; flock 9 ;;
        # Whoever has it does this first anyway.
        undo) exec 9>/run/erf-backup.lock; flock -n 9 || exit 0 ;;
        restore | restore-config | replace-code | start-empty)
          exec 9>/run/erf-backup.lock
          flock -n 9 || { echo "a backup is running; try again when it is done" >&2; exit 1; }
          # For erf-apply: it can take hours, and an update may restart the box.
          case $1 in restore*) exec 8>/run/erf-restore.lock; flock 8 ;; esac ;;
        # What `ask` left behind, which had the lock just before.
        restore-asked) exec 9>/run/erf-backup.lock; flock 9; exec 8>/run/erf-restore.lock; flock 8 ;;
        # For the dashboard, over a socket; see erf-restore-ask below.
        ask)
          IFS= read -r -t 10 -n 2000 asked || exit 0
          exec 9>/run/erf-backup.lock; flock -n 9 || asked=busy
          run ask "$asked" ;;
        # For the dashboard, over a socket; see erf-recovery-code below. Nothing else that it sends gets any further.
        answer)
          IFS=' ' read -r -t 10 asked by || exit 0
          case "$asked" in
            show) ;;
            replace) exec 9>/run/erf-backup.lock; flock -n 9 || asked=busy ;;
            *) exit 0 ;;
          esac
          run answer "$asked" "$by" ;;
      esac
      run "$@"
    '';
  };

  job = description: {
    inherit description;
    # Not cut short by the box updating itself.
    restartIfChanged = false;
    after = [ "network-online.target" ];
    wants = [ "network-online.target" ];
    serviceConfig = {
      Type = "oneshot";
      Nice = 19;
      CPUWeight = "idle";
      IOSchedulingClass = "idle";
    };
  };
in
{
  options.erf = {
    backup.chosen = mkOption {
      type = types.attrsOf (types.submodule place);
      internal = true;
      readOnly = true;
      default = lib.filterAttrs (_: setting: !isRemoved setting) inState;
      description = "The ones set up in the dashboard, from state.json.";
    };
    backup.active = mkOption {
      type = types.attrs;
      internal = true;
      readOnly = true;
      default =
        removeAttrs cfg.backup.places (lib.attrNames (lib.filterAttrs (_: isRemoved) inState))
        // cfg.backup.chosen;
    };
    backup.uploadLimit = mkOption {
      type = types.nullOr types.ints.positive;
      default = null;
      example = 2000;
      description = "KiB per second, where backups otherwise slow down the internet for everyone else.";
    };
    backup.places = mkOption {
      type = types.attrsOf (types.submodule place);
      default = { };
      example = lib.literalExpression ''
        {
          offsite.repository = "sftp://u123-sub1@u123.your-storagebox.de:23/backups";
          usb.disk = "0f9b8d0e-6a55-4c0e-8f0a-3f4f6f0d2c11";
        }
      '';
      description = ''
        Every one gets everything. One outside the house is what counts. What is chosen in the dashboard wins.
      '';
    };
  };

  config = {
    assertions =
      lib.concatLists (
        lib.mapAttrsToList (
          id: app:
          let
            folders = lib.remove "." (lib.attrNames app.folders);
          in
          [
            {
              assertion = !lib.any (a: lib.any (b: lib.hasPrefix "${a}/" b) folders) folders;
              message = "erf: app '${id}' has a backup folder inside another one";
            }
          ]
        ) cfg.apps
      )
      ++ lib.mapAttrsToList (name: place: {
        assertion =
          place.disk != null
          || lib.any (scheme: lib.hasPrefix scheme place.repository) [
            "sftp://"
            "s3:"
          ];
        message = "erf: backup place '${name}' must be sftp://…, s3:… or a disk";
      }) places;

    # What packages/box/backup.ts and the dashboard know about it.
    environment.etc."erf/backup.json".text = builtins.toJSON {
      inherit (cfg) dataDir;
      inherit hostName;
      inherit (cfg.backup) uploadLimit;
      places = lib.mapAttrs (name: place: {
        inherit (place) repository kind disk;
        chosen = cfg.backup.chosen ? ${name};
        hasPreset = cfg.backup.places ? ${name};
        secretFile = secretFile place;
        mount = if place.disk == null then null else place.mount;
        device = if place.disk == null then null else "/dev/disk/by-uuid/${place.disk}";
      }) places;
      apps = lib.mapAttrs (id: app: {
        inherit (app)
          name
          version
          target
          slice
          uid
          dataDir
          secretsFile
          startTimeout
          ;
        ${if app.page != null then "port" else null} = app.page.port;
        ${if app.page != null then "path" else null} = app.page.path;
        # Unless someone stopped it; see readConf in packages/common/backup-api.ts.
        shouldRun = app.enable;
        folders = lib.mapAttrs (
          folder:
          { kind, name, ... }:
          {
            inherit name;
            policy = policyOf.${kind};
            on = cfg.state.apps.${id}.backup.${folder} or (policyOf.${kind} == "required");
          }
        ) (foldersOf app);
        # Also a mistake in it: that app doesn't start.
        shared = app.sharedFolders;
      }) cfg.apps;
      folders = lib.mapAttrs (
        id: folder:
        let
          kind = folder.kind or null;
          # Without a kind too: too much is safer than too little.
          policy = policyOf.${if kind == "media" then "media" else "data"};
          backup = folder.backup or null;
          name = folder.name or null;
        in
        {
          name = if lib.isString name then name else id;
          inherit kind policy;
          limit = folder.limit or "90%";
          on = if lib.isBool backup then backup else policy == "required";
        }
      ) sharedFolders;
    };

    environment.systemPackages = [ erf-backup ];
    systemd.tmpfiles.rules = [
      "d /var/lib/erf/backup 0750 root erf"
      # Has sign-ins in it for a moment, so in memory and not with the other requests, whose contents get kept.
      "d /run/erf/backup-setup 0770 root erf"
    ];
    systemd.services.erf-dashboard = {
      path = [ pkgs.util-linux ];
      serviceConfig.ReadWritePaths = [ "/run/erf/backup-setup" ];
    };

    fileSystems = lib.mapAttrs' (
      _: place:
      lib.nameValuePair place.mount {
        device = "/dev/disk/by-uuid/${place.disk}";
        fsType = "erf-drive";
        # Only there while it is used, so it can be unplugged.
        options = [
          "noauto"
          "nofail"
          "x-systemd.automount"
          "x-systemd.idle-timeout=1min"
          "x-systemd.device-timeout=10s"
          # A repair reads all of it.
          "x-systemd.mount-timeout=30min"
          "nosuid"
          "nodev"
          "noexec"
        ];
      }
    ) (lib.filterAttrs (_: place: place.disk != null) places);

    systemd.services = {
      # Undoes a restore that lost its power halfway, before the app starts on half of its data.
      erf-backup-undo = {
        description = "Undo a restore that was cut off";
        wantedBy = [ "multi-user.target" ];
        before = lib.mapAttrsToList (_: app: app.slice) cfg.apps;
        unitConfig.RequiresMountsFor = cfg.dataDir;
        restartIfChanged = false;
        serviceConfig = {
          Type = "oneshot";
          RemainAfterExit = true;
          ExecStart = "${lib.getExe erf-backup} undo";
        };
      };
      erf-backup-config = lib.recursiveUpdate (job "Back up the box's settings") {
        # Every change starts it, and hitting the limit would stop erf-backup-config.path from watching.
        startLimitIntervalSec = 0;
        serviceConfig.ExecStart = "${lib.getExe erf-backup} config";
      };
      erf-backup = lib.mkMerge [
        (job "Back up the apps' data")
        {
          # First, because it is small, and what makes a new place for backups ready.
          wants = [ "erf-backup-config.service" ];
          after = [ "erf-backup-config.service" ];
          unitConfig.RequiresMountsFor = cfg.dataDir;
          serviceConfig = {
            ExecStart = "${lib.getExe erf-backup} data";
            ExecStopPost = "${lib.getExe erf-backup} undo";
          };
        }
      ];
      erf-backup-setup = {
        description = "Set up a backup place";
        restartIfChanged = false;
        startLimitIntervalSec = 0;
        serviceConfig = {
          Type = "oneshot";
          ExecStart = "${lib.getExe erf-backup} setup";
        };
      };
      erf-backup-check = lib.recursiveUpdate (job "Check the backups and drop old ones") {
        serviceConfig.ExecStart = "${lib.getExe erf-backup} check";
      };
      # One for every request. What it asks for can take hours, in erf-restore.
      "erf-restore-ask@" = {
        description = "Take in what to restore";
        restartIfChanged = false;
        # A failed unit would make every `erf boxes deploy` undo itself.
        unitConfig.CollectMode = "inactive-or-failed";
        serviceConfig = {
          ExecStart = "${lib.getExe erf-backup} ask";
          StandardInput = "socket";
          StandardOutput = "journal";
          StandardError = "journal";
        };
      };
      erf-restore = {
        description = "Restore from a backup";
        restartIfChanged = false;
        startLimitIntervalSec = 0;
        unitConfig = {
          CollectMode = "inactive-or-failed";
          RequiresMountsFor = cfg.dataDir;
        };
        serviceConfig = {
          Type = "oneshot";
          ExecStart = "${lib.getExe erf-backup} restore-asked";
          ExecStopPost = "${lib.getExe erf-backup} undo";
        };
      };
      # One for every request. The dashboard asks for someone's password first. Root can't check that, so whoever takes over
      # the dashboard itself can get the code too.
      "erf-recovery-code@" = {
        description = "Show or replace the recovery code";
        restartIfChanged = false;
        serviceConfig = {
          ExecStart = "${lib.getExe erf-backup} answer";
          StandardInput = "socket";
          StandardOutput = "journal";
          StandardError = "journal";
          # What is in memory would otherwise end up on the disk.
          LimitCORE = 0;
        };
      };
    };
    systemd.sockets.erf-recovery-code = {
      wantedBy = [ "sockets.target" ];
      socketConfig = {
        ListenStream = "/run/erf-recovery-code.sock";
        SocketUser = "erf";
        SocketMode = "0600";
        Accept = true;
        MaxConnections = 4;
      };
    };

    systemd.sockets.erf-restore-ask = {
      wantedBy = [ "sockets.target" ];
      socketConfig = {
        ListenStream = "/run/erf-restore.sock";
        SocketUser = "erf";
        SocketMode = "0600";
        Accept = true;
        MaxConnections = 4;
      };
    };

    systemd.paths.erf-backup-setup = {
      wantedBy = [ "multi-user.target" ];
      pathConfig.PathExistsGlob = "/run/erf/backup-setup/*.json";
    };
    systemd.paths.erf-backup-config = {
      wantedBy = [ "multi-user.target" ];
      pathConfig.PathChanged = [
        # Every commit adds a line.
        "/etc/nixos/.git/logs/HEAD"
        "/var/lib/erf/secrets"
        "/var/lib/erf/people"
        "/var/lib/erf/ssh"
        "/var/lib/erf/stopped"
      ];
    };

    systemd.timers = {
      erf-backup = {
        wantedBy = [ "timers.target" ];
        timerConfig = {
          # Not 02:00 or 03:00: where summer time begins then, that hour is not there, and systemd would skip the night.
          OnCalendar = "04:00";
          RandomizedDelaySec = "1h";
          Persistent = true;
        };
      };
      erf-backup-check = {
        wantedBy = [ "timers.target" ];
        timerConfig = {
          OnCalendar = "Sun 05:00";
          RandomizedDelaySec = "1h";
          Persistent = true;
        };
      };
    };

    security.polkit.extraConfig = ''
      polkit.addRule(function(action, subject) {
        if (action.id == "org.freedesktop.systemd1.manage-units" && subject.isInGroup("erf")
          && action.lookup("unit") == "erf-backup.service" && action.lookup("verb") == "start")
          return polkit.Result.YES;
      });
    '';
  };
}
