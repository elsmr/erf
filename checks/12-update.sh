#!/usr/bin/env bash
# Tells the test box to go to one version of erf, through erf-apply: good ones, a file with another hash, versions that
# break the dashboard or an app, power cuts on the way, apps that change their data, and versions with another kernel, for
# which the box restarts. Then starts the system from before an update, and lets the box do that by itself when a version
# doesn't start. The versions are made on the box, from its own copy of erf.
# list is `erf update`, with 12-github.mts instead of GitHub; not on Lima, whose flake.nix no release has. starts and stuck
# neither: what makes a box go back is in machine.nix, which Lima does not have.
#
#   checks/12-update.sh [section...]    sections: versions list cuts data restart menu starts stuck
#
# Cuts the box's power.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/checks/target.sh"
sections=${*:-versions list cuts data restart menu starts stuck}

lib="set -Eeuo pipefail; $realm_lib"'
trap "echo \"FAIL: line \$LINENO: \$BASH_COMMAND\"" ERR
src=/var/lib/erf-src made=/var/lib/check-update
fail() { echo "FAIL: $1"; journalctl -u erf-apply -n 30 --no-pager -o cat | cut -c1-200; exit 1; }
ok() { echo "ok: $1"; }
git() { command git -C /etc/nixos -c user.name=erf -c user.email=erf@localhost "$@"; }
status() { jq -r ".$2 // empty" /var/lib/erf/apply/$1.json 2>/dev/null || true; }
settled() { while [ -e /var/lib/erf/inflight.json ] || [ -e /var/lib/erf/update ]; do sleep 0.2; done; }
system() { readlink -f /run/current-system; }
# What git says.
built() { nix build --no-link --print-out-paths "git+file:///etc/nixos?rev=$(git rev-parse HEAD)#nixosConfigurations.box.config.system.build.toplevel" 2>/dev/null; }
answers() { curl -s -m 5 -o /dev/null localhost:9991; }
own_answers() { curl -s -m 5 -o /dev/null localhost:9993; }
until_true() { for _ in $(seq 3000); do ! "$@" || return 0; sleep 0.1; done; fail "never: $*"; }
# make <version> <busybox|older> <nix>: a version with that image for checka, and that added to it.
make() {
  local dir=/tmp/erf-$1
  rm -rf $dir; cp -r $src $dir
  sed -i "s|image: .*|image: $(image $2)|" $dir/apps/checka/compose.yml
  echo "{ lib, pkgs, ... }: { environment.etc.check-version.text = \"$1\"; ${3:-} }" > $dir/modules/check.nix
  sed -i "s|^    ./apply.nix|&\n    ./check.nix|" $dir/modules/erf.nix
  [[ $1 != [0-9]* ]] || echo $1 > $dir/VERSION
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
  settled; id=$(basename "$(ls -t /var/lib/erf/apply/update-*.json | sed -n 1p)" .json)
  [ "$(status $id state)" = "$1" ] || fail "$id is \"$(status $id state)\" ($(status $id reason)), expected $1"
  [ "$(status $id reason)" = "${2:-}" ] || [ "$1" = applied ] || fail "wrong reason: $(status $id reason)"
}
has_image() { [ "$(d checka inspect -f "{{.Config.Image}}" checka-web-1)" = "$(jq -r .services.web.image $(jq -r .apps.checka.compose /etc/erf/apply.json)/compose.json)" ]; }
# runs <version>: that and nothing else: in git, now, at the next start, and in the app.
runs() {
  [ "$(cat /etc/check-version)" = $1 ] || fail "runs $(cat /etc/check-version), not $1"
  grep -Eq "/(v$1/erf|$1).tar.gz" <<<"$(git show HEAD:flake.lock)" || fail "git does not have $1"
  git diff --quiet HEAD || fail "the repo has changes that are not in git"
  local want; want=$(built)
  [ "$(system)" = "$want" ] || fail "the running system is not what is in git"
  [ "$(readlink -f /nix/var/nix/profiles/system)" = "$want" ] || fail "the system profile is not what is in git"
  until_true answers
  has_image || fail "checka is not of $1"
  [ "$(d checka exec checka-web-1 cat /data/x)" = kept ] || fail "lost data"
  curl -sf -o /dev/null --retry 5 --retry-all-errors --unix-socket /run/erf-dashboard/admin.sock localhost/api/apps || fail "no dashboard"
}
restarted() { cp /proc/sys/kernel/random/boot_id /root/check-boot; }
# on_kernel <old|new> [restarts since the last time]
on_kernel() {
  [ "$(readlink -f /run/booted-system/kernel)" = "$(readlink -f $(system)/kernel)" ] || fail "started with another kernel than that of its version"
  local on=new; [ "$(uname -r)" != "$(cat /root/check-kernel)" ] || on=old
  [ $on = $1 ] || fail "runs the $on kernel"
  local boots; boots=$(journalctl --list-boots -o json | jq --arg id "$(tr -d - < /root/check-boot)" "length - 1 - (map(.boot_id) | index(\$id))")
  [ $boots = ${2:-$boots} ] || fail "restarted $boots times, not $2"
  restarted
}
'
lib+=$(cat <<'EOF'

change_apps() {
  for _ in $(seq $1); do
    rm -f /var/lib/erf/apply/checkmenu.json
    runuser -u erf -- sh -c "echo '{\"app\":\"backup:checkmenu\",\"place\":{\"disk\":\"none-$(date +%s)\"}}' > /run/erf/requests/checkmenu.json"
    until_true grep -qs '"applied"' /var/lib/erf/apply/checkmenu.json; settled
  done
}
# entry_of <system>: the newest line of the start menu for it, with the tries it has left in its name.
entry_of() { basename "$(cd /boot/loader/entries; ls -t $(grep -l "init=$1/" *.conf) | head -n 1)" .conf; }
counted() { [[ $(entry_of $1) = *+$2 ]] || fail "the start menu has $(entry_of $1), without +$2"; }
# went_back <reason>: to version one, all of it. Its image has to come again: the update removed it.
went_back() { until_true judged; systemctl start erf-apply; ended reverted "$1"; until_true has_image; runs one; uncounted $(system); }
judged() { ! systemctl list-jobs --no-legend | grep -q bless-boot; }
uncounted() { [[ $(entry_of $1) != *+* ]] || fail "power cuts can use up $(entry_of $1)"; }
EOF
)$'\n'
box() { on_box bash -c "$lib$(cat)"; }
# For an update that restarts the box: until it is done, however often that ends the connection.
finished() {
  for _ in $(seq 60); do ! box <<<settled >/dev/null 2>&1 || return 0; sleep 3; done
  echo "FAIL: the update does not end"; return 1
}
# soon <command>: for connections made while the box restarts, which would otherwise hang for two minutes.
soon() { (target_ssh+=(-o ConnectTimeout=3 -o ServerAliveInterval=1 -o ServerAliveCountMax=3); "$@"); }
# goes_back <seconds>: restarts the box, which has to end on the system in /root/check-before without anyone's help.
goes_back() {
  on_box systemctl reboot >/dev/null 2>&1 </dev/null || true
  for _ in $(seq $(($1 / 5))); do
    sleep 5
    ! soon on_box bash -c '[ "$(readlink -f /run/booted-system)" = "$(cat /root/check-before)" ]' </dev/null 2>/dev/null || return 0
  done
  echo "FAIL: after $1 seconds the box has not gone back"; return 1
}
wants() { [[ " $sections " == *" $1 "* ]]; }

