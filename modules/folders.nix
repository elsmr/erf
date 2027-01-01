# Shared folders: /data/folders/<id>, of the box and not of an app. An app that was given one, or a folder inside it, gets
# it mounted in /data/given/<app>, from where packages/box/compose.ts puts it in the place of the app's own folder. Being mounted
# there is the access: nothing else of an app can reach a shared folder.
#
# "folders": { "k3f9": { "name": "Films", "kind": "media", "limit": "500G" } } in state.json, and in an app there
# "folders": { "media": { "use": "k3f9/Kids", "can": "read" } }, or "change".
#
# With "drive": "ab12cd34" and maybe "path": "Films" in the first, its files are there instead (drives.nix). The box changes none
# of them, nor their rights: it has to work on the computer that it came from.
#
# The mount translates the owners of files, so that each app sees those of the others as if they were its own.
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.erf;
  inherit (lib) mkOption types;
  givenDir = "${cfg.dataDir}/given";

  # As root, while nothing of the app runs. Its list is from packages/box/compose.ts; the one it was called with last stays in
  # /run, for as long as the mounts do.
  place = pkgs.writeShellScript "erf-folders" ''
    set -euo pipefail
    PATH=${
      lib.makeBinPath [
        pkgs.acl
        pkgs.btrfs-progs
        pkgs.coreutils
        pkgs.diffutils
        pkgs.findutils
        pkgs.jq
        pkgs.util-linux
      ]
    }
    app=$2 given=${givenDir}/$2 placed=/run/erf-folders/$2
    # The owner of what apps may not move, replace or delete: BOX_ON_DISK in packages/box/compose.ts.
    box=524287

    # Two apps can start at once.
    mkdir -p -m 0700 /run/erf-folders
    exec 9> /run/erf-folders/.lock; flock 9

    if [ -e $placed ]; then
      while IFS=$'\t' read -r _ name _; do
        ! mountpoint -q "$given/$name" || umount --lazy "$given/$name"
      done < $placed
      rm $placed
    fi
    [ ! -d $given ] || find $given -xdev -mindepth 1 -type d -empty -delete
    [ "$1" = place ] || exit 0
    # A system from before it was taken away; see TAKEN in packages/box/apply.ts.
    ! cmp -s "$3" /var/lib/erf/taken/$app || { echo "$app: a shared folder was taken away" >&2; exit 1; }

    # Makes it the box's own, with files in it that stay with who made them (sticky), and that every app with access can
    # change, whatever its umask. In this order: an app that has it already can't undo what comes after the first.
    take() {
      # Left from when an app swapped it halfway: no app can delete what is the box's.
      [ -d "$1" ] || [ "$(stat -c %u "$1" 2>/dev/null)" != $box ] || rm "$1"
      [ -d "$1" ] || mkdir "$1"
      chown --no-dereference $box:$box "$1"
      # Also away with what the app that made it had set, which could keep others out.
      setfacl --remove-all -m d:u::rwx,d:g::rwx,d:o::rwx "$1"
      chmod 1777 "$1"
      [ -d "$1" ] && [ "$(stat -c %u "$1")" = $box ] || { echo "not a folder: ''${1#$view}" >&2; exit 1; }
    }

    # With an empty one, the app could forget all that it knew was in there. So it waits until someone restores the folder, or
    # says that it can be empty; see WAITING in packages/common/backup-api.ts.
    await() {
      local dir=/var/lib/erf/backup own=
      if ! jq -e --arg entry "$1" 'index($entry)' $dir/waiting.json >/dev/null 2>&1; then
        [ ! -e "$folder" ] || return 0
        # Between the two renames of a restore, which gets undone or goes on by itself.
        ! jq -e --arg entry "$1" '.app == $entry' $dir/moving.json >/dev/null 2>&1 ||
          { echo "$app: a shared folder is being restored" >&2; exit 1; }
        jq -e --arg entry "$1" 'any(.places[].backups[$entry][]?; .size > 0)' $dir/data.json >/dev/null 2>&1 || return 0
      fi
      # When it runs, it was meant to: it starts by itself once the files are back.
      [ -e /var/lib/erf/stopped/$app ] || own=start:$app
      { cat $dir/waiting.json 2>/dev/null || echo '[]'; } |
        jq --arg entry "$1" --arg own "$own" '. + [$entry, $own] - [""] | unique' > $dir/.waiting.json.folders
      sync $dir/.waiting.json.folders
      mv $dir/.waiting.json.folders $dir/waiting.json
      touch /var/lib/erf/stopped/$app
      echo "$app: waits for the files of a shared folder, from the backups" >&2
      exit 1
    }

    # For a drive, as `idmap` in packages/box/compose.ts for the box's own: the app's main user is there who the drive is of
    # ($1), and the other way round. Everyone else has their own id.
    owners() {
      local starts=() start next there here
      for start in $(printf '%s\n' 0 1 $main $((main + 1)) $1 $(($1 + 1)) | sort -nu); do [ $start -ge 65535 ] || starts+=($start); done
      for start in "''${!starts[@]}"; do
        next=''${starts[start + 1]:-65535} start=''${starts[start]}
        there=$start; [ $start != $main ] || there=$1; [ $start != $1 ] || there=$main
        here=$((subids + start - 1)); [ $start != 0 ] || here=$uid
        printf 'b:%s:%s:%s ' $there $here $((next - start))
      done
    }

    give() {
      mkdir -p "$given/$name"
      mount --no-canonicalize --bind -o "X-mount.idmap=$idmap,nosuid,nodev,nosymfollow,$mode" "$path" "$given/$name"
      # Or the next one on it would be on the shared folder itself as well.
      mount --make-private "$given/$name"
      umount $view
    }

    install -d -m 0700 ${cfg.dataDir}/folders
    install -d -m 0711 ${givenDir}
    install -d -m 0750 -g erf-$app $given
    cp "$3" $placed
    # Apps can put links to anywhere in a shared folder. Through this view of it, none is followed.
    view=/run/erf-folders/.view
    mkdir -p $view
    let_go() { ! mountpoint -q $view || umount --lazy $view; }
    let_go; trap let_go EXIT
    rm -f /run/erf-drives/without/$app
    while IFS=$'\t' read -r use name mode limit idmap on main uid subids; do
      if [ -n "$on" ]; then
        folder=/mnt/drives/''${on%%/*}
        # Only to download something for the app: without the folder none of its containers that use it starts, see `runtime`.
        if [ ! -e /run/erf-drives/here/''${on%%/*} ] || ! mountpoint -q $folder; then
          echo "$app: a drive is not there" >&2; touch /run/erf-drives/without/$app; continue
        fi
        IFS=/ read -r -a parts <<< "$on"
        idmap=$(owners $(stat -c %u $folder)) idmap=''${idmap% }
        mount --bind -o nosymfollow,nosuid,nodev $folder $view
        mount --make-private $view
        path=$view
        for part in "''${parts[@]:1}"; do path+=/$part; done
        # Renamed on another computer. In an empty one the app could forget all that it knew was in there.
        [ -d "$path" ] || { echo "$app: there is no folder ''${on#*/} on the drive" >&2; exit 1; }
        give
        continue
      fi
      folder=${cfg.dataDir}/folders/''${use%%/*}
      await "folder:''${use%%/*}"
      [ "$(stat -c %i "$folder" 2>/dev/null)" = 256 ] || btrfs subvolume create "$folder"
      case $limit in *%) limit=$(($(df --output=size -B1 ${cfg.dataDir} | tail -n 1) / 100 * 10#''${limit%\%})) ;; esac
      # Of a group, as with apps: an app can make subvolumes in it, which would not count otherwise.
      id=$(btrfs inspect-internal rootid "$folder")
      btrfs qgroup create 2/$id ${cfg.dataDir} 2>/dev/null || true
      btrfs qgroup assign 0/$id 2/$id ${cfg.dataDir} 2>/dev/null || true
      btrfs qgroup limit $limit 2/$id ${cfg.dataDir}

      mount --bind -o nosymfollow,nosuid,nodev "$folder" $view
      mount --make-private $view
      path=$view
      take $path
      IFS=/ read -r -a parts <<< "$use"
      for part in "''${parts[@]:1}"; do path+=/$part; take "$path"; done
      give
    done < $placed
  '';

  # What starts the containers that use a shared folder, each time, also when Docker does that by itself.
  # Docker doesn't know nosymfollow, and drops it from what it mounts for a container. Without it, an app would follow a
  # link that another one made, to a file of its own that nobody else may see.
  runtime = pkgs.writeShellScript "erf-runc" ''
    bundle= last=
    for argument in "$@"; do
      [ "$last" != --bundle ] || bundle=$argument
      last=$argument
    done
    if [ -n "$bundle" ]; then
      set -euo pipefail
      given='def given: .source // "" | startswith("${givenDir}/");'
      folders=$(${lib.getExe pkgs.jq} -r "$given .mounts[] | select(given).source" "$bundle/config.json")
      # Or the app would find an empty folder, and take that for the shared one.
      while IFS= read -r folder; do
        ${pkgs.util-linux}/bin/mountpoint -q "$folder" || { echo "$folder is not there" >&2; exit 1; }
      done <<< "$folders"
      ${lib.getExe pkgs.jq} "$given"' .mounts |= map(if given then .options += ["nosymfollow"] else . end)' \
        "$bundle/config.json" > "$bundle/config.new"
      ${pkgs.coreutils}/bin/mv "$bundle/config.new" "$bundle/config.json"
    fi
    exec ${pkgs.docker.moby}/libexec/docker/runc "$@"
  '';

  using = lib.filterAttrs (_: app: app.sharedFolders != { }) cfg.apps;
in
{
  options.erf = {
    folderTools = mkOption {
      internal = true;
      readOnly = true;
      type = types.attrsOf types.package;
      default = { inherit place runtime; };
      description = "For realms.nix.";
    };
    apps = mkOption {
      type = types.attrsOf (
        types.submodule (
          { name, config, ... }:
          {
            options = {
              sharedFolders = mkOption {
                # As someone wrote it: packages/box/compose.ts refuses mistakes, or one would keep the whole box from changes.
                type = types.raw;
                readOnly = true;
                default = if config.enable then cfg.state.apps.${name}.folders or { } else { };
                description = "Its folders that are a shared one, or one inside it.";
              };
              givenDir = mkOption {
                type = types.str;
                readOnly = true;
                default = "${givenDir}/${name}";
              };
            };
          }
        )
      );
    };
  };

  # What was taken away or changed. Before anything starts again, and first the app: one with a file open goes on writing.
  config.system.activationScripts.erf-folders = ''
    if [ "''${NIXOS_ACTION:-dry-activate}" != dry-activate ]; then
      for placed in /run/erf-folders/*; do
        app=''${placed##*/} new=
        case $app in
          ${lib.concatStrings (
            lib.mapAttrsToList (id: app: "${id}) new=${app.compose}/folders ;;\n") using
          )}
        esac
        if [ -e "$placed" ] && ! ${pkgs.diffutils}/bin/cmp -s "$placed" "$new"; then
          ${pkgs.systemd}/bin/systemctl stop "user@$(${pkgs.coreutils}/bin/stat -c %g ${givenDir}/$app).service"
          ${place} clear $app
        fi
      done
    fi
  '';
}
