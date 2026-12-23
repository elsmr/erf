#!/usr/bin/env bash
# Drives app changes through erf-apply in the test box as the unprivileged `erf` user: install, stop, start, invalid
# requests, broken apps, a broken platform, and an apply killed or powered off halfway. Restarts the VM and cuts its
# power several times, unless given `--no-reboot`.
set -euo pipefail
no_reboot=${1:-}
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/checks/target.sh"

lib='
set -euo pipefail
PATH=$PATH:$(nix build --no-link --print-out-paths nixpkgs#jq.bin)/bin
fail() { echo "FAIL: $1"; journalctl -u erf-apply -n 40 --no-pager -o cat; exit 1; }
git() { command git -C /etc/nixos -c user.name=erf -c user.email=erf@localhost "$@"; }
as_erf() { runuser -u erf -- "$@"; }
# request <id> <json>
request() {
  as_erf sh -c "printf %s \"\$2\" > /run/erf/requests/.\$1.tmp && mv /run/erf/requests/.\$1.tmp /run/erf/requests/\$1.json" - "$1" "$2"
}
status() { jq -r ".$2 // empty" /var/lib/erf/apply/$1.json 2>/dev/null || true; }
# await <id> <state>
await() {
  for _ in $(seq 1200); do
    case $(status $1 state) in ""|applying) sleep 1 ;; *) break ;; esac
  done
  [ "$(status $1 state)" = "$2" ] || fail "request $1 is \"$(status $1 state)\" ($(status $1 reason)), expected $2"
  echo "ok: $1 $2 $(status $1 reason)"
}
# state.json = HEAD = running system = boot default
agree() {
  while [ -e /var/lib/erf/inflight.json ]; do sleep 1; done
  git diff --quiet HEAD -- state.json || fail "state.json differs from HEAD"
  want=$(nix build --no-link --print-out-paths "git+file:///etc/nixos?rev=$(git rev-parse HEAD)#nixosConfigurations.box.config.system.build.toplevel" 2>/dev/null)
  [ "$(readlink -f /run/current-system)" = "$want" ] || fail "running system is not HEAD"
  [ "$(readlink -f /nix/var/nix/profiles/system)" = "$want" ] || fail "system profile is not HEAD"
}
active() { systemctl is-active -q erf-app-$1.target; }
answers() { curl -so /dev/null -f localhost:9117; }
image=$(sed -n "s/.* image = \"\(.*\)\";/\1/p" /var/lib/erf-src/apps/jackett/compose.nix)
pruned() { for _ in $(seq 300); do podman image exists $image || return 0; sleep 0.2; done; fail "removing jackett kept its image"; }
gone() { systemctl stop podman-jackett; podman rmi -f $image >/dev/null; }
healed() {
  for _ in $(seq 300); do answers && return; sleep 1; done
  fail "jackett did not get its image back: $(status download-jackett reason)"
}
subjects() { git log -n $1 --format=%s; }
in_switch() { for _ in $(seq 3000); do systemctl is-active -q erf-switch && return; sleep 0.2; done; fail "no switch started"; }
platform() { nix flake update erf --flake /etc/nixos 2>/dev/null; git commit -qam "box: $1"; { nixos-rebuild switch --flake /etc/nixos#box 2>&1 || true; } | tail -n 1 | cut -c1-120; }
'
box() { on_box bash -c "$lib$(cat)"; }
reset() {
  box <<'EOF'
for _ in $(seq 600); do [ -e /var/lib/erf/inflight.json ] || break; sleep 1; done
cd /etc/nixos
jq "del(.apps.checkcrash, .apps.checkdeaf, .apps.checkplatform, .apps.checkprivate) | .apps.jackett = { enabled: false }" state.json > /tmp/state.json
cp /tmp/state.json state.json
git diff --quiet || git commit -qam "box: reset for checks/09"
systemctl stop erf-check-registry erf-check-dashboard 2>/dev/null || true
rm -rf /var/lib/erf/apply/*.json /tmp/erf-registry /etc/containers/registries.conf.d/erf-check.conf /var/lib/erf/secrets/check
EOF
  # It replaces the box's copy of the platform, which drops the throwaway apps.
  out=$("$repo/checks/01-skeleton.sh") || { echo "$out"; return 1; }
}
# The power cuts and downloads below fill the dev box's disk, which only shrinks on the Mac when trimmed.
cleanup() {
  box <<'EOF'
nix-env -p /nix/var/nix/profiles/system --delete-generations +3
# Or the boot menu keeps entries of systems that are gone.
/run/current-system/bin/switch-to-configuration boot
systemctl start podman-prune
nix-collect-garbage 2>&1 | tail -n 1
journalctl -q --vacuum-size=100M
fstrim -av
EOF
}
reset
trap 'reset; cleanup' EXIT

box <<'EOF'
request install '{"app":"jackett","enabled":true,"running":true}'
await install applied
answers || fail "jackett does not answer"
[ "$(subjects 1)" = "jackett: enabled=true, running=true (by erf)" ] || fail "commit is \"$(subjects 1)\""
agree
request stop '{"app":"jackett","running":false}'
await stop applied
! active jackett || fail "jackett still active after stop"
agree
EOF

if [ "$no_reboot" != --no-reboot ]; then
  reboot_box
fi
box <<'EOF'
systemctl is-system-running --wait >/dev/null || true
! active jackett || fail "stopped jackett came back"
agree
request start '{"app":"jackett","running":true}'
await start applied
answers || fail "jackett does not answer after start"
agree

before=$(systemctl show -p InvocationID --value podman-jackett)
as_erf systemctl --no-ask-password try-restart erf-app-jackett.target || fail "erf may not restart an app"
[ "$(systemctl show -p InvocationID --value podman-jackett)" != "$before" ] || fail "try-restart did not restart jackett"
for denied in "restart erf-app-jackett.target" "stop erf-app-jackett.target" "try-restart erf-dashboard.service" "start erf-apply.service"; do
  ! as_erf systemctl --no-ask-password $denied 2>/dev/null || fail "erf may $denied"
done
! as_erf touch /etc/nixos/state.json 2>/dev/null || fail "erf may write /etc/nixos"
echo "ok: erf may only try-restart apps"

before=$(git rev-parse HEAD)
request bad1 '{"app":"nope","enabled":true}'
request bad2 '{"app":"jackett","enabled":true,"image":"x"}'
request bad3 '{"app":"jackett","enabled":"yes"}'
request bad4 '{"app":'
as_erf ln -s /etc/shadow /run/erf/requests/bad5.json
for id in bad1 bad2 bad3 bad4 bad5; do await $id rejected; done
[ "$(git rev-parse HEAD)" = "$before" ] || fail "an invalid request was committed"
for _ in $(seq 10); do [ -z "$(ls -A /run/erf/requests)" ] && break; sleep 1; done
[ -z "$(ls -A /run/erf/requests)" ] || fail "spool not emptied"
# More starts than systemd's default limit allows in 10 s, which would stop the path unit for good.
for i in $(seq 10); do request quick$i '{}'; await quick$i rejected >/dev/null; done
request after-quick '{"app":"jackett","running":true}'
await after-quick applied
agree
EOF

box <<'EOF'
# app <id> <port> <command> [extra attributes]
app() {
  dir=/var/lib/erf-src/apps/$1; mkdir -p $dir
  cp /var/lib/erf-src/apps/jackett/icon.png $dir/
  echo "{ lib, ... }: {
    virtualisation.oci-containers.containers.$1 = { image = \"unused\"; user = \"$((30000 + $2)):$((30000 + $2))\"; cmd = [ $3 ]; };
    systemd.services.podman-$1.serviceConfig.Restart = lib.mkOverride 90 \"always\";
  }" > $dir/compose.nix
  echo "{ meta = { name = \"$1\"; description = \"\"; icon = ./icon.png; port = $2; }; compose = ./compose.nix;
    images = { pkgs, ... }: { $1 = pkgs.dockerTools.buildLayeredImage { name = \"erf-check\"; contents = [ pkgs.busybox ]; }; }; ${4:-} }" > $dir/default.nix
}
app checkcrash 9993 '"false"'
app checkdeaf 9995 '"sleep" "infinity"'
app checkplatform 9994 '"false"' "module = { lib, ... }: { systemd.services.erf-dashboard.serviceConfig.ExecStart = lib.mkForce \"/run/current-system/sw/bin/false\"; };"

# An app that is already broken blocks neither a stop nor an install of another one.
jq '.apps.checkcrash = { enabled: true }' /etc/nixos/state.json > /tmp/state.json; cp /tmp/state.json /etc/nixos/state.json
platform "add check apps, checkcrash broken"
request remove '{"app":"jackett","enabled":false}'
await remove applied
! systemctl cat erf-app-jackett.target >/dev/null 2>&1 || fail "removed jackett still has units"
[ -d /data/apps/jackett/config ] || fail "removing jackett deleted its data"
pruned
request reinstall '{"app":"jackett","enabled":true}'
await reinstall applied
agree

request uncrash '{"app":"checkcrash","enabled":false}'
request unjackett '{"app":"jackett","enabled":false}'
await uncrash applied; await unjackett applied
agree

# One batch, two broken apps: only those are reverted.
systemctl stop erf-apply.path
request crash '{"app":"checkcrash","enabled":true}'
request deaf '{"app":"checkdeaf","enabled":true}'
request good '{"app":"jackett","enabled":true}'
systemctl start erf-apply.path
await crash reverted; await deaf reverted; await good applied
[ "$(status crash reason)" = "the app keeps crashing" ] || fail "wrong reason: $(status crash reason)"
[ "$(status deaf reason)" = "the app started but doesn't respond" ] || fail "wrong reason: $(status deaf reason)"
[ "$(subjects 5)" = 'Revert "checkdeaf: enabled=true (by erf)"
Revert "checkcrash: enabled=true (by erf)"
jackett: enabled=true (by erf)
checkdeaf: enabled=true (by erf)
checkcrash: enabled=true (by erf)' ] || fail "history is: $(subjects 5)"
[ "$(jq -c .apps.checkcrash /etc/nixos/state.json)" = '{"enabled":false}' ] || fail "checkcrash not reverted in state.json"
answers || fail "jackett was reverted along with the broken apps"
agree

system=$(readlink -f /run/current-system)
request platform '{"app":"checkplatform","enabled":true}'
await platform reverted
[ "$(status platform reason)" = "the dashboard stopped answering" ] || fail "wrong reason: $(status platform reason)"
[ "$(readlink -f /run/current-system)" = "$system" ] || fail "not back on the previous system"
curl -sf -o /dev/null --retry 5 --retry-all-errors --unix-socket /run/erf-dashboard/admin.sock localhost/api/apps || fail "dashboard still down after rollback"
agree

# While a deploy is being tried out, a failed change goes back to what boots, not to the trial.
trial=$(nix build --impure --no-link --print-out-paths --expr '((builtins.getFlake "git+file:///etc/nixos").nixosConfigurations.box.extendModules {
  modules = [ { environment.etc.check-trial.text = "x"; } ]; }).config.system.build.toplevel' 2>/dev/null)
$trial/bin/switch-to-configuration test 2>/dev/null
[ -e /etc/check-trial ] || fail "the trial does not run"
request trial '{"app":"checkplatform","enabled":true}'
await trial reverted
[ ! -e /etc/check-trial ] || fail "the trial still runs"
agree

# A rollback that fails is said to have failed, and tried again until it works.
request stuck '{"app":"checkplatform","enabled":true}'
in_switch
while systemctl is-active -q erf-switch; do sleep 0.2; done
exec 9>/run/nixos/switch-to-configuration.lock; flock 9
await stuck failed
grep -q "switch the box off and on again" <<<"$(status stuck reason)" || fail "wrong reason: $(status stuck reason)"
# This change broke the dashboard itself, so ask a second one from the previous system.
read -r bun flag api _ site < <(sed -n "s/^ExecStart=//p" $system/etc/systemd/system/erf-dashboard.service)
systemd-run -q --collect --unit erf-check-dashboard --uid erf -p RuntimeDirectory=erf-check -p StateDirectory=erf/check $bun $flag $api 8099 $site
stuck() { curl -s --retry 5 --retry-all-errors --unix-socket /run/erf-check/admin.sock localhost/api/apps | jq .stuck; }
[ "$(stuck)" = true ] || fail "the dashboard does not say that the box is stuck"
[ -e /var/lib/erf/inflight.json ] || fail "gave up on the rollback"
exec 9>&-
for _ in $(seq 240); do [ "$(status stuck state)" = reverted ] && break; sleep 1; done
await stuck reverted
[ "$(readlink -f /run/current-system)" = "$system" ] || fail "not back on the previous system after all"
[ "$(stuck)" = false ] || fail "the dashboard still says that the box is stuck"
systemctl stop erf-check-dashboard; rm -r /var/lib/erf/check
agree

# An image that does not exist: noticed before anything changes.
request drop '{"app":"jackett","enabled":false}'
await drop applied
sed -i -E 's/sha256:[0-9a-f]{64}/sha256:'"$(printf '0%.0s' $(seq 64))"'/' /var/lib/erf-src/apps/jackett/compose.nix
platform "jackett with a digest that does not exist"
before=$(git rev-parse HEAD)
request noimage '{"app":"jackett","enabled":true}'
await noimage reverted
[ "$(git rev-parse HEAD)" = "$before" ] || fail "committed an app that could not be downloaded"
[ "$(status noimage reason)" = "couldn't download the app" ] || fail "wrong reason: $(status noimage reason)"
grep -qi "manifest\|initializing source" <<<"$(status noimage log)" || fail "log does not show the pull error: $(status noimage log)"
agree

# An image behind a sign-in, on a registry that wants one.
mkdir -p /tmp/erf-registry
$(nix build --no-link --print-out-paths nixpkgs#apacheHttpd^out)/bin/htpasswd -nbB erf right > /tmp/erf-registry/htpasswd
cat > /tmp/erf-registry/config.yml <<YML
version: 0.1
storage: { filesystem: { rootdirectory: /tmp/erf-registry/data } }
http: { addr: "127.0.0.1:5999" }
auth: { htpasswd: { realm: erf, path: /tmp/erf-registry/htpasswd } }
YML
systemd-run -q --collect --unit erf-check-registry $(nix build --no-link --print-out-paths nixpkgs#distribution)/bin/registry serve /tmp/erf-registry/config.yml
printf '[[registry]]\nlocation = "localhost:5999"\ninsecure = true\n' > /etc/containers/registries.conf.d/erf-check.conf
image=localhost:5999/erf/private:1
podman load -q -i $(nix build --no-link --print-out-paths --impure --expr '
  let pkgs = (builtins.getFlake "path:/var/lib/erf-src").inputs.nixpkgs.legacyPackages.${builtins.currentSystem}; in
  pkgs.dockerTools.buildLayeredImage {
    name = "localhost:5999/erf/private"; tag = "1"; contents = [ pkgs.busybox ];
    config.Cmd = [ "httpd" "-f" "-p" "9996" "-h" "/bin" ];
  }')
podman push -q --creds erf:right $image; podman rmi $image >/dev/null
dir=/var/lib/erf-src/apps/checkprivate; mkdir -p $dir; cp /var/lib/erf-src/apps/jackett/icon.png $dir/
echo "_: { virtualisation.oci-containers.containers.checkprivate = { image = \"$image\"; user = \"39996:39996\"; ports = [ \"9996:9996\" ]; }; }" > $dir/compose.nix
echo '{ meta = { name = "checkprivate"; description = ""; icon = ./icon.png; port = 9996; }; compose = ./compose.nix;
  login = { registry = "localhost:5999"; username = "erf"; secret = "check"; }; }' > $dir/default.nix
platform "add an app behind a sign-in"
before=$(git rev-parse HEAD)
request nosecret '{"app":"checkprivate","enabled":true}'
await nosecret reverted
grep -q "^this app needs a sign-in" <<<"$(status nosecret reason)" || fail "wrong reason: $(status nosecret reason)"
echo wrong > /var/lib/erf/secrets/check
request wrongsecret '{"app":"checkprivate","enabled":true}'
await wrongsecret reverted
grep -q "^the sign-in to download this app no longer works" <<<"$(status wrongsecret reason)" || fail "wrong reason: $(status wrongsecret reason)"
[ "$(git rev-parse HEAD)" = "$before" ] || fail "committed an app that could not be downloaded"
echo right > /var/lib/erf/secrets/check
request secret '{"app":"checkprivate","enabled":true}'
await secret applied
! as_erf cat /var/lib/erf/secrets/check 2>/dev/null || fail "erf may read secrets"
! ls /run/erf/auth-* 2>/dev/null || fail "left a sign-in behind"
agree
EOF
reset

box <<'EOF'
request killed '{"app":"jackett","enabled":true}'
in_switch
systemctl kill -s KILL erf-apply.service
[ "$(status killed state)" = applying ] || fail "status is \"$(status killed state)\" right after the kill"
await killed applied
grep -q "resuming an interrupted apply" < <(journalctl -u erf-apply -o cat) || fail "the kill did not interrupt anything"
answers || fail "jackett does not answer after a killed apply"
agree

# A prune that comes up during an apply waits for it: it would remove the download of an app that is not declared yet.
request noprune '{"app":"jackett","enabled":false}'
await noprune applied
pruned
request prune '{"app":"jackett","enabled":true}'
until podman image exists $image; do sleep 0.05; done
systemctl start --no-block podman-prune
await prune applied
agree

# An image that is gone, as after booting an older system: downloaded again without anyone asking.
while systemctl list-jobs | grep -q podman-prune; do sleep 0.2; done
gone
systemctl start erf-apply
healed
echo "ok: downloads a missing image"
EOF
if [ "$no_reboot" = --no-reboot ]; then
  echo "PASS, except reboots"
  exit
fi

# With what a power cut can do to Nix's cache; the applies below need Nix.
box <<<'gone; for file in /root/.cache/nix/*.sqlite; do head -c 16384 /dev/urandom > $file; done; rm -f /root/.cache/nix/*-wal /root/.cache/nix/*-shm; sync'
reboot_box
box <<'EOF'
healed
echo "ok: downloads a missing image at boot"
EOF

# Power cuts right after a download, which must not leave a damaged image that counts as there.
for moment in "sleep 0" "sleep 1" "sleep 3"; do
  id=pull-$(date +%s)
  { echo "id=$id moment='$moment'"; cat <<'EOF'; } | { box || true; } | cut_power_on_cue
request $id-off '{"app":"jackett","enabled":false}'
await $id-off applied
pruned
request $id '{"app":"jackett","enabled":true}'
until podman image exists $image; do sleep 0.05; done
$moment
echo cue
EOF
  { echo "id=$id moment='$moment'"; cat <<'EOF'; } | box
await $id applied
answers || fail "jackett does not answer"
# Only this image: skoop's always counts as damaged, for the time of a directory that its layers do not list.
! grep -q "^Damaged image $(podman image inspect -f '{{.Id}}' $image)" <<<"$(podman system check 2>&1)" || fail "a power cut damaged the image"
agree
echo "ok: power cut after a download ($moment)"
EOF
done

# Power cuts at different moments of an apply. A cut drops whatever the guest had not written out yet.
running=true
for moment in in_switch "sleep 0" "sleep 2" "sleep 4" "sleep 6" "sleep 8" "sleep 11" in_switch; do
  [ $running = true ] && running=false || running=true
  vars="id=cut-$(date +%s) running=$running moment='$moment'"
  { echo "$vars"; cat <<'EOF'; } | { box || true; } | cut_power_on_cue
request $id "{\"app\":\"jackett\",\"running\":$running}"
until [ -n "$(status $id state)" ]; do sleep 0.1; done
$moment
echo cue
EOF
  { echo "$vars"; cat <<'EOF'; } | box
await $id applied
interrupted=$(grep -c "resuming an interrupted apply" < <(journalctl -b -u erf-apply -o cat) || true)
[ "$moment" != in_switch ] || [ "$interrupted" = 1 ] || fail "the power cut did not interrupt anything"
git fsck --no-dangling >/dev/null 2>&1 || fail "the repo is damaged"
nix store verify --no-trust --recursive /run/current-system 2>/dev/null || fail "the running system is damaged"
if $running; then answers || fail "jackett does not answer"; else ! active jackett || fail "jackett runs although it was stopped"; fi
agree
echo "ok: power cut ($moment), interrupted: $interrupted"
EOF
done
echo PASS
