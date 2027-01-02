#!/usr/bin/env bash
# Someone chooses what an app can reach, over the dashboard's API: when installing it and later, from blocked to allowed and
# back. What the rules themselves keep apart: packages/checks/stories/apart.test.ts. Takes a few minutes, and the internet.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/checks/target.sh"

lib="set -Eeuo pipefail; $realm_lib"'
trap "echo \"FAIL: line \$LINENO: \$BASH_COMMAND\"" ERR
fail() { echo "FAIL: $1"; journalctl -u erf-apply -n 20 --no-pager -o cat | cut -c1-200; exit 1; }
ok() { echo "ok: $1"; }
cd /etc/nixos; git config user.name erf; git config user.email erf@localhost
settled() { while [ -e /var/lib/erf/inflight.json ] || [ -n "$(ls /run/erf/requests)" ]; do sleep 0.5; done; }
'
box() { on_box bash -c "$lib$(cat)"; }

cleanup() {
  box <<'EOF'
settled; rm -rf apps/check{reach,other,needs}; jq '.apps |= del(.checkreach, .checkother, .checkneeds)' state.json > /tmp/state.json; cp /tmp/state.json state.json
git add -A; git diff --cached --quiet || git commit -qm "box: drop own apps"
ip netns pids check-lan 2>/dev/null | xargs -r kill || true
ip netns del check-lan 2>/dev/null || true; ip link del checklan 2>/dev/null || true
rm -f /tmp/check-148*; ! command -v erf >/dev/null || erf people remove --all --yes
EOF
  out=$("$repo/checks/01-skeleton.sh") || { echo "$out"; return 1; }
  box <<<'for dir in /data/{apps,realms}/check{reach,other,needs}; do [ ! -e $dir ] || btrfs subvolume delete -R $dir >/dev/null; done'
}
cleanup
[ -n "${KEEP:-}" ] || trap cleanup EXIT

box <<'EOF'
busybox=$(image busybox)
# own <app> <port> <uid> <what it runs> [lines for app.toml]
own() {
  mkdir -p apps/$1
  printf '%s\n' 'manifestVersion = 1' 'version = "1.0-1"' "name = \"$1\"" "uid = $3" "ports.web.port = $2" "${5:-}" > apps/$1/app.toml
  printf 'name: %s\nservices: { web: { image: "%s", restart: unless-stopped, stop_grace_period: 1s, command: [sh, -c, "%s"], ports: ["%s:%s"] } }\n' $1 $busybox "$4" $2 $2 > apps/$1/compose.yml
}
own checkreach 9981 50011 "exec httpd -f -p 9981 -h /etc"
own checkother 9982 50012 "exec httpd -f -p 9982 -h /etc"
own checkneeds 9983 50013 "get() { wget -T 5 -qO /dev/null http://example.com/; }; get && httpd -p 9983 -h /etc && while get; do sleep 1; done" 'egress.internet = { mode = "listed", names = ["example.com"] }'
git add -A; git commit -qm "box: own apps"
nixos-rebuild switch --flake /etc/nixos#box > /tmp/switch.log 2>&1 || { tail -n 30 /tmp/switch.log; fail "switch"; }

