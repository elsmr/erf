#!/usr/bin/env bash
# Drives the dashboard's API in the test box over HTTP: install, stop, start, restart, remove, usage numbers, requests
# other websites could make a browser send, what the server's user cannot do, and stop and start during an install. The same with
# `erf apps`. How changes get applied: packages/checks/apps.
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
runs() { grep -qs "populated 1" $(slice jackett)/cgroup.events; }
'
box() { on_box bash -c "$lib$(cat)"; }
reset() {
  box <<'EOF'
for _ in $(seq 600); do [ -e /var/lib/erf/inflight.json ] || break; sleep 1; done
jq '.apps = { jackett: { enabled: false }, norish: { enabled: false, egress: { apps: ["jackett"] } } }' /etc/nixos/state.json > /tmp/state.json; cp /tmp/state.json /etc/nixos/state.json
rm -f /var/lib/erf/apply/*.json /tmp/check-10*; systemctl stop 'check-silent-*'
! command -v erf >/dev/null || erf people remove --all --yes
git diff --quiet || git commit -qam "box: reset for checks/10"
EOF
  out=$("$repo/checks/01-skeleton.sh") || { echo "$out"; return 1; }
}
reset
trap reset EXIT

box <<'EOF'
code=$(erf claim-code | grep -oE "[0-9A-Z]{4,5}-[0-9A-Z]{4,5}")
curl -sf -o /dev/null -c /tmp/check-10 -H "Origin: http://localhost" -H "X-Erf: 1" -H "Content-Type: application/json" -d "{\"code\":\"$code\",\"password\":\"correct horse battery\",\"name\":\"Check\",\"device\":\"checks/10\"}" localhost/api/codes/use || fail "cannot sign in"
server=$(systemctl show -p InvocationID --value erf-dashboard)
[ "$(app jackett .enabled)" = false ] || fail "jackett is installed before the check"
[ "$(app jackett '.needs == {memory: 524288000, disk: 1073741824}')" = true ] || fail "what jackett needs: $(app jackett .needs)"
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
shows jackett '.reasons.internet == "The torrent sites that you pick."'
shows jackett '.uid == 39117 and .dataDir == "/data/apps/jackett" and (.parts | map(.name)) == ["jackett"] and (.parts[0].image | test("@sha256:[0-9a-f]{64}$"))'
shows jackett '(.folders | map(.path)) == ["config", "."] and (.folders[0].size | . >= 20000000 and . < 100000000) and .folders[1].size > 0'
# Norish got Jackett in state.json, which the catalog does not give it.
shows norish '.network | .now.egress.apps == ["jackett"] and .standard.egress.apps == [] and .now.egress.internet.mode == "open" and .standard.egress.internet.mode == "open"'
shows norish '.network | .now.egress.lan.mode == "none" and .now.ingress.from == "lan" and .exposures == ["apps", "lan"] and (.isChanging | not)'
shows norish '(.parts | map(.name)) == ["chromium", "db", "flaresolverr", "norish", "obscura", "valkey"] and (.parts | all(keys == ["image", "name"]))'
# The names of its variables are there, and of a secret one only where it comes from.
shows norish '[(.variables |= map(del(.name))) | .. | strings | select(test("PASSWORD|MASTER_KEY|TOKEN|postgres://"))] == [] and ([.variables[] | select(.name | IN("MASTER_KEY", "POSTGRES_PASSWORD", "DATABASE_URL")) | [.value, .own]] == [range(3) | [null, { from: "made" }]])'
secrets=$(cut -d= -f2- /var/lib/erf/secrets/apps/jackett.env | grep -E ".{8}"); [ -n "$secrets" ] || fail "control: jackett has no password"
detail /tmp/check-10 jackett . > /tmp/check-10-detail; ! grep -qF "$secrets" /tmp/check-10-detail || fail "the password of jackett is in its details"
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
[ "$(app jackett '.account == {hasName: false}')" = true ] || fail "the list says of its account: $(app jackett .account)"
[ "$(curl -s -b /tmp/check-10-member localhost/api/apps | jq '.apps | has("jackett") and all(has("account") | not)')" = true ] || fail "the list tells a member which apps have an account"
echo "ok: details; $(detail /tmp/check-10 jackett '[.folders[] | "\(.path) \(.size)"] | join(", ")')"

act jackett stop
[ "$(app jackett '.enabled and (.running | not) and .healthy == null and .memory == null and .disk > 20000000')" = true ] || fail "after stop: $(app jackett .)"
code=$(post jackett/restart); [ $code = 409 ] || fail "restarting a stopped app returned $code"
# Right after each other: each waits for the one before. Jackett takes longest to stop when it has only just started.
act jackett start
act jackett stop
! runs || fail "the dashboard calls jackett stopped while it runs"
act jackett start
before=$(systemctl show -p InvocationID --value erf-app-jackett)
act jackett restart
[ "$(systemctl show -p InvocationID --value erf-app-jackett)" != "$before" ] || fail "a restart right after the start did nothing"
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

# ends <code> <what it says> <command>: without a terminal
ends() {
  local want=$1 what=$2 code=0; shift 2
  "$@" < /dev/null > /tmp/check-10-erf 2>&1 || code=$?
  [ $code = $want ] && grep -qF -- "$what" /tmp/check-10-erf || fail "$* ended with $code, and not with $want and \"$what\": $(cat /tmp/check-10-erf)"
}
# reaches <jq condition>
reaches() { erf apps network jackett --json | jq -e ".now | $1" > /dev/null || fail "jackett is not $1: $(erf apps network jackett --json)"; }
ends 2 "add --yes" erf apps install jackett
ends 0 "Internet: example.com" erf apps network jackett --internet https://Example.com/x
[ "$(app jackett '(.enabled | not) and .busy == null')" = true ] || fail "without --yes: $(app jackett .)"
ends 0 "Jackett is installed, at http://erf.local:9117" erf apps install Jackett --yes
reaches '.egress.internet == {mode: "listed", names: ["example.com"]}'
ends 0 "example.com, example.org" erf apps network jackett --internet example.org --also
ends 0 "Home network: 192.168.77.1" erf apps network jackett --home 192.168.77.1
ends 0 "Other apps: Actual Budget, Jackett" erf apps network mealie --apps jackett,actual
ends 0 "Other apps: Nothing" erf apps network mealie --apps standard
ends 0 "Who can open it: Only your other apps" erf apps network jackett --open apps
ends 1 "First turn on Remote access" erf apps network jackett --open my-devices
ends 0 "" erf apps network jackett --internet standard --home standard --open standard
reaches '.egress.internet.mode == "open" and .egress.lan.mode == "none" and .ingress.from == "lan"'
ends 0 "Jackett" erf apps show jackett
# Nothing is said in there for longer than a connection is kept for, and a change of an app can be one for the proxy.
{ sleep 3; systemctl reload caddy; } &
code=0; curl -sN -m 35 -b /tmp/check-10 -H "X-Erf: 1" "localhost/api/live?app=jackett&log=1" > /tmp/check-10-live || code=$?; wait $!
[ $code = 28 ] && [ "$(grep -c "^event: alive" /tmp/check-10-live)" -ge 2 ] || fail "what goes on ends, with $code: $(tail -n 3 /tmp/check-10-live)"
echo "ok: an answer that goes on, while the proxy reloads"

erf apps --json | jq -e '.jackett.healthy' > /dev/null || fail "erf apps: $(erf apps)"
ends 0 "First password" erf apps account jackett
echo "ok: erf apps install and network"

erf apps log jackett --follow --json > /tmp/check-10-follow 2> /tmp/check-10-follow-error &
follows=$!
ends 0 "Jackett is stopped" erf apps stop jackett
ends 1 "erf apps start jackett" erf apps restart jackett
systemctl restart erf-dashboard
for _ in $(seq 30); do ! erf apps > /dev/null 2>&1 || break; sleep 1; done
since=$(date +%s)
ends 0 "Jackett runs, at" erf apps start jackett
before=$(systemctl show -p InvocationID --value erf-app-jackett)
ends 0 "Jackett has restarted, at" erf apps restart jackett
[ "$(systemctl show -p InvocationID --value erf-app-jackett)" != "$before" ] || fail "erf apps restart did not restart jackett"
for _ in $(seq 30); do [ "$(jq -s "map(select(.time > $since)) | length > 0" /tmp/check-10-follow)" != true ] || break; sleep 1; done
kill $follows || fail "following ended: $(cat /tmp/check-10-follow-error)"
jq -se "map(select(.time > $since)) | length > 0" /tmp/check-10-follow > /dev/null || fail "following shows nothing new: $(tail -n 3 /tmp/check-10-follow)"
jq -se '(map(.id) | unique | length) == length' /tmp/check-10-follow > /dev/null || fail "following shows lines twice"
erf apps log jackett --since "$(date -d @$since '+%F %T')" --json | jq -e ".lines | length > 0 and all(.time >= $since)" > /dev/null || fail "erf apps log --since"
ends 0 "Nothing in the log matches." erf apps log jackett --search nothing-says-this
echo "ok: erf apps stop, start, restart and log"

ends 0 "the colour #0b5cad" erf apps tile jackett --color 0b5cad
{ printf '\211PNG\r\n\032\n\0\0\0\rIHDR\0\0\002\0\0\0\002\0'; head -c 100 /dev/zero; } > /tmp/check-10-png
erf apps tile jackett --picture /tmp/check-10-png --fit fills | grep -qF "(fills)" || fail "no picture"
[ "$(app jackett '.tile == {color: "#0b5cad", picture: "fills"}')" = true ] || fail "the tile: $(app jackett .tile)"
ends 0 "as it came" erf apps tile jackett --reset
ends 2 "add --yes" erf apps remove jackett
ends 1 "erf apps remove jackett" erf apps delete-data jackett --yes
ends 0 "Its data stays" erf apps remove jackett --yes
ends 2 "gone for good" erf apps delete-data jackett
[ -d /data/apps/jackett/config ] || fail "its data is gone without --yes"
ends 0 "is gone" erf apps delete-data jackett --yes
[ ! -e /data/apps/jackett ] || fail "its data is still there"
echo "ok: erf apps tile, remove and delete-data"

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
for name in jackett .state; do
  ! in_server touch /var/lib/erf/stopped/$name 2>/dev/null || fail "the server may write which apps are stopped"
done
echo "ok: the server's user"
EOF

# Starting and stopping, while another app installs that never gets its image.
box <<'EOF'
bun=$(nix build --no-link --print-out-paths nixpkgs#bun)/bin/bun
# silent <port>: takes connections there and never says anything.
silent() { systemd-run -q --collect --unit check-silent-$1 $bun -e "Bun.listen({ hostname: '127.0.0.1', port: $1, socket: { data() {} } })"; }
dir=/var/lib/erf-src/apps/checkslow; mkdir -p $dir
cp /var/lib/erf-src/apps/jackett/icon.png $dir/
printf 'name: checkslow\nservices: { web: { image: "localhost:5998/check/slow@sha256:%064d" } }\n' 0 > $dir/compose.yml
printf '%s\n' 'manifestVersion = 1' 'version = "1.0-1"' 'uid = 39993' 'name = "checkslow"' 'ports.web.port = 9993' > $dir/app.toml
nix flake update erf --flake /etc/nixos 2>/dev/null; git commit -qam "box: add checkslow"
nixos-rebuild switch --flake /etc/nixos#box 2>&1 | tail -n 1
act jackett install
silent 5998

now() { date +%s%N | cut -c1-13; }
downloading() { [ "$(app checkslow '.busy.action == "install" and (.busy.queued | not)')" = true ] && [[ $(nft list set inet erf downloading) == *elements* ]]; }
# within <seconds> <what> <command>: since `start`
within() {
  until "${@:3}"; do [ $(($(now) - start)) -lt $(($1 * 1000)) ] || fail "$2 took more than $1 s"; sleep 0.1; done
  echo "$2: $(($(now) - start)) ms"
}
stopped() { ! runs && [ "$(app jackett '.enabled and (.running | not) and .busy == null and .failure == null')" = true ]; }
up() { [ "$(app jackett '.running and .healthy and .busy == null and .failure == null')" = true ]; }
is_same() { [ "$(git rev-parse HEAD) $(readlink /nix/var/nix/profiles/system)" = "$same" ] && git diff --quiet || fail "$1 made a commit or a system"; }
code=$(post checkslow/install); [ $code = 202 ] || fail "installing checkslow returned $code"
for _ in $(seq 60); do ! downloading || break; sleep 0.5; done
same="$(git rev-parse HEAD) $(readlink /nix/var/nix/profiles/system)"
for _ in 1 2; do
  start=$(now); code=$(post jackett/stop); [ $code = 202 ] || fail "stop returned $code"
  # Docker gives a container 10 s, and Jackett needs them when it has only just started.
  within 20 "stop during an install" stopped
  downloading || fail "control: nothing was being installed"
  start=$(now); code=$(post jackett/start); [ $code = 202 ] || fail "start returned $code"
  within 30 "start during an install" up
  downloading || fail "control: nothing was being installed"
done
is_same "starting and stopping"
# In a hurry: the last one counts.
for action in stop start stop start stop; do post jackett/$action > /dev/null; done
start=$(now); within 20 "five in a row" stopped

downloading || fail "control: nothing was being installed"
systemctl stop check-silent-5998
for _ in $(seq 600); do [ -e /var/lib/erf/inflight.json ] || break; sleep 0.5; done
[ "$(app checkslow .failure.action)" = install ] || fail "control: checkslow was installed"
stopped || fail "stopped jackett runs after the install: $(app jackett .)"
is_same "the install that failed"

# What would start it: a switch, everything a start of the box wants, and its parts one by one.
/run/current-system/bin/switch-to-configuration switch 2>/dev/null
systemctl start multi-user.target erf-app-jackett.target erf-app-jackett.service user@39117.service
sleep 2; stopped || fail "something started stopped jackett: $(app jackett .)"
echo "ok: starting and stopping during an install"

# Something else has its port, and doesn't answer.
silent 9117
post jackett/start > /dev/null
start=$(now); within 90 "an app that doesn't come up shows as not answering" eval '[ "$(app jackett ".running and .healthy == false and .busy == null")" = true ]'
systemctl stop check-silent-9117
start=$(now); within 90 "and works again once it can" up
post jackett/stop > /dev/null; start=$(now); within 20 "stop" stopped
echo "ok: an app that does not come up"

# ask <user> <line>: prints what it answers
ask() { printf '%b\n' "$2" | runuser -u $1 -- $bun -e 'const s = require("net").connect("/run/erf-run.sock"); s.on("error", (e) => console.log(e.code)); process.stdin.pipe(s); s.pipe(process.stdout)'; }
before=$(ls -lA --time-style=full-iso /var/lib/erf/stopped)
[ "$(ask nobody 'start jackett')" = EACCES ] || fail "anyone may start an app"
for line in 'start' 'start nope' 'start constructor' 'stop checkslow' 'start ../stopped/jackett' 'stop /etc/x' 'start jackett norish' 'start jackett;reboot' 'start $(reboot)' 'restart jackett' 'hold' "start $(printf 'x%.0s' $(seq 300))" ' ' '\0'; do
  [ "$(ask erf "$line")" != "done" ] || fail "the socket did something for \"$line\""
done
[ "$(ls -lA --time-style=full-iso /var/lib/erf/stopped)" = "$before" ] && stopped || fail "the socket changed something"
[ -z "$(systemctl list-units --failed --no-legend 'erf-run@*')" ] || fail "a refusal leaves a failed unit, which undoes a deploy"
[ "$(ask erf 'start jackett')" = "done" ] || fail "control: the socket does not start jackett"
start=$(now); within 30 "over the socket" up
echo "ok: the socket takes only an app and start or stop"

# As with a full disk: its result can't be written.
status=/var/lib/erf/apply/run-jackett.json
mount --bind $status $status; start=$(now); code=$(post jackett/stop); umount $status
[ $code = 202 ] || fail "stop without a result returned $code"
within 20 "stop without a result" stopped
codes=$(for _ in $(seq 12); do post jackett/start & done; wait)
[ "$codes" = "$(printf '202%.0s' $(seq 12))" ] || fail "12 starts at once returned $codes"
start=$(now); within 30 "12 starts at once" up
# As when the power went out halfway a stop.
touch /var/lib/erf/stopped/jackett /run/erf/engine-39117; systemctl start erf-apply
start=$(now); within 20 "stop that was cut off" stopped
[ ! -e /run/erf/engine-39117 ] || fail "what lets a stopped app's Docker start is still there"
echo "ok: a full disk, two at once, and a stop that was cut off"
EOF

echo PASS
