#!/usr/bin/env bash
# Tells the test box to go to one version of erf, through erf-apply: good ones, a file with another hash, versions that
# break the dashboard or an app, and power cuts on the way. The versions are made on the box, from its own copy of erf.
#
#   checks/12-update.sh [section...]    sections: versions cuts
#
# Cuts the box's power.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/checks/target.sh"
sections=${*:-versions cuts}

lib="set -Eeuo pipefail; $realm_lib"'
trap "echo \"FAIL: line \$LINENO: \$BASH_COMMAND\"" ERR
src=/var/lib/erf-src made=/var/lib/check-update
fail() { echo "FAIL: $1"; journalctl -u erf-apply -n 30 --no-pager -o cat | cut -c1-200; exit 1; }
ok() { echo "ok: $1"; }
git() { command git -C /etc/nixos -c user.name=erf -c user.email=erf@localhost "$@"; }
status() { jq -r ".$2 // empty" /var/lib/erf/apply/$1.json 2>/dev/null || true; }
settled() { while [ -e /var/lib/erf/inflight.json ] || [ -e /var/lib/erf/update ]; do sleep 0.2; done; }
system() { readlink -f /run/current-system; }
answers() { curl -s -m 5 -o /dev/null localhost:9991; }
until_true() { for _ in $(seq 3000); do ! "$@" || return 0; sleep 0.1; done; fail "never: $*"; }
# make <version> <busybox|older> <nix>: a version with that image for checka, and that added to it.
make() {
  local dir=/tmp/erf-$1
  rm -rf $dir; cp -r $src $dir
  sed -i "s|image: .*|image: $(image $2)|" $dir/apps/checka/compose.yml
  echo "{ lib, ... }: { environment.etc.check-version.text = \"$1\"; ${3:-} }" > $dir/modules/check.nix
  sed -i "s|^    ./apply.nix|&\n    ./check.nix|" $dir/modules/erf.nix
}
pack() {
  mkdir -p $made; nix hash path /tmp/erf-$1 > $made/$1.hash
  tar -czf $made/$1.tar.gz -C /tmp erf-$1; rm -r /tmp/erf-$1; sync
}
url() { echo "file://$made/$1.tar.gz$(grep -o "?dir=dev" /etc/nixos/flake.nix || true)"; }
# go <version> [narHash]: the box is told to; does not wait.
go() {
  settled
  ask_update $1 "$(url $1)" "${2-$(cat $made/$1.hash)}"
}
# ended <state> [reason]
ended() {
  settled; id=$(basename "$(ls -t /var/lib/erf/apply/update-*.json | head -n 1)" .json)
  [ "$(status $id state)" = "$1" ] || fail "$id is \"$(status $id state)\" ($(status $id reason)), expected $1"
  [ "$(status $id reason)" = "${2:-}" ] || [ "$1" = applied ] || fail "wrong reason: $(status $id reason)"
}
# runs <version>: that and nothing else: in git, now, at the next start, and in the app.
runs() {
  [ "$(cat /etc/check-version)" = $1 ] || fail "runs $(cat /etc/check-version), not $1"
  grep -q "/$1.tar.gz" <<<"$(git show HEAD:flake.lock)" || fail "git does not have $1"
  git diff --quiet HEAD || fail "the repo has changes that are not in git"
  local want; want=$(nix build --no-link --print-out-paths "git+file:///etc/nixos?rev=$(git rev-parse HEAD)#nixosConfigurations.box.config.system.build.toplevel" 2>/dev/null)
  [ "$(system)" = "$want" ] || fail "the running system is not what is in git"
  [ "$(readlink -f /nix/var/nix/profiles/system)" = "$want" ] || fail "the system profile is not what is in git"
  until_true answers
  [ "$(d checka inspect -f "{{.Config.Image}}" checka-web-1)" = "$(jq -r .services.web.image $(jq -r .apps.checka.compose /etc/erf/apply.json)/compose.json)" ] || fail "checka is not of $1"
  [ "$(d checka exec checka-web-1 cat /data/x)" = kept ] || fail "lost data"
  curl -sf -o /dev/null --retry 5 --retry-all-errors --unix-socket /run/erf-dashboard/admin.sock localhost/api/apps || fail "no dashboard"
}
'
box() { on_box bash -c "$lib$(cat)"; }
wants() { [[ " $sections " == *" $1 "* ]]; }