cleanup() {
  box <<'EOF'
[ -e /etc/nixos/state.json ] || exit 0
systemctl stop check-github check-restore check-endless 2>/dev/null || true
rm -rf /run/systemd/system/erf-download.service.d
settled
rm -rf /etc/nixos/apps/checkown; git add -A
jq 'del(.apps.checka, .apps.checkb, .apps.checkown, .backup.places.checkmenu, .backup.places.checkwaiting)' /etc/nixos/state.json > /tmp/state.json; cp /tmp/state.json /etc/nixos/state.json
git commit -qam "box: drop check apps" || true
EOF
  out=$("$repo/checks/01-skeleton.sh") || { echo "$out"; return 1; }
  # Or the first update restarts it for the kernel that an earlier run left.
  on_box bash -c 'cmp -s /run/booted-system/kernel /run/current-system/kernel' || reboot_box
  box <<'EOF'
for dir in /data/{apps,realms}/check{a,b,own} /data/.backup/replaced/check{a,b}-* /data/.backup/before-update/*/*; do [ ! -e $dir ] || btrfs subvolume delete -R $dir >/dev/null; done
rm -rf $made /data/.backup/before-update /tmp/erf-* /var/lib/erf/seen-serial /nix/var/nix/profiles/system-profiles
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
printf '%s\n' 'manifestVersion = 1' 'version = "1.0-1"' 'uid = 39991' 'name = "checka"' 'ports.web.port = 9991' 'startTimeout = 60' > $src/apps/checka/app.toml
cat > $src/apps/checka/compose.yml <<YML
name: checka
services:
  web:
    image: $(image busybox)
    restart: unless-stopped
    command: ["sh", "-c", "[ ! -e /data/crash ] || { httpd -p 9991 -h /etc; sleep 5; exit 1; }; exec httpd -f -p 9991 -h /etc"]
    ports: ["9991:9991"]
    volumes: ["./data:/data"]
    healthcheck: { test: ["CMD", "wget", "-qO-", "http://127.0.0.1:9991/passwd"], interval: 2s }
    stop_grace_period: 1s
YML
make one busybox; pack one
make two older; pack two
make still busybox; pack still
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
mkdir /tmp/erf-huge; truncate -s 4G /tmp/erf-huge/zeros; tar -czf $made/huge.tar.gz -C /tmp erf-huge; rm -r /tmp/erf-huge
used=$(df --output=used -m / | tail -n 1)
go huge $(cat $made/one.hash); ended failed "version huge is far larger than it should be"
[ $(($(df --output=used -m / | tail -n 1) - used)) -lt 100 ] || fail "the file is still on the disk"
untouched "4 MB that unpack to 4 GB"
# One byte a second. Without the limit of 10 minutes, which is too long for here.
systemd-run -q --collect --unit=check-endless "$(nix build --no-link --print-out-paths nixpkgs#bun)/bin/bun" -e 'Bun.serve({ port: 5998, idleTimeout: 0, fetch: () => new Response(new ReadableStream({ async pull(to) { to.enqueue(new Uint8Array([31])); await Bun.sleep(1000); } })) })'
limit=/run/systemd/system/erf-download.service.d; mkdir -p $limit; printf '[Service]\nRuntimeMaxSec=20\n' > $limit/check.conf
until_true bash -c '</dev/tcp/localhost/5998' 2>/dev/null
settled; ask_update endless http://localhost:5998/endless.tar.gz $(cat $made/one.hash); ended failed "downloading version endless took too long"
systemctl stop check-endless; rm -r $limit
untouched "a file that never ends"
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

impatient; go nodashboard; ended reverted "the dashboard stopped answering"; runs one; patient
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
d checka pause checka-web-1 >/dev/null; ! answers || fail "a paused app answers, so this proves nothing"
{ sleep 20; d checka unpause checka-web-1 >/dev/null; } &
go noapp; ended reverted "checka: the app keeps crashing"; runs one
ok "the same while the app is busy, and answers only after 20 seconds"
# Then Docker waits 50 seconds between two tries.
worn() { [ "$(d checka inspect -f '{{.RestartCount}}' checka-web-1)" -ge 9 ]; }
touch /data/apps/checka/data/crash; d checka restart checka-web-1 >/dev/null
until_true worn; until_true answers
go still; ended applied
rm /data/apps/checka/data/crash; go one; ended applied; runs one
ok "an app that keeps crashing and answers in between: doesn't hold back an update"

run_app() { curl -sf -o /dev/null --unix-socket /run/erf-dashboard/admin.sock -H "Content-Type: application/json" -d "{}" localhost/api/apps/checka/$1 || fail "cannot $1 checka"; }
stays_stopped() { sleep 3; [ "$(cat /etc/check-version)" = $1 ] && ! answers && ! grep -qs "populated 1" $(slice checka)/cgroup.events || fail "stopped checka runs: $2"; }
run_app stop
go two; ended applied; stays_stopped two "after an update"
impatient; go nodashboard; ended reverted "the dashboard stopped answering"; patient; stays_stopped two "after an update that was undone"
# Docker first starts the container of before the update, until Compose replaces it.
run_app start; until_true has_image; runs two
go one; until_true test -e /var/lib/erf/inflight.json; run_app stop
busy=$(curl -sf --unix-socket /run/erf-dashboard/admin.sock localhost/api/apps | jq -c .apps.checka.busy)
[ "$busy" = '{"action":"stop","queued":true}' ] || fail "the dashboard doesn't say that stopping waits for the update: $busy"
ended applied; stays_stopped one "stopped during an update"
run_app start; until_true has_image; runs one
ok "an app that is stopped stays that way"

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
d checka stop checka-web-1 >/dev/null
go one; ended applied
# As its timer does: an update only downloads what worked before it.
systemctl start erf-apply; runs one
ok "an app that doesn't work at all: doesn't hold back an update"
EOF

! wants list || [[ $target = lima:* ]] || box <<'EOF'
PATH=$PATH:$(nix build --no-link --print-out-paths nixpkgs#{bun,cosign,openssl.bin} | sed "s|$|/bin|" | paste -sd:)
github="bun --no-install $src/checks/12-github.mts" mode=$made/mode
mkdir -p $made; $github make $made
for version in 0.1.0 0.2.0 0.2.1 0.2.2 0.3.0; do
  make $version older 'networking.hosts."127.0.0.1" = [ "raw.githubusercontent.com" "github.com" "release-assets.githubusercontent.com" ]; security.pki.certificateFiles = [ ./web.crt ];
    systemd.services.erf-updates = { path = lib.mkBefore [ "/var/lib/check-update" ]; environment.NODE_EXTRA_CA_CERTS = "/var/lib/check-update/web.crt"; };'
  cp $made/web.crt /tmp/erf-$version/modules/; pack $version
done
update() { NODE_EXTRA_CA_CERTS=$made/web.crt PATH=$made/bin:$PATH erf update "$@" 2>&1; }
# list <serial> [jq]: publishes that, with a change.
list() {
  jq -n --argjson serial $1 --arg now "$(date -u +%FT%TZ)" --rawfile a $made/0.1.0.hash --rawfile b $made/0.2.0.hash --rawfile d $made/0.3.0.hash --rawfile e $made/0.2.2.hash '
    def version($version; $hash): { $version, date: "2027-01-11", kind: "fixes", notes: ["{box} is faster than \($version)."], sha256: "", narHash: ($hash | rtrimstr("\n")),
      size: 1, restart: false, boot: [], url: "https://github.com/elsmr/erf/releases/download/v\($version)/erf.tar.gz" };
    { $serial, signed: $now, erf: { channels: { stable: "0.2.0", beta: "0.3.0" }, versions: [
      version("0.3.0"; $d) + { withdrawn: true }, version("0.2.1"; $a), version("0.2.0"; $b), version("0.1.0"; $a)] } } | '"${2:-.}" > $made/list
  $github sign $made $made/list
}
now() { echo "$(git rev-parse HEAD) $(readlink /nix/var/nix/profiles/system) $(system) $(d checka inspect -f '{{.State.StartedAt}}' checka-web-1)"; }
asked() { ls /var/lib/erf/apply/update-*.json | wc -l; }
# refuses <what> <reason> [version]: the reason is the last line, and erf-apply is not even asked.
refuses() {
  local before asked out; before=$(now) asked=$(asked)
  ! out=$(update "${3-0.2.0}") || fail "$1: accepted"
  [[ $(tail -n 1 <<<"$out") = *"$2"* ]] || fail "$1: wrong reason: $out"
  [ ! -e /var/lib/erf/update ] && [ "$(asked)" = "$asked" ] && [ "$(now)" = "$before" ] || fail "$1: something changed"
  ok "$1: $(tail -n 1 <<<"$out")"
}
go 0.1.0; ended applied; runs 0.1.0

refuses "no internet" "can't reach GitHub"
systemd-run -q --unit=check-github --collect -E PATH="$PATH" $github serve $made
list 5
until_true curl -s --cacert $made/web.crt -o /dev/null https://github.com
for bad in "down doesn't have the list" "redirect points somewhere else" "endless far too long" "slow can't reach GitHub" "no-sigstore can't reach sigstore.dev" "clock clock is wrong"; do
  echo ${bad%% *} > $mode; refuses "${bad%% *}" "${bad#* }"
done
rm $mode

[ ! -e /var/lib/erf/seen-serial ] || fail "remembers a list that it did not accept"
out=$(update) || fail "no list: $out"
[[ $out = *"runs version 0.1.0."*"0.2.1  (2027-01-11, fixes, beta)"*"0.2.0  (2027-01-11, fixes)"*"- erf is faster than 0.2.0."*"To install one"* ]] || fail "the list is $out"
[[ $out != *0.3.0* && $out != *"This list is from"* ]] || fail "the list is $out"
[ "$(cat /var/lib/erf/seen-serial)" = 5 ] || fail "doesn't remember the list"
ok "the list: what is newer, and what changes"

yml=.github/workflows/release.yml@refs/heads/master
REPO_NAME=other/erf list 6; refuses "another repository" "not made by the release workflow"
WORKFLOW=elsmr/erf/${yml/release/checks} list 6; refuses "another workflow" "not made by the release workflow"
WORKFLOW=elsmr/erf/${yml/master/other} list 6; refuses "another branch" "not made by the release workflow"
ENVIRONMENT=other list 6; refuses "a list without approval" "nobody approved"
list 6; sed -i "s/faster/slower/" $made/index.json; refuses "a changed list" "not made by the release workflow"
jq -c '.bundle = {}' $made/index.json > $made/x; mv $made/x $made/index.json; refuses "a list without a signature" "not made by the release workflow"
echo "<html>" > $made/index.json; refuses "something else" "not a list of versions"
list 4; refuses "an older list" "an old one"
[ "$(cat /var/lib/erf/seen-serial)" = 5 ] || fail "remembers a list that it did not accept"
list 6 '.erf.versions[2].url = "https://github.com/other/erf/releases/download/v0.2.0/erf.tar.gz"'; refuses "another address in the list" "is not where"
list 7 '.erf.versions |= map(select(.version != "0.1.0"))'; refuses "a list from before the version that runs" "doesn't have 0.1.0"
[ "$(cat /var/lib/erf/seen-serial)" = 6 ] || fail "remembers a list that it did not accept"
list 7
refuses "a withdrawn version" "was withdrawn" 0.3.0
refuses "an unknown version" "there is no version 0.9.0" 0.9.0
refuses "an address instead of a version" "there is no version https" https://example.org/erf.tar.gz

systemctl stop erf-apply.path; touch /var/lib/erf/update
! out=$(update 0.2.0) || fail "a second update at the same time"
[[ $out = *"being updated right now"* ]] && [ ! -s /var/lib/erf/update ] || fail "a second update: $out"
rm /var/lib/erf/update; systemctl start erf-apply.path
ok "a second update at the same time: refused"

# The certificates are from today.
systemctl stop systemd-timesyncd
at=$(date +%s) up=$(cut -d. -f1 /proc/uptime)
for days in -2000 60; do
  date -s @$((at + days * 86400)) >/dev/null
  out=$(update 0.2.0 || true)
  date -s @$((at + $(cut -d. -f1 /proc/uptime) - up)) >/dev/null
  [[ $out = *"clock is wrong"* ]] && [ ! -e /var/lib/erf/update ] || fail "a clock that is $days days off: $out"
  ok "a clock that is $days days off: ${out##*$'\n'}"
done
systemctl start systemd-timesyncd
# The stand-in works out its Date header once a second.
sleep 2

before=$(now)
! out=$(update 0.2.1) || fail "a changed file: accepted"
[[ $out = *"version 0.2.1 is not the one that was published"* ]] || fail "a changed file: $out"
[ "$(now)" = "$before" ] || fail "a changed file: something changed"
ended failed "version 0.2.1 is not the one that was published"
ok "a changed file: refused, nothing changed"

out=$(update 0.2.0) || fail "0.2.0: $out"
[[ $out = *"This box runs version 0.2.0." ]] || fail "0.2.0: $out"
ended applied; runs 0.2.0
locked=$(git show HEAD:flake.lock | jq -c '.nodes.erf.locked | del(.lastModified, .narHash)')
[ "$locked" = '{"type":"tarball","url":"https://github.com/elsmr/erf/releases/download/v0.2.0/erf.tar.gz"}' ] || fail "erf pull would not take $locked"
ok "a good version, over https"

refuses "an older version" "is older than 0.2.0" 0.1.0
refuses "the version that runs" "already runs" 0.2.0
list 8 '.signed = "2026-01-01T00:00:00Z" | .erf.versions |= map(select(.version != "0.2.1") | if .version == "0.2.0" then .withdrawn = true else . end)'
out=$(update) || fail "no list: $out"
[[ $out = *"runs version 0.2.0, which was withdrawn."*"nothing newer"*"This list is from 2026-01-01"* ]] || fail "the list is $out"
ok "the version that runs is withdrawn, and the list is old: says so"

# The same through the dashboard, which is not root.
api() { curl -sf --unix-socket /run/erf-dashboard/admin.sock "$@"; }
ask() { api -X POST -d "{\"version\":\"${2:-}\"}" localhost/api/updates/$1 >/dev/null; }
known() { api localhost/api/apps | jq -r "[$1] | map(tostring) | join(\" \")"; }
looked() { [ ! -e /run/erf/requests/look-for-updates ] && [ ! -e /run/erf/requests/install-newest ] && ! systemctl is-active -q erf-updates; }
[ "$(known '.platform.version, (.platform.updated | type), .updates.available')" = "0.2.0 number null" ] || fail "the dashboard knows $(known .platform,.updates)"
list 9 '.erf.channels.stable = "0.1.0"'; ask look; until_true looked
[ "$(known '.updates.available, .updates.problem')" = "null null" ] || fail "offers an older one: $(known .updates)"
ask install 0.1.0; until_true looked; ended applied
[ "$(status $id version)" = 0.2.0 ] || fail "went to an older one"
ok "through the dashboard: an older version is not offered, and asking for it does nothing"

newer='.erf.channels.stable = "0.2.2" | .erf.versions |= [version("0.2.2"; $e) + { kind: "security", restart: true }] + .'
REPO_NAME=other/erf list 10 "$newer"; echo real-sigstore > $mode; rm /var/lib/erf/updates.json; ask look; until_true looked; rm $mode
[ "$(known '.updates.available, .updates.problem')" = "null refused" ] || fail "a list of someone else: $(known .updates)"
echo down > $mode; ask install 0.2.2; until_true looked; rm $mode
[ "$(known '.updates.available, .updates.problem, .updates.installing')" = "null unreachable null" ] || fail "GitHub down: $(known .updates)"
runuser -u erf -- mkdir -p /run/erf/requests/look-for-updates/x; until_true looked
rm -r /run/erf/requests/look-for-updates.*
ok "through the dashboard: a list of someone else, and GitHub down"

list 10 "$newer"; ask look; until_true looked
[ "$(known '.updates.available | .version, .kind, .restart')" = "0.2.2 security true" ] || fail "offers $(known .updates)"
[ "$(known '.notices[] | select(.kind == "update-available").version')" = 0.2.2 ] || fail "no message about it"
before=$(now)
ask install 0.2.1; until_true looked
[ "$(known '.updates.problem, .updates.available.version, .updates.installing')" = "newer 0.2.2 null" ] || fail "asked for another one than the newest: $(known .updates)"
runuser -u erf -- sh -c 'echo "{\"version\":\"0.1.0\",\"url\":\"https://example.org\"}" > /run/erf/requests/.x; mv /run/erf/requests/.x /run/erf/requests/install-newest'; until_true looked
runuser -u erf -- ln -s $made/0.2.2.hash /run/erf/requests/install-newest; until_true looked
[ "$(now)" = "$before" ] && [ ! -e /var/lib/erf/update ] || fail "installed something that nobody saw"
ok "through the dashboard: another version than the newest is refused, whatever it writes in its request"

ask install 0.2.2
installing() { [ "$(known '.updates.installing != null')" = true ]; }
until_true installing
until_true looked; ended applied; runs 0.2.2
[ "$(known '.platform.version, .updates.available, .updates.installing, .updates.last.version, .updates.last.failure')" = "0.2.2 null null 0.2.2 null" ] || fail "afterwards the dashboard knows $(known .platform,.updates)"
ok "through the dashboard: the newest"
systemctl stop check-github
go one; ended applied; runs one
EOF

if wants cuts; then
  from=one
  # Until when to wait, and how much longer. With a version that is undone, the last one.
  short=("committed 0" "undoing 0")
  moments "claimed 0" "claimed 0.3" "committed 0" "committed 3" "switching 0" "switching 2" "switched 0" "undoing 0" "undoing 2"
  for moment in "${moments[@]}"; do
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

if wants data; then
  lib+=$(cat <<'EOF'

# with_b <version>: with checkb, whose image is the same in all of these.
with_b() {
  cp -r $src/apps/checka /tmp/erf-$1/apps/checkb
  sed -i "s/checka/checkb/; s/9991/9992/g" /tmp/erf-$1/apps/checkb/{app.toml,compose.yml}
}
# changing <version> <nix> [health check] [image]: its checka changes its data each time that it starts.
changing() {
  local yml=/tmp/erf-$1/apps/checka/compose.yml
  make $1 ${4:-older} "$2"; with_b $1
  sed -i "s#command: .*#command: [\"sh\", \"-c\", \"echo changed > /data/x; echo $1 >> /data/starts; exec httpd -f -p 9991 -h /etc\"]#" $yml
  [ -z "${3:-}" ] || sed -i "s#\"CMD\", \"wget\", .*\]#\"CMD-SHELL\", \"$3\"]#" $yml
  grep -q "echo changed" $yml && grep -qF "${3:-wget}" $yml || fail "$1 is not what it should be"
  pack $1
}
b() { d checkb "$@"; }
# note: something of just now in the data of both apps, and nothing kept aside yet.
note() {
  settled
  for dir in /data/.backup/replaced/checka-*; do [ ! -e $dir ] || btrfs subvolume delete $dir >/dev/null; done
  echo $RANDOM > /root/check-note
  d checka exec checka-web-1 sh -c "echo $(cat /root/check-note) > /data/note"
  sync
}
# has_old_data <reason>: the version from before, with its data; and what the new one made of that is aside.
has_old_data() {
  ended reverted "$1"; until_true has_image; runs old
  [ "$(d checka exec checka-web-1 cat /data/note)" = "$(cat /root/check-note)" ] || fail "lost what was just written"
  [ "$(b exec checkb-web-1 cat /data/x)" = "kept by b" ] || fail "checkb lost data"
  ! ls -d /data/.backup/replaced/checkb-* >/dev/null 2>&1 || fail "the data of checkb was replaced"
  [ ! -e /data/.backup/before-update/$id ] || fail "the copies are still there"
}
changed() { [ "$(d checka exec checka-web-1 cat /data/x 2>/dev/null)" = changed ]; }
aside() { grep -qx changed /data/.backup/replaced/checka-*/data/x || fail "the newest data is not kept aside"; }
EOF
)$'\n'
  box <<'EOF'
