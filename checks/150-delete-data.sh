#!/usr/bin/env bash
# Ann deletes what a removed app left behind: all of it goes, but its backups and the shared folder that it used. Also when
# the power goes off, when the box can't, and never of an app that is installed. Needs a box that checks/01 has been on.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/checks/target.sh"

lib="$realm_lib$story_lib"'
S=/var/lib/erf/secrets
token() { cat $S/apps/notes.env; }
has_note() { [ "$(in_app notes cat /data/note 2>/dev/null)" = "buy milk" ]; }
refuses() { local code=$(ann "${@:2}"); [ "$code" = $1 ] || fail "$2 returned $code instead of $1: $(cat /tmp/body)"; }
is_gone() {
  local path
  for path in /data/{apps,realms}/notes /data/.backup/before-update/*/notes /data/.backup/replaced/notes-* $S/apps/notes.env; do [ ! -e $path ] || fail "still there: $path"; done
  [ "$(jq ".apps | has(\"notes\")" /etc/nixos/state.json)" = false ] || fail "still in state.json: $(jq -c .apps.notes /etc/nixos/state.json)"
  git -C /etc/nixos diff --quiet HEAD -- state.json || fail "state.json is not what git has"
  sees apps ".apps.notes | .enabled == false and .busy == null and .failure == null and .disk == null and .canDeleteData == null" || fail "shows as $(jq -c .apps.notes /tmp/body)"
}
is_new() { ! in_app notes test -e /data/note && [ -s $S/apps/notes.env ] && [ "$(token)" != "$1" ] || fail "it does not start like the first time"; }
last() { sees history ".lines | $1" || fail "the history does not have $1: $(jq -c ".lines[:3]" /tmp/body)"; }
'
box() { on_box bash -c "$lib$(cat)"; }

box <<'EOF'
for app in notes other; do write_app /etc/nixos/apps/$app $([ $app = notes ] && echo 9991 || echo 9992) $(image busybox) "exec httpd -f -p $([ $app = notes ] && echo 9991 || echo 9992) -h /etc" 'secrets.TOKEN = "${hex:32}"'; done
switch
claims
acts notes install; acts other install
in_app notes sh -c "echo buy milk > /data/note"; in_app other sh -c "echo mine > /data/note"
btrfs subvolume create /data/apps/notes/made-by-the-app >/dev/null
chooses_place; settled; until_true sees backups '.running | not'
does backups "{}"; until_true sees backups '(.running | not) and (.apps.notes.backups | length) > 0'
confirms; refuses 409 apps/notes/delete-data "{}"
printf '{"app":"notes","deleteData":true}' > /run/erf/requests/.check; mv /run/erf/requests/.check /run/erf/requests/check-150.json
until_true test -e /var/lib/erf/apply/check-150.json; settled
[ "$(jq -r '.state + .reason' /var/lib/erf/apply/check-150.json)" = "failedfirst remove the app" ] || fail "root says $(cat /var/lib/erf/apply/check-150.json)"
has_note || fail "the note is gone"
did "can't delete the data of an app that is installed"

old=$(token); acts notes remove
sees apps '.apps.notes.canDeleteData and .apps.other.canDeleteData == null' || fail "shows as $(jq -c .apps.notes /tmp/body)"
now=$(date +%s); mkdir -p /data/.backup/before-update/update-$now /data/.backup/replaced
jq -n --arg commit "$(git -C /etc/nixos rev-parse HEAD)" '{ $commit, copies: [] }' > /data/.backup/before-update/update-$now.json
btrfs subvolume snapshot -r /data/apps/notes /data/.backup/before-update/update-$now/notes >/dev/null
btrfs subvolume snapshot /data/apps/notes /data/.backup/replaced/notes-$now >/dev/null
proof=; refuses 403 apps/notes/delete-data "{}"; [ -s /data/apps/notes/data/note ]
# Linux doesn't delete the one that the disk opens with.
btrfs subvolume set-default /data/apps/notes
confirms; does apps/notes/delete-data "{}"; refuses 409 apps/notes/install "{}"; settled
sees apps '.apps.notes | .canDeleteData and .failure.action == "delete-data" and (.failure.reason | contains("could not be deleted"))' || fail "it says that it worked: $(jq -c .apps.notes /tmp/body)"
[ "$(token)" = "$old" ] || fail "the data is there without its passwords"
btrfs subvolume set-default 5 /data
acts notes delete-data; is_gone
last '.[0] == (.[0] | .what = "delete-data" | .app = "notes" | del(.failure)) and .[1].what == "delete-data" and .[1].failure != null'
[ "$(in_app other cat /data/note)" = mine ] || fail "another app lost something"
did "removes it, and deletes all that it left behind"

acts notes install; is_new "$old"
erf-backup restore notes > /tmp/out 2>&1 || { cat /tmp/out; fail "does not restore"; }
until_true has_note; [ "$(token)" = "$old" ] || fail "restored without its passwords"
did "installs it again, like the first time, and gets the old one back from a backup"

acts notes remove
systemctl stop erf-apply.path
for one in '1 {"app":"notes","deleteData":true}' '2 {"app":"notes","enabled":true,"running":true}'; do
  echo "${one#* }" > /run/erf/requests/.check; mv /run/erf/requests/.check /run/erf/requests/check-151-${one%% *}.json; sleep 0.1
done
systemctl start erf-apply.path; until_true test -e /var/lib/erf/apply/check-151-2.json; settled
[ "$(jq -r .state /var/lib/erf/apply/check-151-{1,2}.json | paste -sd' ')" = "applied failed" ] || fail "asked at once: $(cat /var/lib/erf/apply/check-151-*)"
[ ! -e /data/apps/notes ] || fail "its data is still there"
did "asks for both at once: it is not installed on data that goes away"

acts notes install; erf folders add Ours; erf folders share Ours --app notes --as data
in_app notes sh -c "echo ours > /data/shared"
proof=; refuses 403 apps/notes/remove '{"deleteData":true}'
EOF

# cut_when <condition on the box>
cut_when() {
  { box || true; } <<EOF | cut_power_on_cue
confirms; does apps/notes/remove '{"deleteData":true}'
until $1; do sleep 0.02; done; echo cue; sleep 60
EOF
}
after_cut() {
  box <<'EOF'
until_true test ! -e /data/apps/notes; settled
until_true sees apps '.apps.other.healthy'; is_gone
last '.[0].what == "delete-data" and .[1].what == "remove"'
grep -qx ours /data/folders/*/shared || fail "the shared folder lost its files"
did "removes it with its data, while the power goes off"
acts notes install; is_new none
EOF
}
cut_when 'systemctl is-active -q erf-switch'
after_cut
cut_when '[ ! -e /data/apps/notes ]'
after_cut
echo PASS