cleanup() {
  box <<'EOF'
[ -e /etc/nixos/state.json ] || exit 0
settled
jq 'del(.apps.checka)' /etc/nixos/state.json > /tmp/state.json; cp /tmp/state.json /etc/nixos/state.json
git commit -qam "box: drop check apps" || true
EOF
  out=$("$repo/checks/01-skeleton.sh") || { echo "$out"; return 1; }
  box <<'EOF'
for dir in /data/{apps,realms}/checka; do [ ! -e $dir ] || btrfs subvolume delete -R $dir >/dev/null; done
rm -rf $made /tmp/erf-*
nix-env -p /nix/var/nix/profiles/system --delete-generations +3
/run/current-system/bin/switch-to-configuration boot >/dev/null 2>&1
nix-collect-garbage 2>&1 | tail -n 1
fstrim -a
EOF
}
cleanup
[ -n "${KEEP:-}" ] || trap cleanup EXIT

box <<'EOF'
mkdir -p $src/apps/checka; cp $src/apps/jackett/icon.png $src/apps/checka/
printf '%s\n' 'format = 1' 'name = "checka"' 'port = 9991' 'startTimeout = 60' > $src/apps/checka/app.toml
cat > $src/apps/checka/compose.yml <<YML
name: checka
services:
  web:
    image: $(image busybox)
    restart: unless-stopped
    command: ["httpd", "-f", "-p", "9991", "-h", "/etc"]
    ports: ["9991:9991"]
    volumes: ["./data:/data"]
    healthcheck: { test: ["CMD", "wget", "-qO-", "http://127.0.0.1:9991/passwd"], interval: 2s }
    stop_grace_period: 1s
YML
make one busybox; pack one
make two older; pack two
make nodashboard older 'systemd.services.erf-dashboard.serviceConfig.ExecStart = lib.mkForce "/run/current-system/sw/bin/false";'; pack nodashboard
make noapp older; sed -i 's|"wget", .*\]|"false"]|' /tmp/erf-noapp/apps/checka/compose.yml; pack noapp

rm -f /var/lib/erf/apply/checkinstall.json
# It comes with the first version, and what comes after that is to keep it.
go one; ended applied
[ "$(cat /etc/check-version 2>/dev/null)" = one ] || fail "asked for version one, got another"
runuser -u erf -- sh -c 'echo "{\"app\":\"checka\",\"enabled\":true}" > /run/erf/requests/.c && mv /run/erf/requests/.c /run/erf/requests/checkinstall.json'
installed() { case $(status checkinstall state) in ""|applying) false ;; esac; }
until_true installed; [ "$(status checkinstall state)" = applied ] || fail "checka: $(status checkinstall reason)"
d checka exec checka-web-1 sh -c "echo kept > /data/x"; sync
runs one
ok "the version that was asked for"
EOF

! wants versions || box <<'EOF'
before=$(git rev-parse HEAD) web=$(d checka inspect -f '{{.State.StartedAt}}' checka-web-1) generation=$(readlink /nix/var/nix/profiles/system)
untouched() {
  runs one
  [ "$(git rev-parse HEAD)" = "$before" ] || fail "$1: git changed"
  [ "$(readlink /nix/var/nix/profiles/system)" = "$generation" ] || fail "$1: the system changed"
  [ "$(d checka inspect -f '{{.State.StartedAt}}' checka-web-1)" = "$web" ] || fail "$1: the app restarted"
  ok "$1: refused, nothing changed"
}
go two $(cat $made/one.hash); ended failed "version two is not the one that was published"
untouched "a file with another hash"
mv $made/two.tar.gz $made/away; go two; ended failed "couldn't download version two"; mv $made/away $made/two.tar.gz
untouched "a file that isn't there"
go two ""; ended rejected "this doesn't say which version to install"
untouched "a version without a hash"
touch /var/lib/erf/update; ended rejected "this doesn't say which version to install"
untouched "whatever is newest"

go two; ended applied; runs two
[ "$(git log -1 --format=%s)" = "box: erf two" ] || fail "the commit is \"$(git log -1 --format=%s)\""
[ "$(git show --format= --name-only)" = flake.lock ] || fail "the commit has more than the version"
[ "$(status $id version)" = two ] || fail "the result doesn't say of which version"
ok "a good version"