make old busybox; with_b old
sed -i 's#command: .*#command: ["sh", "-c", "echo old >> /data/starts; exec httpd -f -p 9991 -h /etc"]#' /tmp/erf-old/apps/checka/compose.yml; pack old
changing good "" "" busybox
changing bad "" false
changing noengine 'systemd.user.services.erf-engine.serviceConfig.ExecStart = lib.mkForce "/run/current-system/sw/bin/false";'
# After the restart its own erf-apply waits for the app; see impatient.
changing badkernel "boot.kernelPackages = lib.mkForce pkgs.linuxPackages_latest; systemd.services.erf-apply.environment.ERF_PATIENCE = \"0.33\";" "uname -r | grep -qx $(uname -r)"
# With the same image: another one the update would have removed, so that the old version can't run before it is back.
changing later 'boot.kernelParams = [ "rdinit=/nope" ];' "" busybox
changing latest 'boot.kernelParams = [ "rdinit=/nope" ];' "" busybox
changing nokernel 'boot.kernelPackages = lib.mkForce pkgs.linuxPackages_latest; boot.kernelParams = [ "rdinit=/nope" ];'
uname -r > /root/check-kernel; restarted
go old; ended applied; runs old
rm -f /var/lib/erf/apply/checkb.json
runuser -u erf -- sh -c 'echo "{\"app\":\"checkb\",\"enabled\":true}" > /run/erf/requests/checkb.json'
until_true grep -qsE '"(applied|failed|reverted)"' /var/lib/erf/apply/checkb.json; settled
[ "$(status checkb state)" = applied ] || fail "checkb: $(status checkb reason)"
b exec checkb-web-1 sh -c "echo kept by b > /data/x"; sync
# in_limit <subvolume id>: whether it counts for checka.
in_limit() { btrfs qgroup show -p --raw /data | grep -Eq "^0/$1 .* 1/$(id -u erf-checka)( |$)"; }
d checka exec checka-web-1 dd if=/dev/urandom of=/data/big bs=1M count=20 2>/dev/null; sync
before=$(btrfs inspect-internal rootid /data/apps/checka); in_limit $before || fail "its data does not count for checka"

