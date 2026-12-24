#!/usr/bin/env bash
# Numbers over time and logs on a real box, with Jackett: the graphs follow what an app does, and outlive a restart of the
# dashboard and of the box; the log has what its containers write, and nothing else; and what measuring costs.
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
# says <shell>: what it prints is what the container prints
says() { $(ls -d /nix/store/*-docker-*/bin/docker | head -n 1) -H unix:///run/user/$(id -u erf-jackett)/docker.sock exec jackett-jackett-1 sh -c "{ $1; } > /proc/1/fd/1"; }
log() { api "apps/jackett/log?$1"; }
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
# Starting is work as well.
for _ in $(seq 30); do over 0.2 "$(highest "apps/jackett/metrics?range=hour" cpu)" && break; sleep 10; done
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

[ "$(log "" | jq '[.lines[] | select(.part == "jackett")] | length > 0')" = true ] || fail "nothing of the container: $(log "" | jq -c '.lines[-3:]')"
last=$(log "" | jq -r '.lines[-1].id | @uri')
timeout 20 curl -sN --unix-socket /run/erf-dashboard/admin.sock "localhost/api/live?app=jackett&range=hour&log=1&search=check-34" > /var/tmp/check-34-live & sleep 3
says 'for i in $(seq 450); do echo "check-34 [$i] a.b"; done'; sleep 2
[ "$(log "after=$last" | jq -r '[.lines[].text | select(startswith("check-34"))][0]')" = "check-34 [1] a.b" ] || fail "following misses the first new line"
newest=$(log "search=check-34"); [ "$(jq -c '[(.lines | length), .lines[-1].text, .hasOlder]' <<<"$newest")" = '[200,"check-34 [450] a.b",true]' ] || fail "newest page: $(jq -c '[(.lines | length), .lines[-1].text, .hasOlder]' <<<"$newest")"
older=$(log "search=check-34&before=$(jq -r '.lines[0].id | @uri' <<<"$newest")")
[ "$(jq -c '[.lines[0].text, .lines[-1].text]' <<<"$older")" = '["check-34 [51] a.b","check-34 [250] a.b"]' ] || fail "page before: $(jq -c '[.lines[0].text, .lines[-1].text]' <<<"$older")"
oldest=$(log "search=CHECK-34&before=$(jq -r '.lines[0].id | @uri' <<<"$older")")
[ "$(jq -c '[(.lines | length), .hasOlder]' <<<"$oldest")" = '[50,false]' ] || fail "last page: $(jq -c '[(.lines | length), .hasOlder]' <<<"$oldest")"
[ "$(log "search=%5B7%5D%20a.b" | jq '.lines | length')" = 1 ] || fail "a search is taken as a pattern"
[ "$(log "part=jackett&search=check-34" | jq '.lines | length')" = 200 ] && [ "$(log "part=other" | jq '.lines | length')" = 0 ] || fail "parts of the app"
[ "$(log "" | jq '[.lines[] | select(.text | test("systemd|dockerd|sshd"))] | length')" = 0 ] || fail "lines of the box itself"
wait $! || true
[ "$(grep -A2 '^event: log' /var/tmp/check-34-live | sed -n 's/^data: //p' | jq -s '[.[].lines[] | select(.text | startswith("check-34"))] | length')" = 450 ] || fail "not every line came in by itself"
[ "$(grep -c '^event: point' /var/tmp/check-34-live)" -ge 1 ] || fail "no new numbers came in by themselves"
as_erf() { setpriv --reuid erf --regid erf --init-groups "$@"; }
[ -z "$(as_erf journalctl -q -n 1 2>/dev/null)" ] || fail "the dashboard can read the box's own log"
echo "ok: the log: pages, search, following"

says 'seq 20000 | sed "s/^/noisy /"'; sleep 3
kept=$(journalctl --namespace=erf-apps -q -o cat --grep '^noisy ' | wc -l)
[ "$kept" -gt 500 ] && [ "$kept" -lt 10000 ] || fail "$kept of 20000 lines at once are kept"
echo "ok: an app that writes without end is cut short: $kept of 20000 lines"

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
sleep 25; points=$(</var/tmp/check-34-points); rm /var/tmp/check-34-points /var/tmp/check-34-live
[ "$(known "apps/jackett/metrics?range=hour" cpu)" -gt "$points" ] || fail "a restart of the box lost history: $points -> $(known "apps/jackett/metrics?range=hour" cpu)"
echo "ok: a restart of the box keeps it"
act jackett stop; sleep 21
[ "$(api "apps/jackett/metrics?range=hour" | jq -c '.cpu[-1]')" = null ] || fail "a stopped app still has numbers"
act jackett remove
EOF
echo PASS
