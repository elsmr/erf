#!/usr/bin/env bash
# Ann has photos and films in shared folders. The photos are saved by themselves; she throws some away, deletes the whole
# folder, loses its disk and then the box, and gets them back each time, as they were. 14 minutes, so not for each pull request.
# Needs a box that checks/01 has been on. Backups of apps: the story backup, and packages/checks/backups.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/checks/target.sh"

lib="$realm_lib$story_lib"'
S=/var/lib/erf/secrets
PATH=$PATH:$(nix build --no-link --print-out-paths nixpkgs#acl.bin)/bin
folder_id() { does folders; jq -r --arg name "$1" ".[] | select(.name == \$name).id" /tmp/body; }
# shares <name> <kind>
shares() { does folders/add "{\"name\":\"$1\",\"kind\":\"$2\"}"; until_true sees folders "any(.[]; .name == \"$1\" and .busy == null)"; sees folders "all(.failure == null)" || fail "$1: $(cat /tmp/body)"; }
# gives <app> <shared folder> <read|change>
gives() {
  confirms; does apps/$1/folders "{\"data\":{\"use\":\"$2\",\"can\":\"$3\"}}"; until_true sees apps ".apps.$1.busy == null"
  sees apps ".apps.$1.failure == null" || fail "$1 does not get $2: $(jq -c .apps.$1.failure /tmp/body)"
}
takes() { does apps/$1/folders "{\"data\":null}"; until_true sees apps ".apps.$1.busy == null"; }
backs_up() { settled; until_true sees backups ".running | not"; systemctl start erf-backup || fail "no backup"; does backups; }
# As an app sees it, and as it is on the disk: all owners, rights and names. Not the folder itself, whose date changes.
state_of() { (cd /data/folders/$1 && find . -mindepth 1 -printf "%p %U:%G %m %y %l\n" | sort && getfacl -Rnp --skip-base . | grep -v "^# file: .$"); }
# As long as a path can be to be backed up, so longer than it can be once there is /data/.backup/restore before it.
makes_long_path() {
  in_app $1 sh -c '"'"'cd /data; mkdir x; echo far > x/f; long=$(printf "%0200d" 0); left=4073
  while [ $left -gt 201 ]; do mkdir n; mv x n/$long; mv n x; left=$((left - 201)); done; mkdir n; mv x n/$(printf "%0${left}d" 0); mv n deep'"'"'
}
has() { [ "$(in_app $1 cat /data/$2 2>/dev/null)" = "$3" ]; }
restores() { erf-backup restore "$@" > /tmp/out 2>&1 || { cat /tmp/out; fail "does not restore $1"; }; }
r() { AWS_ACCESS_KEY_ID=key AWS_SECRET_ACCESS_KEY=secret RESTIC_PASSWORD=$(cat $S/recovery-code) $(nix build --no-link --print-out-paths nixpkgs#restic^out)/bin/restic -r s3:http://127.0.0.1:9024/box "$@"; }
'
box() { on_box bash -c "$lib$(cat)"; }

box <<'EOF'
port=9981
for app in camera frame player; do
  write_app /etc/nixos/apps/$app $port $(image busybox) "exec httpd -f -p $port -h /etc"; port=$((port + 1))
done
switch; claims
for app in camera frame player; do acts $app install; done
in_app camera sh -c "echo mine > /data/own"
chooses_place
shares Photos data; shares Films media
photos=$(folder_id Photos) films=$(folder_id Films)
gives camera $photos change
in_app camera sh -c 'cd /data; mkdir -p Kids/2026; echo beach > Kids/2026/beach; chmod 600 Kids/2026/beach; echo cat > cat; chown 1234:1234 cat; ln cat cat-too; ln -s /etc/shadow link; mkfifo pipe'
gives frame $photos/Kids read; gives player $films change
in_app player sh -c "echo heat > /data/heat"
has frame 2026/beach beach || fail "control: the frame does not show the photo"
did "has photos that two apps use, and films"

d camera exec -d camera-web-1 sh -c 'i=0; while :; do i=$((i + 1)); echo $i > /data/count; done'
backs_up
sees backups "(.folders[\"$photos\"] | .on and .warning == null and (.backups | length) == 1) and (.folders[\"$films\"] | (.on | not) and .policy == \"optional\" and .warning == null and .backups == [])" || fail "$(jq -c .folders /tmp/body)"
[ "$(r snapshots --json --tag shared | jq length)" = 1 ] || fail "not saved once: $(r snapshots)"
sees backups ".apps.camera.shared == [{ folder: \"data\", id: \"$photos\", inside: null, name: null }] and .apps.frame.shared[0].inside == \"Kids\"" || fail "does not say what is not in the apps' own: $(jq -c .apps /tmp/body)"
[ "$(r ls latest --tag app=camera | grep -c -e beach -e /own)" = 1 ] || fail "camera's own backup has something else: $(r ls latest --tag app=camera)"
erf-backup status > /tmp/out || fail "status: $(cat /tmp/out)"
grep -q "Films.*" /tmp/out && grep -q "not backed up  \"Films\"" /tmp/out && grep -q "its data is not in there, but in Photos/Kids" /tmp/out || fail "status does not say it: $(cat /tmp/out)"
did "finds the photos saved once, and the films not"

[ "$(ann backups/folders/$photos/off "{}")" = 409 ] && grep -q "gone for good" /tmp/body || fail "photos are switched off without a word"
does backups/folders/$photos/off '{"understood":true}'; until_true sees backups ".folders[\"$photos\"] | .busy == false and .on == false"
sees backups ".folders[\"$photos\"].warning.code == \"off\"" || fail "no warning: $(jq -c .folders /tmp/body)"
does backups/folders/$photos/on "{}"; until_true sees backups ".folders[\"$photos\"] | .busy == false and .on"
erf folder backup Films on; backs_up; sees backups ".folders[\"$films\"].backups | length == 1" || fail "the films are not saved: $(jq -c .folders /tmp/body)"
btrfs subvolume create /data/folders/$films/special > /dev/null; backs_up
sees backups ".folders[\"$films\"].warning.code == \"incomplete\"" || fail "does not say what is not in the backup"
btrfs subvolume delete /data/folders/$films/special > /dev/null
jq '.places[].backups[][].time -= 260000' /var/lib/erf/backup/data.json > /tmp/data.json; cp /tmp/data.json /var/lib/erf/backup/data.json
sees backups ".folders[\"$photos\"].warning.code == \"old\"" && sees apps 'any(.notices[]; .kind == "backup-late")' || fail "nothing about an old backup"
systemctl start erf-backup-check || fail "checking the backups"
sees backups '.places.away | .checked != null and .warning == null' && [ "$(r snapshots --json --tag folder=$photos | jq length)" -ge 1 ] || fail "after the weekly check: $(r snapshots)"
did "chooses otherwise per folder, and hears what is not saved"

d camera restart -t 1 camera-web-1 > /dev/null; until_true has camera cat cat; in_app camera rm -f /data/count
makes_long_path camera
backs_up; state_of $photos > /root/before; [ "$(cd /data/folders/$photos; find deep | wc -L)" -ge 4070 ] || fail "control: no long path"
grep -q "524287:524287 1777" /root/before || fail "control: Kids is not the box's own: $(cat /root/before)"
in_app camera sh -c "rm -r /data/cat /data/Kids/2026; echo new > /data/new"
started=$(d player inspect -f '{{.State.StartedAt}}' player-web-1)
# Ann stops the camera while the box still looks whether both work.
{ until [ -e /var/lib/erf/backup/moving.json ] && [ ! -e /run/erf-backup-stopped/camera ]; do sleep 0.05; done
  ann apps/camera/stop "{}"; until [ -e /var/lib/erf/stopped/camera ]; do sleep 0.05; done; [ ! -e /var/lib/erf/backup/moving.json ] || touch /tmp/in-time; } > /dev/null &
restores folder:Photos; wait
[ -e /tmp/in-time ] || fail "control: the restore was done before she stopped the camera"
for _ in $(seq 100); do [ -n "$(d camera ps -q 2>/dev/null)" ] || break; sleep 0.2; done
[ -z "$(d camera ps -q 2>/dev/null)" ] || fail "the camera runs, though she stopped it"
acts camera start
state_of $photos | diff /root/before - || fail "it is not as it was"
until_true has camera cat cat; until_true has frame 2026/beach beach; [ "$(in_app camera stat -c %h /data/cat)" = 2 ] || fail "two names of one file became two files"
[ "$(d player inspect -f '{{.State.StartedAt}}' player-web-1)" = "$started" ] || fail "the player stopped for it"
[ "$(cat /data/.backup/replaced/folder:$photos-*/new)" = new ] || fail "what was there is not kept: $(cat /tmp/out)"
[ "$(cat /data/apps/camera/data/own)" = mine ] || fail "camera's own files changed"
did "throws photos away by mistake, and gets the folder back"

takes player; confirms
[ "$(ann folders/$films/remove "{}")" = 409 ] && grep -q "Only what is in the backups by now stays" /tmp/body || fail "deleting: $(cat /tmp/body)"
does folders/$films/remove '{"understood":true}'; until_true sees folders "all(.id != \"$films\")"; settled
[ ! -e /data/folders/$films ] || fail "control: the films are still there"
erf-backup list folders | grep -q "folder:$films .*\"Films\"" || fail "does not list the films"
until_true sees backups ".deleted[\"$films\"].name == \"Films\" and (.folders | has(\"$films\") | not)"
does backups/folders/$films/restore "$(jq -c ".deleted[\"$films\"].last | { place, backup: .id }" /tmp/body)"
until_true sees backups ".folders[\"$films\"].restore.state == \"done\" and .deleted == {}"; [ "$(cat /data/folders/$films/heat)" = heat ] || fail "the films are not back"
sees folders "any(.[]; .id == \"$films\" and .name == \"Films\" and .kind == \"media\" and .uses == [])" || fail "$(cat /tmp/body)"
gives player $films change; has player heat heat || fail "the player does not have them"
did "deletes the films, and gets them back too"

in_app camera sh -c "echo newer > /data/newer"; sync
EOF

{ box || true; } <<'EOF' | cut_power_on_cue
photos=$(folder_id Photos); confirms; sees backups true
does backups/folders/$photos/restore "$(jq -c ".folders[\"$photos\"].backups[0] | { place, backup: .id }" /tmp/body)"
until [ -e /var/lib/erf/backup/moving.json ]; do sleep 0.01; done
until ls -d /data/.backup/replaced/folder:$photos-* | grep -q . && [ ! -e /data/folders/$photos/newer ]; do sleep 0.01; done
sync; [ -e /var/lib/erf/backup/moving.json ] || fail "control: it was done already"
echo cue
EOF
box <<'EOF'
photos=$(folder_id Photos)
until_true has camera newer newer; until_true has frame 2026/beach beach
[ ! -e /var/lib/erf/backup/moving.json ] || fail "still busy with it"
until_true sees backups ".folders[\"$photos\"].restore | .state == \"failed\" and .warning.code == \"cut-off\""
serves_place; restores folder:Photos; until_true has camera cat cat; ! has camera newer newer || fail "not restored"
state_of $photos | diff /root/before - || fail "it is not as it was"
confirms; does backups/folders/$photos/put-back "{}"; until_true sees backups ".folders[\"$photos\"].restore | .state == \"done\" and .backup == null"
until_true has camera newer newer || fail "what was there is not back"
restores folder:$photos; state_of $photos | diff /root/before - || fail "it is not as it was"
did "loses power halfway: nothing is lost, and the next time it works"

systemctl stop erf-app-{camera,frame}.target user@499{81,82}
btrfs subvolume delete /data/folders/$photos > /dev/null
systemctl start --no-block erf-app-{camera,frame}.target
for app in camera frame; do until_true sees apps ".apps.$app.waitsFor == [\"$photos\"] and .apps.$app.running == false"; done
[ ! -e /data/folders/$photos ] || fail "made an empty folder"
sees backups ".folders[\"$photos\"].waiting" || fail "does not say that it waits: $(jq -c .folders /tmp/body)"
[ "$(ann apps/camera/start "{}")" = 409 ] || fail "the camera starts without the photos"
restores folder:Photos; until_true has camera cat cat; until_true has frame 2026/beach beach
sees apps "[.apps[] | has(\"waitsFor\")] | any | not" || fail "something still waits: $(cat /var/lib/erf/backup/waiting.json)"
did "loses the folder with its disk: the apps wait for it, and go on once it is back"

confirms; does backup-code/show "{}"; jq -r .code /tmp/body > /root/paper
films=$(folder_id Films); does backups/folders/$films/off '{"understood":true}'; settled
r forget $(r snapshots --json --tag folder=$films | jq -r '.[].id') > /dev/null; [ "$(r snapshots --json --tag folder=$films | jq length)" = 0 ] || fail "control: the films are in the backups"
backs_up; systemctl start erf-backup-config
systemctl stop 'erf-app-*.target' 'user@[345]????.service'
rm -rf /etc/nixos/.git /var/lib/erf/stopped/* /var/lib/erf/backup/* $S/recovery-code /var/cache/erf-backup
for dir in /data/folders/* /data/apps/* /data/realms/* /data/.backup/replaced/*; do btrfs subvolume delete -R $dir > /dev/null; done
rmdir /data/folders
cd /etc/nixos; jq '{ version, apps: {}, backup }' state.json > /tmp/state.json; cp /tmp/state.json state.json
git init -q; switch; settled
[ ! -e $S/recovery-code ] && [ ! -e /data/folders ] || fail "control: this is no new box"
erf-backup restore-config < /root/paper > /tmp/out 2>&1 || { cat /tmp/out; fail "does not restore the settings"; }
grep -q "folder:$photos \"Photos\"$" /tmp/out && grep -q "folder:$films \"Films\". It is not in the backups" /tmp/out || fail "does not say what waits: $(cat /tmp/out)"
git pull -q --ff-only /var/lib/erf/deploy HEAD
nixos-rebuild switch --flake /etc/nixos#box > /tmp/switch.log 2>&1 || { tail -n 30 /tmp/switch.log; fail "the switch failed"; }
erf-backup finish-restore > /dev/null; settled
until_true sees apps '.apps.camera.enabled'
did "has a new box, with the settings of the old one"

until_true sees backups ".folders[\"$photos\"].waiting and .folders[\"$films\"].waiting"
[ "$(ann apps/frame/start "{}")" = 409 ] && grep -q 'waits until the files of \\"Photos\\" are back' /tmp/body || fail "the frame starts, or does not say why not: $(cat /tmp/body)"
[ "$(ann apps/player/start "{}")" = 409 ] || fail "the player starts without its films"
# Past the dashboard, and past erf-apply.
runuser -u erf -- sh -c 'echo "{\"app\":\"frame\",\"running\":true}" > /run/erf/requests/check.json'
until_true grep -qs '"failed"' /var/lib/erf/apply/check.json; settled
rm -f /var/lib/erf/stopped/frame; ! systemctl start user@49982 2>/dev/null || fail "its Docker starts without the photos"
touch /var/lib/erf/stopped/frame; systemctl reset-failed
[ ! -e /data/folders/$photos ] || fail "made an empty folder"
restores camera; grep -q 'camera has its data back, and waits until the files of "Photos"' /tmp/out || fail "$(cat /tmp/out)"
! d camera ps 2>/dev/null | grep -q camera || fail "camera runs without the photos"
restores frame; restores player
did "has apps that wait for the photos, and say so"

restores folder:Photos; state_of $photos | diff /root/before - || fail "it is not as it was"
until_true has camera cat cat; until_true has frame 2026/beach beach
! in_app frame touch /data/2026/x 2>/dev/null || fail "the frame can change the photos now"
in_app camera sh -c "echo more > /data/more" || fail "camera can not change them any more"
! has player heat heat || fail "the player runs"
erf-backup start-empty folder:Films; until_true in_app player ls /data > /dev/null; [ -z "$(in_app player ls /data)" ] || fail "where do these come from?"
backs_up; sees backups '[.folders[], .apps[] | .waiting] | any | not' && sees backups ".folders[\"$photos\"] | .warning == null and (.backups | length) > 1" || fail "$(jq -c . /tmp/body)"
did "gets the photos back on it, with who can do what, and goes on without the films"
EOF
echo PASS