started=$(b inspect -f '{{.State.StartedAt}}' checkb-web-1)
note; go bad
until_true changed
b exec checkb-web-1 sh -c "echo during > /data/during"
has_old_data "checka: the app keeps crashing"; aside
[ "$(b exec checkb-web-1 cat /data/during)" = during ] || fail "checkb lost what was written during the update"
[ "$(b inspect -f '{{.State.StartedAt}}' checkb-web-1)" = "$started" ] || fail "checkb was restarted"
[ "$(status $id 'dataFrom | keys | join(" ")')" = checka ] || fail "says that the data went back of: $(status $id dataFrom)"
ok "an app that changes its data and then fails: back with its data, and the other app is not touched"
aside=$(ls -d /data/.backup/replaced/checka-*); [ "$(btrfs inspect-internal rootid $aside)" = $before ] || fail "something else was kept aside"
! in_limit $before || fail "what is kept aside counts for the app"
in_limit $(btrfs inspect-internal rootid /data/apps/checka) || fail "the data does not count for checka any more"
mv $aside /data/.backup/replaced/checka-$(($(date +%s) - 8 * 86400)); systemctl restart erf-backup-undo
! ls -d /data/.backup/replaced/checka-* >/dev/null 2>&1 || fail "still kept after a week"
in_limit $before || fail "what the app still has of that does not count for it"
ok "what is kept aside does not count for the app; after a week it is gone, and what the app still has of it counts again"

