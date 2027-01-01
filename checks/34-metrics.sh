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
tag=check-$RANDOM$RANDOM
last=$(log "" | jq -r '.lines[-1].id | @uri')
timeout 20 curl -sN --unix-socket /run/erf-dashboard/admin.sock "localhost/api/live?app=jackett&range=hour&log=1&search=$tag" > /var/tmp/check-34-live & sleep 3
says "for i in \$(seq 450); do echo \"$tag [\$i] a.b\"; done"; sleep 2
[ "$(log "after=$last" | jq -r --arg tag $tag '[.lines[].text | select(startswith($tag))][0]')" = "$tag [1] a.b" ] || fail "following misses the first new line"
newest=$(log "search=$tag"); [ "$(jq -c '[(.lines | length), .lines[-1].text, .hasOlder]' <<<"$newest")" = "[200,\"$tag [450] a.b\",true]" ] || fail "newest page: $(jq -c '[(.lines | length), .lines[-1].text, .hasOlder]' <<<"$newest")"
older=$(log "search=$tag&before=$(jq -r '.lines[0].id | @uri' <<<"$newest")")
[ "$(jq -c '[.lines[0].text, .lines[-1].text]' <<<"$older")" = "[\"$tag [51] a.b\",\"$tag [250] a.b\"]" ] || fail "page before: $(jq -c '[.lines[0].text, .lines[-1].text]' <<<"$older")"
oldest=$(log "search=${tag^^}&before=$(jq -r '.lines[0].id | @uri' <<<"$older")")
[ "$(jq -c '[(.lines | length), .hasOlder]' <<<"$oldest")" = '[50,false]' ] || fail "last page: $(jq -c '[(.lines | length), .hasOlder]' <<<"$oldest")"
[ "$(log "search=$tag%20%5B7%5D%20a.b" | jq '.lines | length')" = 1 ] || fail "a search is taken as a pattern"
[ "$(log "part=jackett&search=$tag" | jq '.lines | length')" = 200 ] && [ "$(log "part=other" | jq '.lines | length')" = 0 ] || fail "parts of the app"
[ "$(log "" | jq '[.lines[] | select(.text | test("systemd|dockerd|sshd"))] | length')" = 0 ] || fail "lines of the box itself"
wait $! || true
[ "$(grep -A2 '^event: log' /var/tmp/check-34-live | sed -n 's/^data: //p' | jq -s --arg tag $tag '[.[].lines[] | select(.text | startswith($tag))] | length')" = 450 ] || fail "not every line came in by itself"
[ "$(grep -c '^event: point' /var/tmp/check-34-live)" -ge 1 ] || fail "no new numbers came in by themselves"
as_erf() { setpriv --reuid erf --regid erf --init-groups "$@"; }
[ -z "$(as_erf journalctl -q -n 1 2>/dev/null)" ] || fail "the dashboard can read the box's own log"
echo "ok: the log: pages, search, following"

says "seq 20000 | sed 's/^/noisy$tag /'"; sleep 3
kept=$(journalctl --namespace=erf-apps -q -o cat --grep "^noisy$tag " | wc -l)
[ "$kept" -gt 500 ] && [ "$kept" -lt 10000 ] || fail "$kept of 20000 lines at once are kept"
echo "ok: an app that writes without end is cut short: $kept of 20000 lines"

