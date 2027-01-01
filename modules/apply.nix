# The only way desired state changes at runtime: requests in a spool, applied by root (see packages/box/apply.ts).
{
  config,
  lib,
  pkgs,
  utils,
  programs,
  ...
}:
let
  cfg = config.erf;
  # Unit that must be active -> what its absence means to a user.
  platformUnits = {
    "${utils.escapeSystemdPath cfg.dataDir}.mount" = "the data disk is not available";
    "erf-egress.service" = "the rules for what apps can reach do not load";
    "erf-data.service" = "the data disk has to be set up again for this version, by reinstalling the box";
  };
  conf = pkgs.writeText "erf-apply.json" (
    builtins.toJSON {
      inherit (cfg) dashboardPort;
      # Only a release has a number.
      version = if builtins.pathExists ../VERSION then lib.fileContents ../VERSION else null;
      inherit platformUnits;
      broken = lib.mapAttrs (_: app: app.why) cfg.broken;
      apps = lib.mapAttrs (id: app: {
        inherit (app)
          target
          slice
          login
          uid
          dataDir
          realmDir
          engineGid
          inputs
          secretsFile
          account
          ;
        ${if app.page != null then "port" else null} = app.page.port;
        ${if app.page != null then "path" else null} = app.page.path;
        canSignIn = app.signIn.callbacks or [ ] != [ ];
        compose = "${app.compose}";
        source = "${app.source}";
        ${if app.runtime == "vm" then "vm" else null} = {
          inherit (app.vm) image;
          devices = app.givenDevices;
        };
        # Only erf-apply writes it.
        pins = if app.isOwn then "/etc/nixos/apps/${id}/images.json" else null;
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
    # Hashes of what apps show when people sign in to them; see makeSecrets in realms.nix.
    "d /run/erf/sign-in 0750 root erf"
    "d /var/lib/erf/apply 0750 root erf"
    # Who changed what: see packages/common/changes.ts.
    "d /var/lib/erf/history 0750 root erf"
    "d /var/lib/erf/secrets 0700 root root"
    "d /var/lib/erf/stopped 0755 root root"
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
    after = [
      # Resuming after a reboot: let boot finish starting the apps before judging them.
      "multi-user.target"
      # What erf-started decides is about the system that started, so nothing may switch to another one before that.
      "systemd-bless-boot.service"
    ];
    path = [
      config.nix.package
      pkgs.gitMinimal
      pkgs.btrfs-progs
      pkgs.cosign
      pkgs.curl
      pkgs.docker-client
      pkgs.iproute2
      pkgs.iputils
      pkgs.nftables
      pkgs.util-linux
    ];
    environment.HOME = "/root";
    serviceConfig = {
      Type = "oneshot";
      ExecStart = "${lib.getExe pkgs.bun} ${programs.box}/apply.ts ${conf}";
      Restart = "on-failure";
      # A rollback that keeps failing is a full switch every time.
      RestartSec = 30;
      RestartSteps = 5;
      RestartMaxDelaySec = "10min";
    };
  };

  # 0.1.0 keeps in state.json which apps are stopped. Before any unit starts, and also when the box went back to 0.1.0 and
  # comes again: what is different there since the last time was chosen there.
  system.activationScripts.erf-stopped-apps =
    let
      isStopped = id: !(cfg.state.apps.${id}.running or true);
    in
    ''
      dir=/var/lib/erf/stopped now=" ${toString (lib.filter isStopped (lib.attrNames cfg.apps))} "
      before=" $(cat $dir/.state 2>/dev/null || true) "
      if [ "$before" != "$now" ]; then
        mkdir -p $dir
        for app in $before; do [[ $now = *" $app "* ]] || rm -f $dir/$app; done
        for app in $now; do [[ $before = *" $app "* ]] || touch $dir/$app; done
        sync $dir
        echo $now > $dir/.state.tmp; sync $dir/.state.tmp; mv $dir/.state.tmp $dir/.state; sync $dir
      fi
    '';

  # For the dashboard, beside erf-apply, which can be busy for an hour. Not a polkit rule, for the same reason as in remote.nix.
  systemd.sockets.erf-run = {
    wantedBy = [ "sockets.target" ];
    socketConfig = {
      ListenStream = "/run/erf-run.sock";
      SocketUser = "erf";
      SocketMode = "0600";
      Accept = true;
      MaxConnections = 16;
    };
  };
  systemd.services."erf-run@" = {
    description = "Start, stop or look at an app for the dashboard, eject a drive, or write in the history";
    path = [ pkgs.util-linux ];
    restartIfChanged = false;
    # A failed unit would make every `erf boxes deploy` undo itself.
    unitConfig.CollectMode = "inactive-or-failed";
    # Which apps there are, apply.ts knows.
    script = ''
      IFS=' ' read -r -t 10 -n 2000 asked what || exit 0
      case "$asked" in
        eject | back)
          # Of erf-backup, which has it for as long as it works with a place for backups.
          exec 7>>/run/erf-places.lock; flock -n 7 || export BACKING_UP=1
          exec ${lib.getExe pkgs.bun} --no-install ${programs.box}/drives.ts "$asked" "$what" ;;
        start | stop | inputs | account | note) exec ${lib.getExe pkgs.bun} --no-install ${programs.box}/apply.ts ${conf} "$asked" "$what" ;;
      esac
    '';
    serviceConfig = {
      StandardInput = "socket";
      StandardOutput = "journal";
      StandardError = "journal";
    };
  };

  # When the box went back to an older version by itself, apps can have data of the newer one. They wait until erf-apply has
  # put back what they had before the update.
  systemd.services.erf-hold = {
    description = "Hold apps whose data is of a newer version, or whose shared folder was taken away";
    wantedBy = [ "multi-user.target" ];
    # The second starts containers by itself, and mounts shared folders: see keepTaken in packages/box/apply.ts.
    before = lib.concatLists (
      lib.mapAttrsToList (id: app: [
        "erf-app-${id}.service"
        "user@${toString app.uid}.service"
      ] ++ lib.optional (app.runtime == "vm") "erf-vm-${id}.service") cfg.apps
    );
    path = [ pkgs.gitMinimal ];
    environment.HOME = "/root";
    unitConfig.RequiresMountsFor = [
      cfg.dataDir
      "/boot"
    ];
    restartIfChanged = false;
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
      TimeoutStartSec = 60;
      ExecStart = "${lib.getExe pkgs.bun} ${programs.box}/apply.ts ${conf} hold";
    };
  };

  # Whether the box works with a version that it has not started before. Only then does something want this target:
  # systemd-bless-boot, which tells systemd-boot to stop counting. Apps don't matter here: going back is for the whole box.
  systemd.services.erf-started = {
    description = "Check that the box works with this version";
    requiredBy = [ "boot-complete.target" ];
    before = [ "boot-complete.target" ];
    restartIfChanged = false;
    unitConfig = {
      # Also in emergency mode, where this is what restarts the box.
      DefaultDependencies = false;
      IgnoreOnIsolate = true;
    };
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
      TimeoutStartSec = "infinity";
    };
    # Seconds. More than systemd gives the disk, its mount and the two units on it together (90 each), so a slow box is
    # never taken for a broken one: whatever takes longer has failed already.
    environment.LIMIT = lib.mkDefault "600";
    path = [ pkgs.curl ];
    # In shell: when Bun is what doesn't work, this has to notice.
    script = ''
      failed=/var/lib/erf/failed-start.json system=$(readlink -f /run/booted-system)
      # A switch can start this too, long after the start. During one, /boot is not there yet and this says nothing.
      case $(${config.systemd.package}/lib/systemd/systemd-bless-boot status 2>/dev/null) in good | clean) exit ;; esac

      stranded() { systemctl -q is-active emergency.target; }
      problem() {
        ! stranded || { echo "the box doesn't get past the first part of its start"; return; }
      ${lib.concatStrings (
        lib.mapAttrsToList (unit: reason: ''
          systemctl -q is-active ${lib.escapeShellArg unit} || { echo ${lib.escapeShellArg reason}; return; }
        '') platformUnits
      )}
        curl -sf -m 20 -o /dev/null localhost:${toString cfg.dashboardPort}/api/session &&
          curl -sf -m 20 -o /dev/null --unix-socket /run/erf-dashboard/admin.sock localhost/api/apps ||
          echo "the dashboard does not answer"
      }
      # Not the clock, which can jump by years when the box first reaches the internet.
      seconds() { cut -d. -f1 /proc/uptime; }

      start=$(seconds)
      while why=$(problem); [ -n "$why" ]; do
        took=$(($(seconds) - start))
        # Nothing gets a box out of emergency mode but a restart.
        if [ $took -ge "$LIMIT" ] || stranded; then
          echo "$why, after $took seconds"
          printf '{ "system": "%s", "reason": "%s", "time": %s }\n' "$system" "$why" "$(date +%s)" > $failed.tmp &&
            sync $failed.tmp && mv $failed.tmp $failed || true
          # Not when every system has used up its tries: that would go on for ever. In emergency mode /boot can be missing.
          lines=$(ls /boot/loader/entries 2>/dev/null || true)
          if [ -z "$lines" ] || grep -qv '+0-' <<<"$lines"; then systemctl reboot; fi
          exit 1
        fi
        sleep 1
      done
      # Of another version it stays: this can be the start of the one that the box went back to.
      if grep -qsF "\"$system\"" $failed; then rm $failed; fi
    '';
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
      # What was found: see claimVersions and tellNewer.
      PathChanged = "/var/lib/erf/apps-found.json";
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

  # Looks for a new version, and hands it to erf-apply when someone asked for that; see packages/box/updates.ts.
  systemd.services.erf-updates = {
    description = "Look for a new version of erf";
    # Every request is a start, as with erf-apply.
    startLimitIntervalSec = 0;
    path = [ pkgs.cosign ];
    serviceConfig = {
      Type = "oneshot";
      ExecStart = "${lib.getExe pkgs.bun} --no-install ${programs.box}/updates.ts";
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
      // Where host.nix says it, systemd refuses.
      if (action.id == "org.freedesktop.timedate1.set-timezone" && subject.user == "erf") return polkit.Result.YES;
    });
  '';
}