impatient; note; go bad
until_true jq -e .undoing /var/lib/erf/inflight.json >/dev/null 2>&1
# The old version's dashboard doesn't start either, so the undo is tried again while its apps already run.
broken=/run/systemd/system/erf-dashboard.service.d
mkdir -p $broken; printf '%s\n' '[Service]' ExecStart= ExecStart=/run/current-system/sw/bin/false > $broken/check.conf
systemctl daemon-reload; systemctl stop erf-dashboard
stuck() { jq -e .undoing.isStuck /var/lib/erf/inflight.json >/dev/null 2>&1; }
back() { [ "$(cat /etc/check-version)" = old ] && [ "$(d checka exec checka-web-1 cat /data/x 2>/dev/null)" = kept ]; }
until_true back
d checka exec checka-web-1 sh -c "echo since > /data/since"
until_true stuck
rm -r $broken; patient
has_old_data "checka: the app keeps crashing"; aside
[ "$(d checka exec checka-web-1 cat /data/since)" = since ] || fail "lost what was written after the version from before was back"
ok "an undo that is tried again while the old version runs: keeps what was written since"

note; go good; ended applied; changed || fail "good did not change the data"
[ "$(cat /data/.backup/before-update/$id/checka/data/x)" = kept ] || fail "no copy of the data from before the update"
[ "$(ls /data/.backup/before-update/$id)" = checka ] || fail "copies of $(ls /data/.backup/before-update/$id)"
ok "one that works, with the same image but another command: a copy stays, only of that app"
C=/data/.backup/before-update; good=$id
go old; ended applied; d checka exec checka-web-1 sh -c "echo kept > /data/x"; runs old
[ -e $C/$good/checka ] && [ -e $C/$id/checka ] || fail "the next update took the copies of the one before"
older=update-$(($(date +%s) - 8 * 86400)); mv $C/$good $C/$older; mv $C/$good.json $C/$older.json
mkdir $C/update-1; btrfs subvolume create $C/update-1/checka >/dev/null
systemctl start erf-apply
! ls -d $C/$older* $C/update-1 >/dev/null 2>&1 && [ -e $C/$id/checka ] && [ -e $C/$id.json ] || fail "copies are $(ls $C | xargs)"
ok "copies go after a week, also those that a power cut left"
note; fallocate -l $(($(stat -f -c %a*%S /data) - 3 * 1024 ** 3)) /data/check-full; sync
go bad; has_old_data "checka: the app keeps crashing"; aside
[ -z "$(ls $C)" ] || fail "older copies stay on a full disk: $(ls $C)"
rm /data/check-full; sync
ok "a disk that is almost full: older copies go, and an update can still be undone"
EOF

  # Until when to wait, and how much longer.
  short=("copied 0" "replaced 0")
  moments "stopped 0" "copied 0" "switching 3" "undoing 0" "replaced 0" "switched_back 0" "switched_back 4"
  for moment in "${moments[@]}"; do
    read -r when seconds <<<"$moment"
    vars="when=$when seconds=$seconds moment='$moment'"
    { echo "$vars"; cat <<'EOF'; } | { box || true; } | cut_power_on_cue