# A device at home.
ip netns add check-lan; ip link add checklan type veth peer name eth0 netns check-lan
ip link set checklan up; ip -n check-lan link set eth0 up; ip addr add 10.66.0.1/24 dev checklan; ip -n check-lan addr add 10.66.0.2/24 dev eth0
bb=$(nix build --no-link --print-out-paths nixpkgs#pkgsStatic.busybox)/bin/busybox
ip netns exec check-lan $bb httpd -p 80 -h /etc; systemctl reload erf-egress

browser=(-s -H "Origin: http://localhost" -H "X-Erf: 1" -H "Content-Type: application/json")
join() { curl -f "${browser[@]}" -o /dev/null -c /tmp/check-148-$1 -d "{\"code\":\"$2\",\"password\":\"correct horse battery\",\"device\":\"check\"$3}" localhost/api/codes/use; }
join admin $(erf claim-code | grep -oE "[0-9A-Z]{4,5}-[0-9A-Z]{4,5}") ',"name":"Check"'
join member $(curl -sf --unix-socket /run/erf-dashboard/admin.sock -H "Content-Type: application/json" -d '{"name":"Member"}' localhost/api/people/add | jq -r .code) ""
# post <person> <app>/<action> <JSON>: prints the status code
post() { curl "${browser[@]}" -H "X-Erf-Proof: ${proof-}" -o /tmp/check-148-body -w "%{http_code}" -b /tmp/check-148-$1 -d "$3" localhost/api/apps/$2; }
seen() { curl -s -b /tmp/check-148-admin localhost/api/apps/$1 | jq -c "$2"; }
app() { curl -s -b /tmp/check-148-admin localhost/api/apps | jq -c ".apps.$1 | $2"; }
is() { [ "$(seen $1 "$2")" = true ] || fail "$1 is not $2: $(seen $1 .network)"; }
# act <app>/<action> <JSON>: and waits until it is done
act() {
  local id=${1%/*} code; code=$(post admin $1 "$2"); [ $code = 202 ] || fail "$1 $2 returned $code: $(cat /tmp/check-148-body)"
  while [ "$(seen $id .network.isChanging)" = true ] || [ "$(app $id '.busy == null')" != true ]; do sleep 0.5; done
}
works() { act "$@"; [ "$(app ${1%/*} '.enabled and .failure == null')" = true ] || fail "$1 $2: $(app ${1%/*} .failure)"; }
# <name or address>[:<port>]
get() { local to=$1; [[ $to = *:* ]] || to=$to:80; d checkreach exec checkreach-web-1 nc -w 5 ${to%:*} ${to#*:} </dev/null >/dev/null 2>&1; }
reaches() { for one; do get $one || fail "it does not reach $one"; done; }
blocked() { for one; do ! get $one || fail "it reaches $one"; done; }
me=$(ip -4 route get 1.1.1.1 | grep -o "src [0-9.]*" | cut -d" " -f2)

for one in checkother checkneeds; do works $one/install '{"network":{}}'; done
works checkreach/install '{"network":{"egress":{"internet":{"mode":"listed","names":["example.org"]}}}}'
reaches example.org
blocked example.com 10.66.0.2 $me:9982 $me
is checkreach '.network | .canChange and .now.egress.internet.names == ["example.org"] and .standard.egress.internet.mode == "none"'
refused='.network.blocked | any(.id == "example.com") and any(.id == "10.66.0.2")'
for _ in $(seq 20); do [ "$(seen checkreach "$refused")" = true ] && break; sleep 1; done
is checkreach "$refused"
ok "a website, chosen before installing; the page shows what was refused"

started=$(d checkreach inspect -f '{{.State.StartedAt}}' checkreach-web-1)
code=$(post admin checkreach/network '{"egress":{"internet":{"mode":"listed","names":["example.org","example.com"]}}}'); [ $code = 202 ] || fail "returned $code"
is checkreach '.network | .isChanging and (.now.egress.internet.names | length) == 2'
[ "$(app checkreach .busy)" = null ] || fail "the app looks busy: $(app checkreach .busy)"
works checkreach/network '{"egress":{"lan":{"mode":"all","devices":[]},"apps":["checkother"]}}'
reaches example.com example.org 10.66.0.2 $me:9982
blocked $me 10.66.0.1 $me:22 $me:9983 10.66.0.1:9983 1.1.1.1
ok "another website, another app and the home network, but not the box or the other apps"

ip netns exec check-lan $bb nc -l -p 82 > /tmp/check-148-got 2>&1 & device=$!
d checkreach exec -d checkreach-web-1 sh -c "while :; do printf x; sleep 0.1; done | nc 10.66.0.2 82"
sleep 1; [ -s /tmp/check-148-got ] || fail "control: no open connection"
works checkreach/network '{"ingress":null,"egress":{"internet":null,"lan":null,"apps":null}}'
size=$(stat -c %s /tmp/check-148-got); sleep 1; [ $(stat -c %s /tmp/check-148-got) = $size ] || fail "an open connection goes on"
kill $device
blocked example.com example.org 10.66.0.2 $me:9982
is checkreach '.network | .now == .standard'
[ "$(jq -c .apps.checkreach state.json)" = '{"enabled":true}' ] || fail "left in state.json: $(jq -c .apps.checkreach state.json)"
[ "$(d checkreach inspect -f '{{.State.StartedAt}}' checkreach-web-1)" = "$started" ] || fail "the app was restarted, so this proves less"
works checkreach/network '{"egress":{"internet":{"mode":"none","names":[]}}}'
[ "$(jq -c .apps.checkreach.egress state.json)" = '{"internet":{"mode":"none","names":[]}}' ] || fail "a choice is not kept: $(jq -c .apps.checkreach state.json)"
works checkreach/network '{"egress":{"lan":{"mode":"all","devices":[]}}}'
reaches 10.66.0.2
! d checkreach exec checkreach-web-1 nslookup example.com >/dev/null 2>&1 || fail "without internet it looks up a name through the router"
ok "back to how the catalog has it, also for what was open"

works checkreach/network '{"egress":{"lan":{"mode":"listed","devices":[{"id":"10.66.0.2","name":"TV"},{"id":"10.66.0.2","name":"TV"},{"id":"1.1.1.1","name":"Not at home"},{"id":"'$me'","name":"The box"}]}}}'
reaches 10.66.0.2
blocked 1.1.1.1 $me $me:9982
ok "a device at home is not a way to the internet, or to the box"

head=$(git rev-parse HEAD)
refuses() { code=$(post $1 checkreach/$2 "$3"); [ $code = $4 ] || fail "$1, $2 $3 returned $code instead of $4"; }
refuses member network '{"egress":{"apps":[]}}' 403
# To everyone: with the password, and not without a tunnel.
for code in 403 409; do
  refuses admin network '{"ingress":{"from":"public"}}' $code
  refuses admin install '{"network":{"ingress":{"from":"public"}}}' $code
  proof=$(curl "${browser[@]}" -b /tmp/check-148-admin -d '{"password":"correct horse battery"}' localhost/api/password/confirm | jq -r .proof)
done
refuses admin network '{"enabled":false}' 400
refuses admin network '{"egress":{"internet":{"mode":"listed","names":["example.com/#/1.1.1.1"]}}}' 400
# Past the dashboard, as someone who broke into it could.
n=0
for egress in '{"internet":{"mode":"listed","names":["a.com\nserver=1.1.1.1"]}}' '{"lan":{"mode":"listed","devices":[{"id":"0.0.0.0/0","name":""}]}}' '{"lan":{"mode":"listed","devices":[{"id":"010.0.0.1","name":""}]}}' '{"apps":["80 } accept"]}'; do
  id=check-148-$((n += 1))-$(date +%s); printf '{"app":"checkreach","egress":%s}' "$egress" > /tmp/check-148-request
  runuser -u erf -- sh -c "cat > /run/erf/requests/.$id && mv /run/erf/requests/.$id /run/erf/requests/$id.json" < /tmp/check-148-request
  for _ in $(seq 60); do [ -e /var/lib/erf/apply/$id.json ] && break; sleep 0.5; done
  [ "$(jq -r .state /var/lib/erf/apply/$id.json)" = rejected ] || fail "root takes $egress"
done
[ "$(git rev-parse HEAD)" = $head ] || fail "something of it is in git"
ok "only an Admin, and only what the box can do"

act checkneeds/network '{"egress":{"internet":{"mode":"none","names":[]}}}'
[ "$(app checkneeds '.failure | .action == "network" and .reverted')" = true ] || fail "not undone: $(app checkneeds .)"
is checkneeds '.network | .now == .standard'
for _ in $(seq 60); do curl -sf -o /dev/null localhost:9983/hostname && break; sleep 1; done
curl -sf -o /dev/null localhost:9983/hostname || fail "checkneeds does not work again"
ok "what breaks the app is undone: $(app checkneeds .failure.reason)"
EOF
echo PASS