systemctl stop erf-apply.path; rm -f /var/lib/erf/apply/checkfirst.json
runuser -u erf -- sh -c 'echo "{\"app\":\"checka\",\"running\":true}" > /run/erf/requests/checkfirst.json'
go one
systemctl start erf-apply.path
until_true grep -qs '"applied"' /var/lib/erf/apply/checkfirst.json; ended applied; runs one
[ "$(status $id time)" -lt "$(status checkfirst time)" ] || fail "an app change went before the update"
ok "and another, before an app change that was already waiting"

go nodashboard; ended reverted "the dashboard stopped answering"; runs one
ok "a version that breaks the dashboard: undone"
go noapp; seen=
until_true grep -qs '"undoing"' /var/lib/erf/inflight.json
while [ -e /var/lib/erf/inflight.json ]; do
  stuck=$(curl -s -m 5 --unix-socket /run/erf-dashboard/admin.sock localhost/api/apps | jq .stuck || true)
  [ "$stuck" != true ] || fail "the dashboard says that an undo is stuck that is not"
  seen+=$stuck
done
[ -n "$seen" ] || fail "the dashboard did not answer during the undo, so this proves nothing"
ended reverted "checka: the app keeps crashing"; runs one
ok "a version that breaks a working app: undone, and never called stuck"

# As after a power cut during the download, in which the admin also committed something.
systemctl stop erf-apply.path; systemctl stop erf-apply
jq -n --arg commit "$(git rev-parse HEAD)" --arg system "$(system)" --arg source "$(url two)" --arg hash "$(cat $made/two.hash)" '
  ($source + (if $source | contains("?") then "&" else "?" end) + "narHash=" + ($hash | @uri)) as $source
  | { attempt: 1, commit: $commit, system: $system, requests: [], update: { id: "update-\(now | floor)", healthy: ["checka"], version: "two", $source } }' > /var/lib/erf/.inflight
mv /var/lib/erf/.inflight /var/lib/erf/inflight.json
git commit -q --allow-empty -m "by the admin"
systemctl start erf-apply.path
ended applied; runs two
ok "a commit by the admin is not taken for the new version"
go one; ended applied; runs one
EOF

if wants cuts; then
  from=one
  # Until when to wait, and how much longer. With a version that is undone, the last one.
  for moment in "claimed 0" "claimed 0.3" "committed 0" "committed 3" "switching 0" "switching 2" "switched 0" "undoing 0" "undoing 2"; do
    read -r when seconds <<<"$moment"
    [ $from = one ] && to=two || to=one
    [ $when != undoing ] || to=noapp
    vars="from=$from to=$to when=$when seconds=$seconds moment='$moment'"
    { echo "$vars"; cat <<'EOF'; } | { box || true; } | cut_power_on_cue
claimed() { [ -e /var/lib/erf/inflight.json ]; }
committed() { [ "$(git log -1 --format=%s)" = "box: erf $to" ]; }
switching() { systemctl is-active -q erf-switch; }
switched() { [ "$(cat /etc/check-version)" = $to ] && ! switching; }
undoing() { [[ $(git log -1 --format=%s) = Revert* ]]; }
go $to
until $when; do sleep 0.05; done
sleep $seconds
echo cue; sleep 60
EOF
    { echo "$vars"; cat <<'EOF'; } | box
settled
interrupted=$(grep -c "resuming an interrupted apply" < <(journalctl -b -u erf-apply -o cat) || true)
command git -C /etc/nixos fsck --no-dangling >/dev/null 2>&1 || fail "the repo is damaged"
nix store verify --no-trust --recursive /run/current-system 2>/dev/null || fail "the running system is damaged"
if [ $when = undoing ]; then ended reverted "checka: the app keeps crashing"; runs $from; else ended applied; runs $to; fi
# The first and the last of an update may be over before the power is.
[[ $when = claimed || $when = switched || $interrupted = 1 ]] || fail "the power cut did not interrupt anything"
ok "power cut ($moment), interrupted: $interrupted, runs $(cat /etc/check-version)"
EOF
    [ $when = undoing ] || from=$to
  done
fi
echo PASS