committed() { [ "$(git log -1 --format=%s)" = "box: erf bad" ]; }
stopped() { committed && ! systemctl is-active -q user@$(id -u erf-checka); }
copied() { jq -e .copies /var/lib/erf/inflight.json >/dev/null 2>&1; }
switching() { systemctl is-active -q erf-switch; }
undoing() { [[ $(git log -1 --format=%s) = Revert* ]] && jq -e .undoing /var/lib/erf/inflight.json >/dev/null 2>&1; }
replaced() { ls -d /data/.backup/replaced/checka-* >/dev/null 2>&1; }
switched_back() { undoing && [ "$(cat /etc/check-version)" = old ]; }
note; go bad
until $when; do sleep 0.02; done
sleep $seconds
echo cue; sleep 60
EOF
    { echo "$vars"; cat <<'EOF'; } | box
settled
interrupted=$(grep -c "resuming an interrupted apply" < <(journalctl -b -u erf-apply -o cat) || true)
has_old_data "checka: the app keeps crashing"
[ $when = stopped ] || aside
[ $interrupted = 1 ] || fail "the power cut did not interrupt anything"
ok "power cut ($moment): the version from before with its data"
EOF
  done

  box <<'EOF'
note; go noengine
has_old_data "checka: the app needs to be downloaded again; stop it, then start it"
ok "one whose Docker doesn't start, so that the containers can't be removed: the same"
restarted; note; go badkernel
EOF
  finished
  box <<'EOF'
has_old_data "checka: the app keeps crashing"; aside; on_kernel old 2
ok "one that fails after the restart for its kernel: the same"
EOF
  if [[ $target != lima:* ]]; then
    box <<'EOF'
note; go nokernel
until_true test -e /var/lib/erf/inflight.json
EOF
    finished
    box <<'EOF'
until_true judged; systemctl start erf-apply
has_old_data "the box didn't start with this version"; aside
ok "one that can't start with its kernel, so that the box goes back by itself: the same"
EOF
  fi
  if [[ $target != lima:* ]]; then
    box <<'EOF'
system > /root/check-before
note; go later; ended applied; until_true changed; echo $id > /root/check-id
d checka exec checka-web-1 sh -c "echo since > /data/since"; sync
EOF
    goes_back 240
    box <<'EOF'
until_true judged; systemctl start erf-apply
has_old_data "the box didn't start with this version"; aside
[ "$(cat /data/.backup/replaced/checka-*/data/since)" = since ] || fail "what was written after the update is not kept aside"
[ "$(tail -n 1 /data/.backup/replaced/checka-*/data/starts)" = later ] || fail "the old version ran on the data of the new one"
[ "$(status $id dataFrom.checka)" -lt "$(status $id time)" ] || fail "does not say that the data went back"
[ ! -e /data/.backup/before-update/$(cat /root/check-id).json ] || fail "the copies are still there"
[ ! -e /run/erf-held ] || fail "still holds apps"
ok "one that worked until the box started again: goes back with its data, and the old app never saw that of the new one"
EOF
    box <<'EOF'
system > /root/check-before
note; go later; ended applied; first=$id
go latest; ended applied; until_true grep -qx latest /data/apps/checka/data/starts
[ -e /data/.backup/before-update/$id/checka ] || fail "no copy from before the second update"
btrfs subvolume delete /data/.backup/before-update/$first/checka >/dev/null
d checka exec checka-web-1 sh -c "echo since > /data/since"; sync
EOF
    goes_back 240
    box <<'EOF'
until_true judged; systemctl start erf-apply; ended reverted "the box didn't start with this version"
[ "$(cat /etc/check-version)" = old ] || fail "runs $(cat /etc/check-version), not old"
until_true has_image; until_true answers
[ "$(d checka exec checka-web-1 cat /data/since)" = since ] && ! ls -d /data/.backup/replaced/checka-* >/dev/null 2>&1 || fail "has the data of the version in between"
[ -z "$(status $id dataFrom)" ] || fail "says that the data went back: $(status $id dataFrom)"
ok "back over two updates, without the copy from before the first: the data stays as it is"
d checka exec checka-web-1 sh -c "echo kept > /data/x"
EOF
  fi
  box <<'EOF'
jq 'del(.apps.checkb)' /etc/nixos/state.json > /tmp/state.json; cp /tmp/state.json /etc/nixos/state.json
git commit -qam "box: drop checkb"
go one; ended applied; runs one
EOF
fi

if wants restart; then
  box <<'EOF'
kernel='boot.kernelPackages = lib.mkForce pkgs.linuxPackages_latest;'
make kernel older "$kernel"; pack kernel
# Its app takes a while: time to get into the box before erf-apply goes on after the restart.
make slow older "$kernel"
sed -i "s|command: .*|command: [\"sh\", \"-c\", \"sleep 30; exec httpd -f -p 9991 -h /etc\"]|; s|interval: 2s|interval: 2s, start_period: 60s|" /tmp/erf-slow/apps/checka/compose.yml
pack slow
# Works until the box runs the new kernel.
# After the restart its own erf-apply waits for the app; see impatient.
make kernelnoapp older "$kernel systemd.services.erf-apply.environment.ERF_PATIENCE = \"0.33\";"
sed -i "s#\"CMD\", \"wget\", .*\]#\"CMD-SHELL\", \"uname -r | grep -qx $(uname -r)\"]#" /tmp/erf-kernelnoapp/apps/checka/compose.yml
grep -q "uname -r" /tmp/erf-kernelnoapp/apps/checka/compose.yml || fail "kernelnoapp has nothing wrong with it"
pack kernelnoapp
[ "$(cat /etc/check-version)" = one ] || { go one; ended applied; }
runs one; uname -r > /root/check-kernel; restarted
go two; ended applied; runs two
go one; ended applied; runs one
on_kernel old 0
ok "the same kernel: no restart"

# As `erf-backup restore` does, which ends with an app change.
systemd-run -q --unit=check-restore --collect flock /run/erf-restore.lock $(command -v sleep) infinity
restoring() { ! flock -n /run/erf-restore.lock true; }
until_true restoring
rm -f /var/lib/erf/apply/checkrestore.json
ask_update two "$(url two)" "$(cat $made/two.hash)"
runuser -u erf -- sh -c 'echo "{\"app\":\"checka\",\"running\":true}" > /run/erf/requests/checkrestore.json'
until_true grep -qs '"applied"' /var/lib/erf/apply/checkrestore.json; sleep 6
[ -e /var/lib/erf/update ] && runs one || fail "an update did not wait for a restore"
systemctl stop check-restore
ended applied; runs two
ok "an update waits for a restore, an app change does not"
go one; ended applied; runs one

systemctl stop erf-apply.path; rm -f /var/lib/erf/apply/checkwaiting.json
runuser -u erf -- sh -c 'echo "{\"app\":\"backup:checkwaiting\",\"place\":{\"disk\":\"none\"}}" > /run/erf/requests/checkwaiting.json'
go kernel
systemctl start erf-apply.path
EOF
  finished
  box <<'EOF'
