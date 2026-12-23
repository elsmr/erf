#!/usr/bin/env bash
# Who may use the dashboard and for what: nobody without pairing, by claim code or when an admin says yes. Runs the server on
# this Mac first, then the same steps plus what needs a real box (apps, the console, file modes) in the Lima VM.
# LOCAL=1 stops after the Mac; KEEP=1 with it leaves the server running at http://localhost:8016. PLAYWRIGHT=<node_modules
# that have playwright-core> also goes through the UI in three browsers (16-browsers.mjs).
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)

# Needs $url, $file with the devices, erf-devices, `log` and `restart`, which makes the server forget how often someone tried.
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
# join <device> <name>: sets $shown, the code on its screen
join() { expect 200 "asking" as $1 join "{\"name\":\"$2\"}"; body .secret > $work/$1.secret; shown=$(body .code); }
joined() { as $1 join/status "{\"secret\":\"$(cat $work/$1.secret)\"}" >/dev/null; body .state; }
# As if all devices were last here that many days ago.
age() { jq ".devices[].used -= $1 * 86400" $file > $work/aged; cat $work/aged > $file; }
token() { awk "/erf-device/ { print \$NF }" $work/$1; }

# Also the way out when the file is damaged.
echo "{" > $file
expect 500 "a damaged file" ask -H "Cookie: erf-device=x" $url/api/apps
erf-devices remove --all; restart
[ "$(erf-devices)" = nobody ] || fail "not empty: $(erf-devices)"
for path in apps devices people joins claim-code nope apps/jackett; do expect 401 "unpaired GET $path" as stranger $path; done
for path in apps/jackett/install apps/jackett/restart joins/123456/approve joins/123456/deny devices/x/remove devices/x/rename people/add people/x/change people/x/remove claim-code reset-devices nope; do
  expect 401 "unpaired POST $path" as stranger $path "{\"hours\":1,\"name\":\"x\"}"
