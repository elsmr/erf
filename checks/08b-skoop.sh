#!/usr/bin/env bash
# Enables skoop (image built by Nix from the private skoop input) through state.json, checks the app contract,
# garbage-collects and rebuilds the box with egress blocked, then restarts the VM. Leaves skoop enabled.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)

"$repo/checks/01-skeleton.sh" | tail -n 1

box() { limactl shell --workdir / erf -- sudo bash -c "set -euo pipefail; $1"; }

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
[ \"\$(stat -c %u:%g /data/apps/skoop/config /data/apps/skoop/media | sort -u)\" = 5700:5700 ] || { echo 'FAIL: skoop dirs not owned by 5700'; exit 1; }
curl -sf --retry 5 --retry-connrefused localhost/apps.json | grep -Eq '\"skoop\":\\{[^}]*\"enabled\":true[^}]*\"running\":true' || { echo 'FAIL: apps.json does not list skoop as enabled+running'; exit 1; }
pid=\$(podman inspect -f '{{.State.Pid}}' skoop)
grep -q '/erf-app-skoop.slice/' /proc/\$pid/cgroup || { echo \"FAIL: container pid \$pid in \$(cat /proc/\$pid/cgroup)\"; exit 1; }
[ \"\$(stat -c %u /proc/\$pid)\" = 5700 ] || { echo 'FAIL: skoop runs as uid' \$(stat -c %u /proc/\$pid); exit 1; }
echo \"ok: skoop up as uid 5700, container in \$(cut -d: -f3 /proc/\$pid/cgroup)\"
"

# From scratch: switch only starts units it newly adds. jackett off so the offline toggle below changes something.
box "$set_app; set_app jackett '{ enabled = false; }'; set_app skoop '{ enabled = false; }'; set_app skoop '{ enabled = true; }'"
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
systemctl cat podman-jackett.service >/dev/null || { echo 'FAIL: offline rebuild did not install jackett'; exit 1; }
! systemctl is-active -q podman-jackett.service || { echo 'FAIL: stopped jackett was started'; exit 1; }
set_app jackett '{ enabled = false; }'
! systemctl cat podman-jackett.service >/dev/null 2>&1 || { echo 'FAIL: offline rebuild did not remove jackett'; exit 1; }
echo 'ok: offline rebuilds after GC'
$up_checks"

limactl stop erf >/dev/null 2>&1
limactl start erf >/dev/null 2>&1
box "$up_checks"
echo PASS