ended applied; until_true grep -qs '"applied"' /var/lib/erf/apply/checkwaiting.json; settled
[ "$(jq -r .backup.places.checkwaiting.disk /etc/nixos/state.json)" = none ] || fail "lost a change that was waiting"
runs kernel; on_kernel new 1
ok "another kernel: restarted into it, and then made the change that was waiting"
go one
EOF
  finished
  box <<'EOF'
ended applied; runs one; on_kernel old 1
ok "and back"
go kernelnoapp
EOF
  finished
  box <<'EOF'
ended reverted "checka: the app keeps crashing"; runs one; on_kernel old 2
ok "an app that doesn't work with the new kernel: undone, with a second restart"
# As when someone chooses the old system in the start menu.
# The newest line of it: an older one leaves the menu with the update.
entry=$(entry_of $(system))
go kernel
until_true test -e /var/lib/erf/inflight.json
bootctl set-oneshot "${entry%%+*}.conf"
EOF
  finished
  box <<'EOF'
ended reverted "the box didn't start with this version"; runs one; on_kernel old 1
ok "the old system started instead: undone"
EOF

  short=(started)
  moments restarting started done
  for moment in "${moments[@]}"; do
    { echo "moment=$moment"; cat <<'EOF'; } | box
if [ $moment = restarting ]; then
  # Or the power goes out too late. A mask: /etc goes before what `systemctl mask --runtime` makes.
  mkdir -p /run/systemd/system.control; ln -s /dev/null /run/systemd/system.control/reboot.target; systemctl daemon-reload
fi
go slow
EOF
    before=$(boot_id)
    if [ $moment != restarting ]; then until id=$(soon boot_id) && [ "$id" != "$before" ]; do sleep 1; done; fi
    { echo "moment=$moment"; cat <<'EOF'; } | { box || true; } | cut_power_on_cue
job() { jq -e "$1" /var/lib/erf/inflight.json >/dev/null 2>&1; }
restarting() { job ".restarting.boot == \"$(cat /proc/sys/kernel/random/boot_id)\""; }
started() { job ".restarting and .attempt == 1"; }
if [ $moment = done ]; then settled; else until_true $moment; fi
# It takes less than a second.
[ $moment != started ] || { systemctl kill -s STOP erf-apply; job .restarting || fail "it was over before the power cut"; }
echo cue; sleep 60
EOF
    finished
    { echo "moment=$moment"; cat <<'EOF'; } | box
interrupted=$(grep -c "resuming an interrupted apply" < <(journalctl -b -u erf-apply -o cat) || true)
ended applied; runs slow; on_kernel new
[ $moment != started ] || [ $interrupted = 1 ] || fail "the power cut did not interrupt anything"
ok "power cut ($moment): runs the new version on its kernel"
go one
EOF
    finished
  done
fi

