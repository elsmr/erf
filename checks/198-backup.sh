#!/usr/bin/env bash
# Someone makes backups, loses something and gets it back, first on the same box and then on one that has lost all its data.
# Needs a box that checks/01 has been on. More kinds of places, and what can go wrong with them: checks/24.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/checks/target.sh"

lib="$realm_lib$story_lib"'
S=/var/lib/erf/secrets
has_note() { [ "$(in_app notes cat /data/note 2>/dev/null)" = "${1:-buy milk}" ]; }
'
box() { on_box bash -c "$lib$(cat)"; }

box <<'EOF'
write_app /etc/nixos/apps/notes 9991 $(image busybox) "exec httpd -f -p 9991 -h /etc" 'secrets.TOKEN = "${hex:32}"'
switch
claims
acts notes install
in_app notes sh -c "echo buy milk > /data/note"
did "has an app with a note in it"

chooses_place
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

sees backups 'true'; wish=$(jq -c '.apps.notes.backups[0] | { place, backup: .id }' /tmp/body)
secret=$(cat $S/apps/notes.env); echo TOKEN=later > $S/apps/notes.env
in_app notes sh -c "echo oops > /data/note"; ! has_note
[ "$(proof= ann backups/apps/notes/restore "$wish")" = 403 ] || fail "restores without her password"
confirms
[ "$(ann backups/apps/notes/restore '{"place":"away","backup":"00000000"}')" = 409 ] || fail "restores what is not there"
does backups/apps/notes/restore "$wish"
until_true sees backups '.apps.notes.restore.state | . == "done" or . == "failed"'
sees backups '.apps.notes | .restore.state == "done" and .restore.backup == .backups[0].time' || fail "$(jq -c .apps.notes.restore /tmp/body)"
until_true has_note; [ "$(cat $S/apps/notes.env)" = "$secret" ] || fail "not the passwords of the backup"
did "spoils the note by mistake, and gets it back on the page"

does backups/apps/notes/put-back "{}"
until_true sees backups '.apps.notes.restore | .backup == null and .state != "fetching" and .state != "placing"'
sees backups '.apps.notes.restore | .state == "done" and .keptUntil > now' || fail "$(jq -c .apps.notes.restore /tmp/body)"
until_true has_note oops; [ "$(cat $S/apps/notes.env)" = TOKEN=later ] || fail "not the passwords that belong with it"
sees "history" '[.lines[] | select(.what == "put-back" or .what == "restore") | .by.name] == ["Ann", "Ann"]' || fail "$(cat /tmp/body)"
erf-backup restore notes > /tmp/out 2>&1 || { cat /tmp/out; fail "does not restore at the command line"; }
until_true has_note
did "puts back what was there, and thinks better of it"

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
