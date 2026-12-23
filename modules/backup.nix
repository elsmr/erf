# Backs up one app while it runs: `systemctl start erf-backup@<id>`. The app stands still only while its files are
# snapshotted; to a database the copy looks like after a power cut, which it can deal with.
{
  config,
  lib,
  pkgs,
  ...
}:
let
  cfg = config.erf;
  backup = pkgs.writeShellApplication {
    name = "erf-backup";
    runtimeInputs = [
      pkgs.btrfs-progs
      pkgs.jq
      pkgs.restic
    ];
    text = ''
      id=$1 step=$2
      uid=$(jq -er --arg id "$id" '.apps[$id].realm.uid' /etc/erf/apply.json)
      cgroup=/sys/fs/cgroup/user.slice/user-$uid.slice
      home=${cfg.dataDir}/apps/$id snapshot=${cfg.dataDir}/.backup/$id
      thaw() { [ ! -e "$cgroup" ] || echo 0 > "$cgroup/cgroup.freeze"; }
      drop() { [ ! -e "$snapshot" ] || btrfs subvolume delete "$snapshot"; }

      # Also after a crash of this script: an app must never stay frozen.
      if [ "$step" = cleanup ]; then thaw; drop; exit; fi

      drop
      mkdir -p "''${snapshot%/*}"
      # So that little is left to write while the app stands still.
      btrfs filesystem sync "$home"
      start=$(date +%s%N)
      if [ -e "$cgroup" ]; then
        echo 1 > "$cgroup/cgroup.freeze"
        for _ in $(seq 1000); do
          ! grep -q "^frozen 1" "$cgroup/cgroup.events" || break
          sleep 0.01
        done
        grep -q "^frozen 1" "$cgroup/cgroup.events"
      fi
      frozen=$(date +%s%N)
      btrfs subvolume snapshot -r "$home" "$snapshot"
      thaw
      echo "$id stood still for $((($(date +%s%N) - start) / 1000000)) ms, of which $(((frozen - start) / 1000000)) ms to freeze"

      cd "$snapshot"
      restic cat config >/dev/null 2>&1 || restic init
      restic backup --quiet --host ${config.networking.hostName} --tag "$id" .
    '';
  };
in
{
  config = lib.mkIf (lib.any (app: app.driver == "realm") (lib.attrValues cfg.apps)) {
    systemd.services."erf-backup@" = {
      unitConfig.RequiresMountsFor = cfg.dataDir;
      environment = {
        RESTIC_REPOSITORY = "/var/lib/erf/backup";
        RESTIC_PASSWORD_FILE = "/var/lib/erf/secrets/backup";
        RESTIC_CACHE_DIR = "/var/cache/erf-backup";
      };
      serviceConfig = {
        Type = "oneshot";
        CacheDirectory = "erf-backup";
        ExecStart = "${lib.getExe backup} %i run";
        ExecStopPost = "${lib.getExe backup} %i cleanup";
        Nice = 19;
        IOSchedulingClass = "idle";
      };
    };
  };
}
