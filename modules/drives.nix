# Drives that people plug in, with whatever file system and in whatever state: `mount -t erf-drive`. Those with files for apps
# are in state.json, "drives": { "ab12cd34": { "name": "Arjan extra", "uuid": "6FFF-B652" } }, and a shared folder can be on one:
# see folders.nix.
#
#   mnt-drives-<id>.mount     comes and goes with the drive, also in another port; nothing is rebuilt for it
#   erf-drive-<id>.service    when it is there: starts the apps that waited for it. When it goes: stops them, before it is unmounted
#   /run/erf-drives/here/<id>        apps can use it
#   /run/erf-drives/failed/<id>      it is there, and can't be mounted
#   /run/erf-drives/without/<app>    its Docker runs, and was started without the drive
#   /run/erf-drives/waiting/<app>    the drives that this app waits for: until then it counts as stopped, see isStopped in
#                                    packages/common/lib.ts
{
  config,
  lib,
  pkgs,
  programs,
  utils,
  ...
}:
let
  cfg = config.erf;
  attrsOrNone = value: if lib.isAttrs value then value else { };
  # Perhaps written by hand, and a mistake must not keep the whole box from changes: packages/box/compose.ts tells about it.
  drives = lib.filterAttrs (
    id: drive:
    builtins.match "[a-z0-9]{4,32}" id != null
    && lib.isAttrs drive
    && lib.isString (drive.uuid or null)
    && builtins.match "[A-Za-z0-9-]{4,40}" drive.uuid != null
  ) (attrsOrNone (cfg.state.drives or { }));
  # As `isPath` in compose.ts: root looks in there.
  isPath =
    path:
    lib.isString path
    && builtins.match "[^[:cntrl:]]*" path != null
    && !lib.any (part: lib.elem part [ "" "." ".." ]) (lib.splitString "/" path);
  folders = lib.filterAttrs (
    _: folder:
    lib.isAttrs folder
    && lib.isString (folder.drive or null)
    && drives ? ${folder.drive}
    && ((folder.path or null) == null || isPath folder.path)
  ) (attrsOrNone (cfg.state.folders or { }));
  drivesOf =
    app:
    lib.unique (
      lib.concatMap (
        one:
        let
          id = lib.head (lib.splitString "/" one.use);
        in
        lib.optional (
          lib.isAttrs one && lib.isString (one.use or null) && folders ? ${id}
        ) folders.${id}.drive
      ) (lib.attrValues (attrsOrNone app.sharedFolders))
    );
  mountOf = id: "mnt-drives-${id}.mount";

  script = pkgs.writeShellApplication {
    name = "erf-drives";
    runtimeInputs = [
      config.systemd.package
      pkgs.coreutils
      pkgs.gawk
      pkgs.gnugrep
      pkgs.gnused
      pkgs.jq
      pkgs.util-linux
    ];
    text = ''
      run=/run/erf-drives id=''${2:-}
      mkdir -p $run/{here,failed,waiting,without}

      # Two drives can come or go at once.
      mark() (
        exec 9> $run/.lock; flock 9
        now=$(jq -r '.apps | to_entries[] | [.key, .value[]] | join(" ")' /etc/erf/drives.json)
        while read -r app ids; do
          away=$(for one in $ids; do [ -e "$run/here/$one" ] || echo "$one"; done)
          if [ -z "$away" ]; then [ -z "$app" ] || rm -f "$run/waiting/$app"
          else echo "$away" > "$run/.$app"; mv "$run/.$app" "$run/waiting/$app"; fi
        done <<< "$now"
        for file in "$run"/waiting/*; do
          [ ! -e "$file" ] || grep -q "^''${file##*/} " <<< "$now" || rm "$file"
        done
      )

      uuid_of() { jq -r --arg id "$1" '.drives[$id].uuid // empty' /etc/erf/drives.json; }
      # Whether what is mounted is the drive that is plugged in now, and not one that is gone.
      is_same() { [ "$(stat -L -c %Hr:%Lr "/dev/disk/by-uuid/$(uuid_of "$id")" 2>/dev/null)" = "$(mountpoint -d "/mnt/drives/$id")" ]; }

      case $1 in
        mark) mark ;;
        # Those that were plugged in at a moment when systemd didn't start them for that.
        mount)
          for id in ''${id:-$(jq -r '.drives | keys[]' /etc/erf/drives.json)}; do
            uuid=$(uuid_of "$id")
            [ -z "$uuid" ] || [ ! -e "/dev/disk/by-uuid/$uuid" ] || systemctl start --no-block "mnt-drives-$id.mount"
          done ;;
        here)
          is_same || { systemctl restart --no-block "mnt-drives-$id.mount"; exit; }
          rm -f "$run/failed/$id"; touch "$run/here/$id"
          mark
          systemctl start --no-block erf-disk-usage.service ;;
        gone)
          # Pulled out, and perhaps back while this stops its apps.
          is_same || systemctl start --no-block "erf-drive-again@$id.service"
          rm -f "$run/here/$id"
          mark
          # Of the system that runs, and of one before it.
          apps=$({
            grep -lx "$id" "$run"/waiting/* || true
            gawk -F '\t' -v id="$id" 'split($6, on, "/") && on[1] == id { print FILENAME }' /run/erf-folders/* || true
          } 2>/dev/null | sed 's|.*/||' | sort -u)
          units=()
          for app in $apps; do uid=$(id -u "erf-$app") && units+=("erf-app-$app.target" "user@$uid.service"); done
          # All at once: one that doesn't stop takes a while.
          [ ''${#units[@]} = 0 ] || systemctl stop "''${units[@]}" || true
          for app in $apps; do ${cfg.folderTools.place} clear "$app" || true; done ;;
        failed) touch "$run/failed/$id"; systemctl reset-failed "mnt-drives-$id.mount" ;;
      esac
    '';
  };

  # mount(8) calls it as <device> <folder> [-o options], and mount -i is the kernel's own.
  helper = pkgs.writeShellApplication {
    name = "mount.erf-drive";
    runtimeInputs = [
      pkgs.coreutils
      pkgs.e2fsprogs
      pkgs.exfatprogs
      pkgs.gnused
      pkgs.ntfs3g
      pkgs.util-linux
    ];
    text = ''
      device=$1 folder=$2; shift 2
      options=rw
      while [ $# -gt 0 ]; do
        case $1 in -o) options=$2; shift 2 ;; *) shift ;; esac
      done
      type=$(blkid -p -s TYPE -o value "$device")
      mounts() { mount -i -t "$1" -o "$2" "$device" "$folder"; }
      # One owner for all files is for file systems that don't know of owners.
      owned=$(sed -E 's/(^|,)(uid|gid|umask)=[0-9]+//g; s/^,//' <<< "$options")

      # A drive that was pulled out, or lost its power, needs it. By itself Linux writes on as if nothing was wrong, or not at all.
      case $type in
        exfat)
          # Bit 1 of its flags: not put away properly. The check takes long on a full drive.
          (( $(od -An -tu2 -j106 -N2 "$device") & 2 )) && { fsck.exfat -p "$device" || echo "$device: not all of it could be repaired" >&2; }
          mounts exfat "$options"
          ;;
        ext4)
          e2fsck -p "$device" || [ $? -lt 4 ] || echo "$device: it needs a check by hand" >&2
          mounts ext4 "$owned"
          ;;
        ntfs)
          mounts ntfs3 "$options,windows_names" && exit
          # 14: Windows sleeps, and counts on finding everything as it was.
          code=0; ntfs-3g.probe --readwrite "$device" 2>/dev/null || code=$?
          [ $code = 14 ] || { ntfsfix -d "$device" && mounts ntfs3 "$options,windows_names" && exit; }
          echo "$device: only Windows can repair it. Until then it can only be read" >&2
          mounts ntfs3 "$options,ro"
          ;;
        # As the others have it: names that are not in English.
        vfat) mounts vfat "$options,utf8" ;;
        *) mounts "$type" "$owned" ;;
      esac
    '';
  };
