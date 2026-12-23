#!/usr/bin/env bash
# Installs jackett in the test box, checks the app contract, restarts the VM, then removes it.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/checks/target.sh"

"$repo/checks/01-skeleton.sh" | tail -n 1

box() { on_box bash -c "set -euo pipefail; $realm_lib $1"; }

set_enabled() {
  box "
id=check-08-$1; status=/var/lib/erf/apply/\$id.json; rm -f \$status
echo '{ \"app\": \"jackett\", \"enabled\": $1 }' > /run/erf/requests/.\$id; mv /run/erf/requests/.\$id /run/erf/requests/\$id.json
until grep -qE '\"state\": \"(applied|failed|reverted|rejected)\"' \$status 2>/dev/null; do sleep 1; done
grep -q '\"state\": \"applied\"' \$status || { echo \"FAIL: jackett enabled=$1:\"; cat \$status; exit 1; }
"
}

up_checks="
for _ in \$(seq 90); do curl -so /dev/null -f localhost:9117 && break; sleep 2; done
curl -so /dev/null -f localhost:9117 || { echo 'FAIL: jackett does not answer on :9117'; exit 1; }
systemctl is-active -q erf-app-jackett.target || { echo 'FAIL: erf-app-jackett.target inactive'; exit 1; }
test -f /data/apps/jackett/config/Jackett/ServerConfig.json || { echo 'FAIL: jackett data not under /data/apps/jackett'; exit 1; }
curl -sf --retry 5 --retry-all-errors --unix-socket /run/erf-dashboard/admin.sock localhost/api/apps | grep -Eq '\"jackett\":\\{[^}]*\"enabled\":true[^}]*\"running\":true' || { echo 'FAIL: /api/apps does not list jackett as enabled+running'; exit 1; }
systemctl is-active -q erf-app-jackett.service || { echo 'FAIL: erf-app-jackett.service inactive'; exit 1; }
pid=\$(d jackett inspect -f '{{.State.Pid}}' jackett-jackett-1)
grep -q '/user-39117.slice/' /proc/\$pid/cgroup || { echo \"FAIL: container pid \$pid in \$(cat /proc/\$pid/cgroup)\"; exit 1; }
echo \"ok: jackett up, container in \$(cut -d: -f3 /proc/\$pid/cgroup)\"
"
assert_up() { box "$up_checks"; }

# From scratch: switch only starts units it newly adds, so an enabled-but-stopped jackett would stay down.
set_enabled false
set_enabled true
assert_up

reboot_box
assert_up

# A stopped app keeps its image, so it starts without network.
box "
systemctl stop erf-app-jackett.target
! systemctl is-active -q user@39117 || { echo 'FAIL: the Docker of a stopped app still runs'; exit 1; }
uplink=\$(ip route show default | awk '{print \$5; exit}')
iptables -I OUTPUT -o \$uplink -m conntrack --ctstate NEW -j DROP
trap 'iptables -D OUTPUT -o \$uplink -m conntrack --ctstate NEW -j DROP' EXIT
! curl -sfm 5 -o /dev/null https://lscr.io || { echo 'FAIL: egress not blocked'; exit 1; }
systemctl start erf-app-jackett.target
$up_checks"

set_enabled false
box "
! systemctl cat erf-app-jackett.service erf-app-jackett.target >/dev/null 2>&1 || { echo 'FAIL: jackett units still installed'; exit 1; }
for _ in \$(seq 60); do [ -e /var/lib/erf/inflight.json ] || break; sleep 1; done
[ ! -e /data/realms/jackett ] || { echo 'FAIL: disabling jackett kept its images'; exit 1; }
! systemctl is-active -q user@39117 || { echo 'FAIL: the Docker of a disabled app still runs'; exit 1; }
test -d /data/apps/jackett/config || { echo 'FAIL: disabling deleted jackett data'; exit 1; }
curl -sf --retry 5 --retry-all-errors --unix-socket /run/erf-dashboard/admin.sock localhost/api/apps | grep -Eq '\"jackett\":\\{[^}]*\"enabled\":false' || { echo 'FAIL: /api/apps does not list jackett as disabled'; exit 1; }
"

box "
{ nix eval --impure --expr '(((builtins.getFlake \"/etc/nixos\").nixosConfigurations.box.extendModules { modules = [ { erf.apps.foo-bar.meta = { name = \"x\"; description = \"x\"; icon = /etc/nixos/flake.nix; port = 1; }; } ]; }).config.system.build.toplevel.drvPath)' || true; } 2>&1 | grep -q \"erf: app id 'foo-bar'\" || { echo 'FAIL: app id with - was accepted'; exit 1; }
"
echo PASS
