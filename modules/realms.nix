# What runs the apps. Each has a realm: a user with its own rootless Docker, running the app's plain compose.yml. Only the
# kernel and the network are shared between realms; the network is what egress.nix allows.
#
#   user@<uid>.service    the app's user manager with its Docker (erf-engine), started and stopped with the app
#   erf-app-<id>.service  `docker compose up --wait`; failed means a part of the app is not healthy
#   /data/realms/<id>     its home, with the images: can be downloaded again
{
  config,
  lib,
  pkgs,
  programs,
  ...
}:
let
  cfg = config.erf;
  inherit (lib) mkOption types;
  inherit (import ../lib/app-file.nix { inherit lib; }) signInDoor;
  # Every app of the catalog has its user and engine, installed or not: images are downloaded before the app is.
  apps = lib.filterAttrs (_: app: app.runtime == "compose") cfg.apps;
  installed = lib.filterAttrs (_: app: app.enable) apps;

  attrsOrNone = value: if lib.isAttrs value then value else { };

  # What people chose for its environment. By hand it can be anything, and then only this app may be refused: compose.ts does that
  # for a null. So nothing that Nix would call while it writes it as JSON, and no more than one argument of a program can have.
  variablesOf =
    id:
    let
      chosen = cfg.state.apps.${id}.variables or { };
      read = lib.mapAttrs (
        _: value: if lib.isString value || value == { secret = true; } then value else null
      ) chosen;
    in
    if !lib.isAttrs chosen || chosen ? __toString || chosen ? _type || lib.stringLength (builtins.toJSON read) > 65536 then
      null
    else
      read;

  # compose.yml checked and resolved, once, at build time; see packages/box/compose.ts. For an app that is refused only `refused`,
  # with the reason: that must not keep the box and its other apps from changes and updates.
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
          inherit (app) dataDir source;
          hostNetwork = app.hostNetwork != null;
          devices = lib.attrNames app.devices;
          ports = lib.concatMap (
            { port, protocol, type, ... }:
            map (one: "${toString port}/${one}") (if type == "dns" then [ "tcp" "udp" ] else [ protocol ])
          ) (lib.attrValues app.ports);
          ${if app.variables != { } then "variables" else null} = app.variables;
          made = lib.attrNames app.secrets;
          entered = lib.attrNames (lib.filterAttrs (_: input: input.kind == "secret") app.inputs);
          later =
            lib.attrNames (app.secrets // app.inputs)
            ++ lib.optionals (app.signIn != null) [
              "SIGN_IN_URL"
              "SIGN_IN_ID"
              "SIGN_IN_SECRET"
              "SIGN_IN_DOOR"
            ]
            ++ lib.optional (app.account != null || app.signIn != null) "ACCOUNT_NAME";
          ${if app.hasDoor then "door" else null} = true;
          ${if app.signsIn then "signIn" else null} =
            "${lib.last (lib.splitString "/" cfg.oauth.address)}=${signInDoor.address}";
          inherit (app) settings leaveOut mounts;
          ${if app.sharedFolders != { } then "shared" else null} = {
            uses = app.sharedFolders;
            # Only those: a change to another folder is nothing to restart this app for.
            folders = lib.mapAttrs (
              _: folder:
              if folder ? drive then
                {
                  inherit (folder) drive;
                  path = folder.path or null;
                  isKnown = lib.isString folder.drive && cfg.drives ? ${folder.drive};
                }
              else
                folder.limit or "90%"
            ) (
              lib.filterAttrs (
                folder: _:
                lib.any (one: lib.isString (one.use or null) && lib.hasPrefix "${folder}/" "${one.use}/") (
                  lib.attrValues (attrsOrNone app.sharedFolders)
                )
              ) (attrsOrNone (cfg.state.folders or { }))
            );
            inherit (app)
              givenDir
              uid
              subidBase
              user
              ;
          };
        };
      }
      ''
        mkdir $out
        # The home is for paths with a ~, which compose.ts knows by it.
        resolved() {
          code=0
          HOME=/~ docker-compose --project-name ${id} --project-directory ${app.dataDir} -f "$1" \
            config --no-interpolate --format json > compose.json 2> log || code=$?
        }
        resolved ${app.source}/compose.yml
        export HOME=$TMPDIR
        if [ $code = 1 ] && grep -q 'must be a' log; then
          bun ${programs.compose} --without-empty ${app.source}/compose.yml > compose.yml
          resolved compose.yml
        fi
        if [ $code = 1 ]; then
          echo "${id} can't be installed: its compose.yml is not valid ($(tail -n 1 log))" > $out/refused
        elif [ $code != 0 ]; then
          # Killed or crashed, which says nothing about compose.yml. As a refusal it would stay: Nix builds this only once.
          cat log >&2; exit 1
        elif ! bun ${programs.compose} compose.json "$policy" $out 2> log; then
          # Anything else is a mistake of ours.
          sed -n 's/^erf: //p' log > $out/refused; [ -s $out/refused ] || { cat log >&2; exit 1; }
        fi
      '';

  # Container root is the app's user on the box; the other ids get a range of their own, computed from the uid so that
  # files have the same owner on every box. Above systemd's and NixOS's own ranges for regular users.
  subidBase = app: 524288 + (app.uid - 31000) * 65536;

  # An image's first layer is not written out before the database says that it is there. Later ones are, by an unmount.
  # dockerd writes the config ($2) at each start and has no option for this.
  containerd = pkgs.writeShellScriptBin "containerd" ''
    printf '\n[plugins."io.containerd.service.v1.diff-service"]\nsync_fs = true\n' >> "$2"
    exec ${pkgs.docker.moby}/libexec/docker/containerd "$@"
  '';

  # Its own group id, so that egress.nix can tell Docker's downloads from the traffic of containers. They share a user.
  dockerd = pkgs.writeShellScript "erf-dockerd" ''
    # After a power cut a half-downloaded layer can end in zeros, and containerd continues it without looking, each time
    # again. Once per boot: a download that failed otherwise goes on where it was.
    read -r boot < /proc/sys/kernel/random/boot_id
    last=$(cat "$HOME/boot" 2>/dev/null)
    if [[ $last != "$boot"* ]]; then
      rm -rf "$HOME/docker/containerd/daemon/io.containerd.content.v1.content/ingest"
      # Docker saves a network, and a port in use, in more than one step. Cut off in between it keeps the port taken for
      # nobody, or never starts again: "networks have same bridge name". Compose makes the networks again, see erf-up.
      [[ $last = *stopped ]] || { touch "$HOME/recreate" && rm -f "$HOME/docker/network/files/local-kv.db"; }
    fi
    # Not each time: on a full disk that leaves it empty, which looks like another cut.
    [[ $last = "$boot" ]] || { echo "$boot" > "$HOME/boot"; sync "$HOME/boot"; }
    # Not bin/dockerd, which puts its own containerd first.
    export PATH=${containerd}/bin:$PATH
    exec ${pkgs.util-linux}/bin/setpriv --regid 65535 --keep-groups ${pkgs.docker.moby}/libexec/docker/dockerd "$@"
  '';

  daemonConfig = pkgs.writeText "erf-daemon.json" (
    builtins.toJSON {
      # Not the btrfs one: it makes a subvolume per layer.
      storage-driver = "overlayfs";
      log-driver = "journald";
      # Or it drowns out what the app says.
      log-level = "warn";
      # pasta's: Docker would look names up itself otherwise, outside of the rules for the app (egress.nix).
      dns = [ "10.0.2.3" ];
      # Visitors keep their address.
      userland-proxy = false;
      # Only for the parts of an app that use a shared folder; see packages/box/compose.ts.
      runtimes.erf.path = "${cfg.folderTools.runtime}";
    }
  );

  # The same path in each version: compose.ts can be another one that makes the same, and Docker runs on then.
  composeLink = id: "erf/compose/${id}";

  # As root, before the app's user manager starts, so while nothing of the app runs.
  prepareRealm =
    id: app:
    pkgs.writeShellScript "erf-realm" ''
      set -eu
      PATH=${
        lib.makeBinPath [
          pkgs.btrfs-progs
          pkgs.coreutils
        ]
      }
      # Nothing of it may run, also not what its Docker would start again.
      ! cat /etc/${composeLink id}/refused >&2 2>/dev/null || exit 1
      group=1/${toString app.uid}
      btrfs qgroup create $group ${cfg.dataDir} 2>/dev/null || true
      for dir in ${app.dataDir} ${app.realmDir}; do
        [ "$(stat -c %i $dir 2>/dev/null)" = 256 ] || btrfs subvolume create -i $group $dir
        chown ${toString app.uid}:${toString app.uid} $dir
        chmod 0700 $dir
        # Not yet the case after restoring a backup.
        btrfs qgroup assign 0/$(btrfs inspect-internal rootid $dir) $group ${cfg.dataDir} 2>/dev/null || true
        # When it was last used; see clearUnused in packages/box/apply.ts.
        touch $dir
      done
      limit=${app.limits.disk}
      case $limit in *%) limit=$(($(df --output=size -B1 ${cfg.dataDir} | tail -n 1) / 100 * ''${limit%\%})) ;; esac
      btrfs qgroup limit $limit $group ${cfg.dataDir}${
        # With its own journal (LogNamespace) this unit has mounts of its own as well, also here. `clear` for when it was
        # started in the middle of the switch that took its folders away.
        "\n${pkgs.util-linux}/bin/nsenter --mount=/proc/1/ns/mnt ${cfg.folderTools.place} "
        + (if app.sharedFolders == { } then "clear ${id}" else "place ${id} /etc/${composeLink id}/folders")
      }
    '';

  # What people entered is in the same file; see packages/box/inputs.ts.
  hasSecrets =
    app:
    app.secrets != { }
    || app.inputs != { }
    || app.signsIn
    || lib.any lib.isAttrs (lib.attrValues (attrsOrNone app.variables));

  # Someone stopped it: see STOPPED_APPS in packages/common/lib.ts.
  stopped = id: "/var/lib/erf/stopped/${id}";

  # The command that prints a new secret of a form such as ${password:32}.
  makeValue =
    form:
    let
      parts = builtins.match "[$][{](.*):(.*)[}]" form;
      length = lib.last parts;
    in
    {
      # About one byte in four is a letter or digit. With one of each kind, which some apps insist on.
      password = "until [[ \${made:-} = *[[:lower:]]* && $made = *[[:upper:]]* && $made = *[[:digit:]]* ]]; do made=$(head -c ${toString (1024 + 8 * lib.toInt length)} /dev/urandom | tr -dc A-Za-z0-9 | cut -c 1-${length}); done; echo $made";
      hex = "head -c ${length} /dev/urandom | basenc --base16 -w0 | tr A-F a-f";
      base64 = "head -c ${length} /dev/urandom | basenc --base64 -w0";
    }
    .${lib.head parts};

  # As root, so in a unit of its own: erf-app-<id> has names in its environment that the app chose, which bash and glibc
  # could go by. Right before that one, and not in user@, or an app that gets its first secret in an update has none.
  makeSecrets =
    id: app:
    pkgs.writeShellScript "erf-secrets" ''
      set -euo pipefail
      PATH=${pkgs.coreutils}/bin:${pkgs.gnused}/bin
      umask 077
      mkdir -p ${dirOf app.secretsFile}
      touch ${app.secretsFile}
      # A secret that changes locks the app out of its own data, so anything going wrong here must stop the start.
      existing=$'\n'$(cat ${app.secretsFile})
      ${lib.concatStrings (
        lib.mapAttrsToList (name: form: ''
          if [[ $existing != *$'\n'${lib.escapeShellArg name}=* ]]; then
            value=$(${makeValue form})
            printf '%s=%s\n' ${lib.escapeShellArg name} "$value" >> ${app.secretsFile}
          fi
        '') (app.secrets // lib.optionalAttrs app.signsIn { SIGN_IN_SECRET = "\${hex:32}"; })
      )}
      ${lib.optionalString (app.account != null) ''
        # Whoever asked is in there already (packages/box/apply.ts). In an app with data people have made an account themselves,
        # and a password without a name is one that someone made up.
        [[ -n $(ls -A ${app.dataDir}) || $existing = *$'\n'@(ACCOUNT_NAME|${app.account.password})=* ]] || echo ACCOUNT_NAME=admin >> ${app.secretsFile}
      ''}
      sync ${app.secretsFile} ${dirOf app.secretsFile}
      ${lib.optionalString app.signsIn ''
        # The dashboard only gets to know its hash, as Better Auth keeps it.
        sed -n 's/^SIGN_IN_SECRET=//p' ${app.secretsFile} | tr -d '\n' | sha256sum | cut -c 1-64 | tr a-f A-F |
          basenc --base16 -di | basenc --base64url -w0 | tr -d = > /run/erf/sign-in/.${id}
        chmod 0644 /run/erf/sign-in/.${id}; mv /run/erf/sign-in/.${id} /run/erf/sign-in/${id}
      ''}
    '';

  # Directories must belong to who writes to them in the container. As the app and with only its own ids, never as root:
  # the app can put links to anywhere in its data.
  makeDirectories =
    app:
    pkgs.writeShellScript "erf-directories" ''
      set -eu
      exec ${pkgs.util-linux}/bin/unshare --user --map-root-user \
        --map-users=1:${toString app.subidBase}:65535 --map-groups=1:${toString app.subidBase}:65535 \
        ${pkgs.runtimeShell} -euc '
          PATH=${pkgs.coreutils}/bin
          # Where the box put a shared folder that the app no longer has. Empty, it would look as if all that was in it is gone.
          # Only what the box made: the app has empty folders of its own.
          made=${app.dataDir}/.erf-given
          given=$(cut -f 2 ${app.compose}/folders 2>/dev/null || true)
          while IFS= read -r name; do
            while read -r _ path; do [ "$path" != "${app.dataDir}/$name" ] || continue 2; done < ${app.compose}/directories
            rmdir "${app.dataDir}/$name" 2>/dev/null || true
          done < <(cat $made 2>/dev/null || true)
          if [ -n "$given" ]; then echo "$given" > $made.tmp; sync $made.tmp; mv $made.tmp $made; else rm -f $made; fi
          while read -r owner path; do
            mkdir -p "$path"
            [ "$owner" = - ] || chown "$owner" "$path"
          done < ${app.compose}/directories
        '
    '';

  # For erf-up: a command of the app that has to succeed once, and again for another `value`.
  once =
    app: name: value: failure:
    { part, command, ... }:
    ''
      # In the app's data, so that it is in backups, and goes back together with what the command made.
      made=${app.dataDir}/.erf-${name} value=${value}
      if [ ! -e $made ] || [ "$(cat $made)" != "$value" ]; then
        part=$("''${compose[@]}" ps --quiet ${part})
        # What it says goes to the box's own log.
        if timeout 120 $docker exec ${
          lib.concatMapStringsSep " " (name: "--env ${name}") (
            [ "ACCOUNT_NAME" ]
            ++ lib.optionals app.signsIn [
              "SIGN_IN_URL"
              "SIGN_IN_ID"
              "SIGN_IN_SECRET"
              "ACCOUNT_EMAIL"
            ]
            ++ lib.attrNames app.secrets
          )
        } "$part" ${lib.escapeShellArgs command} 2>&1 | tail -c 200 | tr -cd '[:print:]\n'; then
          printf %s "$value" > $made; sync $made ${app.dataDir}
        else
          echo ${lib.escapeShellArg failure}
          # Out of time, the command still runs in there.
          $docker restart "$part" > /dev/null || true
          # Of an app that people use already, the rest goes on.
          [ -e $made ] || exit 1
        fi
      fi
    '';

  canHaveDoor = app: app.signIn.door or false;

  # See egress.nix. As root.
  openPort =
    what: app:
    "${pkgs.ipset}/bin/ipset ${what} -exist erf-ports ${toString app.page.port}";

  # It has no sign-in of its own then, so not before the proxy asks for the box's. Nothing at all there is fine too.
  hasDoorStanding =
    id: app:
    pkgs.writeShellScriptBin "erf-door" ''
      for _ in {1..30}; do
        code=$(${lib.getExe pkgs.curl} -sk -m 5 -o /dev/null -w '%{http_code}' --resolve ${id}.${cfg.address}:443:127.0.0.1 https://${id}.${cfg.address}/) || true
        case $code in 401 | 000) exit ;; esac
        ${pkgs.coreutils}/bin/sleep 1
      done
      echo "the box's sign-in is not in front of it: $code"
      exit 1
    '';

  up =
    id: app:
    pkgs.writeShellScript "erf-up" ''
      set -euo pipefail
      # Such as after someone wrote state.json by hand. Without its password an app could be open to all.
      ${lib.concatStrings (
        lib.mapAttrsToList (name: input: ''
          [ -n "''${${name}}" ] || { echo ${lib.escapeShellArg "it needs something that nobody entered: ${input.name}"}; exit 1; }
        '') (lib.filterAttrs (_: input: input.required) app.inputs)
      )}
      for name in ${toString (lib.attrNames app.secrets)}; do
        [ -n "''${!name:-}" ] || { echo "$name is empty"; exit 1; }
      done
      # The same for what state.json says is secret.
      if [ -e ${app.compose}/secrets ]; then
        while read -r name variable; do
          [ -n "''${!name:-}" ] || { echo "its variable $variable is secret, and has no value on this box"; exit 1; }
        done < ${app.compose}/secrets
      fi
      # Compose makes the new version of a container under another name first. Interrupted there, by a power cut or a
      # restart, it trips over that the next time.
      docker=${pkgs.docker-client}/bin/docker
      half=$($docker ps --all --quiet --filter 'name=^/?[0-9a-f]{12}_')
      [ -z "$half" ] || $docker rm --force $half
      # Nor does Docker finish a removal that was interrupted: it keeps the container as dead, and can't start it. Without
      # -v, which would take volumes along.
      dead=$($docker ps --all --quiet --filter status=dead --filter label=com.docker.compose.project=${id}) || true
      [ -z "$dead" ] || $docker rm --force $dead || true
      # Docker makes a volume first and then saves which folder it is. Cut off in between it is one without: the app would
      # start empty, with its data where backups don't look. Nothing has used it by then.
      for volume in $($docker volume ls --quiet --filter 'name=^${id}_'); do
        [ "$($docker volume inspect --format '{{.Options}}' "$volume")" != 'map[]' ] || $docker volume rm "$volume"
      done
      # Of now, so an app gets another one when it next starts, and doesn't restart for it: see packages/box/compose.ts.
      zone=$(readlink /etc/localtime) || zone=/zoneinfo/UTC
      export ERF_TIME_ZONE=''${zone#*/zoneinfo/}
      files=(-f ${app.compose}/compose.json)
      ${lib.optionalString (app.devices != { }) ''
        # A box without the device still runs the app.
        if ${lib.concatMapStringsSep " && " (device: "[ -e ${device} ]") (lib.attrNames app.devices)}; then
          files+=(-f ${app.compose}/devices.json)
        fi
      ''}
      compose=(${lib.getExe pkgs.docker-compose} --project-directory ${app.dataDir} "''${files[@]}")
      # Containers from before erf-dockerd dropped the networks keep looking for those. Apart from starting them: a database
      # that needs longer than the wait to repair itself after a cut would be made anew, and begin again, at each try.
      if [ -e ${app.realmDir}/recreate ]; then
        "''${compose[@]}" create --force-recreate --remove-orphans --no-build --pull never
        rm -f ${app.realmDir}/recreate
      fi
      "''${compose[@]}" up -d \
        --wait --wait-timeout ${toString app.startTimeout} --remove-orphans --no-build --pull never
      ${lib.optionalString (app.account.part or null != null) ''
        if [ -n "''${ACCOUNT_NAME:-}" ]; then
          ${once app "account" "" "its first account could not be made" app.account}
        fi
      ''}
      ${lib.optionalString (app.signsIn && app.signIn.part != null) (
        once app "sign-in" "$SIGN_IN_URL" "people can't sign in to it with the box" app.signIn
      )}
    '';
in
{
  options.erf.apps = mkOption {
    type = types.attrsOf (
      types.submodule (
        { name, config, ... }:
        {
          options = {
            compose = mkOption {
              type = types.package;
              readOnly = true;
              default = if config.runtime == "vm" then config.machine else resolve name config;
            };
            variables = mkOption {
              internal = true;
              type = types.raw;
              readOnly = true;
              default = variablesOf name;
              description = "As in state.json, null when that can't be right.";
            };
            prepare = mkOption {
              internal = true;
              type = types.package;
              readOnly = true;
              default = prepareRealm name config;
              description = "Makes its folders, with their limit. As root, while nothing of the app runs.";
            };
            realmDir = mkOption {
              type = types.str;
              readOnly = true;
              default = "${cfg.dataDir}/realms/${name}";
            };
            subidBase = mkOption {
              type = types.int;
              readOnly = true;
              default = subidBase config;
            };
            engineGid = mkOption {
              type = types.int;
              readOnly = true;
              default = subidBase config + 65534;
              description = "What only its Docker talks to the network as: 65535 in the realm.";
            };
            secretsFile = mkOption {
              type = types.str;
              readOnly = true;
              default = "/var/lib/erf/secrets/apps/${name}.env";
            };
          };
        }
      )
    );
  };

  config = {
    # Docker saves its databases, not the folders they describe, and counts on ext4, where saving one file also saves what
    # happened before it. btrfs keeps only that file: after a power cut an image or container was known, and gone.
    # With this an fsync saves every folder change up to then, of all apps. Not what is in the files: see containerd above.
    # flushoncommit doesn't promise that either, and can deadlock with a clone of a small file (d70033b25409 in Linux).
    fileSystems.${cfg.dataDir}.options = [ "notreelog" ];

    # systemd-coredump writes the environment of what crashed in the journal, so also what people entered for an app, and
    # keeps its memory for two weeks.
    systemd.coredump.enable = false;
    boot.kernel.sysctl."kernel.core_pattern" = "|${pkgs.coreutils}/bin/false";

    # An engine at rest is mostly memory nobody touches.
    zramSwap.enable = lib.mkDefault true;

    # For compose networks: without it containers can't reach each other by published ports with userland-proxy off.
    boot.kernelModules = [ "br_netfilter" ];

    users.groups = {
      erf-realms = { };
    }
    // lib.mapAttrs' (id: app: lib.nameValuePair "erf-${id}" { gid = app.uid; }) apps;
    users.users = lib.mapAttrs' (
      id: app:
      lib.nameValuePair "erf-${id}" {
        inherit (app) uid;
        isSystemUser = true;
        group = "erf-${id}";
        extraGroups = [ "erf-realms" ];
        home = app.realmDir;
        subUidRanges = [
          {
            startUid = app.subidBase;
            count = 65536;
          }
        ];
        subGidRanges = [
          {
            startGid = app.subidBase;
            count = 65536;
          }
        ];
      }
    ) apps;

    # A switch wants to talk to the manager of every user logind knows, by default also for 10 seconds after an app stopped.
    services.logind.settings.Login.UserStopDelaySec = 0;
    # What apps write is apart from the box's own log, so that the dashboard can read the one without the other. `docker logs`
    # doesn't look there: journalctl --namespace=erf-apps CONTAINER_NAME=jackett-jackett-1
    environment.etc = {
      "systemd/journald@erf-apps.conf".text = ''
        [Journal]
        Storage=persistent
        SystemMaxUse=1G
        SplitMode=none
      '';
    }
    // lib.mapAttrs' (id: app: lib.nameValuePair (composeLink id) { source = app.compose; }) apps;
    systemd.tmpfiles.rules = [
      "d /var/log/journal/%m.erf-apps 2755 root systemd-journal -"
      "A+ /var/log/journal/%m.erf-apps - - - - u:erf:r-x,d:u:erf:r-x"
    ];

    # Of apps that this switch removed: their targets are stopped by now, which does not wait for the rest. This does.
    # And of those that this version refuses.
    system.activationScripts.erf-removed-apps = lib.concatMapStrings (app: ''
      [ "''${NIXOS_ACTION:-dry-activate}" = dry-activate ] ${
        lib.optionalString app.enable "|| [ ! -e ${app.compose}/refused ] "
      }|| ${pkgs.systemd}/bin/systemctl stop user@${toString app.uid}.service
    '') (lib.attrValues apps);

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
        ExecStart = "${pkgs.docker.moby}/bin/dockerd-rootless --config-file ${daemonConfig} --data-root %h/docker -H unix://%t/docker.sock";
        # For erf-dockerd: nothing was cut off.
        ExecStopPost = pkgs.writeShellScript "erf-engine-stopped" ''
          [ "$SERVICE_RESULT" != success ] || echo stopped >> "$HOME/boot"
        '';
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

    systemd.services =
      lib.mapAttrs' (
        id: app:
        lib.nameValuePair "user@${toString app.uid}" {
          overrideStrategy = "asDropin";
          partOf = [ app.target ];
          requires = [ "erf-egress.service" ];
          wants = [ "erf-data.service" ];
          after = [
            "erf-egress.service"
            "erf-data.service"
          ];
          unitConfig = {
            RequiresMountsFor = cfg.dataDir;
            # Its Docker starts containers by itself. The first is startEngine in packages/box/realm.ts, which may; the other
            # that neither is there, which takes one pattern, as one of all conditions with a | is enough. As `mayStart` in apps.nix.
            ConditionPathExists = [
              "|/run/erf/engine-${toString app.uid}"
            ];
            ConditionPathExistsGlob = "|!/{${lib.removePrefix "/" (stopped id)},run/erf-drives/waiting/${id}}";
          };
          restartTriggers = [ config.systemd.user.units."erf-engine.service".unit ];
          serviceConfig = {
            LogNamespace = "erf-apps";
            # Of all its containers together: they share the room there is, and one that never stops would push the others out.
            LogRateLimitIntervalSec = "5min";
            LogRateLimitBurst = 1000;
            ExecStartPre = "+${app.prepare}";
            # NixOS leaves users alone. Not of a removed app, or the switch that stops it would start it again.
            X-RestartIfChanged = app.enable;
            # See UserStopDelaySec.
            X-StopIfChanged = false;
            # What listens in here is the app's own: see egress.nix.
            NFTSet = lib.mkIf (app.hostNetwork != null) "cgroup:inet:erf:own_${id}";
            # On the box's network it could take the place of an app that answers the home. Other apps can't, and this also counts
            # inside their containers. Nor that of the box itself: the proxy doesn't start without one of its ports.
            SocketBindDeny = lib.mkIf (app.hostNetwork != null) (
              map (port: "tcp:${toString port}") [
                signInDoor.port
                signInDoor.httpsPort
                cfg.outsidePort
              ]
              ++ lib.concatMap (other: [ "tcp:${toString other.dnsPort}" "udp:${toString other.dnsPort}" ]) (
                lib.filter (other: other.dnsPort != null && other.uid != app.uid) (lib.attrValues installed)
              )
            );
          };
        }
      ) apps
      // lib.mapAttrs' (
        id: app:
        lib.nameValuePair "erf-secrets-${id}" {
          after = [ "user@${toString app.uid}.service" ];
          # It starts with the app, and a few changes in a row would be too many for systemd: then the app doesn't start either.
          startLimitIntervalSec = 0;
          unitConfig = {
            RequiresMountsFor = cfg.dataDir;
            ConditionPathExists = app.mayStart;
          };
          serviceConfig = {
            Type = "oneshot";
            ExecStart = makeSecrets id app;
          };
        }
      ) (lib.filterAttrs (_: hasSecrets) installed)
      // lib.mapAttrs' (
        id: app:
        lib.nameValuePair "erf-app-${id}" {
          wantedBy = [ app.target ];
          partOf = [ app.target ];
          requires = [
            "user@${toString app.uid}.service"
          ]
          ++ lib.optional (hasSecrets app) "erf-secrets-${id}.service";
          after = [
            "user@${toString app.uid}.service"
            "erf-secrets-${id}.service"
            "caddy.service"
            "firewall.service"
          ];
          unitConfig.ConditionPathExists = app.mayStart;
          # systemd would give up on it, also for the start after its images came back. RestartSec is pause enough.
          startLimitIntervalSec = 0;
          # Restarting it only recreates the containers that changed.
          stopIfChanged = false;
          # newuidmap
          path = [ "/run/wrappers" ];
          environment = rec {
            DOCKER_HOST = "unix:///run/user/${toString app.uid}/docker.sock";
            # Not from the app's home, where its containers may have put something.
            DOCKER_CONFIG = "/var/empty";
            PUBLIC_URL = if app.publicName == null then APP_URL else "https://${app.publicName}";
            APP_URL =
              if app.page == null then
                ""
              else if cfg.address == null then
                "http://${config.networking.hostName}.local:${toString app.page.port}"
              else
                "https://${id}.${cfg.address}";
          }
          // lib.optionalAttrs app.hasDoor { SIGN_IN_DOOR = "true"; }
          // lib.optionalAttrs app.signsIn {
            SIGN_IN_URL = "${cfg.oauth.address}/auth";
            SIGN_IN_ID = id;
          }
          # EnvironmentFile goes before these.
          // lib.mapAttrs (
            _:
            { kind, default, ... }:
            if default != null then
              lib.replaceStrings [ "%" ] [ "%%" ] default
            else
              lib.optionalString (kind == "yes-no") "false"
          ) app.inputs;
          serviceConfig = {
            Type = "oneshot";
            RemainAfterExit = true;
            User = "erf-${id}";
            Slice = app.slice;
            ExecStartPre =
              lib.optional (app.hasDoor && app.page.from != "apps") "+${lib.getExe (hasDoorStanding id app)}" ++ [ (makeDirectories app) ];
            # Its port opens once it runs with a sign-in of its own: that takes a while after the box's no longer stands in front.
            ExecStartPost = lib.mkIf (canHaveDoor app && !app.hasDoor) "+${openPort "add" app}";
            ExecStopPost = lib.mkIf (canHaveDoor app) "+${openPort "del" app}";
            EnvironmentFile = lib.optional (hasSecrets app) app.secretsFile;
            ExecStart = up id app;
            TimeoutStartSec = app.startTimeout + 180;
            # An app's words could say how urgent they are.
            SyslogLevelPrefix = false;
            Restart = "on-failure";
            RestartSec = 10;
            RestartSteps = 5;
            # Someone may stop it while it starts, which for a oneshot counts as failed.
            SuccessExitStatus = "SIGTERM";
            RestartMaxDelaySec = "5min";
          };
        }
      ) installed
      // {
        # What the dashboard knows of the parts of apps; see packages/box/parts.ts. The dashboard itself must not get to any Docker:
        # who does controls the app.
        erf-parts = {
          wantedBy = [ "multi-user.target" ];
          startLimitIntervalSec = 0;
          # Or a switch starts it again only when all apps are done.
          stopIfChanged = false;
          serviceConfig = {
            ExecStart = "${lib.getExe pkgs.bun} --no-install ${programs.box}/parts.ts ${
              pkgs.writeText "erf-parts.json" (
                builtins.toJSON (
                  lib.mapAttrs (_: app: {
                    inherit (app) uid;
                    compose = "${app.compose}";
                  }) installed
                )
              )
            }";
            Restart = "always";
            RestartSec = 5;
            Group = "erf";
            UMask = "0027";
            # Goes with it, so that nobody believes an old file.
            RuntimeDirectory = "erf-parts";
            RuntimeDirectoryMode = "0750";
            # The sockets are the apps' own.
            CapabilityBoundingSet = [ "CAP_DAC_OVERRIDE" ];
            # Whoever broke into the Docker of an app can keep it busy.
            CPUQuota = "20%";
            MemoryMax = "200M";
            InaccessiblePaths = [
              "-${cfg.dataDir}"
              "-/etc/nixos"
              "-/home"
              "-/root"
              "-/var/lib/erf"
            ];
            LockPersonality = true;
            NoNewPrivileges = true;
            PrivateDevices = true;
            PrivateNetwork = true;
            PrivateTmp = true;
            ProtectClock = true;
            ProtectControlGroups = true;
            ProtectHostname = true;
            ProtectKernelLogs = true;
            ProtectKernelModules = true;
            ProtectKernelTunables = true;
            ProtectSystem = "strict";
            RestrictAddressFamilies = [ "AF_UNIX" ];
            RestrictNamespaces = true;
            RestrictRealtime = true;
            RestrictSUIDSGID = true;
            SystemCallArchitectures = "native";
            SystemCallFilter = [
              "@system-service"
              "~@privileged"
            ];
          };
        };
      };

    systemd.targets = lib.mapAttrs' (
      id: app:
      lib.nameValuePair "erf-app-${id}" {
        wantedBy = [ "multi-user.target" ];
        # Not only what it wants: that would look like an app that runs.
        unitConfig.ConditionPathExists = [
          "!${stopped id}"
          "!/run/erf-drives/waiting/${id}"
        ];
      }
    ) installed;
  };
}
