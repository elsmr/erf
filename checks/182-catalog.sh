#!/usr/bin/env bash
# 182-catalog.sh <app>: installs an app of the catalog, puts something in it as its own page would, and looks whether that
# is still there after a restart of the box, after restoring a backup, and after restoring it to a box without its data.
# A new app needs two functions here: <app>_fill and <app>_has.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
app=${1:?usage: 182-catalog.sh <app>}
grep -q "^${app}_fill()" "$0" || { echo "FAIL: no ${app}_fill in $0" >&2; exit 1; }
. "$repo/checks/target.sh"
start=$(date +%s)
ok() { echo "ok: $1 ($((($(date +%s) - start) / 60)) min)"; }

out=$("$repo/checks/01-skeleton.sh") || { echo "$out"; exit 1; }

lib="set -euo pipefail; app=$app; $realm_lib"'
S=/var/lib/erf/secrets SOCK="--unix-socket /run/erf-dashboard/admin.sock"
fail() { echo "FAIL: $1"; systemctl --no-pager -n 0 status erf-app-$app | head -n 5; journalctl -u erf-apply -u erf-backup -n 20 --no-pager -o cat; exit 1; }
idle() { for _ in $(seq 1200); do [ -z "$(ls /run/erf/requests)" ] && [ ! -e /var/lib/erf/inflight.json ] && return; sleep 0.5; done; fail "erf-apply does not finish"; }
backups() { curl -sf $SOCK localhost/api/backups | jq -e "$1" > /dev/null; }
port=$(sed -n "s/^port = //p" /var/lib/erf-src/apps/$app/app.toml)
# json <path> [curl option]...: of the app, signed in once there is a $token
token=
json() { local path=$1; shift; curl -sSf --max-time 120 -H "Authorization: Bearer $token" "$@" "localhost:$port$path"; }
post() { local path=$1 body=$2; shift 2; json "$path" -H "Content-Type: application/json" -d "$body" "$@"; }
# until_ <seconds> <command>...
until_() { local n=$1; shift; for _ in $(seq $n); do ! "$@" > /dev/null 2>&1 || return 0; sleep 1; done; return 1; }
set_enabled() {
  local id=check-182-$1 status=/var/lib/erf/apply/check-182-$1.json; rm -f $status
  echo "{ \"app\": \"$app\", \"enabled\": $1 }" > /run/erf/requests/.$id; mv /run/erf/requests/.$id /run/erf/requests/$id.json
  until grep -qE "\"state\": \"(applied|failed|reverted|rejected)\"" $status 2>/dev/null; do sleep 1; done
  grep -q "\"state\": \"applied\"" $status || { cat $status; fail "$app enabled=$1"; }
}

audiobookshelf_sign_in() { token=$(post /login "{\"username\":\"ann\",\"password\":\"correct horse\"}" | jq -r .user.accessToken); }
audiobookshelf_fill() {
  post /init "{\"newRoot\":{\"username\":\"ann\",\"password\":\"correct horse\"}}" > /dev/null; audiobookshelf_sign_in
  local library; library=$(post /api/libraries "{\"name\":\"Books\",\"mediaType\":\"book\",\"provider\":\"google\",\"folders\":[{\"fullPath\":\"/audiobooks\"}]}")
  d $app exec $app-audiobookshelf-1 ffmpeg -loglevel error -y -f lavfi -i "sine=duration=5" /tmp/book.mp3
  d $app exec $app-audiobookshelf-1 cat /tmp/book.mp3 > /root/check-182-file
  json /api/upload -F title=Emma -F author=Austen -F "library=$(jq -r .id <<<"$library")" -F "folder=$(jq -r ".folders[0].id" <<<"$library")" -F "0=@/root/check-182-file;filename=emma.mp3" > /dev/null
}
audiobookshelf_has() {
  audiobookshelf_sign_in
  local library book; library=$(json /api/libraries | jq -er ".libraries[0].id")
  book=$(json /api/libraries/$library/items | jq -er ".results[] | select(.media.metadata.title == \"Emma\") | .id")
  json /api/items/$book/file/$(json "/api/items/$book?expanded=1" | jq -er ".libraryFiles[0].ino") | cmp - /root/check-182-file
}

