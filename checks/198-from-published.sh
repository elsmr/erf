#!/usr/bin/env bash
# Someone has had a box for a while, with the newest version that is published, and gets the one that is about to be: all
# that she has stays, and what is new works. Then the same with one that can't start. Needs a box that checks/01 has been
# on, of which it leaves nothing.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/checks/target.sh"

lib="$realm_lib$story_lib"'
published=/root/published S=/var/lib/erf/secrets
of() { jq -r .$1 $published/version.json; }
git() { command git -C /etc/nixos -c user.name=erf -c user.email=erf@localhost "$@"; }
runs() { jq -r .version /run/current-system/etc/erf/apply.json; }
# norish <sign-up|sign-in> [JSON]
norish() { curl -s -m 30 -o /tmp/body -w "%{http_code}" -H "Origin: http://erf.local:3000" -H "Content-Type: application/json" -d "{${2-}\"email\":\"ann@example.com\",\"password\":\"correct horse battery\"}" localhost:3000/api/auth/$1/email; }
# What an update leaves alone, whatever the version.
stays() {
  sha256sum $S/apps/*.env $S/recovery-code; stat -c "%n %u:%g %a" /data/apps/*
  ann people > /dev/null; jq -c "[.. | objects | select(.role?) | [.id, .name, .role]] | sort" /tmp/body
  ann backups > /dev/null; jq -c "{ places: (.places | map_values([.kind, .place])), on: (.apps | map_values(.folders | map_values(.on))), sheetShown }" /tmp/body
}
# gets <file>: as erf-apply is told once the box found a version in the list, which this one is not in yet.
gets() { settled; ask_update "$(cat $1.version)" "file://$1" "$(cat $1.hash)"; settled; }
# has_all: what Ann had, as she left it.
has_all() {
  until_true sees apps ".apps | (.photos, .norish | .running and .healthy) and (.jackett | .running or .busy != null | not)"
  sees apps "(.apps | all(.failure == null)) and .notices == [] and .me.name == \"Ann\" and .lastBackup != null" || fail "the dashboard says: $(jq -c "del(.apps[].icon)" /tmp/body)"
  stays | diff /root/before - || fail "this is not as it was"
  [ "$(curl -s -o /tmp/body -w "%{http_code}" -b /root/tom -H "X-Erf: 1" localhost/api/apps)" = 200 ] && [ "$(jq -r .me.name /tmp/body)" = Tom ] || fail "Tom is signed out"
  [ "$(in_app photos cat /data/note)" = "buy milk" ] && [ "$(curl -s localhost:9993/beach)" = beach ] || fail "her own app lost something"
  [ "$(norish sign-in)" = 200 ] || fail "she can not sign in to norish: $(cat /tmp/body)"
  [ "$(cat /data/apps/jackett/config/kept)" = mine ] && ! pgrep -u erf-jackett > /dev/null || fail "jackett runs, or lost something"
  [ -z "$(systemctl --failed --no-legend)" ] || fail "$(systemctl --failed --no-legend)"
  [ -z "$(git status --porcelain)" ] || fail "the settings have changes that are not in git"
  AWS_ACCESS_KEY_ID=key AWS_SECRET_ACCESS_KEY=secret RESTIC_PASSWORD=$(cat /root/paper) \
    $(nix build --no-link --print-out-paths nixpkgs#restic^out)/bin/restic -r s3:http://127.0.0.1:9024/box dump latest --tag app=photos /data/library/beach | grep -qx beach || fail "the code on her paper does not open the backups"
}
remembers() { stays > /root/before; }
'
box() { on_box bash -c "$lib$(cat)"; }

# Only a release has what boxes download; without one, the same from the worktree.
[ -z "${ERF_FILE:-}" ] || on_box bash -c 'cat > /root/new.tar.gz' < "$ERF_FILE"
box <<EOF
file=${ERF_FILE:+/root/new.tar.gz}
$(cat <<'BOX'
rm -rf $published; mkdir $published
bun=$(sed -n 's/^ExecStart=\([^ ]*\).*/\1/p' /etc/systemd/system/erf-dashboard.service)
PATH=$PATH:$(nix build --no-link --print-out-paths nixpkgs#cosign)/bin $bun -e '
  import { INDEX_URL, openIndex } from "/var/lib/erf-src/server/release.ts";
  const { versions } = openIndex(await (await fetch(INDEX_URL)).text()).erf;
  console.log(JSON.stringify(versions.find(({ withdrawn }) => !withdrawn)));' > $published/version.json
curl -sfL -o $published/erf.tar.gz "$(of url)"
[ "$(sha256sum < $published/erf.tar.gz)" = "$(of sha256)  -" ] || fail "the file of $(of version) is not the one that was published"

if [ -z "$file" ]; then
  file=/root/new.tar.gz new=$(of version | awk -F. '{ print $1 "." $2 + 1 ".0" }')
  rm -rf /tmp/erf-$new; cp -r /var/lib/erf-src /tmp/erf-$new
  rm -rf /tmp/erf-$new/{.changes,.github,checks,dev}; echo $new > /tmp/erf-$new/VERSION
  tar -czf $file -C /tmp erf-$new; rm -r /tmp/erf-$new
fi
# pack <file>: ready for gets.
pack() {
  rm -rf /tmp/new; mkdir /tmp/new; tar -xzf $1 --strip-components=1 -C /tmp/new
  nix hash path /tmp/new > $1.hash; cat /tmp/new/VERSION > $1.version; rm -r /tmp/new
}
pack $file
BOX
)
EOF

# As erf install leaves a box, which never had another version.
starts_with_published() {
  box <<'EOF'
settled
systemctl stop erf-apply.{timer,path} "erf-app-*.target" erf-dashboard erf-backup.timer; systemctl stop "user@4*" "user@3*" "user@5*"
rm -rf /etc/nixos/{*,.git}; tar -xzf $published/erf.tar.gz -C /etc/nixos --strip-components=3 --wildcards "*/templates/box/*"
cp /var/lib/erf-src/dev/test-vm.nix /etc/nixos/host.nix; sed -i "/test-registry/d" /etc/nixos/host.nix
git init -qb master; git add -A
nix flake lock /etc/nixos --override-input erf "$(of url)" 2>/dev/null
[ "$(jq -r .nodes.erf.locked.narHash /etc/nixos/flake.lock)" = "$(of narHash)" ] || fail "what is in the file of $(of version) is not what was published"
git add -A; git commit -qm "box: install"
nixos-rebuild boot --flake /etc/nixos#box > /tmp/switch.log 2>&1 || { tail -n 30 /tmp/switch.log; fail "$(of version) can't be built"; }
nix-env -p /nix/var/nix/profiles/system --delete-generations old; /nix/var/nix/profiles/system/bin/switch-to-configuration boot
for dir in /data/apps/* /data/realms/* /data/folders/* /data/.backup/*/* /data/.backup/*/*/*; do [ ! -e $dir ] || btrfs subvolume delete -R $dir > /dev/null || true; done
rm -rf /data/{*,.backup} /var/lib/erf /var/cache/erf /var/cache/private/erf* /var/lib/check-s3 /root/ann
EOF
  reboot_box
}
starts_with_published

used_for_a_while() {
  box <<'EOF'
claims
confirms; does people/add '{"name":"Tom"}'
[ "$(curl -s -o /tmp/body -w '%{http_code}' -c /root/tom -H 'Origin: http://localhost' -H 'X-Erf: 1' -H 'Content-Type: application/json' -d "{\"code\":\"$(jq -r .code /tmp/body)\",\"password\":\"correct horse battery\",\"device\":\"phone\"}" localhost/api/codes/use)" = 200 ] || fail "Tom can't sign in: $(cat /tmp/body)"

write_app /etc/nixos/apps/photos 9993 public.ecr.aws/docker/library/busybox:1.37@sha256:5b0da975d434fb4475a57a353c505122dffbe8b066b7414a3a4391e20bc41028 "exec httpd -f -p 9993 -h /library"
sed -i 's|\["./data:/data"\]|["./data:/data", "./library:/library"]|' /etc/nixos/apps/photos/compose.yml
# As that version told people to write it.
tar -xzOf $published/erf.tar.gz --wildcards "*/templates/fleet/README.md" | awk '/^```toml/ { on = 1; next } /^```/ { on = 0 } on' | sed 's/3000/9993/' > /etc/nixos/apps/photos/app.toml
grep -q 9993 /etc/nixos/apps/photos/app.toml || fail "the README of $(of version) has no example"
switch
does apps/norish/install "{}"; does apps/jackett/install "{}"; acts photos install
in_app photos sh -c "echo buy milk > /data/note; echo beach > /library/beach"
for app in jackett norish; do until_true sees apps ".apps.$app | .busy == null and .healthy"; sees apps ".apps.$app.failure == null" || fail "$(jq -c .apps.$app /tmp/body)"; done
[ "$(norish sign-up '"name":"Ann",')" = 200 ] || fail "norish makes no account: $(cat /tmp/body)"
d jackett exec jackett-jackett-1 sh -c "echo mine > /config/kept"
acts jackett stop
did "has an account, a photo in an app of her own, recipes, and an app that is off, on $(of version)"

chooses_place
does backups/apps/photos/on '{"folder":"library"}'
settled; until_true sees backups '.apps.photos | .busy == false and .folders.library.on'
until_true sees backups '.running | not'; does backups "{}"; until_true sees backups '(.running | not) and ([.apps[].backups | length >= 2] == [true, true, true])'
sees backups '[.apps[], .config] | all(.warning == null)' || fail "a warning after a backup: $(jq -c . /tmp/body)"
confirms; does backup-code/show "{}"; jq -r .code /tmp/body > /root/paper
remembers; has_all
did "has a backup, also of her photos, and the recovery code on paper"
EOF
}
used_for_a_while

box <<'EOF'
gets /root/new.tar.gz
[ "$(runs)" = "$(cat /root/new.tar.gz.version)" ] || fail "runs $(runs)"
sees apps ".platform.version == \"$(runs)\" and (.updates | .installing == null and .available == null and .last.version == \"$(runs)\" and .last.failure == null)" || fail "the dashboard says: $(jq -c '.platform, .updates' /tmp/body)"
has_all
did "has $(runs), with all of it"

before=$(sees backups true; jq -c '.apps | map_values(.backups | length)' /tmp/body)
does backups "{}"; until_true sees backups "(.running | not) and (.apps | map_values(.backups | length)) == ($before | map_values(. + 1))"
sees backups '[.apps[], .config] | all(.warning == null)' || fail "a warning after a backup: $(jq -c . /tmp/body)"
in_app photos rm /data/note
erf-backup restore photos > /tmp/out 2>&1 || { cat /tmp/out; fail "does not restore"; }
until_true sees apps '.apps.photos.healthy'; has_all
did "goes on with her backups, and gets something back"

acts photos stop; ! curl -s -m 5 -o /dev/null localhost:9993 || fail "photos did not stop"
acts photos start; acts jackett start; until_true sees apps '.apps.jackett.healthy'; [ "$(d jackett exec jackett-jackett-1 cat /config/kept)" = mine ] || fail "jackett lost something"
acts jackett stop; has_all
sees history '[.lines[] | select(.by.name == "Ann") | [.what, .app]] == [["stop", "Jackett"], ["start", "Jackett"], ["start", "Photos"], ["stop", "Photos"]]' || fail "the history has $(cat /tmp/body)"
did "stops and starts apps, which is in the history"

out() { in_app photos wget -q -T 5 -O /dev/null http://example.com; }
! out 2>/dev/null || fail "control: photos already reaches the internet"
does apps/photos/network '{"egress":{"internet":{"mode":"listed","names":["example.com"]}}}'; until_true sees apps '.apps.photos.busy == null'; settled
until_true sees apps '.apps.photos.healthy'; out || fail "photos does not reach what it may"
does folders/add '{"name":"Pictures","kind":"photos"}'; until_true sees folders 'all(.busy == null)'; id=$(jq -r '.[0].id' /tmp/body)
confirms; does apps/photos/folders "{\"library\":{\"use\":\"$id\",\"can\":\"change\"}}"; until_true sees apps '.apps.photos | .busy == null and .healthy'
sees apps '.apps.photos.failure == null' || fail "photos does not get the folder: $(jq -c .apps.photos /tmp/body)"
in_app photos sh -c "echo shared > /library/lake"; [ "$(cat /data/folders/$id/lake)" = shared ] || fail "what photos saves is not in the shared folder"
does apps/photos/folders '{"library":null}'; until_true sees apps '.apps.photos | .busy == null and .healthy'; has_all
did "chooses what an app reaches, and shares a folder with it"
EOF
reboot_box
box <<'EOF'
serves_place; has_all; [ "$(runs)" = "$(cat /root/new.tar.gz.version)" ] || fail "runs $(runs) after a restart"
did "restarts the box, and has all of it"
EOF
