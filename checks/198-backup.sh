#!/usr/bin/env bash
# Someone makes backups, loses something and gets it back, first on the same box and then on one that has lost all its data.
# Needs a box that checks/01 has been on. More kinds of places, and what can go wrong with them: checks/24.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/checks/target.sh"

lib="$realm_lib$story_lib"'
S=/var/lib/erf/secrets
has_note() { [ "$(in_app notes cat /data/note 2>/dev/null)" = "buy milk" ]; }
'
box() { on_box bash -c "$lib$(cat)"; }

box <<'EOF'
write_app /etc/nixos/apps/notes 9991 $(image busybox) "exec httpd -f -p 9991 -h /etc" 'secrets.TOKEN = "${hex:32}"'
switch
claims
acts notes install
in_app notes sh -c "echo buy milk > /data/note"
did "has an app with a note in it"

# Somewhere else, as far as the box knows.
mkdir -p /var/lib/check-s3/box
systemd-run -q --unit=check-s3 $(nix build --no-link --print-out-paths nixpkgs#rclone.out)/bin/rclone serve s3 --auth-key key,secret --addr 127.0.0.1:9024 /var/lib/check-s3
until_true curl -s -o /dev/null localhost:9024
place='"place":{"kind":"s3","endpoint":"http://127.0.0.1:9024","bucket":"box"}'
confirms
does backups/places/away/save "{$place,\"secret\":\"key:secret\"}"
until_true sees backups '.setup.state | . == "done" or . == "failed"'
sees backups '.setup | .state == "done" and .warning == null' || fail "the place does not work: $(jq -c .setup /tmp/body)"
did "chooses where backups go"

settled; until_true sees backups '.running | not'
does backups "{}"; until_true sees backups '(.running | not) and (.apps.notes.backups | length) > 0'
sees backups '[.apps.notes, .config] | all(.warning == null)' || fail "a warning after a backup: $(jq -c . /tmp/body)"
unseen='any(.notices[]; .kind == "backup-code-unseen")'
sees apps "$unseen" || fail "does not say that nobody has the recovery code"
confirms; does backup-code/show "{}"; jq -r .code /tmp/body > /root/paper
[ "$(cat /root/paper)" = "$(cat $S/recovery-code)" ] || fail "the code on her paper is not that of the backups"
sees apps "$unseen | not" || fail "still says that nobody has the recovery code"
did "makes a backup, and writes down the recovery code"

in_app notes rm /data/note; ! has_note
erf-backup restore notes > /tmp/out 2>&1 || { cat /tmp/out; fail "does not restore"; }
until_true has_note
did "throws the note away by mistake, and gets it back"

secret=$(cat $S/apps/notes.env)
systemctl stop erf-app-notes.target "user@$(id -u erf-notes)"
rm -rf /data/apps/notes /data/.backup /var/cache/erf-backup $S/apps/notes.env
[ ! -e /data/apps/notes ] || fail "control: the data is still there"
erf-backup restore notes > /tmp/out 2>&1 || { cat /tmp/out; fail "does not restore to a box without its data"; }
until_true has_note
[ -n "$secret" ] && [ "$(cat $S/apps/notes.env)" = "$secret" ] || fail "the app has another password than its data"
did "loses all that the box had, and gets it back"

AWS_ACCESS_KEY_ID=key AWS_SECRET_ACCESS_KEY=secret RESTIC_PASSWORD=$(cat /root/paper) \
  $(nix build --no-link --print-out-paths nixpkgs#restic^out)/bin/restic -r s3:http://127.0.0.1:9024/box dump latest --tag app=notes /data/data/note > /tmp/note || fail "the code on her paper does not open the backups"
grep -qx "buy milk" /tmp/note || fail "something else is in the backup"
did "opens the backups with only her paper, without erf"
EOF
echo PASS
