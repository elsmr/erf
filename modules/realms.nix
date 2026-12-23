# Apps with `driver = "realm"`: each is a user with its own rootless Docker, running the app's plain compose.yml. Only
# the kernel and the network are shared between realms; the network is what egress.nix allows.
#
#   erf-app-<id>.target   the handle: start, stop, restart
#   user@<uid>.service    the app's user manager with its Docker (erf-engine), in user-<uid>.slice with all containers
#   erf-app-<id>.service  `docker compose up --wait`; failed means a part of the app is not healthy
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.erf;
  inherit (lib) mkOption types;
  toolsPath = lib.makeBinPath [
    pkgs.btrfs-progs
    pkgs.coreutils
  ];

  # Every realm of the catalog has its user and engine, installed or not: images are downloaded before the app is.
  realms = lib.filterAttrs (_: app: app.driver == "realm") cfg.apps;

  # compose.yml checked and resolved, once, at build time; see server/compose.ts.
  resolve =
    id: app:
    pkgs.runCommand "erf-compose-${id}"
      {
        nativeBuildInputs = [
          pkgs.bun
          pkgs.docker-compose
        ];
        policy = builtins.toJSON {
          inherit id;
          inherit (app) dataDir;
          source = "${app.source}";
          inherit (app.network) host;
          inherit (app) devices;
        };
      }
      ''
        export HOME=$TMPDIR
        docker-compose --project-name ${id} --project-directory ${app.dataDir} -f ${app.source}/compose.yml \
          config --no-interpolate --format json > compose.json
        mkdir $out
        bun ${../server}/compose.ts compose.json "$policy" $out
      '';

  # Container root is the app's user on the box; the other ids get a range of their own, computed from the uid so that
  # files have the same owner on every box. Above systemd's and NixOS's own ranges for regular users.
  subidBase = app: 524288 + (app.uid - 31000) * 65536;

  # Its own group id, so that egress.nix can tell Docker's downloads from the traffic of containers. They share a user.
  engineGid = 65535;
  dockerd = pkgs.writeShellScript "erf-dockerd" ''
    exec ${pkgs.util-linux}/bin/setpriv --regid ${toString engineGid} --keep-groups ${pkgs.docker.moby}/bin/dockerd "$@"
  '';

  daemonConfig = pkgs.writeText "erf-daemon.json" (
    builtins.toJSON {
      # Not the btrfs one: it makes a subvolume per layer.
      storage-driver = "overlayfs";
      log-driver = "journald";
      # pasta's: Docker would look names up itself otherwise, outside of the rules for the app (egress.nix).
      dns = [ "10.0.2.3" ];
      # Visitors keep their address.
      userland-proxy = false;
    }
  );

  # As root, before the app's user manager starts.
  prepare =
    id: app:
    pkgs.writeShellScript "erf-realm-${id}" ''
      set -eu
      PATH=${toolsPath}
      data=${cfg.dataDir} home=${app.dataDir} uid=${toString app.uid}
      is_subvolume() { [ "$(stat -c %i "$1" 2>/dev/null)" = 256 ]; }
      btrfs qgroup create 1/$uid $data 2>/dev/null || true
      is_subvolume $home || btrfs subvolume create -i 1/$uid $home
      # A download was interrupted, maybe by a power cut: back to how the images were before it.
      if is_subvolume $home/docker.before; then
        ! is_subvolume $home/docker || btrfs subvolume delete $home/docker
        mv $home/docker.before $home/docker
      fi
      # On its own: backups leave it out, removing the app throws it away.
      is_subvolume $home/docker || btrfs subvolume create -i 1/$uid $home/docker
      chown $uid:$uid $home $home/docker
      chmod 0700 $home $home/docker
      btrfs qgroup limit ${if app.limits.disk == null then "none" else app.limits.disk} 1/$uid $data
    '';

  # As root, before the containers start: directories they write to must belong to who they run as.
  prepareUp =
    id: app:
    pkgs.writeShellScript "erf-prepare-${id}" ''
      set -euo pipefail
      PATH=${toolsPath}
      while read -r path uid gid; do
        host() { if [ "$1" = 0 ]; then echo ${toString app.uid}; else echo $((${toString (subidBase app)} + $1 - 1)); fi; }
        [ -d "$path" ] || install -d -o ${toString app.uid} -g ${toString app.uid} "$path"
        [ "$uid" = - ] || chown "$(host "$uid"):$(host "$gid")" "$path"
      done < ${app.compose}/directories
      ${lib.optionalString (app.secrets != { }) ''
        umask 077
        mkdir -p ${dirOf app.secretsFile}
        touch ${app.secretsFile}
        # A secret that changes locks the app out of its own data, so anything going wrong here must stop the start.
        existing=$'\n'$(cat ${app.secretsFile})
        ${lib.concatStrings (
          lib.mapAttrsToList (name: format: ''
            if [[ $existing != *$'\n'${name}=* ]]; then
              value=$(head -c 32 /dev/urandom | basenc --${if format == "hex" then "base16" else "base64"} -w0)
              printf '%s=%s\n' ${name} "$value" >> ${app.secretsFile}
            fi
          '') app.secrets
        )}
        sync ${app.secretsFile} ${dirOf app.secretsFile}
      ''}
    '';

  up =
    app:
    pkgs.writeShellScript "erf-up" ''
      set -eu
      files=(-f ${app.compose}/compose.json)
      ${lib.optionalString (app.devices != [ ]) ''
        # A box without the device still runs the app.
        if ${lib.concatMapStringsSep " && " (device: "[ -e ${device} ]") app.devices}; then
          files+=(-f ${app.compose}/devices.json)
        fi
      ''}
      exec ${lib.getExe pkgs.docker-compose} --project-directory ${app.dataDir} "''${files[@]}" up -d \
        --wait --wait-timeout ${toString app.startTimeout} --remove-orphans --no-build --pull never
    '';
