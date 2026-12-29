#!/usr/bin/env bash
# Someone's box gets new versions of erf: a good one, one with only another dashboard, one whose app breaks after it changed its
# data, and one during which the power goes off. Needs a box that checks/01 has been on. The versions are made on the box;
# how it finds them on GitHub is in checks/12.
#
#   checks/198-update.sh [good | bad]    only the first two, or only the last two
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/checks/target.sh"
sections=${*:-good bad}
wants() { [[ " $sections " == *" $1 "* ]]; }

lib="$realm_lib$story_lib"'
made=/var/lib/check-update
# version <name> <image> <command of the app>
version() {
  local dir=/tmp/erf-$1
  rm -rf $dir; cp -r /var/lib/erf-src $dir; mkdir -p $made
  write_app $dir/apps/notes 9991 $(image $2) "$3"
  echo "{ environment.etc.check-version.text = \"$1\"; }" > $dir/modules/check.nix
  echo $1 > $dir/VERSION
  # Only the text of compose.ts, not what it makes. A release has api.ts built.
  [ $1 != 0.2.1 ] || for file in server/api.ts server/built/api.js box/compose.ts; do [ ! -e $dir/packages/$file ] || echo "// $1" >> $dir/packages/$file; done
  sed -i "s|^    ./apply.nix|&\n    ./check.nix|" $dir/modules/erf.nix
  nix hash path $dir > $made/$1.hash; tar -czf $made/$1.tar.gz -C /tmp erf-$1; rm -r $dir; sync
}
# go <version>: does not wait
go() { settled; ask_update $1 "file://$made/$1.tar.gz" "$(cat $made/$1.hash)"; }
# How long the dashboard is away, in tenths of a second.
watch_dashboard() { rm -f /tmp/away /tmp/seen; while [ ! -e /tmp/seen ]; do curl -s -m 1 -o /dev/null localhost/api/session || echo >> /tmp/away; sleep 0.1; done & }
was_away() { touch /tmp/seen; wait; away=$(wc -l 2>/dev/null < /tmp/away || echo 0); }
# When the app and its Docker started.
started() { d notes inspect -f "{{.State.StartedAt}}" notes-web-1; systemctl show -P InvocationID user@$(id -u erf-notes); }
# runs <version> <image>: with the app of that version, and what Ann had in it.
runs() {
  [ "$(cat /etc/check-version)" = $1 ] || fail "the box runs $(cat /etc/check-version), not $1"
  until_true curl -s -m 5 -o /dev/null localhost:9991
  [ "$(d notes inspect -f "{{.Config.Image}}" notes-web-1)" = "$(image $2)" ] || fail "the app is not that of version $1"
  [ "$(in_app notes cat /data/note)" = "buy milk" ] || fail "her note is gone: $(in_app notes cat /data/note)"
  until_true sees apps ".apps.notes | .running and .healthy"
}
'
box() { on_box bash -c "$lib$(cat)"; }

box <<'EOF'
serve="exec httpd -f -p 9991 -h /etc"
version 0.1.0 busybox "$serve"
go 0.1.0; settled
claims
acts notes install
in_app notes sh -c "echo buy milk > /data/note"; sync
runs 0.1.0 busybox
did "has an app with a note in it"
EOF

! wants good || box <<'EOF'
serve="exec httpd -f -p 9991 -h /etc"
version 0.2.0 older "$serve"
version 0.2.1 older "$serve"
go 0.2.0; settled
runs 0.2.0 older
sees apps '.updates.last | .version == "0.2.0" and .failure == null' || fail "the dashboard says: $(jq -c .updates /tmp/body)"
did "gets a new version, with a new version of the app"

before=$(started) dashboard=$(systemctl show -P InvocationID erf-dashboard)
watch_dashboard; go 0.2.1; settled; was_away
runs 0.2.1 older
[ "$(systemctl show -P InvocationID erf-dashboard)" != "$dashboard" ] || fail "control: the dashboard is not another one"
echo "the dashboard was away for $away tenths of a second"
[ "$(started)" = "$before" ] || fail "an update of only the dashboard restarted the app"
[ $away -lt 50 ] || fail "the dashboard was away for too long"
did "gets another dashboard, and the app runs on"
EOF

wants bad || { echo PASS; exit; }
# What it runs by now, and another image than that.
if wants good; then vars="from='0.2.1 older' other=busybox"; else vars="from='0.1.0 busybox' other=older"; fi
{ echo "$vars"; cat <<'EOF'; } | box
version 0.3.0 $other "echo scrambled > /data/note; exit 1"
version 0.4.0 $other "exec httpd -f -p 9991 -h /etc"
go 0.3.0; settled
runs $from
sees apps '.updates.last | .version == "0.3.0" and .failure.reverted and (.failure.dataFrom | has("notes"))' || fail "the dashboard says: $(jq -c .updates /tmp/body)"
grep -qx scrambled /data/.backup/replaced/notes-*/data/note || fail "control: the broken version did not change her note"
did "gets one that breaks the app: undone, and the note is as it was"
EOF

{ box || true; } <<'EOF' | cut_power_on_cue
go 0.4.0
until systemctl is-active -q erf-switch; do sleep 0.05; done
sleep 2; echo cue; sleep 60
EOF
{ echo "$vars"; cat <<'EOF'; } | box
settled
grep -q "resuming an interrupted apply" <(journalctl -b -u erf-apply -o cat) || fail "control: the power cut did not interrupt the update"
runs 0.4.0 $other
did "has the power go off during the next one, and it is finished"
EOF
echo PASS