inside() { $(ls -d /nix/store/*-docker-*/bin/docker | head -n 1) -H unix:///run/user/$(id -u erf-jackett)/docker.sock exec jackett-jackett-1 sh -c "$1"; }
seen() { api "apps/jackett/destinations" | jq -c "[.[] | select(.id == \"$1\")][0] | [.to, .isAllowed, .times]"; }
gateway=$(ip route | awk '/^default/ { print $3; exit }')
box=$(ip -4 -o route get 1.1.1.1 | sed -nE 's/.* src ([0-9.]+).*/\1/p')
inside "curl -s -m 9 -o /dev/null http://example.org; curl -s -m 3 http://printer.lan; curl -s -m 3 http://$gateway:81; curl -s -m 3 http://$box:80; curl -s -m 3 http://$box:3000; echo | nc -u -w 1 239.255.255.250 1900; true"
sleep 2
[[ $(seen example.org) == '["internet",true,'* ]] || fail "a site it reached: $(api apps/jackett/destinations | head -c 600)"
[[ $(seen printer.lan) == '["lan",false,'* ]] || fail "a name at home: $(seen printer.lan)"
[[ $(seen "$gateway") == '["lan",false,'* ]] || fail "a device at home: $(seen "$gateway")"
[[ $(seen "*box") == '["lan",false,'* ]] || fail "the box itself: $(seen "*box")"
[[ $(seen norish) == '["app",false,'* ]] || fail "another app: $(seen norish)"
page=$(api apps/jackett/traffic)
jq -e --arg ip "$gateway" 'any(.lines[]; .id == $ip and .port == 81 and (.isAllowed | not)) and any(.lines[]; .id == "example.org" and .isAllowed)' <<<"$page" >/dev/null || fail "the log: $(head -c 600 <<<"$page")"
# times <id>: of its newest line, and how many times there are
times() { local line; line=$(jq --arg id "$1" '[.lines[] | select(.id == $id)][0]' <<<"$page"); echo "$(jq .times <<<"$line") $(api "apps/jackett/connections?$(jq -r '"to=\(.to)&id=\(.id | @uri)&day=\(.day)&isAllowed=\(.isAllowed)"' <<<"$line")" | jq '.connections | length')"; }
for one in example.org "$gateway" norish "*box"; do read -r counted listed <<<"$(times "$one")"; [ "$counted" = "$listed" ] || [ "$listed" = 50 ] || fail "$one: $counted times, but $listed are listed"; done
inside "for i in \$(seq 70); do getent ahostsv4 $tag-\$i.example >/dev/null; done; true"
# One that waits long for its answer counts later.
for _ in $(seq 30); do [ "$(erf traffic --app jackett --search $tag --all --json | jq length)" = 70 ] && break; sleep 1; done
one=$(api apps/jackett/traffic); two=$(api "apps/jackett/traffic?before=$(jq .older <<<"$one")")
[ "$(jq -s --arg tag $tag '[.[].lines[].id | select(startswith($tag))] | [length, (unique | length)] == [70, 70]' <<<"$one$two")" = true ] || fail "pages: $(jq -sc '[.[].lines[].id]' <<<"$one$two" | head -c 900)"
from=$(awk -F, '$1 == "jackett" { print $2 }' /run/erf/traffic.csv); inside 'curl -s -m 60 -o /dev/null "https://speed.cloudflare.com/__down?bytes=20000000"; true'; sleep 11
got=$(($(awk -F, '$1 == "jackett" { print $2 }' /run/erf/traffic.csv) - from)); [ $got -gt 20000000 ] && [ $got -lt 24000000 ] || fail "20 MB received shows as $got"
over "$(highest "apps/jackett/metrics?range=hour" received)" 1000000 && over "$(highest "apps/jackett/metrics?range=hour" sent)" 1000 || fail "the graph of the network doesn't show it"
# All of it: a grep that stops at the first one cuts journalctl off, and with pipefail that looks like nothing found. With a digit, as
# sudo writes this script to the log too.
refused=$(journalctl -b -q --no-pager | grep "OUT=.* DST=[0-9]" || true); [ -z "$refused" ] || fail "what was refused is in the box's own log as well: $(head -n 3 <<<"$refused")"
echo "ok: where it connects to, what was refused, and how much"

# has <jq condition> <erf's arguments>...
has() { erf "${@:2}" --json > /var/tmp/check-34-erf && jq -e --arg ip "$gateway" "$1" /var/tmp/check-34-erf >/dev/null || fail "erf ${*:2}: $(head -c 900 /var/tmp/check-34-erf)"; }
has '.summary.cpu.highest > 0 and (.metrics.cpu | length) == 360' usage --app Jackett --range hour
has 'any(.uses[]; .app == "jackett" and .memory > 0) and .capacity.diskFree > 0' usage
has 'any(.[]; .id == $ip) and all(.[]; .isAllowed | not)' traffic --app jackett --blocked
has '.lines[0] | .times > 0 and (.connections | length) > 0' traffic --app jackett --to example.org
has '(.lines | length) > 70 and .older == null' traffic --all
erf traffic --app jackett | grep -q "was blocked:" || fail "erf traffic: $(erf traffic --app jackett)"
has '(.lines | length) == 20 and .older != null' traffic
has 'any(.lines[]; .what == "install" and .app == "Jackett")' history --all
erf history --all | grep -q "installed Jackett" || fail "erf history: $(erf history)"
has '.hasDashboard and .apps.jackett.healthy and all(.notices[]; .app != "jackett")' status
engine() { $(ls -d /nix/store/*-docker-*/bin/docker | head -n 1) -H unix:///run/user/$(id -u erf-jackett)/docker.sock "$@" >/dev/null; }
engine pause jackett-jackett-1
for _ in $(seq 30); do erf status | grep -q "^! Jackett has stopped answering" && break; sleep 2; done
has 'any(.notices[]; .app == "jackett" and .commands[0] == "erf apps log jackett") and (.isFine | not)' status
! erf messages hide app-down-jackett 2>/dev/null || fail "what is wrong can be hidden"
engine unpause jackett-jackett-1
curl -sf -X POST --unix-socket /run/erf-dashboard/admin.sock -H "Content-Type: application/json" -d '{"version":"0.0.1-1"}' localhost/api/apps/jackett/update >/dev/null
for _ in $(seq 60); do erf messages | grep -q "^- Jackett was not updated" && break; sleep 2; done
has '.isHidden' messages hide change-failed-jackett
has 'all(.[]; .app != "jackett")' messages
systemctl stop erf-dashboard
has '(.hasDashboard | not) and (.isFine | not) and .systemDisk.free > 0 and (.notices[0].title | test("doesn’t run"))' status
systemctl start erf-dashboard; for _ in $(seq 30); do api session >/dev/null && break; sleep 1; done
echo "ok: the same with erf status, usage, traffic and history, also with an app that hangs and without the dashboard"

times=$(seen example.org); points=$(known "apps/jackett/metrics?range=hour" cpu); systemctl restart erf-dashboard; sleep 12
[ "$(known "apps/jackett/metrics?range=hour" cpu)" -ge "$points" ] || fail "a restart lost history: $points -> $(known "apps/jackett/metrics?range=hour" cpu)"
[ "$(stat -c %a /var/cache/erf/metrics)" = 700 ] || fail "others can read the history"
[ "$(seen example.org)" = "$times" ] || fail "a restart of the dashboard counts again, or not anymore: $(seen example.org)"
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
sleep 25; points=$(</var/tmp/check-34-points); rm /var/tmp/check-34-{points,live,erf}
[ "$(known "apps/jackett/metrics?range=hour" cpu)" -gt "$points" ] || fail "a restart of the box lost history: $points -> $(known "apps/jackett/metrics?range=hour" cpu)"
echo "ok: a restart of the box keeps it"
act jackett stop; sleep 21
[ "$(api "apps/jackett/metrics?range=hour" | jq -c '.cpu[-1]')" = null ] || fail "a stopped app still has numbers"
act jackett remove
EOF
echo PASS
