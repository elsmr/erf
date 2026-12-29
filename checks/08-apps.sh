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
curl -sf --retry 5 --retry-all-errors --unix-socket /run/erf-dashboard/admin.sock localhost/api/apps | jq -e '.apps.jackett | .enabled and .running' > /dev/null || { echo 'FAIL: /api/apps does not list jackett as enabled+running'; exit 1; }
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
for _ in \$(seq 60); do systemctl is-active -q user@39117 || break; sleep 0.5; done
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
curl -sf --retry 5 --retry-all-errors --unix-socket /run/erf-dashboard/admin.sock localhost/api/apps | jq -e '.apps.jackett.enabled == false' > /dev/null || { echo 'FAIL: /api/apps does not list jackett as disabled'; exit 1; }
"

# Downloads that fail, from a registry that answers the first <tries> with <status>. Docker makes one try of several
# requests at once.
{ box "$(cat)"; } <<'EOF'
fail() { echo "FAIL: $1"; journalctl -u erf-apply -n 20 --no-pager -o cat; exit 1; }
status() { jq -r ".$2 // empty" /var/lib/erf/apply/check-08-$1.json 2>/dev/null || true; }
request() { rm -f /var/lib/erf/apply/check-08-$1.json; echo "$2" > /run/erf/requests/.$1; mv /run/erf/requests/.$1 /run/erf/requests/check-08-$1.json; }
# await <id> <state> <seconds>
await() {
  for _ in $(seq $3); do case $(status $1 state) in ""|applying) sleep 1 ;; *) break ;; esac; done
  [ "$(status $1 state)" = $2 ] || fail "$1 is \"$(status $1 state)\" ($(status $1 reason)) after at most $3 s, expected $2"
}
cat > /tmp/erf-check-registry.ts <<'TS'
const [status, tries] = process.argv.slice(2).map(Number);
const seen = { tries: 0, last: 0 };
Bun.serve({ hostname: "127.0.0.1", port: 5998, fetch(request) {
  if (Date.now() - seen.last > 1000) seen.tries++;
  seen.last = Date.now();
  console.log(`try ${seen.tries}`);
  return seen.tries > tries ? Response.redirect(`http://localhost:5999${new URL(request.url).pathname}`, 307) : new Response(null, { status });
} });
TS
bun=$(sed -n 's/^ExecStart=\([^ ]*\).*/\1/p' /etc/systemd/system/erf-dashboard.service)
# registry <status> <tries>
registry() {
  systemctl stop erf-check-registry 2>/dev/null || true
  systemd-run -q --collect --unit erf-check-registry $bun /tmp/erf-check-registry.ts $1 $2
  for _ in $(seq 50); do [ -z "$(ss -Hltn sport = 5998)" ] || return 0; sleep 0.1; done
  fail "the registry does not start"
}
tried() { journalctl -o cat "_SYSTEMD_INVOCATION_ID=$(systemctl show -p InvocationID --value erf-check-registry)" | grep -qx "try $1"; }
trap 'systemctl stop erf-check-registry' EXIT

digest=$(image busybox); digest=${digest#*@}
printf 'name: jackett\nservices: { web: { image: "localhost:5998/check/busybox@%s", ports: ["9117:9117"], command: [httpd, -f, -p, "9117", -h, /bin] } }\n' $digest > /var/lib/erf-src/apps/jackett/compose.yml
nix flake update erf --flake /etc/nixos 2>/dev/null
git -C /etc/nixos -c user.name=erf -c user.email=erf@localhost commit -qam "box: jackett from a busy registry"
nixos-rebuild switch --flake /etc/nixos#box >/dev/null 2>&1 || fail "the switch failed"

registry 404 99
request missing '{ "app": "jackett", "enabled": true }'
await missing reverted 15
! tried 2 || fail "tried again to download an image that does not exist"
echo "ok: an image that does not exist fails at once"

registry 429 2
request busy '{ "app": "jackett", "enabled": true }'
await busy applied 180
curl -so /dev/null localhost:9117 || fail "jackett does not answer"
echo "ok: downloads from a registry that was busy twice"
request remove '{ "app": "jackett", "enabled": false }'
await remove applied 180

registry 429 99
request hopeless '{ "app": "jackett", "enabled": true }'
for _ in $(seq 30); do ! tried 2 || break; sleep 1; done
tried 2 || fail "did not try again"
request other '{ "app": "norish", "enabled": false }'
await hopeless reverted 5
grep -q "try again later" <<<"$(status hopeless reason)" || fail "wrong reason: $(status hopeless reason)"
await other applied 120
echo "ok: a change to another app does not wait for the next try"
EOF

box "
{ nix eval --impure --expr '(((builtins.getFlake \"/etc/nixos\").nixosConfigurations.box.extendModules { modules = [ { erf.apps.foo-bar = { name = \"x\"; description = \"x\"; ports.web.port = 1; uid = 40001; }; } ]; }).config.system.build.toplevel.drvPath)' || true; } 2>&1 | grep -q \"erf: app id 'foo-bar'\" || { echo 'FAIL: app id with - was accepted'; exit 1; }
"
echo PASS