done
expect 401 "a made-up cookie" ask -H "Cookie: erf-device=undefined" $url/api/apps
expect 401 "an empty cookie" ask -H "Cookie: erf-device=" $url/api/apps
expect 200 "session" as stranger session
[ "$(body "keys | join(\" \")")" = "canAsk hostName state" ] || fail "a stranger learns more: $(cat $work/body)"
lines=$(log | wc -l)
expect 400 "a host that is no host" ask -H "Host: a b" $url/api/session
[ "$(log | wc -l)" = "$lines" ] || fail "anyone can fill the log: $(log | tail -n 3)"
echo "ok: unpaired devices see nothing"

claim=$(code)
expect 400 "claim without a name" as first claim "{\"code\":\"$claim\",\"person\":\"Ann\"}"
expect 400 "claim without a person" as first claim "{\"code\":\"$claim\",\"name\":\"First\"}"
expect 403 "claim with a wrong code" as first claim "{\"code\":\"0000-0000\",\"name\":\"First\",\"person\":\"Ann\"}"
expect 403 "claim from another site" ask -H "Origin: http://evil.example" -H "X-Erf: 1" -H "Content-Type: application/json" -d "{\"code\":\"$claim\",\"name\":\"First\",\"person\":\"Ann\"}" $url/api/claim
expect 200 "claim" as first claim "{\"code\":\"$(tr A-Z a-z <<<"$claim" | tr -d -)\",\"name\":\"First\",\"person\":\"Ann\"}"
expect 403 "claim with a used code" as other claim "{\"code\":\"$claim\",\"name\":\"Other\",\"person\":\"Ann\"}"
expect 200 "apps after claiming" as first apps
[ "$(state first) $(state other)" = "paired new" ] || fail "states after claiming"
old=$(code); new=$(code)
expect 403 "claim with a replaced code" as other claim "{\"code\":\"$old\",\"name\":\"Other\",\"person\":\"Ann\"}"
restart
expect 200 "apps after a restart" as first apps
soon=$(code 0.0005); sleep 2.5
expect 403 "claim with an expired code" as other claim "{\"code\":\"$soon\",\"name\":\"Other\",\"person\":\"Ann\"}"
before=$(token first)
expect 200 "a second visit the same day" as first session
[ "$(token first)" = "$before" ] || fail "a new cookie more than once a day"
age 1
curl -s -D - -o /dev/null -b $work/first $url/api/apps | tr -d "\r" | grep -i "^set-cookie: " > $work/cookie || fail "no new cookie on a new day"
for part in HttpOnly SameSite=Strict "Path=/api" Max-Age=34560000; do grep -qF "; $part" $work/cookie || fail "cookie without $part: $(cat $work/cookie)"; done
token=$(sed "s/.*erf-device=\([^;]*\);.*/\1/" $work/cookie)
expect 403 "a change without the headers" ask -b $work/first -d "{}" $url/api/apps/jackett/install
expect 404 "a claim code for a device" as first claim-code "{\"hours\":1}"
expect 404 "removing all by a device" as first reset-devices "{}"
# As apps on other ports can add a cookie of their own.
expect 200 "a second cookie with that name" ask -H "Cookie: erf-device=x; erf-device=$token" $url/api/apps
# That answer never reached it: the cookie it has still works.
[ "$token" != "$before" ] || fail "the same cookie on a new day"
expect 200 "the cookie from before the new one" as first apps
cp $work/first $work/thief
age 1; expect 200 "a day later" as first apps
age 1; expect 200 "two days later" as first apps
expect 401 "a copy of a cookie from two visits ago" as thief apps
[ "$(jq ".devices[0].used > now - 60" $file)" = true ] || fail "no last use"
age 399; expect 200 "after 399 days" as first apps
cp $work/first $work/late; age 401
expect 401 "after 401 days" as late apps
age -401

# A copy that always comes first and throws the new cookie away, so that the one it has stays the older of the two.
restart; claim=$(code)
expect 200 "claim" as copied claim "{\"code\":\"$claim\",\"name\":\"Copied\",\"person\":\"Ann\"}"
copy=$(token copied)
for day in 1 2 3; do
  age 1; expect 200 "a copy that comes first, day $day" ask -H "Cookie: erf-device=$copy" $url/api/apps
done
age 1; ask -H "Cookie: erf-device=$copy" $url/api/apps >/dev/null
expect 401 "a copy that comes first, day 4" ask -H "Cookie: erf-device=$copy" $url/api/apps
expect 401 "the device it was copied from, so that people notice" as copied apps
expect 200 "other devices" as first apps
copied=$(jq -r ".devices[] | select(.name == \"Copied\").id" $file)
before=$(token first); age 1
expect 404 "a refused request on a new day" as first devices/x/remove "{}"
[ "$(token first)" != "$before" ] || fail "a refused request loses the new cookie"
expect 200 "removing the copied device" as first devices/$copied/remove "{}"
echo "ok: a claim code works once, for a while; cookies change daily and end when unused"

restart
join second "Sec\\u202eond\\n"
[[ "$(joined second) $shown" =~ ^waiting\ [0-9]{6}$ ]] || fail "no code to compare: $shown $(cat $work/body)"
! grep -q erf-device $work/second || fail "a cookie before anyone said yes"
# An app on another port can plant a cookie: it must not change what the page shows or who gets in.
expect 200 "a planted secret" ask -H "Cookie: erf-device=$(cat $work/second.secret)" $url/api/session
[ "$(body "[.state, .code] | join(\" \")")" = "new " ] || fail "a planted cookie shows a code: $(cat $work/body)"
expect 401 "the secret as a cookie" ask -H "Cookie: erf-device=$(cat $work/second.secret)" $url/api/apps
expect 401 "apps while waiting" as second apps
expect 401 "saying yes to oneself" as second joins/$shown/approve "{}"
expect 200 "requests" as first apps
[ "$(body ".joins | map(.code + .name) | join(\" \")")" = "${shown}Second" ] || fail "not the same code and name: $(body .joins)"
wrong=$(printf %06d $(((10#$shown + 1) % 1000000)))
expect 404 "yes to another code" as first joins/$wrong/approve "{}"
expect 401 "apps after yes to another code" as second apps
expect 400 "yes without saying whose it is" as first joins/$shown/approve "{}"
expect 400 "yes for nobody known" as first joins/$shown/approve "{\"person\":\"x\"}"
[ "$(joined second)" = waiting ] || fail "in without a person"
expect 200 "yes" as first joins/$shown/approve "{\"newPerson\":{\"name\":\"Sam\"}}"
expect 404 "yes twice" as first joins/$shown/approve "{\"newPerson\":{\"name\":\"Other\"}}"
expect 401 "the secret as a cookie after yes" ask -H "Cookie: erf-device=$(cat $work/second.secret)" $url/api/apps
[ "$(joined second)" = paired ] || fail "not in after yes: $(cat $work/body)"
expect 200 "apps after yes" as second apps
[ "$(joined second)" = refused ] || fail "the secret works twice"
join third Third
expect 200 "no" as first joins/$shown/deny "{}"
[ "$(joined third)" = refused ] || fail "still waiting after a no"
expect 403 "asking after a no" as third join "{\"name\":\"Third\"}"
restart; join third Third
claim=$(code)
expect 200 "claiming while asking" as third claim "{\"code\":\"$claim\",\"name\":\"Third\",\"person\":\"ANN\"}"
as first joins >/dev/null; [ "$(body length)" = 0 ] || fail "still asking after claiming"
as first people >/dev/null
[ "$(body "map(.name + \" \" + .role) | join(\", \")")" = "Ann admin, Sam member" ] || fail "people: $(cat $work/body)"
sam=$(body ".[1].id")
join fourth Fourth
expect 200 "yes by the third" as third joins/$shown/approve "{\"person\":\"$sam\"}"
as third devices >/dev/null; third=$(body ".[] | select(.current).id")
expect 200 "removing who said yes" as first devices/$third/remove "{}"
[ "$(joined fourth)" = refused ] || fail "let in by a device that is gone"
echo "ok: others get in when an admin says yes to their code"

# second is Sam, a member. Ids that do not exist: 404 is allowed but not there, 403 is not allowed.
expect 404 "restart by a member" as second apps/nope/restart "{}"
expect 404 "restart by an admin" as first apps/nope/restart "{}"
for path in joins people; do
  expect 403 "a member, GET $path" as second $path
  expect 200 "an admin, GET $path" as first $path
done
for path in apps/nope/{install,remove,start,stop} joins/123456/{approve,deny} people/x/{change,remove}; do
  expect 403 "a member, POST $path" as second $path "{\"name\":\"x\"}"
  expect 404 "an admin, POST $path" as first $path "{\"name\":\"x\"}"
done
expect 403 "a member adding people" as second people/add "{\"name\":\"Eve\",\"role\":\"admin\"}"
expect 403 "a member changing itself" as second people/$sam/change "{\"role\":\"admin\"}"
restart; join fifth Fifth
as second apps >/dev/null
[ "$(body "[.me.name, .me.role, (.joins | length), (.me.permissions | join(\" \"))] | join(\", \")")" = "Sam, member, 0, status.read apps.open apps.restart devices.own" ] || fail "what a member sees: $(body .me) $(body .joins)"
cp $work/body $work/apps; as second session >/dev/null
[ "$(body "[.state, (.me | tojson)] | join(\" \")")" = "paired $(jq -r ".me | tojson" $work/apps)" ] || fail "the session says something else: $(cat $work/body)"
as first apps >/dev/null
[ "$(body "[.me.role, (.joins | length), (.me.permissions | index(\"network.public\") != null)] | join(\" \")")" = "admin 1 true" ] || fail "what an admin sees: $(body .me)"

own=$(jq -r ".devices[] | select(.person == \"$sam\").id" $file)
anns=$(jq -r ".devices[0].id" $file)
as second devices >/dev/null
[ "$(body "map(.id + .personName) | join(\" \")")" = "${own}Sam" ] || fail "a member sees more than its own devices: $(cat $work/body)"
expect 200 "a member renaming its own" as second devices/$own/rename "{\"name\":\"Mine\"}"
expect 200 "and back" as second devices/$own/rename "{\"name\":\"Second\"}"
expect 404 "a member renaming another" as second devices/$anns/rename "{\"name\":\"Mine\"}"
expect 404 "a member removing another" as second devices/$anns/remove "{}"
as first devices >/dev/null
[ "$(body "map(.name + (.isLast | tostring)) | join(\" \")")" = "Firsttrue Secondfalse" ] || fail "the last one that lets others in: $(cat $work/body)"

sam() { as first people/$sam/change "$1"; }
expect 200 "a new role" sam "{\"role\":\"admin\"}"
expect 200 "a new role works at once" as second people
expect 200 "yes by the new admin" as second joins/$shown/approve "{\"person\":\"$sam\"}"
as first devices >/dev/null; [ "$(body "map(select(.isLast)) | length")" = 0 ] || fail "the last of two"
expect 200 "back to member" sam "{\"role\":\"member\"}"
expect 403 "the old role ends at once" as second people
[ "$(joined fifth)" = refused ] || fail "let in by someone who is no admin anymore"
expect 200 "an end" sam "{\"expiresAt\":$(($(date +%s) + 3))}"
expect 200 "before the end" as second apps
sleep 4
expect 401 "after the end" as second apps
# As an app on another port can make a browser send.
expect 200 "a planted cookie of someone whose time is over" ask -H "Cookie: erf-device=$(token second); erf-device=$(token first)" $url/api/apps
[ "$(body .me.name)" = Ann ] || fail "a planted cookie changes who it is: $(body .me)"
[ "$(state second)" = new ] || fail "after the end, the page still works"
expect 200 "no end" sam "{\"expiresAt\":null}"
expect 200 "without an end again" as second apps
expect 409 "a name twice" as first people/add "{\"name\":\" sam\"}"
expect 400 "an unknown role" as first people/add "{\"name\":\"Eve\",\"role\":\"constructor\"}"
expect 400 "a new person whose time is over" as first people/add "{\"name\":\"Eve\",\"expiresAt\":1}"
expect 400 "an end that is no date" sam "{\"expiresAt\":\"soon\"}"
expect 400 "an end beyond all dates" sam "{\"expiresAt\":9000000000000}"
expect 400 "a new person until then" as first people/add "{\"name\":\"Eve\",\"expiresAt\":9000000000000}"
[ "$(jq ".people | length" $file)" = 2 ] || fail "saved in spite of that: $(jq .people $file)"

ann=$(jq -r ".people[0].id" $file)
expect 200 "an admin for a while" sam "{\"role\":\"admin\",\"expiresAt\":$(($(date +%s) + 3600))}"
# May do all else, but not make that last.
for path in joins people; do expect 403 "an admin for a while, GET $path" as second $path; done
for path in people/add people/$sam/change people/$ann/change people/$ann/remove joins/123456/approve joins/123456/deny; do
  expect 403 "an admin for a while, POST $path" as second $path "{\"name\":\"Eve\",\"expiresAt\":null}"
done
expect 404 "installing, an admin for a while" as second apps/nope/install "{}"
expect 403 "renaming a device of an admin, an admin for a while" as second devices/$anns/rename "{\"name\":\"x\"}"
expect 403 "removing a device of an admin, an admin for a while" as second devices/$anns/remove "{}"
restart; join member Members
expect 200 "yes" as first joins/$shown/approve "{\"newPerson\":{\"name\":\"Kim\"}}"
[ "$(joined member)" = paired ] || fail "not in after yes: $(cat $work/body)"
as second devices >/dev/null
[ "$(body "map(.name + (.canChange | tostring)) | join(\" \")")" = "Firstfalse Secondtrue Memberstrue" ] || fail "what an admin for a while can change: $(cat $work/body)"
kims=$(body ".[2].id")
expect 200 "renaming a device of a member, an admin for a while" as second devices/$kims/rename "{\"name\":\"Kims\"}"
log | grep -q "^Sam (device .*) renamed device $kims from Members to Kims$" || fail "renaming is not in the log"
expect 200 "removing a device of a member, an admin for a while" as second devices/$kims/remove "{}"
expect 401 "the device of a member after that" as member apps
kim=$(jq -r ".people[2].id" $file)
as second session >/dev/null
[ "$(body ".me.permissions | (index(\"people.manage\") == null) and (index(\"network.public\") == null) and (index(\"backups.code\") == null) and (index(\"devices.manage\") != null)")" = true ] || fail "an admin for a while: $(cat $work/body)"
join sixth Sixth
expect 200 "no end" sam "{\"expiresAt\":null}"
expect 200 "yes by the second admin" as second joins/$shown/approve "{\"person\":\"$sam\"}"
expect 200 "an admin for a while" sam "{\"expiresAt\":$(($(date +%s) + 3600))}"
[ "$(joined sixth)" = refused ] || fail "let in by someone who has an end date by now"
for change in "change {\"role\":\"member\"}" "change {\"expiresAt\":1999999999}" "remove {}"; do
  expect 409 "the last lasting admin: $change" as first people/$ann/${change%% *} "${change#* }"
done
expect 200 "back to member" sam "{\"role\":\"member\",\"expiresAt\":null}"
expect 200 "an admin without a device" as first people/$kim/change "{\"role\":\"admin\"}"
expect 409 "the last admin with a device" as first people/$ann/change "{\"role\":\"member\"}"
expect 200 "removing the one without" as first people/$kim/remove "{}"

restart; claim=$(code)
expect 409 "claiming as a member" as other claim "{\"code\":\"$claim\",\"name\":\"Other\",\"person\":\"Sam\"}"
expect 200 "claiming as someone new after that" as other claim "{\"code\":\"$claim\",\"name\":\"Other\",\"person\":\"Zoe\"}"
expect 200 "a new admin by a code" as other people
expect 200 "with the cookie of an older device planted" ask -H "Cookie: erf-device=$(token first); erf-device=$(token other)" $url/api/apps
[ "$(body .me.name)" = Zoe ] || fail "a planted cookie wins from who just got in: $(body .me)"
expect 200 "removing her" as first people/$(jq -r ".people[] | select(.name == \"Zoe\").id" $file)/remove "{}"
expect 401 "the devices of who was removed" as other apps
[ "$(jq "[.devices[] | select(.name == \"Other\")] | length" $file)" = 0 ] || fail "a removed person still has devices"
log | grep -q "^Ann (device .*) removed Zoe (admin)$" || fail "removing someone is not in the log"

join sixth Sixth
erf-devices | grep -q "^${shown:0:3} ${shown:3}  Sixth$" || fail "erf-devices does not show who asks: $(erf-devices)"
erf-devices people add Bo admin
erf-devices approve "${shown:0:3}" "${shown:3}" bo; [ "$(joined sixth)" = paired ] || fail "a yes by root"
expect 200 "let in by root as Bo, an admin" as sixth people
erf-devices people role Bo member; expect 403 "a role from root" as sixth people
erf-devices people until Bo 2020-01-31; expect 401 "an end from root" as sixth apps
erf-devices | grep -q "^Bo (member, ended 2020-01-31)$" || fail "erf-devices: $(erf-devices)"
erf-devices people until Bo always; expect 200 "no end from root" as sixth apps
restart; join eighth Eighth; echo no | erf-devices approve >/dev/null
[ "$(joined eighth)" = refused ] || fail "a no by root"
restart; join eighth Eighth; echo | erf-devices approve >/dev/null
[ "$(joined eighth)" = waiting ] || fail "just Enter is an answer"
{ echo yes; sleep 1; echo Kim; sleep 1; echo member; } | erf-devices approve >/dev/null
[ "$(joined eighth)" = paired ] || fail "a yes by root, asked"
expect 403 "let in by root as a new member" as eighth people
erf-devices people remove Kim; expect 401 "removed by root" as eighth apps
erf-devices people remove Bo
echo "ok: everyone can do what their role allows, as long as it lasts"

as first devices >/dev/null
[ "$(body "map(.name + (.current | tostring)) | join(\" \")")" = "Firsttrue Secondfalse" ] || fail "devices: $(cat $work/body)"
second=$(body ".[1].id")
expect 200 "rename" as first devices/$second/rename "{\"name\":\"Mum\"}"
erf-devices | grep -q "^  $second .* Mum$" || fail "erf-devices: $(erf-devices)"
# Starts while it is still in, and is done after it was removed.
{ printf "{"; sleep 2; printf "}"; } | curl -s -m 10 -o /dev/null -w "%{http_code}" -b $work/second -T - -X POST -H "Origin: $url" -H "X-Erf: 1" -H "Content-Type: application/json" $url/api/devices/$second/remove > $work/slow &
sleep 1
expect 200 "remove" as first devices/$second/remove "{}"
expect 401 "apps right after removal" as second apps
wait $!
[ "$(cat $work/slow)" = 401 ] || fail "a request from before the removal returned $(cat $work/slow)"
expect 404 "remove twice" as first devices/$second/remove "{}"
claim=$(code); join second Second
erf-devices remove --all
expect 401 "apps after root removed all" as first apps
[ "$(erf-devices)" = nobody ] || fail "people left: $(erf-devices)"
expect 403 "a code from before root removed all" as first claim "{\"code\":\"$claim\",\"name\":\"First\",\"person\":\"Ann\"}"
[ "$(joined second)" = refused ] || fail "still asking after root removed all"
echo "ok: removed devices are out at once"

restart
claim=$(code)
for _ in 1 2 3 4 5; do expect 403 "guessing" as guesser claim "{\"code\":\"1111-1111\",\"name\":\"Guess\",\"person\":\"Ann\"}"; done
expect 429 "guessing too often" as guesser claim "{\"code\":\"1111-1111\",\"name\":\"Guess\",\"person\":\"Ann\"}"
expect 429 "the right code after guessing" as guesser claim "{\"code\":\"$claim\",\"name\":\"Guess\",\"person\":\"Ann\"}"
expect 429 "asking after guessing" as guesser join "{\"name\":\"Guess\"}"
[ "$(log | grep -c "too many tries")" -ge 1 ] || fail "guessing is not in the log"
! log | grep -F -e "$claim" -e "$(cat $work/second.secret)" -e "$token" || fail "a secret in the log"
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
  url=http://localhost:8016 file=$dir/state/devices.json
  log() { cat "$dir/log"; }
  (eval "$steps") || { tail -n 20 "$dir/log"; exit 1; }
  address=$(ipconfig getifaddr "$(route -n get default | awk '/interface:/ { print $2 }')")
  [ "$(curl -s -o /dev/null -w "%{http_code}" "http://$address:8016/api/session")" = 403 ] || { echo "FAIL: the API answers the box's own address"; exit 1; }
  [ -n "${PLAYWRIGHT:-}" ] || return 0
  for browser in chromium webkit firefox; do restart; SERVER=$dir node "$repo/checks/16-browsers.mjs" $browser; done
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
url=http://localhost file=/var/lib/erf/pairing/devices.json
log() { journalctl -q -o cat -u erf-dashboard; }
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
  # Which also shows that it can be reached there.
  [ "$(curl -s -m 5 -o /dev/null -w "%{http_code}" http://$address/api/session)" = 403 ] || fail "the API answers the box's own address, $address"
  ! podman exec check-16 $busybox wget -q -T 5 -O - http://$address/api/session 2>/dev/null || fail "a container reaches the API on $address"
  ! as_app curl -s -m 5 -o /dev/null http://$address/api/session || fail "an app on the host's network reaches the API on $address"
done
rule=(nixos-fw -i podman+ -p tcp --dport 80 -j REJECT --reject-with tcp-reset)
iptables -w -D "${rule[@]}"
refused=$(podman exec check-16 $busybox wget -T 5 -O - http://$gateway/api/session 2>&1 || true)
iptables -w -I "${rule[@]}"
grep -q 403 <<<"$refused" || fail "without the firewall, a container gets: $refused"
socket=/run/erf-dashboard/admin.sock
curl -sf -o /dev/null --unix-socket $socket $url/api/apps || fail "control: root cannot use the socket"
! as_app curl -s -m 5 -o /dev/null --unix-socket $socket $url/api/apps || fail "an app uses root's socket"
[ -s $file ] || fail "no $file"
! as_app cat $file 2>/dev/null || fail "an app reads the paired devices"
echo "ok: apps cannot pair"

login=$(systemctl cat getty@tty1 | grep -o '/nix/store/[^ ]*-erf-login') || fail "the console has no login of ours"
running=$(systemctl show -p MainPID --value getty@tty1)
tr '\0' ' ' < /proc/$running/cmdline | grep -qF "$login" || fail "the console on the screen still has the login from before the switch"
# console <typed>...: what the terminal shows
console() { { sleep 2; for typed; do printf "$typed"; sleep 5; done; } | script -qc "agetty --login-program $login --issue-file /etc/issue - linux" /dev/null; }
pattern='[0-9A-Z]{4}-[0-9A-Z]{4}'
grep -q "type code and press Enter" /etc/issue || fail "the console does not say how to get a code"
shown=$(console "code\n" "\n")
claim=$(grep -oE $pattern <<<"${shown#*login: }" | head -n 1) || fail "no code on the console: $shown"
! grep -qE $pattern <<<"${shown%%login: *}" || fail "a code before anyone asked"
[[ ${shown##*"$claim"} == *$'\e[3J'* ]] || fail "the code stays on the screen"
curl -sf -o /dev/null -H "Origin: $url" -H "X-Erf: 1" -H "Content-Type: application/json" -d "{\"code\":\"$claim\",\"name\":\"Console\",\"person\":\"Console\"}" $url/api/claim || fail "the console's code does not work"
[[ $(console "admin\n" "\n") == *Password:* ]] || fail "others cannot log in on the console anymore"
[[ $(console "code\n" "\003") =~ $pattern.*\[3J ]] || fail "the code stays on the screen after Ctrl-C"
restart
curl -sf -H "Origin: $url" -H "X-Erf: 1" -H "Content-Type: application/json" -d '{"name":"Asking"}' $url/api/join > /tmp/check-16
shown=$(console "approve\n" "yes\n" "Console\n" "\n")
code=$(jq -r .code /tmp/check-16)
[[ $shown == *"${code:0:3} ${code:3}"* ]] || fail "the console does not show the code of who asks: $shown"
curl -sf -H "Origin: $url" -H "X-Erf: 1" -H "Content-Type: application/json" -d "$(jq '{ secret }' /tmp/check-16)" $url/api/join/status | grep -q paired || fail "a yes on the console does not let a device in"
rm /tmp/check-16
echo "ok: a code and a yes from the console, only when asked for"
EOF
echo PASS