if wants menu; then
  lib+=$(cat <<'EOF'

# way_back <system>: the menu has that one from before an update, once, and /boot no kernels that no entry needs.
way_back() {
  local entries; entries=$(grep -l "^title .*\[before-update\]" /boot/loader/entries/*.conf) || fail "the menu has no system from before the update"
  [ "$(cat $entries | grep -o "init=[^ ]*")" = "init=$1/init" ] || fail "the menu has another system from before the update"
  [[ $entries != *+* ]] || fail "power cuts can use up the way back"
  [ "$(cd /boot; ls -d EFI/nixos/*.efi)" = "$(sed -nE 's#^(linux|initrd) /##p' /boot/loader/entries/*.conf | sort -u)" ] || fail "/boot has other kernels than the menu"
}
EOF
)$'\n'
  box <<'EOF'
make menu older 'boot.kernelPackages = lib.mkForce pkgs.linuxPackages_latest;'; pack menu
[ "$(cat /etc/check-version)" = one ] || { go one; ended applied; }
EOF
  # Only a version that has started loses its count.
  reboot_box
  box <<'EOF'
until_true judged; runs one; uname -r > /root/check-kernel; restarted; system > /root/check-before
go menu
EOF
  finished
  box <<'EOF'
ended applied; runs menu; on_kernel new 1
go noapp; ended reverted "checka: the app keeps crashing"; runs menu
# One more than the menu has of the others: see dev/test-vm.nix.
change_apps 4
before=$(cat /root/check-before)
way_back $before
ok "after an update, one that was undone and more changes to apps than the menu keeps: it has the system from before the update"
bootctl set-oneshot "$(basename "$(grep -l "init=$before/" /boot/loader/entries/*.conf)")"
EOF
  reboot_box
  box <<'EOF'
[ "$(system)" = "$(cat /root/check-before)" ] || fail "started another system"
[ "$(cat /etc/check-version)" = one ] || fail "runs $(cat /etc/check-version), not one"
on_kernel old 1
until_true answers
curl -sf -o /dev/null --retry 5 --retry-all-errors --unix-socket /run/erf-dashboard/admin.sock localhost/api/apps || fail "no dashboard"
ok "and that starts"
# As the clean-up does after a month.
nix-env -p /nix/var/nix/profiles/system --delete-generations old
go noapp; ended reverted "checka: the app keeps crashing"
[ "$(system)" = "$(cat /root/check-before)" ] || fail "the undo went to another system"
ok "from there, an update that is undone goes back to it"
go one; ended applied; runs one; system > /root/check-before
EOF
  reboot_box
  box <<'EOF'
until_true judged; go two; ended applied; runs two
change_apps 1; way_back $(cat /root/check-before)
ok "after other updates: the system from before the last one, and no longer the first"
EOF
fi

if wants starts && [[ $target != lima:* ]]; then
  box <<'EOF'
make nostart older 'boot.kernelParams = [ "rdinit=/nope" ];'; pack nostart
# Works until the box starts with it.
# The same with an app that only this version has.
make newapp older 'boot.kernelParams = [ "rdinit=/nope" ];'
cp -r /tmp/erf-newapp/apps/checka /tmp/erf-newapp/apps/checkb; sed -i 's/checka/checkb/; s/9991/9992/g' /tmp/erf-newapp/apps/checkb/{app.toml,compose.yml}; pack newapp
[ "$(cat /etc/check-version)" = one ] || { go one; ended applied; }
runs one
# Someone's own app without an exact image: the box writes that down after the switch, so git is ahead of what runs.
cd /etc/nixos; mkdir -p apps/checkown; image busybox > /dev/null
printf '%s\n' 'manifestVersion = 1' 'version = "1.0-1"' 'uid = 50001' 'name = "checkown"' 'ports.web.port = 9993' > apps/checkown/app.toml
printf '%s\n' 'services:' '  web:' '    image: localhost:5999/check/busybox:1' '    command: [httpd, -f, -p, "9993", -h, /etc]' '    ports: ["9993:9993"]' '    volumes: ["./data:/data"]' > apps/checkown/compose.yml
jq '.apps.checkown.enabled = true' state.json > /tmp/state.json; cp /tmp/state.json state.json
git add -A; git commit -qm "box: an own app"
nixos-rebuild switch --flake /etc/nixos#box > /tmp/switch.log 2>&1 || true
systemctl start erf-apply; until_true own_answers
[ "$(git log -1 --format=%s)" = "box: the exact images of checkown" ] || fail "did not write down the image: $(git log -3 --format=%s)"
[ "$(system)" != "$(built)" ] || fail "git is not ahead of what runs, so this proves nothing"
d checkown exec checkown-web-1 sh -c "echo before > /data/x"; system > /root/check-before
go nostart; ended applied; runs nostart; until_true own_answers
d checkown exec checkown-web-1 sh -c "echo after > /data/x"
change_apps 1; jq -r .backup.places.checkmenu.disk /etc/nixos/state.json > /root/check-change
system > /root/check-bad; sync
EOF
  goes_back 240
  box <<'EOF'
went_back "the box didn't start with this version"
counted $(cat /root/check-bad) 0-3
[ "$(jq -r .backup.places.checkmenu.disk /etc/nixos/state.json)" = "$(cat /root/check-change)" ] || fail "lost what changed after the update"
[ "$(git log -1 --format=%s%b)" = "Revert \"box: erf nostart\"the box didn't start with this version" ] || fail "the commit says $(git log -1 --format=%B)"
until_true own_answers; [ "$(cat /data/apps/checkown/data/x)" = before ] || fail "the own app has the data of the version that can't start"
ok "a version that can't start: after three tries the box runs the one from before, with what changed in apps since"
system > /root/check-before
go nostart; ended applied; runs nostart; counted $(system) 3
ok "the same version again, because someone asks: installed, and its starts count again"
go newapp; ended applied; runs newapp
rm -f /var/lib/erf/apply/checknew.json
runuser -u erf -- sh -c 'echo "{\"app\":\"checkb\",\"enabled\":true}" > /run/erf/requests/checknew.json'
until_true grep -qsE '"(applied|failed|reverted)"' /var/lib/erf/apply/checknew.json; settled
[ "$(status checknew state)" = applied ] || fail "checkb: $(status checknew reason)"
# As many as the menu keeps: see dev/test-vm.nix.
change_apps 3
grep -q "init=$(cat /root/check-before)/" /boot/loader/entries/*.conf || fail "the start menu lost the last version that did start"
EOF
  goes_back 1800
  box <<'EOF'
went_back "the box didn't start with this version. What was changed in apps after that update is undone too: it didn't work with the version from before"
[ "$(jq .apps.checkb /etc/nixos/state.json)" = null ] || fail "git still has an app that this version doesn't know"
ok "two versions in a row that can't start, then more changes than the menu keeps, with one that the version from before can't have: it runs without them, and says so"
EOF
fi

if wants stuck && [[ $target != lima:* ]]; then
  box <<'EOF'
# With another kernel, for which the box restarts at once.
make kernelnostart older 'boot.kernelPackages = lib.mkForce pkgs.linuxPackages_latest; boot.kernelParams = [ "rdinit=/nope" ];'; pack kernelnostart
make nodashstart older 'boot.kernelParams = [ "check.nodashboard" ]; systemd.services.erf-dashboard.unitConfig.ConditionKernelCommandLine = "!check.nodashboard";
  systemd.services.erf-started.environment.LIMIT = lib.mkForce "20";'; pack nodashstart
[ "$(cat /etc/check-version)" = one ] || { go one; ended applied; }
runs one
go kernelnostart
until_true test -e /var/lib/erf/inflight.json
EOF
  finished
  box <<'EOF'
went_back "the box didn't start with this version"
ok "a version for which the box restarts right away, and that can't start: the same"

sed -i 's/boot.kernelParams = \[/& "rdinit=\/nope"/' /etc/nixos/host.nix
git commit -qam "box: deploy"
profile=/nix/var/nix/profiles/system
nix-env -p $profile --set $(nix build --no-link --print-out-paths "git+file:///etc/nixos#nixosConfigurations.box.config.system.build.toplevel" 2>/dev/null)
system > /root/check-before; git rev-parse HEAD > /root/check-head
$profile/bin/switch-to-configuration boot >/dev/null 2>&1; readlink -f $profile > /root/check-bad; sync
EOF
  goes_back 240
  box <<'EOF'
until_true judged; systemctl start erf-apply; ended reverted "the box didn't start with this version"
before=$(status $id time); sleep 1; systemctl start erf-apply; [ "$(status $id time)" = "$before" ] || fail "says it again and again"
[ "$(git rev-parse HEAD)" = "$(cat /root/check-head)" ] && git diff --quiet HEAD || fail "touched what the admin committed"
[ "$(system)" = "$(cat /root/check-before)" ] && [ "$(readlink -f /nix/var/nix/profiles/system)" = "$(cat /root/check-bad)" ] || fail "changed the system"
ok "something else than an update that can't start: only says so"
git revert --no-edit HEAD >/dev/null
nix-env -p /nix/var/nix/profiles/system --set $(system); $(system)/bin/switch-to-configuration boot >/dev/null 2>&1
go nodashstart; ended applied; runs nodashstart
system > /root/check-bad; sync
EOF
  goes_back 240
  box <<'EOF'
went_back "the box didn't start with this version: the dashboard does not answer"
[ ! -e /var/lib/erf/failed-start.json ] || fail "it can say the same about another start"
ok "a version whose dashboard doesn't answer after a restart: the same, and it says why"

old=$(system)
# As a line looks to NixOS once `nix store optimise` changed the date of its system.
for line in $(grep -l "init=$old/" /boot/loader/entries/*.conf); do printf '\n# check\n' >> $line; done
go two; ended applied; runs two; counted $(system) 3
! grep -q "^# check" /boot/loader/entries/*.conf || fail "NixOS did not write the old lines again"
! grep -q "init=$old/" /boot/loader/entries/*+*.conf || fail "power cuts can use up $old"
ok "lines of the old version that NixOS writes again: still without a count"
change_apps 1; counted $(system) 3
ok "an app change before the first start of a version: that start still counts"
EOF
  reboot_box
  box <<'EOF'
until_true judged; uncounted $(system)
change_apps 1; uncounted $(system)
go noapp; ended reverted "checka: the app keeps crashing"; uncounted $(system)
ok "after a good start: nothing counts any more, also after an app change and an update that was undone"
system > /root/check-before; sync
EOF
  for _ in 1 2 3; do
    case $target in
      # Before the start can count as good.
      lab:*) lab systemctl kill -s KILL "erf-test-$target_name"; sleep 7 ;;
      *) cut_power ;;
    esac
  done
  wait_for_box
  box <<'EOF'
[ "$(system)" = "$(cat /root/check-before)" ] || fail "three power cuts, and the box runs another system"
ok "three power cuts during the start: the box still runs the same"
EOF
fi
echo PASS
