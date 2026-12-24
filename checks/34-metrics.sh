#!/usr/bin/env bash
# Numbers over time on a real box, with Jackett: the graphs follow what an app does, and outlive a restart of the dashboard
# and of the box; and what measuring costs.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/checks/target.sh"

lib='
set -euo pipefail
PATH=$PATH:$(nix build --no-link --print-out-paths nixpkgs#jq.bin)/bin
fail() { echo "FAIL: $1"; journalctl -u erf-dashboard -n 20 --no-pager -o cat; exit 1; }
api() { curl -sf --unix-socket /run/erf-dashboard/admin.sock "localhost/api/$1"; }
# act <app> <action>, until it is done
act() {
  curl -sf -X POST --unix-socket /run/erf-dashboard/admin.sock -H "Content-Type: application/json" -d "{}" localhost/api/apps/$1/$2 >/dev/null || fail "$2 $1"
  for _ in $(seq 150); do
    [ "$(api apps | jq ".apps.$1 | .busy == null and .failure == null and ((.enabled | not) or .healthy != false)")" = true ] && return; sleep 2
  done
  fail "$2 $1: $(api apps | jq -c .apps.$1)"
}
slice=$(jq -r .apps.jackett.slice /etc/erf/apps.json)
# in_app <command>...: as if the app did it
in_app() { systemd-run -q --wait --collect --slice=$slice -E PATH="$PATH" -- "$@"; }
known() { api "$1" | jq "[.$2[] | select(. != null)] | length"; }
highest() { api "$1" | jq "[.$2[-12:][] | select(. != null)] | max // 0"; }
over() { jq -en "$1 > $2" >/dev/null; }
'
box() { on_box bash -c "$lib$(cat)"; }

out=$("$repo/checks/01-skeleton.sh") || { echo "$out"; exit 1; }
box <<'EOF'
[ "$(api apps | jq .apps.jackett.enabled)" = true ] || act jackett install
[ "$(api apps | jq .apps.jackett.running)" = true ] || act jackett start
sleep 25
api apps | jq -e '.capacity | .disk > .diskFree and .memory > .memoryFree and .memoryFree > 0' >/dev/null || fail "capacity: $(api apps | jq -c .capacity)"
[ "$(api apps | jq .health.bootedAt)" = "$(awk '/^btime/ { print $2 }' /proc/stat)" ] || fail "since when it runs"
for kind in cpu memory received sent read written; do [ "$(known "metrics?range=hour" $kind)" -ge 2 ] || fail "no $kind of the box"; done
for kind in cpu memory read written; do [ "$(known "apps/jackett/metrics?range=hour" $kind)" -ge 2 ] || fail "no $kind of the app"; done
before=$(highest "apps/jackett/metrics?range=hour" cpu)
in_app bash -c 'timeout 30 sha256sum /dev/zero || true; head -c 200M /dev/zero > /var/tmp/check-34; sync /var/tmp/check-34; rm /var/tmp/check-34'
sleep 11
after=$(highest "apps/jackett/metrics?range=hour" cpu)
over $after "0.6 / $(nproc)" && over $after $before || fail "one busy core of $(nproc) shows as $after, was $before"
over "$(highest "metrics?range=hour" cpu)" "0.6 / $(nproc)" || fail "the box doesn't show it"
over "$(highest "apps/jackett/metrics?range=hour" written)" 5000000 || fail "200 MB written shows as $(highest "apps/jackett/metrics?range=hour" written) a second"
curl -s -o /dev/null --unix-socket /run/erf-dashboard/admin.sock "localhost/api/apps/nope/metrics" -w "%{http_code}" | grep -q 404 || fail "an app that is not there"
echo "ok: the graphs follow what an app does: cpu $before -> $after"

used=$(api apps | jq .apps.jackett.memory); in_app bash -c 'head -c 300M /dev/zero > /var/tmp/check-34; cat /var/tmp/check-34 > /dev/null; sleep 6' &
sleep 5; with=$(api apps | jq .apps.jackett.memory); wait; rm -f /var/tmp/check-34
over "$used + 150000000" "$with" || fail "files that the kernel keeps count as memory: $used -> $with"
echo "ok: memory without what can be given back"

points=$(known "apps/jackett/metrics?range=hour" cpu); systemctl restart erf-dashboard; sleep 12
[ "$(known "apps/jackett/metrics?range=hour" cpu)" -ge "$points" ] || fail "a restart lost history: $points -> $(known "apps/jackett/metrics?range=hour" cpu)"
[ "$(stat -c %a /var/cache/erf/metrics)" = 700 ] || fail "others can read the history"
echo "ok: a restart of the dashboard keeps it"

cpu() { systemctl show -p CPUUsageNSec --value erf-dashboard; }
sleep 5; from=$(cpu); sleep 60; to=$(cpu)
share=$(jq -n "($to - $from) / 60e9 * 100")
echo "cost: $share % of one core with nobody looking, $(($(systemctl show -p MemoryCurrent --value erf-dashboard) / 1048576)) MB for the whole server"
over 2 "$share" || fail "measuring takes $share % of a core"
known "apps/jackett/metrics?range=hour" cpu > /var/tmp/check-34-points
EOF

reboot_box
box <<'EOF'
for _ in $(seq 60); do api session >/dev/null && break; sleep 2; done
sleep 25; points=$(</var/tmp/check-34-points); rm /var/tmp/check-34-points
[ "$(known "apps/jackett/metrics?range=hour" cpu)" -gt "$points" ] || fail "a restart of the box lost history: $points -> $(known "apps/jackett/metrics?range=hour" cpu)"
echo "ok: a restart of the box keeps it"
act jackett stop; sleep 21
[ "$(api "apps/jackett/metrics?range=hour" | jq -c '.cpu[-1]')" = null ] || fail "a stopped app still has numbers"
act jackett remove
EOF
echo PASS