immich_sign_in() { token=$(post /api/auth/login "{\"email\":\"ann@example.com\",\"password\":\"correct horse\"}" | jq -r .accessToken); }
immich_fill() {
  post /api/auth/admin-sign-up "{\"email\":\"ann@example.com\",\"password\":\"correct horse\",\"name\":\"Ann\"}" > /dev/null; immich_sign_in
  d $app exec $app-immich-server-1 ffmpeg -loglevel error -y -f lavfi -i testsrc=size=1600x1200 -frames:v 1 /tmp/photo.jpg
  d $app exec $app-immich-server-1 cat /tmp/photo.jpg > /root/check-182-file
  json /api/assets -F "assetData=@/root/check-182-file;filename=photo.jpg" -F deviceAssetId=1 -F deviceId=check -F fileCreatedAt=2026-01-01T00:00:00Z -F fileModifiedAt=2026-01-01T00:00:00Z | jq -er .id > /root/check-182-photo
  # Downloads a model first.
  until_ 600 immich_finds || { post /api/search/smart "{\"query\":\"stripes\"}"; return 1; }
}
immich_finds() { post /api/search/smart "{\"query\":\"stripes\"}" | jq -e ".assets.items | length == 1"; }
immich_has() {
  immich_sign_in
  json /api/assets/$(cat /root/check-182-photo)/thumbnail > /dev/null
  json /api/assets/$(cat /root/check-182-photo)/original | cmp - /root/check-182-file
}
'
box() { on_box bash -c "$lib$(cat)"; }

box <<'EOF'
idle; ! jq -e ".apps.$app.enabled" /etc/nixos/state.json > /dev/null || set_enabled false
systemctl stop "user@$((30000 + port)).service" 2>/dev/null || true
systemctl stop erf-backup erf-backup-config 2>/dev/null || true
# A box that was never backed up, or it misses the backups it had.
rm -rf /data/apps/$app /data/.backup /var/cache/erf-backup /var/lib/erf/backup/* /var/lib/check-182 $S/apps/$app.env $S/recovery-code* $S/.recovery* $S/*-backup-*; mkdir -p /var/lib/check-182/box
echo key:secret > $S/$(hostname)-backup-s3; chmod 600 $S/$(hostname)-backup-s3
cd /etc/nixos; cp host.nix host-base.nix
cat > host.nix <<'NIX'
{ pkgs, ... }: {
  imports = [ ./host-base.nix ];
  systemd.services.check-s3 = {
    wantedBy = [ "multi-user.target" ];
    script = "exec ${pkgs.rclone}/bin/rclone serve s3 --auth-key key,secret --addr 127.0.0.1:9024 /var/lib/check-182";
  };
  erf.backup.places.s3.repository = "s3:http://127.0.0.1:9024/box";
}
NIX
git add -A; git -c user.name=erf -c user.email=erf@localhost commit -qm "box: check 182"
nixos-rebuild switch --flake /etc/nixos#box > /tmp/switch 2>&1 || { tail -n 20 /tmp/switch; fail "the switch failed"; }
EOF
ok "a box with a backup place"

box <<'EOF'
set_enabled true
systemctl is-active -q erf-app-$app || fail "$app does not run"
${app}_fill || fail "cannot fill $app"
until_ 120 ${app}_has || fail "$app does not have what was put in it"
d $app ps --format "{{.Names}} {{.Status}}"
echo "memory: $(($(cat $(slice $app)/memory.peak) / 1048576)) MB at most"
EOF
ok "installed, with something in it"

reboot_box
box <<'EOF'
until_ 600 systemctl is-active -q erf-app-$app || fail "$app does not start with the box"
until_ 60 ${app}_has || fail "gone after a restart"
EOF
ok "still there after a restart of the box"

box <<'EOF'
# Also what people have to choose.
for folder in $(curl -sf $SOCK localhost/api/backups | jq -r ".apps.$app.folders | to_entries[] | select(.value.on == false and .value.policy == \"optional\") | .key"); do
  curl -sf $SOCK -d "{\"folder\":\"$folder\"}" localhost/api/backups/apps/$app/on > /dev/null || fail "cannot back up $folder"; sleep 2; idle
done
until_ 300 ${app}_has || fail "gone after changing what is backed up"
systemctl start erf-backup-config; systemctl start erf-backup
backups ".apps.$app | .warning == null and (.backups | length) >= 1" || fail "no backup: $(curl -s $SOCK localhost/api/backups | jq -c ".apps.$app")"
erf-backup restore $app > /tmp/out 2>&1 || { cat /tmp/out; fail "does not restore"; }
until_ 300 ${app}_has || fail "gone after restoring"
EOF
ok "restored"

box <<'EOF'
systemctl stop erf-app-$app.target "user@$((30000 + port)).service"
rm -rf /data/apps/$app
erf-backup restore $app > /tmp/out 2>&1 || { cat /tmp/out; fail "does not restore to a box without its data"; }
until_ 300 ${app}_has || fail "gone after restoring to a box without its data"
set_enabled false
EOF
ok "restored to a box without its data"
echo PASS
