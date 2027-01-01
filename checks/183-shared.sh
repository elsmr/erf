#!/usr/bin/env bash
# Ann has a folder "Films" that one app fills and another only plays from, and nothing else sees it. She restarts the box,
# loses power, and takes the folder away again.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/checks/target.sh"

lib="set -Eeuo pipefail; $realm_lib"'
trap "echo \"FAIL: line \$LINENO: \$BASH_COMMAND\"" ERR
fail() { echo "FAIL: $1"; journalctl -u erf-app-loader -u erf-app-player -u "user@5002*" -u erf-apply -n 25 --no-pager -o cat | cut -c1-200; exit 1; }
since=$SECONDS
did() { echo "ok: Ann $1 ($((SECONDS - since)) s)"; since=$SECONDS; }
cd /etc/nixos; git config user.name erf; git config user.email erf@localhost
switch() { git add -A; git diff --cached --quiet || git commit -qm "box: a check"; nixos-rebuild switch --flake /etc/nixos#box > /tmp/switch.log 2>&1; }
# state <jq>
state() { jq "$1" state.json > /tmp/state.json; cp /tmp/state.json state.json; }
healthy() { curl -s --unix-socket /run/erf-dashboard/admin.sock localhost/api/apps | jq -e ".apps.$1.healthy" >/dev/null; }
# Also by systemd: an app can answer while it still starts, and stopping it then fails, as its service asks for its Docker again.
up() { local app; for app in "$@"; do for _ in $(seq 240); do ! { healthy $app && systemctl -q is-active erf-app-$app.target; } || continue 2; sleep 1; done; fail "$app does not run"; done; }
# in_app <app> <user> <script>
in_app() { d $1 exec -u $2 $1-web-1 sh -c "$3" 2>&1; }
can() { in_app "$@" >/tmp/out || fail "$1 as $2 can not: $3: $(cat /tmp/out)"; }
cannot() { ! in_app "$@" >/tmp/out || fail "$1 as $2 can: $3"; }
# As whoever controls its Docker, which is more than the app itself gets.
mighty() { local app=$1; shift; d $app run --rm --privileged --pid=host "$@" 2>&1; }
films=/data/folders/k3f9/Films busybox=$(image busybox)
all_there() {
  up loader player nosy
  [ "$(in_app player 1000 "cat /media/heat")" = film ] || fail "player does not have the film $1"
  cannot player 1000 "echo x > /media/new"; cannot player 0 "rm /media/heat"; cannot player 0 "cat /media/new/link"
  can loader 911 "echo more > /files/Films/more && rm /files/Films/more && echo note > /own/drop/note"
}
'
box() { on_box bash -c "$lib$(cat)"; }

cleanup() {
  box <<'EOF'
rm -rf apps/{loader,player,nosy}; state '.apps |= del(.loader, .player, .nosy) | del(.folders)'; git add -A; git diff --cached --quiet || git commit -qm "box: drop own apps"
EOF
  out=$("$repo/checks/01-skeleton.sh") || { echo "$out"; return 1; }
  box <<'EOF'
[ -z "$(findmnt -rno TARGET | grep ^/data/given/ || true)" ] || fail "still mounted"
[ ! -f /data/folders/k3f9 ] || rm /data/folders/k3f9
for dir in /data/{apps,realms}/{loader,player,nosy} /data/folders/{k3f9,away,d0c5}; do [ ! -e $dir ] || btrfs subvolume delete -R $dir >/dev/null; done
EOF
}
cleanup
[ -n "${KEEP:-}" ] || trap cleanup EXIT

box <<'EOF'
# own <app> <port> <line of the service> [lines for app.toml]
own() {
  mkdir -p apps/$1
  printf '%s\n' 'manifestVersion = 1' 'version = "1.0-1"' "name = \"$1\"" "uid = $((40040 + $2))" "ports.web.port = $2" "${4:-}" > apps/$1/app.toml
  cat > apps/$1/compose.yml <<YML
name: $1
volumes: { files: }
services:
  web:
    image: $busybox
    restart: unless-stopped
    stop_grace_period: 1s
    ports: ["$2:$2"]
    healthcheck: { test: ["CMD", "nc", "-z", "127.0.0.1", "$2"], interval: 2s }
$3
YML
}
# As many images do: root sets the owner of everything at each start, and then it runs as someone else.
printf '%s\n' 'chown -R 911:911 /files /own' 'chmod 755 /files' 'adduser -D -u 911 abc' 'exec su abc -c "umask 077; exec httpd -f -p 9981"' > /tmp/run.sh
own loader 9981 '    command: [sh, /run.sh]
    volumes: ["./run.sh:/run.sh", "files:/files", "./own:/own"]' 'user = 911'
cp /tmp/run.sh apps/loader/run.sh
own player 9982 '    user: "1000:1000"
    command: [httpd, -f, -p, "9982"]
    volumes: ["./media:/media", "./config:/config"]'
own nosy 9983 '    command: [httpd, -f, -p, "9983"]
    volumes: ["./data:/data"]'
sed -i '/^volumes: { files: }/d' apps/{player,nosy}/compose.yml
state '.apps += { loader: { enabled: true }, player: { enabled: true }, nosy: { enabled: true } }'
switch || true; systemctl start erf-apply; up loader player nosy
can loader 911 "echo mine > /files/own-file && mkdir -p /own/drop && echo mine > /own/drop/own-file"; can player 1000 "echo secret > /config/secret"
did "installs three apps, each with its own files"

started=$(d nosy inspect -f '{{.State.StartedAt}}' nosy-web-1)
state '.folders = { k3f9: { name: "Films and more", kind: "media", limit: "300M" }, d0c5: { name: "Notes" } }
  | .apps.loader.folders = { files: { use: "k3f9", can: "change" }, "own/drop": { use: "d0c5", can: "change" } }
  | .apps.player.folders = { media: { use: "k3f9/Films", can: "read" } }'
switch || { tail -n 20 /tmp/switch.log; fail "switch"; }
up loader player
[ "$(d nosy inspect -f '{{.State.StartedAt}}' nosy-web-1)" = "$started" ] || fail "nosy was restarted"
can loader 911 "umask 077; echo film > /files/Films/heat"
[ "$(in_app player 1000 "cat /media/heat")" = film ] || fail "player does not have the film"
for user in 0 1000 911; do for what in "echo x > /media/new" "echo x >> /media/heat" "rm /media/heat" "chmod 777 /media/heat" "mv /media/heat /media/x"; do cannot player $user "$what"; done; done
mighty player -v /data/given/player/media:/x $busybox sh -c 'mount -o remount,bind,rw /x; touch /x/new' >/dev/null && fail "player changes it with its Docker" || true
[ "$(ls -A $films)" = heat ] || fail "there is more in it: $(ls -A $films)"
did "has a folder that one app fills and another only reads"

cannot loader 911 "cat /files/own-file"; cannot loader 911 "cat /own/drop/own-file"
[ "$(cat /data/apps/loader/files/own-file /data/apps/loader/own/drop/own-file)" = $'mine\nmine' ] || fail "the app's own files are not kept"
can loader 1234 "echo x > /files/Films/other; echo x > /own/drop/other"; can loader 0 "echo x > /files/Films/root"
[ "$(in_app player 1000 "cat /media/other /media/root")" = $'x\nx' ] || fail "player can not read what other users of loader made"
can loader 0 "rm /files/Films/other /files/Films/root"
did "finds the apps' own files kept aside"

for path in /h/data/folders /h/data/folders/k3f9 /h/data/given/player/media /h/run/erf-folders; do
  grep -q "Permission denied" <<<"$(mighty nosy -v /:/h $busybox ls $path || true)" || fail "nosy sees $path"
done
grep -q "Permission denied" <<<"$(mighty player -v /:/h $busybox ls /h/data/folders /h/data/given/loader || true)" || fail "player sees more than its part"
did "has a third app that sees nothing of it"

can loader 911 "cd /files/Films; mkdir new; cd new; ln -s /config/secret link; ln -s ../heat inside; ln -s ../../../../etc/shadow up; ln ../heat hard; cd /files; ln -s /data/apps out; mkfifo pipe; echo x > file"
for link in link inside up; do for user in 0 1000; do cannot player $user "cat /media/new/$link"; done; done
[ "$(in_app player 1000 "cat /config/secret /media/new/hard")" = $'secret\nfilm' ] || fail "control: player can not read these"
# Not in Films itself: in a sticky folder Linux doesn't follow the links of others anyway.
[ "$(d player run --rm -v /data/given/player/media:/media -v /data/apps/player/config:/config $busybox cat /media/new/link)" = secret ] || fail "control: the link leads nowhere without the box's runc either"
for user in 0 911 1234; do for what in "mv Films F2" "mv Films /files/F2" "rmdir Films" "chmod 700 Films" "chown 911 Films" "mkdir -p evil && mv -T evil Films"; do cannot loader $user "cd /files; $what"; done; done
cannot loader 0 "mv /own/drop /own/x"; cannot loader 0 "umount /files"
[ "$(stat -c '%u %a' /data/folders/k3f9 $films | sort -u)" = "524287 1777" ] || fail "loader changed the folder itself"
# With a list as packages/box/compose.ts makes it.
place=$(grep -oh '/nix/store/[^ ]*-erf-folders place' $(systemctl cat user@50021 | sed -n 's/^ExecStartPre=+//p') | cut -d' ' -f1)
for use in k3f9/out k3f9/out/loader k3f9/pipe k3f9/file; do
  printf '%s\tdata\trw\t300M\tb:0:0:1\n' $use > /tmp/list
  ! $place place nosy /tmp/list >/dev/null 2>&1 || fail "nosy could be given $use"
  ! mountpoint -q /data/given/nosy/data || fail "$use is mounted"
done
$place clear nosy
[ "$(stat -c %u /data/apps)" = 0 ] || fail "it followed a link"
did "has no way out of the folder for a link, and no app that moves it"

cannot loader 911 "dd if=/dev/zero of=/files/big bs=1M count=400"; can loader 911 "rm /files/big"
# with_tools <script>: as a program in loader's image could do it.
with_tools() { d loader run --rm --user 911 -v /nix/store:/nix/store:ro -v /data/given/loader/files:/files $busybox sh -euc "$1" 2>&1 || fail "loader can not: $1"; }
with_tools "$(realpath $(command -v btrfs)) subvolume create /files/sub; mkdir /files/sub/more; [ \$(stat -c %i /files/sub) = 256 ]"
cannot loader 911 "dd if=/dev/zero of=/files/sub/more/big bs=1M count=400"; can loader 911 "rm -r /files/sub"
did "has a folder that ends at its limit, also in a subvolume that an app made in it"
# On disk that is the main user of each app.
with_tools "mkdir /files/Closed; $(realpath $(command -v setfacl)) -m u:911:---,d:u:911:--- /files/Closed"
EOF

reboot_box
box <<'EOF'
all_there "after a restart"
did "has all of it after a restart"

# Whatever it is that goes wrong with the folder.
systemctl stop erf-app-loader.target user@50021; umount /data/given/loader/files; mv /data/folders/k3f9 /data/folders/away; touch /data/folders/k3f9
! systemctl start erf-app-loader.target user@50021 2>/dev/null || fail "its Docker starts without the folder"
[ -z "$(pgrep -u erf-loader || true)" ] || fail "loader runs without the folder"
rm /data/folders/k3f9; mv /data/folders/away /data/folders/k3f9; systemctl start erf-app-loader.target
umount /data/given/player/media
! d player restart -t 1 player-web-1 >/dev/null 2>&1 || fail "its Docker starts a container again without the folder"
systemctl restart user@50022; all_there "after that"
did "has no app that runs without its folder"

d loader exec -d -u 911 loader-web-1 sh -c 'while :; do date >> /files/Films/log; sleep 0.1; done'; sleep 1; [ -s $films/log ] || fail "control: it does not write"
sync
EOF
cut_power
box <<'EOF'
all_there "after a power cut"
did "has all of it after a power cut"

d loader exec -d -u 911 loader-web-1 sh -c 'exec 3>> /files/Films/log; while :; do echo x >&3; sleep 0.1; done'
size=$(stat -c %s $films/log); sleep 1; [ $(stat -c %s $films/log) -gt $size ] || fail "control: no open file"
started=$(d player inspect -f '{{.State.StartedAt}}' player-web-1)
state 'del(.apps.loader.folders) | .apps.nosy.folders = { data: { use: "k3f9/Closed", can: "change" } }'; switch || { tail -n 20 /tmp/switch.log; fail "switch"; }
size=$(stat -c %s $films/log); sleep 1; [ $(stat -c %s $films/log) = $size ] || fail "loader goes on writing"
up loader
[ "$(in_app loader 911 "cat /files/own-file /own/drop/own-file; ls /files")" = $'mine\nmine\nown-file' ] || fail "loader does not have its own files again: $(in_app loader 911 "ls -R /files /own")"
[ -z "$(findmnt -rno TARGET | grep ^/data/given/loader || true)" ] || fail "still mounted"
! mighty loader -v /:/h $busybox ls /h/data/given/loader/files >/dev/null || fail "loader still gets there with its Docker"
[ "$(d player inspect -f '{{.State.StartedAt}}' player-web-1)" = "$started" ] || fail "player was restarted"
[ "$(in_app player 1000 "cat /media/heat")" = film ] || fail "player lost the film"
did "takes it away: a file that was open is closed, and the app has its own files again"
up nosy; can nosy 0 "echo x > /data/new && cat /data/new"; can nosy 1234 "echo x > /data/other"
did "gives a part that another app had closed"

while IFS='|' read -r mistake why; do
  state "$mistake"
  made=$(nix build --no-link --print-out-paths .#nixosConfigurations.box.config.erf.apps.player.compose 2>/tmp/build.log) || { tail -n 5 /tmp/build.log; fail "$mistake stops the box"; }
  grep -qF "$why" $made/refused || fail "$mistake is not refused with a reason"
  git checkout -q state.json
done <<'MISTAKES'
.apps.player.folders.media = "k3f9"|the shared folder for "media" is not there
.apps.player.folders.media.use = {}|the shared folder for "media" is not there
.apps.player.folders = null|its folders in state.json are not a list with names
.folders = []|the shared folder for "media" is not there
MISTAKES
state '.apps.player.folders.media = "k3f9"'; switch || true
! systemctl is-active -q user@50022 || fail "player runs with a folder that is not there"
up loader nosy
did "makes a mistake in the settings, and only that app stops"
EOF
echo PASS
