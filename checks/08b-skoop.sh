#!/usr/bin/env bash
# Installs skoop from its private repository through the dashboard, checks the app contract, garbage-collects, rebuilds
# the box and restarts skoop with egress blocked, then restarts the VM. Leaves skoop enabled.
# Needs the fleet repo, for the app, and a read-only access token for docker.io/elsmr/skoop in the box's /var/lib/erf/secrets/skoop.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/checks/target.sh"

give_skoop
"$repo/checks/01-skeleton.sh" | tail -n 1

box() { on_box bash -c "set -euo pipefail; $realm_lib $1"; }

# set_app <id> <nix attrset>: writes state.json, commits, switches.
set_app="
set_app() {
  cd /etc/nixos
  nix eval --impure --json --expr \"let s = builtins.fromJSON (builtins.readFile /etc/nixos/state.json); in s // { apps = s.apps // { \$1 = \$2; }; }\" > state.json.new
  mv state.json.new state.json
  git -c user.name=erf -c user.email=erf@localhost commit -qam \"box: \$1 = \$2\" || true
  nixos-rebuild switch --flake /etc/nixos#box 2>&1 | tail -n 1
}"

up_checks="
for _ in \$(seq 90); do curl -so /dev/null -f localhost:5700 && break; sleep 2; done
curl -so /dev/null -f localhost:5700 || { echo 'FAIL: skoop does not answer on :5700'; exit 1; }
systemctl is-active -q erf-app-skoop.target || { echo 'FAIL: erf-app-skoop.target inactive'; exit 1; }
test -f /data/apps/skoop/config/config.toml || { echo 'FAIL: skoop config not under /data/apps/skoop/config'; exit 1; }
test -d /data/apps/skoop/media/downloads || { echo 'FAIL: skoop downloads not under /data/apps/skoop/media'; exit 1; }
[ \"\$(stat -c %u:%g /data/apps/skoop/config /data/apps/skoop/media | sort -u)\" = 35700:35700 ] || { echo 'FAIL: skoop dirs not owned by 35700'; exit 1; }
curl -sf --retry 5 --retry-all-errors --unix-socket /run/erf-dashboard/admin.sock localhost/api/apps | grep -Eq '\"skoop\":\\{[^}]*\"enabled\":true[^}]*\"running\":true' || { echo 'FAIL: /api/apps does not list skoop as enabled+running'; exit 1; }
pid=\$(d skoop inspect -f '{{.State.Pid}}' skoop-skoop-1)
grep -q '/user-35700.slice/' /proc/\$pid/cgroup || { echo \"FAIL: container pid \$pid in \$(cat /proc/\$pid/cgroup)\"; exit 1; }
[ \"\$(stat -c %u /proc/\$pid)\" = 35700 ] || { echo 'FAIL: skoop runs as uid' \$(stat -c %u /proc/\$pid); exit 1; }
grep -q '^NoNewPrivs:.*1' /proc/\$pid/status || { echo 'FAIL: skoop may gain privileges'; exit 1; }
echo \"ok: skoop up as uid 35700, container in \$(cut -d: -f3 /proc/\$pid/cgroup)\"
"

# jackett off so the offline toggle below changes something. No image: the dashboard has to download it.
box "$set_app
[ \"\$(stat -c %U:%a /var/lib/erf/secrets/skoop)\" = root:600 ] || { echo 'FAIL: no token in /var/lib/erf/secrets/skoop, or others can read it'; exit 1; }
set_app jackett '{ enabled = false; }'; set_app skoop '{ enabled = false; }'
systemctl start user@35700; systemctl stop user@35700; touch -d '2 days ago' /data/realms/skoop; systemctl start erf-apply
[ ! -e /data/realms/skoop ] || { echo 'FAIL: the images of an app that was removed by hand stay forever'; exit 1; }
[ \"\$(curl -s -o /dev/null -w '%{http_code}' --unix-socket /run/erf-dashboard/admin.sock -d '{}' localhost/api/apps/skoop/install)\" = 202 ] || { echo 'FAIL: the dashboard refused to install skoop'; exit 1; }
for _ in \$(seq 3600); do
  skoop=\$(curl -s --unix-socket /run/erf-dashboard/admin.sock localhost/api/apps | grep -o '\"skoop\":{.*'); grep -q '\"busy\":null' <<<\"\$skoop\" && break; sleep 1
done
grep -q '\"failure\":null' <<<\"\$skoop\" || { echo \"FAIL: skoop was not installed: \$skoop\"; exit 1; }
echo 'ok: installed from the dashboard'"
box "$up_checks"

# Offline self-rebuild after GC: evaluation needs every input's source, the build needs stdenv & co.
box "
$set_app
nix-collect-garbage 2>&1 | tail -n 1
uplink=\$(ip route show default | awk '{print \$5; exit}')
iptables -I OUTPUT -o \$uplink -m conntrack --ctstate NEW -j DROP
trap 'iptables -D OUTPUT -o \$uplink -m conntrack --ctstate NEW -j DROP' EXIT
! curl -sfm 5 -o /dev/null https://github.com || { echo 'FAIL: egress not blocked'; exit 1; }
set_app jackett '{ enabled = true; running = false; }'
systemctl cat erf-app-jackett.service >/dev/null || { echo 'FAIL: offline rebuild did not install jackett'; exit 1; }
! systemctl is-active -q erf-app-jackett.service || { echo 'FAIL: stopped jackett was started'; exit 1; }
set_app jackett '{ enabled = false; }'
! systemctl cat erf-app-jackett.service >/dev/null 2>&1 || { echo 'FAIL: offline rebuild did not remove jackett'; exit 1; }
echo 'ok: offline rebuilds after GC'
systemctl restart erf-app-skoop.target
$up_checks
echo 'ok: restarts offline'"

reboot_box
box "$up_checks"
echo PASS
