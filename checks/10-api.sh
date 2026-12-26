#!/usr/bin/env bash
# Drives the dashboard's API in the test box over HTTP: install, stop, start, restart, remove, usage numbers, requests
# other websites could make a browser send, and what the server's user cannot do. How changes get applied: checks/09.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/checks/target.sh"

lib="set -euo pipefail; $realm_lib"'
fail() { echo "FAIL: $1"; journalctl -u erf-dashboard -n 20 --no-pager -o cat; exit 1; }
git() { command git -C /etc/nixos -c user.name=erf -c user.email=erf@localhost "$@"; }
# app <id> <jq filter>
app() { curl -sf --unix-socket /run/erf-dashboard/admin.sock localhost/api/apps | jq -r ".apps.$1 | $2"; }
# post <path> [headers]: by default the ones the dashboard sends; as someone who is signed in; prints the status code
post() {
  path=$1; shift
  [ $# -gt 0 ] || set -- "Origin: http://localhost" "X-Erf: 1" "Content-Type: application/json"
  for header; do set -- "$@" -H "$header"; shift; done
  curl -s -o /tmp/body -w "%{http_code}" -b /tmp/check-10 -d "{}" "$@" "localhost/api/apps/$path"
}
# act <id> <action>
act() {
  code=$(post $1/$2); [ "$code" = 202 ] || fail "$2 $1 returned $code: $(cat /tmp/body)"
  for _ in $(seq 2400); do [ "$(app $1 ".busy == null")" = true ] && break; sleep 0.5; done
  [ "$(app $1 ".failure == null")" = true ] || fail "$2 $1 failed: $(app $1 .failure)"
}
# eventually <id> <jq condition>
eventually() {
  for _ in $(seq 45); do [ "$(app $1 "$2")" = true ] && return; sleep 2; done
  fail "$1 never got to $2: $(app $1 .)"
}
'
box() { on_box bash -c "$lib$(cat)"; }
reset() {
  box <<'EOF'
for _ in $(seq 600); do [ -e /var/lib/erf/inflight.json ] || break; sleep 1; done
jq '.apps = { jackett: { enabled: false }, norish: { enabled: false, egress: { apps: ["jackett"] } } }' /etc/nixos/state.json > /tmp/state.json; cp /tmp/state.json /etc/nixos/state.json
rm -f /var/lib/erf/apply/*.json /tmp/check-10 /tmp/check-10-member
! command -v erf >/dev/null || erf people remove --all
git diff --quiet || git commit -qam "box: reset for checks/10"
EOF
  out=$("$repo/checks/01-skeleton.sh") || { echo "$out"; return 1; }
}
reset
trap reset EXIT

box <<'EOF'
code=$(erf claim-code | grep -oE "[0-9A-Z]{4}-[0-9A-Z]{4}")
curl -sf -o /dev/null -c /tmp/check-10 -H "Origin: http://localhost" -H "X-Erf: 1" -H "Content-Type: application/json" -d "{\"code\":\"$code\",\"password\":\"correct horse battery\",\"name\":\"Check\",\"device\":\"checks/10\"}" localhost/api/codes/use || fail "cannot sign in"
server=$(systemctl show -p InvocationID --value erf-dashboard)
[ "$(app jackett .enabled)" = false ] || fail "jackett is installed before the check"
act jackett install
[ "$(app jackett '.enabled and .running and .healthy and .busy == null and .failure == null')" = true ] || fail "after install: $(app jackett .)"
head -c 20000000 /dev/urandom > /data/apps/jackett/config/check-10
sync; systemctl start erf-disk-usage
eventually jackett '.memory > 10000000 and .cpu != null and .cpu >= 0 and .cpu <= 1 and .disk > 20000000'
echo "ok: install; $(app jackett '"cpu \(.cpu) memory \(.memory) disk \(.disk)"')"

# detail <cookies> <id> <jq filter>
detail() { curl -s -b $1 localhost/api/apps/$2 | jq -r "$3"; }
# shows <id> <jq condition>
shows() { [ "$(detail /tmp/check-10 $1 "$2")" = true ] || fail "the details of $1 are not $2: $(detail /tmp/check-10 $1 .)"; }
systemctl start erf-folder-sizes || fail "cannot measure folders"
shows jackett '.uid == 39117 and .dataDir == "/data/apps/jackett" and (.parts | map(.name)) == ["jackett"] and (.parts[0].image | test("@sha256:[0-9a-f]{64}$"))'
shows jackett '(.folders | map(.path)) == ["config", "."] and (.folders[0].size | . >= 20000000 and . < 100000000) and .folders[1].size > 0'
# Norish got Jackett in state.json, which the catalog does not give it.
shows norish '.network | .now.egress.apps == ["jackett"] and .standard.egress.apps == [] and .now.egress.internet.mode == "open" and .standard.egress.internet.mode == "open"'
shows norish '.network | .now.egress.lan.mode == "none" and .now.ingress.from == "lan" and .exposures == ["lan"] and (.isChanging | not)'
shows norish '(.parts | map(.name)) == ["chromium", "db", "flaresolverr", "norish", "obscura", "valkey"] and (.parts | all(keys == ["image", "name"]))'
shows norish '[.. | strings | select(test("PASSWORD|MASTER_KEY|TOKEN|postgres://"))] == []'
shows nope '.error == "unknown app"'
shows constructor '.error == "unknown app"'
# A refused connection of Jackett.
d jackett exec jackett-jackett-1 curl -s -m 5 -o /dev/null http://192.168.77.1/ || true
for _ in $(seq 20); do [ "$(detail /tmp/check-10 jackett '.network.blocked | any(.to == "lan" and .id == "192.168.77.1" and .times > 0)')" = true ] && break; sleep 1; done
shows jackett '.network.blocked | any(.to == "lan" and .id == "192.168.77.1")'
root() { curl -sf --unix-socket /run/erf-dashboard/admin.sock -H "Content-Type: application/json" -d "$2" localhost/api/$1; }
invite=$(root people/add '{"name":"Member","role":"member"}' | jq -r .code)
curl -sf -o /dev/null -c /tmp/check-10-member -H "Origin: http://localhost" -H "X-Erf: 1" -H "Content-Type: application/json" -d "{\"code\":\"$invite\",\"password\":\"correct horse battery\",\"device\":\"member\"}" localhost/api/codes/use || fail "the member cannot sign in"
code=$(curl -s -o /dev/null -w "%{http_code}" -b /tmp/check-10-member localhost/api/apps/jackett); [ $code = 403 ] || fail "a member's request for the details returned $code"
code=$(curl -s -o /dev/null -w "%{http_code}" localhost/api/apps/jackett); [ $code = 401 ] || fail "the details without signing in returned $code"
echo "ok: details; $(detail /tmp/check-10 jackett '[.folders[] | "\(.path) \(.size)"] | join(", ")')"

act jackett stop
[ "$(app jackett '.enabled and (.running | not) and .healthy == null and .memory == null and .disk > 20000000')" = true ] || fail "after stop: $(app jackett .)"
code=$(post jackett/restart); [ $code = 409 ] || fail "restarting a stopped app returned $code"
act jackett start
eventually jackett .healthy
# Apps must not get at the dashboard: on a network of their own, here jackett, or on the box's, here as Norish's user.
own=$(ip -4 route get 1.1.1.1 | grep -o "src [0-9.]*" | cut -d" " -f2)
d jackett exec jackett-jackett-1 curl -s -m 10 -o /dev/null http://$own:9117 || fail "jackett cannot reach the box at all"
! d jackett exec jackett-jackett-1 curl -s -m 10 -o /dev/null http://$own/ || fail "jackett reaches the dashboard"
as_norish() { setpriv --reuid 33000 --regid 33000 --clear-groups "$@"; }
as_norish curl -s -m 10 -o /dev/null http://127.0.0.1:9117 || fail "an app on the host's network cannot reach another app"
for address in 127.0.0.1 "[::1]" $own; do
  curl -sf -m 10 -o /dev/null http://$address/ || fail "root cannot reach the dashboard on $address"
  ! as_norish curl -s -m 10 -o /dev/null http://$address/ || fail "an app on the host's network reaches the dashboard on $address"
done
echo "ok: apps cannot reach the dashboard"

before=$(systemctl show -p InvocationID --value erf-app-jackett)
code=$(post jackett/restart); [ $code = 202 ] || fail "restart returned $code"
[ "$(app jackett .busy.action)" = restart ] || fail "restart does not show: $(app jackett .)"
eventually jackett '.busy == null and .healthy'
[ "$(systemctl show -p InvocationID --value erf-app-jackett)" != "$before" ] || fail "restart did not restart jackett"
act jackett remove
[ "$(app jackett '(.enabled | not) and .disk > 20000000')" = true ] || fail "after remove: $(app jackett .)"
[ -f /data/apps/jackett/config/check-10 ] || fail "remove deleted data"
rm /data/apps/jackett/config/check-10
[ "$(systemctl show -p InvocationID --value erf-dashboard)" = "$server" ] || fail "app changes restarted the dashboard"
echo "ok: stop, start, restart, remove"

head=$(git rev-parse HEAD)
# expect <code> <what> <post arguments>
expect() { want=$1 what=$2; shift 2; code=$(post "$@"); [ "$code" = "$want" ] || fail "$what returned $code instead of $want"; }
origin="Origin: http://localhost" ours="X-Erf: 1" type="Content-Type: application/json"
expect 403 "no X-Erf header" jackett/install "$origin" "$type"
expect 403 "no Origin" jackett/install "$ours" "$type"
expect 403 "foreign Origin" jackett/install "Origin: http://evil.example" "$ours" "$type"
expect 403 "Origin of an app on the box" jackett/install "Origin: http://localhost:9117" "$ours" "$type"
expect 403 "form content type" jackett/install "$origin" "$ours" "Content-Type: text/plain"
expect 403 "rebound name" jackett/install "Host: evil.example" "Origin: http://evil.example" "$ours" "$type"
expect 404 "unknown app" nope/install
expect 404 "prototype as an app" constructor/install
expect 404 "unknown action" jackett/explode
expect 409 "stopping a removed app" jackett/stop
code=$(curl -s -o /dev/null -w "%{http_code}" -H "Host: evil.example" localhost/api/apps); [ $code = 403 ] || fail "a rebound name can read ($code)"
code=$(curl -s -o /dev/null -w "%{http_code}" -H "Host: Erf.local" localhost/api/session); [ $code = 200 ] || fail "Erf.local returned $code"
page=$(curl -s -H "Host: erf.fritz.box" localhost/)
for name in erf.local $(ip -4 route get 1.1.1.1 | grep -o "src [0-9.]*" | cut -d" " -f2); do
  grep -qF "href=\"http://$name/\"" <<<"$page" || fail "another name does not lead to $name"
done
! grep -qi refresh <<<"$page" || fail "the page for other names leaves by itself"
! curl -s localhost/ | grep -q "<title>" || fail "the page has a title before it knows the box's name"
code=$(curl -s -o /dev/null -w "%{http_code}" -X OPTIONS -H "Origin: http://evil.example" -H "Access-Control-Request-Headers: x-erf" localhost/api/apps/jackett/install); [ $code = 405 ] || fail "preflight returned $code"
code=$(curl -s -o /dev/null -w "%{http_code}" --path-as-is localhost/../../etc/passwd); [ $code = 404 ] || fail "path traversal returned $code"
! curl -sI localhost/ | grep -qi "^access-control" || fail "CORS headers"
curl -sI localhost/ | grep -qi "^content-security-policy: default-src 'none'" || fail "no CSP on the page"
curl -sI localhost/apps/norish/icon.svg | grep -qi "^content-security-policy:.*sandbox" || fail "icons are not sandboxed"
[ -z "$(ls /run/erf/requests)" ] && [ "$(git rev-parse HEAD)" = "$head" ] || fail "a rejected request got through"
echo "ok: rejected requests"

pid=$(systemctl show -p MainPID --value erf-dashboard)
[ "$(stat -c %U /proc/$pid)" = erf ] || fail "the server runs as $(stat -c %U /proc/$pid)"
in_server() { nsenter -t $pid -m setpriv --reuid erf --regid erf --init-groups "$@"; }
for path in /etc/nixos/state.json /var/lib/erf/apply/x /data/apps/x /run/erf/x; do
  ! in_server touch $path 2>/dev/null || fail "the server may write $path"
done
in_server test -w /run/erf/requests || fail "the server cannot write to the spool"
echo "ok: the server's user"
EOF

echo PASS