in
{
  options.erf.drives = lib.mkOption {
    internal = true;
    readOnly = true;
    type = lib.types.attrs;
    default = drives;
    description = "Those of state.json that can be one.";
  };

  config = {
    system.fsPackages = [ helper ];

    environment.etc."erf/drives.json".text = builtins.toJSON {
      inherit (cfg) dataDir;
      drives = lib.mapAttrs (id: drive: {
        inherit (drive) uuid;
        name = if lib.isString (drive.name or null) then drive.name else id;
      }) drives;
      # The folders that are on one, for erf-disk-usage.
      folders = lib.mapAttrs (
        _: folder:
        lib.concatStringsSep "/" (
          [ folder.drive ] ++ lib.optional (lib.isString (folder.path or null)) folder.path
        )
      ) folders;
      apps = lib.filterAttrs (_: ids: ids != [ ]) (lib.mapAttrs (_: drivesOf) cfg.apps);
    };

    # Whatever gets out of an app sees nothing of a drive here. What an app gets of it, folders.nix mounts elsewhere.
    systemd.tmpfiles.rules = [ "d /mnt/drives 0700 root root" ];

    # Before anything starts, also in a switch that gives an app a folder on a drive that is away.
    system.activationScripts.erf-drives = {
      deps = [ "etc" ];
      text = ''[ "''${NIXOS_ACTION:-dry-activate}" = dry-activate ] && [ -e /run/erf-drives ] || ${lib.getExe script} mark'';
    };

    systemd.mounts = lib.mapAttrsToList (
      id: drive:
      let
        device = "${utils.escapeSystemdPath "/dev/disk/by-uuid/${drive.uuid}"}.device";
      in
      {
        what = "/dev/disk/by-uuid/${drive.uuid}";
        where = "/mnt/drives/${id}";
        type = "erf-drive";
        # Who the files are of on a file system that doesn't say: the first user of nearly every Linux, so that they are theirs on
        # another computer too. See `place` in folders.nix for how each app sees them as its own.
        options = "nosuid,nodev,noexec,nosymfollow,uid=1000,gid=1000,umask=000";
        mountConfig = {
          # A repair reads all of it, and must not be cut off halfway.
          TimeoutSec = "infinity";
          # It can be gone already, with something that still looks at it.
          LazyUnmount = true;
        };
        # Or the start of the box would wait for it.
        unitConfig.DefaultDependencies = false;
        wantedBy = [ device ];
        bindsTo = [ device ];
        after = [ device ];
        before = [ "umount.target" ];
        conflicts = [ "umount.target" ];
        onFailure = [ "erf-drive-failed@${id}.service" ];
      }
    ) drives;

    systemd.services = {
      # A unit that stays failed would make every `erf boxes deploy` undo itself.
      "erf-drive-failed@" = {
        restartIfChanged = false;
        serviceConfig = {
          Type = "oneshot";
          ExecStart = "${lib.getExe script} failed %i";
        };
      };
      "erf-drive-again@" = {
        after = [ "mnt-drives-%i.mount" ];
        restartIfChanged = false;
        serviceConfig = {
          Type = "oneshot";
          ExecStart = "${lib.getExe script} mount %i";
        };
      };
      erf-drives = lib.mkIf (drives != { }) {
        wantedBy = [ "multi-user.target" ];
        restartTriggers = [ (builtins.toJSON drives) ];
        serviceConfig = {
          Type = "oneshot";
          RemainAfterExit = true;
          ExecStart = "${lib.getExe script} mount";
        };
      };
    }
    // lib.mapAttrs' (
      id: _:
      lib.nameValuePair "erf-drive-${id}" {
        wantedBy = [ (mountOf id) ];
        bindsTo = [ (mountOf id) ];
        after = [ (mountOf id) ];
        # That would stop its apps.
        restartIfChanged = false;
        path = [ pkgs.util-linux ];
        serviceConfig = {
          Type = "oneshot";
          RemainAfterExit = true;
          ExecStart = [
            "${lib.getExe script} here ${id}"
            # What it can't do, erf-apply does later.
            "-${lib.getExe pkgs.bun} --no-install ${programs.box}/apply.ts /etc/erf/apply.json drive-here ${id}"
          ];
          # Also when the drive goes before that is done, which ExecStop is not for.
          ExecStopPost = "${lib.getExe script} gone ${id}";
          TimeoutStartSec = "5min";
          TimeoutStopSec = "5min";
        };
      }
    ) drives;
  };
}
