#!/usr/bin/env bash
# Someone's box gets new versions of erf: a good one, one whose app breaks after it changed its data, and one during which
# the power goes off. Needs a box that checks/01 has been on. The versions are made on the box; how it finds them on GitHub
# is in checks/12.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/checks/target.sh"

lib="$realm_lib$story_lib"'
made=/var/lib/check-update
# version <name> <image> <command of the app>
version() {
  local dir=/tmp/erf-$1
  rm -rf $dir; cp -r /var/lib/erf-src $dir; mkdir -p $made
  write_app $dir/apps/notes 9991 $(image $2) "$3"
  echo "{ environment.etc.check-version.text = \"$1\"; }" > $dir/modules/check.nix
  echo $1 > $dir/VERSION
  sed -i "s|^    ./apply.nix|&\n    ./check.nix|" $dir/modules/erf.nix
  nix hash path $dir > $made/$1.hash; tar -czf $made/$1.tar.gz -C /tmp erf-$1; rm -r $dir; sync
}
# go <version>: does not wait
go() { settled; ask_update $1 "file://$made/$1.tar.gz" "$(cat $made/$1.hash)"; }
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
version 0.2.0 older "$serve"
version 0.3.0 busybox "echo scrambled > /data/note; exit 1"
version 0.4.0 busybox "$serve"
go 0.1.0; settled
claims
acts notes install
in_app notes sh -c "echo buy milk > /data/note"; sync
runs 0.1.0 busybox
did "has an app with a note in it"

go 0.2.0; settled
runs 0.2.0 older
sees apps '.updates.last | .version == "0.2.0" and .failure == null' || fail "the dashboard says: $(jq -c .updates /tmp/body)"
did "gets a new version, with a new version of the app"

go 0.3.0; settled
runs 0.2.0 older
sees apps '.updates.last | .version == "0.3.0" and .failure.reverted and (.failure.dataFrom | has("notes"))' || fail "the dashboard says: $(jq -c .updates /tmp/body)"
grep -qx scrambled /data/.backup/replaced/notes-*/data/note || fail "control: the broken version did not change her note"
did "gets one that breaks the app: undone, and the note is as it was"
EOF

{ box || true; } <<'EOF' | cut_power_on_cue
go 0.4.0
until systemctl is-active -q erf-switch; do sleep 0.05; done
sleep 2; echo cue; sleep 60
EOF
box <<'EOF'
settled
grep -q "resuming an interrupted apply" <(journalctl -b -u erf-apply -o cat) || fail "control: the power cut did not interrupt the update"
runs 0.4.0 busybox
did "has the power go off during the next one, and it is finished"
EOF
echo PASS