in
{
  options.erf.apps = mkOption {
    type = types.attrsOf (
      types.submodule (
        { name, config, ... }:
        {
          options = {
            driver = mkOption {
              type = types.enum [
                "podman"
                "realm"
              ];
              default = "podman";
            };
            source = mkOption {
              type = types.path;
              description = "The app's directory, with compose.yml.";
            };
            compose = mkOption {
              type = types.package;
              readOnly = true;
              default = resolve name config;
            };
            subidBase = mkOption {
              type = types.int;
              readOnly = true;
              default = subidBase config;
            };
            devices = mkOption {
              type = types.listOf types.str;
              default = [ ];
              example = [ "/dev/dri" ];
              description = "Devices that compose.yml may ask for; left out on a box that doesn't have them.";
            };
            secrets = mkOption {
              type = types.attrsOf (
                types.enum [
                  "hex"
                  "base64"
                ]
              );
              default = { };
              description = "Generated once per box, 32 bytes each; compose.yml uses them as \${NAME}.";
            };
            secretsFile = mkOption {
              type = types.str;
              readOnly = true;
              default = "/var/lib/erf/secrets/apps/${name}.env";
            };
            startTimeout = mkOption {
              type = types.int;
              default = 180;
              description = "Seconds until every part of the app must be healthy.";
            };
            limits = {
              memory = mkOption {
                type = types.str;
                default = "25%";
                description = "Ceiling for all of the app together, not a reservation.";
              };
              disk = mkOption {
                type = types.nullOr types.str;
                default = null;
                example = "50G";
              };
            };
          };
        }
      )
    );
  };

  config = lib.mkIf (realms != { }) {
    assertions = lib.mapAttrsToList (id: app: {
      # The range must end below systemd's ids for foreign images and 2^31, where some programs see negative numbers.
      assertion = app.uid >= 31000 && subidBase app + 65536 < 2147352576;
      message = "erf: app '${id}' has a uid without room for its range";
    }) realms;

    # An engine at rest is mostly memory nobody touches.
    zramSwap.enable = lib.mkDefault true;

    # For compose networks: without it containers can't reach each other by published ports with userland-proxy off.
    boot.kernelModules = [ "br_netfilter" ];

    users.groups = lib.mkMerge [
      { erf-realms = { }; }
      (lib.mapAttrs' (id: app: lib.nameValuePair "erf-${id}" { gid = app.uid; }) realms)
    ];
    users.users = lib.mapAttrs' (
      id: app:
      lib.nameValuePair "erf-${id}" {
        inherit (app) uid;
        isSystemUser = true;
        group = "erf-${id}";
        extraGroups = [ "erf-realms" ];
        home = app.dataDir;
        subUidRanges = [
          {
            startUid = subidBase app;
            count = 65536;
          }
        ];
        subGidRanges = [
          {
            startGid = subidBase app;
            count = 65536;
          }
        ];
      }
    ) realms;

    # Docker makes container cgroups through the user manager; in a system unit its per-container limits don't work.
    systemd.user.services.erf-engine = {
      # user@<uid>.service counts as started once basic.target is reached, and then Docker must answer.
      wantedBy = [ "basic.target" ];
      before = [
        "basic.target"
        "shutdown.target"
      ];
      conflicts = [ "shutdown.target" ];
      unitConfig = {
        DefaultDependencies = false;
        ConditionGroup = "erf-realms";
      };
      path = [
        # newuidmap
        "/run/wrappers"
        pkgs.passt
      ];
      environment = {
        DOCKERD = "${dockerd}";
        DOCKERD_ROOTLESS_ROOTLESSKIT_NET = "pasta";
        DOCKERD_ROOTLESS_ROOTLESSKIT_PORT_DRIVER = "implicit";
      };
      serviceConfig = {
        Type = "notify";
        NotifyAccess = "all";
        # The second socket is inside its own mount namespace, for apps that want /var/run/docker.sock.
        ExecStart = "${pkgs.docker.moby}/bin/dockerd-rootless --config-file ${daemonConfig} --data-root %h/docker -H unix://%t/docker.sock -H unix:///run/docker.sock";
        Delegate = true;
        KillMode = "mixed";
        Restart = "always";
        RestartSec = 2;
        TasksMax = "infinity";
        LimitNOFILE = 1048576;
      };
      # It would give up for good after a few quick crashes.
      startLimitIntervalSec = 0;
    };

    systemd.slices = lib.mapAttrs' (
      _: app:
      lib.nameValuePair "user-${toString app.uid}" {
        sliceConfig = {
          MemoryMax = app.limits.memory;
          # Compressed memory; without a limit one app would fill it.
          MemorySwapMax = app.limits.memory;
          CPUWeight = 100;
          TasksMax = 4096;
        };
      }
    ) realms;

    systemd.services = lib.mkMerge (
      lib.mapAttrsToList (
        id: app:
        {
          "user@${toString app.uid}" = {
            overrideStrategy = "asDropin";
            partOf = [ app.target ];
            requires = [ "erf-egress.service" ];
            wants = lib.optional (
              app.network.internet || app.network.domains != [ ]
            ) "erf-names-${id}.service";
            after = [
              "erf-egress.service"
              "erf-data.service"
            ];
            unitConfig = {
              RequiresMountsFor = cfg.dataDir;
              X-RestartIfChanged = true;
            };
            restartTriggers = [ config.systemd.user.units."erf-engine.service".unit ];
            serviceConfig.ExecStartPre = "+${prepare id app}";
          };
        }
        // lib.optionalAttrs app.enable {
          "erf-app-${id}" = {
            wantedBy = [ app.target ];
            partOf = [ app.target ];
            requires = [ "user@${toString app.uid}.service" ];
            after = [ "user@${toString app.uid}.service" ];
            # Restarting it only recreates the containers that changed.
            stopIfChanged = false;
            environment = {
              DOCKER_HOST = "unix:///run/user/${toString app.uid}/docker.sock";
              # Not from the app's home, where its containers may have put something.
              DOCKER_CONFIG = "/var/empty";
              ERF_URL = "http://${config.networking.hostName}.local:${toString app.meta.port}";
            };
            serviceConfig = {
              Type = "oneshot";
              RemainAfterExit = true;
              User = "erf-${id}";
              ExecStartPre = "+${prepareUp id app}";
              EnvironmentFile = "-${app.secretsFile}";
              ExecStart = up app;
              TimeoutStartSec = app.startTimeout + 60;
              Restart = "on-failure";
              RestartSec = 10;
              RestartSteps = 5;
              RestartMaxDelaySec = "5min";
            };
          };
        }
      ) realms
    );

    systemd.targets = lib.mapAttrs' (
      _: app:
      lib.nameValuePair (lib.removeSuffix ".target" app.target) {
        wantedBy = lib.optional app.running "multi-user.target";
      }
    ) (lib.filterAttrs (_: app: app.enable) realms);

    networking.firewall.allowedTCPPorts = lib.concatMap (app: [ app.meta.port ] ++ app.network.ports) (
      lib.attrValues (lib.filterAttrs (_: app: app.enable) realms)
    );
  };
}
