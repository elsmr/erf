#!/usr/bin/env bash
# Enables jackett through state.json in the Lima box, checks the app contract, restarts the VM, then disables it.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)

"$repo/checks/01-skeleton.sh" | tail -n 1

box() { limactl shell --workdir / erf -- sudo bash -c "set -euo pipefail; $1"; }

set_enabled() {
  box "
cd /etc/nixos
nix eval --impure --json --expr 'let s = builtins.fromJSON (builtins.readFile /etc/nixos/state.json); in s // { apps = s.apps // { jackett = { enabled = $1; }; }; }' > state.json.new
mv state.json.new state.json
git -c user.name=erf -c user.email=erf@localhost commit -qam 'box: jackett enabled=$1' || true
nixos-rebuild switch --flake /etc/nixos#box 2>&1 | tail -n 2
"
}

up_checks="
for _ in \$(seq 90); do curl -so /dev/null -f localhost:9117 && break; sleep 2; done
curl -so /dev/null -f localhost:9117 || { echo 'FAIL: jackett does not answer on :9117'; exit 1; }
systemctl is-active -q erf-app-jackett.target || { echo 'FAIL: erf-app-jackett.target inactive'; exit 1; }
test -f /data/apps/jackett/config/Jackett/ServerConfig.json || { echo 'FAIL: jackett data not under /data/apps/jackett'; exit 1; }
curl -sf --retry 5 --retry-connrefused localhost/apps.json | grep -Eq '\"jackett\":\\{[^}]*\"enabled\":true[^}]*\"running\":true' || { echo 'FAIL: apps.json does not list jackett as enabled+running'; exit 1; }
pid=\$(podman inspect -f '{{.State.Pid}}' jackett)
grep -q '/erf-app-jackett.slice/' /proc/\$pid/cgroup || { echo \"FAIL: container pid \$pid in \$(cat /proc/\$pid/cgroup)\"; exit 1; }
echo \"ok: jackett up, container in \$(cut -d: -f3 /proc/\$pid/cgroup)\"
"
assert_up() { box "$up_checks"; }

# From scratch: switch only starts units it newly adds, so an enabled-but-stopped jackett would stay down.
set_enabled false
set_enabled true
assert_up

limactl stop erf >/dev/null 2>&1
limactl start erf >/dev/null 2>&1
assert_up

# A stopped app's image survives prune, so it starts without network.
box "
systemctl stop erf-app-jackett.target
systemctl start podman-prune.service
uplink=\$(ip route show default | awk '{print \$5; exit}')
iptables -I OUTPUT -o \$uplink -m conntrack --ctstate NEW -j DROP
trap 'iptables -D OUTPUT -o \$uplink -m conntrack --ctstate NEW -j DROP' EXIT
! curl -sfm 5 -o /dev/null https://lscr.io || { echo 'FAIL: egress not blocked'; exit 1; }
systemctl start erf-app-jackett.target
$up_checks"

set_enabled false
box "
systemctl start podman-prune.service
! podman images --format '{{.Repository}}' | grep -q jackett || { echo 'FAIL: disabled jackett image survived prune'; exit 1; }
! systemctl cat podman-jackett.service erf-app-jackett.target >/dev/null 2>&1 || { echo 'FAIL: jackett units still installed'; exit 1; }
! podman container exists jackett || { echo 'FAIL: jackett container still exists'; exit 1; }
test -d /data/apps/jackett/config || { echo 'FAIL: disabling deleted jackett data'; exit 1; }
curl -sf --retry 5 --retry-connrefused localhost/apps.json | grep -Eq '\"jackett\":\\{[^}]*\"enabled\":false' || { echo 'FAIL: apps.json does not list jackett as disabled'; exit 1; }
"

box "
{ nix eval --impure --expr '(((builtins.getFlake \"/etc/nixos\").nixosConfigurations.box.extendModules { modules = [ { erf.apps.foo-bar.meta = { name = \"x\"; description = \"x\"; icon = /etc/nixos/flake.nix; port = 1; }; } ]; }).config.system.build.toplevel.drvPath)' || true; } 2>&1 | grep -q \"erf: app id 'foo-bar'\" || { echo 'FAIL: app id with - was accepted'; exit 1; }
"
echo PASS
