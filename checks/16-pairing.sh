#!/usr/bin/env bash
# Who may use the dashboard: nobody without pairing, by claim code or by another device saying yes. Runs the server on
# this Mac first, then the same steps plus what needs a real box (apps, the console, file modes) in the Lima VM.
# LOCAL=1 stops after the Mac; KEEP=1 with it leaves the server running at http://localhost:8016.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)

# Needs $url, erf-devices and `restart`, which makes the server forget how often someone tried.
steps='
set -euo pipefail
fail() { echo "FAIL: $1"; exit 1; }
work=$(mktemp -d)
ask() { curl -s -m 10 -o $work/body -w "%{http_code}" "$@"; }
# as <device> <path> [json]: with that device'"'"'s cookies; prints the status code
as() {
  jar=$work/$1 path=$2; shift 2
  [ $# = 0 ] || set -- -H "Origin: $url" -H "X-Erf: 1" -H "Content-Type: application/json" -d "$1"
  ask -b $jar -c $jar "$@" $url/api/$path
}
body() { jq -r "$1" $work/body; }
expect() { want=$1 what=$2; shift 2; got=$("$@"); [ "$got" = "$want" ] || fail "$what: $got instead of $want: $(cat $work/body)"; }
state() { as $1 session >/dev/null; body .state; }
code() { erf-devices code "$@" | grep -oE "[0-9A-Z]{4}-[0-9A-Z]{4}"; }

erf-devices remove --all; restart
for path in apps devices joins claim-code nope apps/jackett; do expect 401 "unpaired GET $path" as stranger $path; done
for path in apps/jackett/install apps/jackett/restart joins/123456/approve joins/123456/deny devices/x/remove devices/x/rename claim-code nope; do
  expect 401 "unpaired POST $path" as stranger $path "{\"hours\":1,\"name\":\"x\"}"
done
expect 401 "a made-up cookie" ask -H "Cookie: erf-device=undefined" $url/api/apps
expect 401 "an empty cookie" ask -H "Cookie: erf-device=" $url/api/apps
expect 200 "session" as stranger session
[ "$(body "keys | join(\" \")")" = "canAsk hostName state" ] || fail "a stranger learns more: $(cat $work/body)"
echo "ok: unpaired devices see nothing"

claim=$(code)
expect 400 "claim without a name" as first claim "{\"code\":\"$claim\"}"
expect 403 "claim with a wrong code" as first claim "{\"code\":\"0000-0000\",\"name\":\"First\"}"
expect 403 "claim from another site" ask -H "Origin: http://evil.example" -H "X-Erf: 1" -H "Content-Type: application/json" -d "{\"code\":\"$claim\",\"name\":\"First\"}" $url/api/claim
expect 200 "claim" as first claim "{\"code\":\"$(tr A-Z a-z <<<"$claim" | tr -d -)\",\"name\":\"First\"}"
expect 403 "claim with a used code" as other claim "{\"code\":\"$claim\",\"name\":\"Other\"}"
expect 200 "apps after claiming" as first apps
[ "$(state first) $(state other)" = "paired new" ] || fail "states after claiming"
old=$(code); new=$(code)
expect 403 "claim with a replaced code" as other claim "{\"code\":\"$old\",\"name\":\"Other\"}"
restart
expect 200 "apps after a restart" as first apps
soon=$(code 0.0005); sleep 2.5
expect 403 "claim with an expired code" as other claim "{\"code\":\"$soon\",\"name\":\"Other\"}"
curl -s -D - -o /dev/null -b $work/first $url/api/session | tr -d "\r" | grep -i "^set-cookie: " > $work/cookie || fail "a visit does not renew the cookie"
for part in HttpOnly SameSite=Strict "Path=/api" Max-Age=34560000; do grep -qF "; $part" $work/cookie || fail "cookie without $part: $(cat $work/cookie)"; done
token=$(sed "s/.*erf-device=\([^;]*\);.*/\1/" $work/cookie)
expect 403 "a change without the headers" ask -b $work/first -d "{}" $url/api/apps/jackett/install
expect 404 "a claim code for a device" as first claim-code "{\"hours\":1}"
# As apps on other ports can add a cookie of their own.
expect 200 "a second cookie with that name" ask -H "Cookie: erf-device=x; erf-device=$token" $url/api/apps
echo "ok: a claim code works once, for a while"

restart
expect 200 "asking" as second join "{\"name\":\"Sec\\u202eond\\n\"}"
expect 200 "asking, session" as second session
shown=$(body .code)
[[ "$(body .state) $shown" =~ ^waiting\ [0-9]{6}$ ]] || fail "no code to compare: $(cat $work/body)"
expect 401 "apps while waiting" as second apps
expect 401 "saying yes to oneself" as second joins/$shown/approve "{}"
expect 200 "requests" as first apps
[ "$(body ".joins | map(.code + .name) | join(\" \")")" = "${shown}Second" ] || fail "not the same code and name: $(body .joins)"
wrong=$(printf %06d $(((10#$shown + 1) % 1000000)))
expect 404 "yes to another code" as first joins/$wrong/approve "{}"
expect 401 "apps after yes to another code" as second apps
expect 200 "yes" as first joins/$shown/approve "{}"
expect 200 "apps after yes" as second apps
expect 404 "yes twice" as first joins/$shown/approve "{}"
expect 200 "asking again" as third join "{\"name\":\"Third\"}"
as third session >/dev/null; shown=$(body .code)
expect 200 "no" as first joins/$shown/deny "{}"
[ "$(state third)" = new ] || fail "still waiting after a no"
expect 403 "asking after a no" as third join "{\"name\":\"Third\"}"
echo "ok: others get in when a device says yes to their code"

as first devices >/dev/null
[ "$(body "map(.name + (.current | tostring)) | join(\" \")")" = "Firsttrue Secondfalse" ] || fail "devices: $(cat $work/body)"
second=$(body ".[1].id")
expect 200 "rename" as first devices/$second/rename "{\"name\":\"Mum\"}"
erf-devices | grep -q "^$second .* Mum$" || fail "erf-devices: $(erf-devices)"
# Starts while it is still in, and is done after it was removed.
{ printf "{"; sleep 2; printf "}"; } | curl -s -m 10 -o /dev/null -w "%{http_code}" -b $work/second -T - -X POST -H "Origin: $url" -H "X-Erf: 1" -H "Content-Type: application/json" $url/api/devices/$second/remove > $work/slow &
sleep 1
expect 200 "remove" as first devices/$second/remove "{}"
expect 401 "apps right after removal" as second apps
wait $!
[ "$(cat $work/slow)" = 401 ] || fail "a request from before the removal returned $(cat $work/slow)"
expect 404 "remove twice" as first devices/$second/remove "{}"
erf-devices remove --all
expect 401 "apps after root removed all" as first apps
echo "ok: removed devices are out at once"

restart
claim=$(code)
for _ in 1 2 3 4 5; do expect 403 "guessing" as guesser claim "{\"code\":\"1111-1111\",\"name\":\"Guess\"}"; done
expect 429 "guessing too often" as guesser claim "{\"code\":\"1111-1111\",\"name\":\"Guess\"}"
expect 429 "the right code after guessing" as guesser claim "{\"code\":\"$claim\",\"name\":\"Guess\"}"
expect 429 "asking after guessing" as guesser join "{\"name\":\"Guess\"}"
restart
echo "ok: guessing is limited"
rm -rf $work
'

local_box() {
  dir=$(mktemp -d /tmp/erf16.XXXX)
  # By file: a restart happens in a subshell.
  stop() { kill "$(cat "$dir/pid")" 2>/dev/null || true; while kill -0 "$(cat "$dir/pid")" 2>/dev/null; do sleep 0.1; done; }
  trap 'stop; rm -rf "$dir"' EXIT
  mkdir -p "$dir"/{etc,run/erf/requests,state,lib/apply,site} "$dir/run/erf-dashboard"
  # The paths of a box, moved.
  cp -R "$repo/server" "$dir/server"
  sed -i '' -e "s#\"/etc/erf/#\"$dir/etc/#" -e "s#\"/run/#\"$dir/run/#" -e "s#\"/var/lib/erf/#\"$dir/lib/#" "$dir"/server/*.ts
  cp -R "$repo/dashboard/dist/." "$repo/dashboard/mock/apps" "$dir/site/"
  jq '{ version, hostName, names: [.hostName, "\(.hostName).local"], apps: (.apps | with_entries(.value += { target: "", slice: "", uid: 1, enabled: false })) }' "$repo/dashboard/mock/api/apps" > "$dir/etc/apps.json"
  start() {
    STATE_DIRECTORY=$dir/state RUNTIME_DIRECTORY=$dir/run/erf-dashboard bun "$dir/server/api.ts" 8016 "$dir/site" >> "$dir/log" 2>&1 &
    echo $! > "$dir/pid"; disown
    curl -s --retry 20 --retry-delay 1 --retry-connrefused -o /dev/null http://localhost:8016/api/session
  }
  restart() { stop; rm -f "$dir/run/erf-dashboard/admin.sock"; start; }
  erf-devices() { bun "$dir/server/devices.ts" "$@"; }
  start
  url=http://localhost:8016
  (eval "$steps") || { tail -n 20 "$dir/log"; exit 1; }
}

# KEEP leaves it running, with a code to get in, to look at the UI.
(
  local_box
  [ -n "${KEEP:-}" ] || exit 0
  erf-devices code; echo "Really at http://localhost:8016, until Ctrl-C"
  while sleep 1; do :; done
)
echo "PASS on this Mac"
[ -z "${LOCAL:-}" ] || exit 0

[ -n "${SKIP_SWITCH:-}" ] || "$repo/checks/01-skeleton.sh" | tail -n 1
box() { limactl shell --workdir / erf -- sudo bash -c "$prelude$(cat)"; }
prelude='
PATH=$PATH:$(nix build --no-link --print-out-paths nixpkgs#jq.bin)/bin
url=http://localhost
restart() { systemctl restart erf-dashboard; curl -s --retry 20 --retry-delay 1 --retry-connrefused -o /dev/null $url/api/session; }
'
box <<<"$steps"
box <<'EOF'
set -euo pipefail
fail() { echo "FAIL: $1"; exit 1; }
trap 'podman rm -f -t 0 check-16 >/dev/null 2>&1 || true; podman rmi check-16 >/dev/null 2>&1 || true; erf-devices remove --all; restart' EXIT

# As in checks/10: a bridged app, and one on the host's network.
busybox=$(nix build --no-link --print-out-paths nixpkgs#busybox)/bin/busybox
podman rm -f -t 0 check-16 >/dev/null 2>&1 || true
# An empty image: all it runs is in the store.
tar -cT /dev/null | podman import -q - check-16 >/dev/null
podman run -d --name check-16 -v /nix/store:/nix/store:ro --user 0 --entrypoint $busybox check-16 sleep 600 >/dev/null
gateway=$(podman exec check-16 $busybox ip route | $busybox awk '/^default/ { print $3 }')
own=$(ip -4 route get 1.1.1.1 | grep -o "src [0-9.]*" | cut -d" " -f2)
podman exec check-16 $busybox nc -z -w 3 $gateway 22 || fail "control: a container cannot reach the box at all"
as_app() { setpriv --reuid 35700 --regid 35700 --clear-groups "$@"; }
for address in $gateway $own; do
  curl -sf -m 5 -o /dev/null http://$address/api/session || fail "control: root cannot reach the dashboard on $address"
  ! podman exec check-16 $busybox wget -q -T 5 -O - http://$address/api/session 2>/dev/null || fail "a container reaches the API on $address"
  ! as_app curl -s -m 5 -o /dev/null http://$address/api/session || fail "an app on the host's network reaches the API on $address"
done
socket=/run/erf-dashboard/admin.sock
curl -sf -o /dev/null --unix-socket $socket $url/api/apps || fail "control: root cannot use the socket"
! as_app curl -s -m 5 -o /dev/null --unix-socket $socket $url/api/apps || fail "an app uses root's socket"
file=/var/lib/erf/pairing/devices.json
[ -s $file ] || fail "no $file"
! as_app cat $file 2>/dev/null || fail "an app reads the paired devices"
echo "ok: apps cannot pair"

login=$(systemctl cat getty@tty1 | grep -o '/nix/store/[^ ]*-erf-login') || fail "the console has no login of ours"
# console <typed>: what the terminal shows
console() { { sleep 2; echo "$1"; sleep 5; echo; sleep 1; } | script -qc "agetty --login-program $login --issue-file /etc/issue - linux" /dev/null; }
pattern='[0-9A-Z]{4}-[0-9A-Z]{4}'
grep -q "type code and press Enter" /etc/issue || fail "the console does not say how to get a code"
shown=$(console code)
claim=$(grep -oE $pattern <<<"${shown#*login: }" | head -n 1) || fail "no code on the console: $shown"
! grep -qE $pattern <<<"${shown%%login: *}" || fail "a code before anyone asked"
[[ ${shown##*"$claim"} == *$'\e[3J'* ]] || fail "the code stays on the screen"
curl -sf -o /dev/null -H "Origin: $url" -H "X-Erf: 1" -H "Content-Type: application/json" -d "{\"code\":\"$claim\",\"name\":\"Console\"}" $url/api/claim || fail "the console's code does not work"
[[ $(console admin) == *Password:* ]] || fail "others cannot log in on the console anymore"
echo "ok: a code from the console, only when asked for"
EOF
echo PASS
