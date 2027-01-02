#!/usr/bin/env bash
# Who may use the dashboard and for what: nobody without signing in, by the code for the first visit, a claim code, invite
# link or password. Runs the server on this Mac first, then the same steps plus what needs a real box (apps, the console,
# file modes) on ERF_TARGET.
# LOCAL=1 stops after the Mac; KEEP=1 with it leaves the server running and says where. PLAYWRIGHT=<node_modules
# that have playwright-core> also goes through the UI in three browsers (16-browsers.mjs). Needs `pnpm install`.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)

# Needs $url, $file with the people, erf, `sql` (which takes " for the quotes of SQL), `log` and `restart`, which makes the server forget wrong tries.
steps='
set -euo pipefail
fail() { echo "FAIL: $1"; exit 1; }
work=$(mktemp -d)
ask() { curl -s -m 20 -o $work/body -w "%{http_code}" "$@"; }
# as <device> <path> [json]: with the cookies of that device; prints the status code. $via: extra options for curl
via=
as() {
  jar=$work/$1 path=$2; shift 2
  [ $# = 0 ] || set -- -H "Origin: $url" -H "X-Erf: 1" -H "X-Erf-Proof: $proof" -H "Content-Type: application/json" -d "$1"
  ask $via -b $jar -c $jar "$@" $url/api/$path
}
body() { jq -r "$1" $work/body; }
expect() { want=$1 what=$2; shift 2; got=$("$@"); [ "$got" = "$want" ] || fail "$what: $got instead of $want: $(cat $work/body)"; }
# refused <code> <status> <what> <command>...
refused() { code=$1; shift; expect "$@"; [ "$(body .code)" = "$code" ] || fail "$2: not $code but $(cat $work/body)"; }
state() { as $1 session >/dev/null; body .state; }
# sure <device> [password]: types the password again, which some changes ask for; keep <device>: after signing in
proof=
sure() { as $1 password/confirm "{\"password\":\"${2-$good}\"}" >/dev/null; proof=$(body .proof); }
found() { grep -oE "[0-9A-Z]{4,5}-[0-9A-Z]{4,5}"; }
# Not grep -q: that stops reading, and what writes to it then fails.
has() { grep "$@" >/dev/null; }
# The journal can be a moment late.
logged() { for _ in 1 2 3 4 5; do ! log | has "$@" || return 0; sleep 0.5; done; return 1; }
claim() { erf claim-code "$@" | found; }
# in_as <device> <name> [password]: signs in
in_as() { as $1 sign-in "{\"name\":\"$2\",\"password\":\"${3-$good}\",\"device\":\"$1\"}"; }
# use <device> <code> <password> [name]: a claim code or an invite
use() { as $1 codes/use "{\"code\":\"$2\",\"password\":\"$3\",\"device\":\"$1\"${4+,\"name\":\"$4\"}}"; }
# As if all devices were last here that many days ago.
age() { sql "update session set used = used - $1 * 86400"; }
token() { awk "\$6 == \"erf-device\" { print \$NF }" $work/$1; }
id() { sql "select id from user where name = \"$1\""; }
device() { sql "select id from session where deviceName = \"$1\""; }
good="correct horse battery"

erf people remove --all --yes; restart
[ "$(erf people)" = nobody ] || fail "not empty: $(erf people)"
for path in apps devices people claim-code nope apps/jackett; do expect 401 "signed out, GET $path" as stranger $path; done
for path in apps/jackett/install apps/jackett/restart devices/x/{remove,rename} people/add people/x/{change,remove,invite,invite/withdraw} me/name me/app-order password sign-out claim-code reset-people claim join nope; do
  expect 401 "signed out, POST $path" as stranger $path "{\"hours\":1,\"name\":\"x\"}"
done
for path in auth/sign-in/username auth/sign-up/email auth/get-session api/auth/sign-in/username; do
  expect $([ ${path%%/*} = api ] && echo 403 || echo 404) "Better Auth, $path" ask -H "Origin: $url" -H "Content-Type: application/json" -d "{}" $url/$path
done
expect 404 "a tool that nobody installed, making itself known" ask -H "Content-Type: application/json" -d "{\"redirect_uris\":[\"http://127.0.0.1/\"]}" $url/auth/oauth2/register
expect 401 "a made-up cookie" ask -H "Cookie: erf-device=undefined" $url/api/apps
expect 401 "an empty cookie" ask -H "Cookie: erf-device=" $url/api/apps
expect 200 "session" as stranger session
[ "$(body "[(keys | join(\" \")), .state, .isNew] | join(\" \")")" = "hostName isNew state signed-out true" ] || fail "a stranger learns more: $(cat $work/body)"
sleep 1; lines=$(log | wc -l)
expect 400 "a host that is no host" ask -H "Host: a b" $url/api/session
expect 400 "no host" ask --http1.0 -H "Host:" $url/api/session
[ "$(log | wc -l)" = "$lines" ] || fail "anyone can fill the log: $(log | tail -n 3)"
for body in "{\"name\":{\"toString\":1},\"device\":\"x\"}" "{\"name\":\"x\",\"password\":{\"toString\":1},\"device\":\"x\"}"; do
  expect 403 "a name or password that is no text" as stranger sign-in "$body"
done
expect 403 "a code that is no text" as stranger codes/look "{\"code\":{\"toString\":1}}"
[ "$(log | wc -l)" = "$lines" ] || fail "anyone can fill the log: $(log | tail -n 3)"
echo "ok: nothing without signing in"

restart; claim=$(claim)
[ ${#claim} = 11 ] && logged -F "Code for the first visit: $claim" || fail "the code for the first visit is not in the log: $claim"
[ "$(claim)" = "$claim" ] || fail "another code for the first visit"
erf people add Tom >/dev/null; refused code-refused 403 "that code, with someone on the box" use first $claim "$good" Eve
erf people remove Tom --yes; restart; [ "$(claim)" = "$claim" ] || fail "another code after a restart"
for name in Ann Eve; do echo "$(use race$name $claim "$good" $name)" > $work/won$name & done; wait
[ "$(sort $work/wonAnn $work/wonEve | paste -sd" " -) $(sql "select count(*) from user")" = "200 403 1" ] || fail "two at once: $(cat $work/wonAnn $work/wonEve)"
erf name set Old >/dev/null; erf people remove --all --yes; restart; [ "$(claim)" != "$claim" ] || fail "a used code comes back"
[ "$(erf name --json)" = "{\"name\":null}" ] || fail "the next people see the name of before"
claim=$(claim)
for from in http://evil.example $url:8080; do
  expect 403 "a first visit by a page of $from" ask -H "Origin: $from" -H "X-Erf: 1" -H "Content-Type: application/json" -d "{\"code\":\"$claim\",\"password\":\"$good\",\"name\":\"Ann\",\"device\":\"x\"}" $url/api/codes/use
done
expect 403 "a first visit under a name of someone else" ask -H "Host: evil.example" -H "Origin: http://evil.example" -H "X-Erf: 1" -H "Content-Type: application/json" -d "{\"code\":\"$claim\",\"password\":\"$good\",\"name\":\"Ann\",\"device\":\"x\"}" $url/api/codes/use
refused code-refused 403 "a wrong code" use first 0000-0000 "$good" Ann
refused password-short 400 "a short password" use first $claim "short words" Ann
refused name-invalid 400 "no name" use first $claim "$good"
expect 200 "looking at the code" as first codes/look "{\"code\":\"$claim\"}"
[ "$(body .person)" = null ] || fail "a claim code is for $(body .person)"
expect 200 "the first visit" use first "$(tr A-Z a-z <<<"$claim" | tr -d -)" "$good" Ann
refused code-refused 403 "a used code" use other $claim "$good" Eve
expect 200 "apps after that" as first apps
[ "$(body "[.me.name, .me.role] | join(\" \")")" = "Ann admin" ] || fail "who: $(body .me)"
[ "$(state first) $(state other) $(body .isNew)" = "signed-in signed-out false" ] || fail "states after claiming"
old=$(claim); new=$(claim)
refused code-refused 403 "a replaced code" use other $old "$good" Eve
refused name-taken 409 "the name of someone else" use other $new "$good" aNN
expect 200 "which keeps the code" as other codes/look "{\"code\":\"$new\"}"
restart
expect 200 "apps after a restart" as first apps
soon=$(claim --hours 0.0005); sleep 3.5
refused code-refused 403 "an expired code" use other $soon "$good" Eve
echo "ok: a first visit, and a claim code that works once, for a while"

restart
refused wrong-password 403 "a wrong password" in_as second Ann "wrong horse battery"; cp $work/body $work/wrong
refused wrong-password 403 "an unknown name" in_as second Nobody; cmp -s $work/body $work/wrong || fail "names can be told apart: $(cat $work/body)"
expect 401 "apps after that" as second apps
expect 200 "signing in, as phones type it" in_as second " Ann "
expect 200 "signing in" in_as second ANN
expect 200 "apps after signing in" as second apps
curl -s -D - -o /dev/null -H "Origin: $url" -H "X-Erf: 1" -H "Content-Type: application/json" -d "{\"name\":\"Ann\",\"password\":\"$good\",\"device\":\"third\"}" $url/api/sign-in | tr -d "\r" | grep -i "^set-cookie: erf-device=" > $work/cookie || fail "no cookie"
for part in HttpOnly SameSite=Strict "Path=/api" Max-Age=34560000; do grep -qF "; $part" $work/cookie || fail "cookie without $part: $(cat $work/cookie)"; done
[ $(grep -ci "better-auth" $work/cookie || true) = 0 ] || fail "a cookie of Better Auth"
sql .dump > $work/dump
! grep -qF -e "$good" -e "$(token first)" -e "$(token second)" -e "$claim" $work/dump || fail "a password, cookie or code can be read from the database"
grep -qF "argon2id" $work/dump || fail "not argon2id"
erf people remove Ann --yes 2>/dev/null; restart
# With letters that can be written in two ways.
expect 200 "claiming as Zoe, with dots" use first $(claim) "$good" "$(printf "Zoe\314\210")"
expect 200 "signing in as Zoe, written the other way" in_as first "$(printf "ZO\303\213")"
# One whose small letter is one character, unlike its capital.
expect 200 "claiming as J with a caron" use first $(claim) "$good" "$(printf "J\314\214an")"
expect 200 "signing in as J with a caron" in_as first "$(printf "J\314\214an")"
erf people remove --all --yes; restart
expect 200 "claiming" use first $(claim) "$good" Ann
echo "ok: a name and a password"

before=$(token first)
expect 200 "a second visit the same day" as first session
[ "$(token first)" = "$before" ] || fail "a new cookie more than once a day"
age 1
token=$(curl -s -D - -o /dev/null -b $work/first $url/api/apps | tr -d "\r" | sed -n "s/^[Ss]et-[Cc]ookie: erf-device=\([^;]*\);.*/\1/p")
[ -n "$token" ] && [ "$token" != "$before" ] || fail "no new cookie on a new day"
expect 403 "a change without the headers" ask -b $work/first -d "{}" $url/api/apps/jackett/install
expect 404 "a claim code for a device" as first claim-code "{\"hours\":1}"
expect 404 "removing all by a device" as first reset-people "{}"
expect 200 "a second cookie with that name" ask -H "Cookie: erf-device=x; erf-device=$token" $url/api/apps
# That answer never reached it: the cookie it has still works.
expect 200 "the cookie from before the new one" as first apps
cp $work/first $work/thief
age 1; expect 200 "a day later" as first apps
age 1; expect 200 "two days later" as first apps
expect 401 "a copy of a cookie from two visits ago" as thief apps
age 399; expect 200 "after 399 days" as first apps
cp $work/first $work/late; age 401
expect 401 "after 401 days" as late apps
age -401
# A copy that always comes first and throws the new cookie away, so that the one it has stays the older of the two.
expect 200 "signing in" in_as copied Ann
copy=$(token copied)
for day in 1 2 3; do
  age 1; expect 200 "a copy that comes first, day $day" ask -H "Cookie: erf-device=$copy" $url/api/apps
done
age 1; ask -H "Cookie: erf-device=$copy" $url/api/apps >/dev/null
expect 401 "a copy that comes first, day 4" ask -H "Cookie: erf-device=$copy" $url/api/apps
expect 401 "the device it was copied from, so that people notice" as copied apps
expect 200 "other devices" as first apps
before=$(token first); age 1
expect 404 "a refused request on a new day" as first devices/x/remove "{}"
[ "$(token first)" != "$before" ] || fail "a refused request loses the new cookie"
before=$(token first); age 1
for n in 1 2 3; do expect 403 "a change without the headers" ask -b $work/first -c $work/first -d "{}" $url/api/apps/jackett/install; done
expect 200 "after that" as first apps
[ "$(token first)" != "$before" ] || fail "a request from elsewhere uses up the new cookie"
# Last here in a month, by a clock that was wrong: or a copy would keep working until then.
before=$(token first); age -30; expect 200 "after a wrong clock" as first apps
[ "$(token first)" != "$before" ] || fail "no new cookie after a wrong clock"
expect 200 "signing out the copied device" as first devices/$(device copied)/remove "{}"
echo "ok: cookies change daily and end when unused"

restart
refused password-needed 403 "adding someone with only the cookie" as first people/add "{\"name\":\"Sam\"}"
refused password-needed 403 "an invite with only the cookie" as first people/$(id Ann)/invite "{}"
refused password-needed 403 "a change with only the cookie" as first people/$(id Ann)/change "{\"name\":\"Anna\"}"
for what in show replace; do refused password-needed 403 "the recovery code with only the cookie" as first backup-code/$what "{}"; done
refused wrong-password 403 "a wrong password again" as first password/confirm "{\"password\":\"wrong horse battery\"}"
expect 200 "the password again" as first password/confirm "{\"password\":\"$good\"}"
[ "$(body ".seconds")" = 300 ] || fail "for how long: $(cat $work/body)"
# Not for another device, nor for a copy of the cookie: it lacks what the page got.
sure first; mine=$proof
expect 200 "signing in elsewhere" in_as elsewhere Ann
refused password-needed 403 "with what another device got" as elsewhere people/add "{\"name\":\"Sam\"}"
proof=; refused password-needed 403 "a copied cookie, just after that" as first people/add "{\"name\":\"Sam\"}"
proof=$mine; expect 404 "with it" as first people/x/invite "{}"
expect 200 "signing in" in_as elsewhere Ann; proof=$(body .proof)
expect 404 "right after signing in" as elsewhere people/x/invite "{}"
expect 200 "signing out" as elsewhere sign-out "{}"
sure first
expect 200 "adding Sam" as first people/add "{\"name\":\"Sam\"}"
sam=$(body .id) invite=$(body .code)
[ $(($(body .until) - $(date +%s))) -gt 604000 ] || fail "not for 7 days: $(cat $work/body)"
refused wrong-password 403 "signing in without a password" in_as sam Sam; cmp -s $work/body $work/wrong || fail "an invited name can be told apart: $(cat $work/body)"
for name in Ann Nobody Sam; do
  restart; curl -s -o /dev/null -w "%{time_total}\n" -H "Origin: $url" -H "X-Erf: 1" -H "Content-Type: application/json" -d "{\"name\":\"$name\",\"password\":\"wrong horse battery\",\"device\":\"x\"}" $url/api/sign-in
done > $work/times
awk "{ if (NR == 1) known = \$1; else if (\$1 < known / 3 || \$1 > known * 3) exit 1 }" $work/times || fail "names can be told apart by time: $(paste -sd" " $work/times)"
sure first; expect 200 "looking at the invite" as sam codes/look "{\"code\":\"$invite\"}"
[ "$(body .person)" = Sam ] || fail "the invite is for $(body .person)"
as first people >/dev/null
[ "$(body "map([.name, .role, .hasPassword, .invite != null, .isMe] | join(\" \")) | join(\", \")")" = "Ann admin true false true, Sam member false true false" ] || fail "people: $(cat $work/body)"
new=$(as first people/$sam/invite "{}" >/dev/null; body .code)
refused code-refused 403 "a replaced invite" use sam $invite "$good"
for n in 1 2 3; do use race$n $new "words for race $n" >> $work/race & sleep 0.02; done; wait
[ "$(grep -oE "200|403|500" $work/race | sort | paste -sd" " -)" = "200 403 403" ] || fail "used more than once: $(cat $work/race)"
restart; sure first; expect 200 "another invite" as first people/$sam/invite "{}"; invite=$(body .code)
expect 200 "choosing a password by the invite" use sam $invite "$good"
[ "$(state race1) $(state race2) $(state race3)" = "signed-out signed-out signed-out" ] || fail "still signed in after a new password"
expect 200 "the member" as sam apps
[ "$(body "[.me.name, .me.role, (.me.permissions | join(\" \"))] | join(\", \")")" = "Sam, member, status.read apps.open apps.restart devices.own" ] || fail "what a member sees: $(body .me)"
as sam session >/dev/null; [ "$(body .me.id)" = "$sam" ] || fail "the session says something else: $(cat $work/body)"
restart; sure first; expect 200 "a second device" in_as sam2 Sam
invite=$(as first people/$sam/invite "{}" >/dev/null; body .code)
expect 200 "the old password until the invite is used" in_as sam3 Sam
expect 200 "forgot the password" use sam4 $invite "other horse battery"
[ "$(state sam) $(state sam2) $(state sam3)" = "signed-out signed-out signed-out" ] || fail "devices from before the new password"
refused wrong-password 403 "the old password" in_as sam Sam
expect 200 "the new password" in_as sam Sam "other horse battery"
restart
refused wrong-password 403 "a new password without the old" as sam password "{\"current\":\"$good\",\"password\":\"$good\"}"
refused password-short 400 "a new short password" as sam password "{\"current\":\"other horse battery\",\"password\":\"short\"}"
expect 200 "a new password" as sam password "{\"current\":\"other horse battery\",\"password\":\"$good\"}"
[ "$(state sam) $(state sam4)" = "signed-in signed-out" ] || fail "which devices a new password signs out: $(state sam) $(state sam4)"
expect 200 "signing in with it" in_as sam2 Sam
expect 200 "signing out" as sam2 sign-out "{}"
expect 401 "after signing out" as sam2 apps
expect 200 "others stay signed in" as sam apps
sure first
invite=$(as first people/$sam/invite "{}" >/dev/null; body .code)
expect 200 "a new password, with an invite open" as sam password "{\"current\":\"$good\",\"password\":\"$good\"}"
refused code-refused 403 "an invite from before a new password" use thief $invite "$good"
invite=$(as first people/$sam/invite "{}" >/dev/null; body .code)
expect 200 "a new role, with an invite open" as first people/$sam/change "{\"role\":\"admin\"}"
refused code-refused 403 "an invite from before a new role" use thief $invite "$good"
expect 200 "back to member" as first people/$sam/change "{\"role\":\"member\"}"
in_as sam Sam >/dev/null
invite=$(as first people/$sam/invite "{}" >/dev/null; body .code)
expect 200 "a new name, with an invite open" as first people/$sam/change "{\"name\":\"Sam\"}"
expect 200 "which keeps the invite" as thief codes/look "{\"code\":\"$invite\"}"
proof=; refused password-needed 403 "their own name with only the cookie" as sam me/name "{\"name\":\"Samuel\"}"
sure sam; expect 200 "signing in once more" in_as sam5 Sam
refused name-taken 409 "taking the name of someone else" as sam me/name "{\"name\":\" aNN\"}"
refused name-invalid 400 "taking no name" as sam me/name "{\"role\":\"admin\"}"
expect 200 "their own name" as sam me/name "{\"name\":\"Samuel\",\"role\":\"admin\"}"
as sam5 session >/dev/null; [ "$(body ".me.name + .me.role")" = Samuelmember ] || fail "a new name on another device: $(cat $work/body)"; as sam5 sign-out "{}" >/dev/null
expect 200 "which keeps the invite" as thief codes/look "{\"code\":\"$invite\"}"
logged "^Sam (device .*) changed Sam (member) to Samuel (member)$" || fail "their own name is not in the log"
expect 200 "other capitals" as sam me/name "{\"name\":\"SAMUEL\"}"
erf people change Ann --last-day 2099-01-31; expect 200 "without an Admin who can manage people" as sam me/name "{\"name\":\"Sam\"}"; erf people change Ann --last-day none
in_as first Ann >/dev/null
proof=; expect 403 "withdrawing by a member" as sam people/$sam/invite/withdraw "{}"
expect 200 "withdrawing the invite, without the password again" as first people/$sam/invite/withdraw "{}"
refused code-refused 403 "an invite that was withdrawn" use thief $invite "$good"
expect 404 "withdrawing it twice" as first people/$sam/invite/withdraw "{}"
expect 200 "someone whose invite was withdrawn stays signed in" as sam apps
logged "^Ann (device .*) withdrew the invite link of Sam (member)$" || fail "withdrawing is not in the log"
echo "ok: people choose their own password, by invite"

restart; sure sam
# Ids that do not exist: 404 is allowed but not there, 403 is not allowed.
expect 404 "restart by a member" as sam apps/nope/restart "{}"
expect 403 "a member, GET people" as sam people
for path in apps/nope/{install,remove,start,stop} people/x/{change,remove,invite} updates/{look,install}; do
  expect 403 "a member, POST $path" as sam $path "{\"name\":\"x\"}"
done
for path in updates/{look,install}; do expect 202 "an Admin, POST $path" as first $path "{\"version\":\"0.4.2\"}"; done
for version in "" ../0.4.2 0.4 "0.4.2\\n"; do expect 400 "installing \"$version\"" as first updates/install "{\"version\":\"$version\"}"; done
sure sam; for what in show replace; do expect 403 "a member, the recovery code" as sam backup-code/$what "{}"; done
sure first
for path in apps/nope/{install,remove,start,stop} people/x/{change,remove,invite}; do
  expect 404 "an Admin, POST $path" as first $path "{\"name\":\"x\"}"
done
expect 403 "a member adding people" as sam people/add "{\"name\":\"Eve\",\"role\":\"admin\"}"
expect 403 "a member changing itself" as sam people/$sam/change "{\"role\":\"admin\"}"
expect 403 "a member inviting itself" as sam people/$sam/invite "{}"
own=$(device sam) anns=$(device first) ann=$(id Ann)
as sam devices >/dev/null
[ "$(body "map(.id + .personName) | join(\" \")")" = "${own}Sam" ] || fail "a member sees more than its own devices: $(cat $work/body)"
expect 200 "a member renaming its own" as sam devices/$own/rename "{\"name\":\"Mine\"}"
expect 404 "a member renaming another" as sam devices/$anns/rename "{\"name\":\"Mine\"}"
expect 404 "a member signing out another" as sam devices/$anns/remove "{}"
# The order of the apps on Home. Of one person, on all their devices.
order() { as $1 me/app-order "{\"order\":$2}"; }
order_of() { as $1 apps >/dev/null; body ".appOrder | @json"; }
as sam apps >/dev/null; mine=$(body ".apps | keys | reverse | @json"); one=$(jq -c ".[:1]" <<<"$mine")
[ "$(order_of sam)" = null ] || fail "an order before anyone chose one"
expect 200 "an order" order sam "$mine"
[ "$(order_of sam) $(order_of first)" = "$mine null" ] || fail "the order: $(order_of sam), and of Ann $(order_of first)"
for wrong in null 1 "\"jackett\"" "{\"length\":0}" "[\"nope\"]" "[\"constructor\"]" "[1]" "[[\"jackett\"]]" "$(jq -c ". + ." <<<"$one")" "$(jq -c ". + [range(500) | tostring]" <<<"$mine")"; do
  expect 400 "as an order, $wrong" order sam "$wrong"
done
restart; [ "$(order_of sam)" = "$mine" ] || fail "changed by what was refused, or gone after a restart: $(order_of sam)"
expect 200 "on another device" in_as sam4 Sam; [ "$(order_of sam4)" = "$mine" ] || fail "another order on another device"
expect 200 "another order" order sam4 "$one"; [ "$(order_of sam)" = "$one" ] || fail "the first device has $(order_of sam)"
sam() { as first people/$sam/change "$1"; }
sure first
expect 200 "a new role" sam "{\"role\":\"admin\"}"
expect 401 "which signs out" as sam people
expect 200 "signing in with a new role" in_as sam Sam; expect 200 "which works" as sam people
expect 200 "back to member" sam "{\"role\":\"member\"}"
expect 401 "the old role ends at once" as sam people
expect 200 "signing in as a member" in_as sam Sam; expect 403 "without the old role" as sam people
expect 200 "a new name" sam "{\"name\":\"Samuel\"}"
expect 200 "signing in with the new name" in_as sam2 samuel
refused wrong-password 403 "signing in with the old name" in_as sam3 Sam
expect 200 "the name from before" sam "{\"name\":\"Sam\"}"
expect 200 "an end" sam "{\"expiresAt\":$(($(date +%s) + 3))}"
expect 200 "before the end" as sam apps
# What a page gets live goes on for as long as they may see it: numbers come every ten seconds.
live() { curl -sN -m 40 -H "X-Erf: 1" -b $work/$1 "$url/api/live?range=hour" > $work/live-$1; }
live sam & live first & sleep 2
invite=$(as first people/$sam/invite "{}" >/dev/null; body .code)
sleep 4
expect 401 "after the end" as sam apps
sleep 1; seen=$(wc -c < $work/live-sam); [ "$seen" -gt 100 ] || fail "nothing live before the end"
sleep 21; [ "$(wc -c < $work/live-sam)" = "$seen" ] || fail "live goes on after the end"
[ "$(grep -c "^event: point" $work/live-first)" -ge 1 ] || fail "others get nothing live"
expect 401 "live, signed out" as stranger live?range=hour
# A page of an app can make a browser ask, with the cookie, but not with this header.
for path in live?range=hour apps/jackett/log apps/jackett/traffic apps/jackett/connections; do expect 403 "$path, for a page of an app" ask -b $work/first "$url/api/$path"; done
expect 403 "live, from elsewhere" ask -H "X-Erf: 1" -H "Origin: http://localhost:9117" -b $work/first "$url/api/live?range=hour"
expect 403 "HEAD of live" ask -I -H "X-Erf: 1" -b $work/first "$url/api/live?range=hour"
[ "$(state sam)" = signed-out ] || fail "after the end, the page still works"
cp $work/sam $work/lost
restart; sure first
refused access-ended 403 "signing in after the end" in_as sam3 Sam
refused wrong-password 403 "which only shows with the right password" in_as sam3 Sam "wrong horse battery"
use sam3 $invite "$good" >/dev/null; expect 401 "an invite after the end" as sam3 apps
# As an app on another port can make a browser send.
expect 200 "a planted cookie of someone whose time is over" ask -H "Cookie: erf-device=$(token sam); erf-device=$(token first)" $url/api/apps
[ "$(body .me.name)" = Ann ] || fail "a planted cookie changes who it is: $(body .me)"
expect 200 "an end soon" sam "{\"expiresAt\":$(($(date +%s) + 2))}"; expect 200 "signing in before it" in_as lost Sam
sleep 2.2; expect 200 "no end" sam "{\"expiresAt\":null}"
expect 401 "a device from before the end" as lost apps
expect 200 "signing in without an end again" in_as sam3 Sam
expect 200 "with the cookie of an older device planted" ask -H "Cookie: erf-device=$(token first); erf-device=$(token sam3)" $url/api/apps
[ "$(body .me.name)" = Sam ] || fail "a planted cookie wins from who just signed in: $(body .me)"
refused name-taken 409 "a name twice" as first people/add "{\"name\":\" sam\"}"
refused name-taken 409 "a new name that is taken" as first people/$sam/change "{\"name\":\"ANN\"}"
expect 400 "an unknown role" as first people/add "{\"name\":\"Eve\",\"role\":\"constructor\"}"
expect 400 "a new person whose time is over" as first people/add "{\"name\":\"Eve\",\"expiresAt\":1}"
expect 400 "an end that is no day" sam "{\"expiresAt\":\"soon\"}"
expect 400 "an end beyond all days" sam "{\"expiresAt\":9000000000000}"
[ "$(sql "select count(*) from user")" = 2 ] || fail "saved in spite of that: $(erf people)"

restart; sure first; expect 200 "an Admin with a last day" sam "{\"role\":\"admin\",\"expiresAt\":$(($(date +%s) + 3600))}"
in_as sam3 Sam >/dev/null
sure sam3
expect 200 "with a last day, GET people" as sam3 people
expect 200 "with a last day, marking someone as Support" as sam3 people/$sam/change "{\"isSupport\":true}"
expect 200 "with a last day, the people again" as sam3 people
[ "$(body "map(select(.isSupport).name) | join(\" \")")" = Sam ] && [ "$(body "map(select(.name == \"Sam\"))[0].role")" = admin ] || fail "the mark: $(cat $work/body)"
expect 404 "with a last day, installing" as sam3 apps/nope/install "{}"
sure first; expect 200 "adding a member" as first people/add "{\"name\":\"Kim\"}"
kim=$(body .id); expect 200 "the member" use kim $(body .code) "$good"
kims=$(device kim)
expect 200 "with a last day, renaming the device of a member" as sam3 devices/$kims/rename "{\"name\":\"Kims\"}"
logged "^Sam (device .*) renamed device $kims from kim to Kims$" || fail "renaming is not in the log"
expect 200 "with a last day, signing out the device of a member" as sam3 devices/$kims/remove "{}"
expect 401 "that device" as kim apps
as sam3 session >/dev/null
[ "$(body ".me.permissions as \$has | [\"people.manage\", \"apps.public\", \"backups.code\", \"devices.manage\", \"apps.network\"] | map(. as \$one | \$has | index(\$one) != null) | all")" = true ] || fail "with a last day: $(body .me)"

expect 200 "an Admin without a password" as first people/add "{\"name\":\"Bo\",\"role\":\"admin\"}"
for change in "change {\"role\":\"member\"}" "change {\"expiresAt\":1999999999}" "remove {}"; do
  refused last-admin 409 "the last lasting Admin with a password: $change" as first people/$ann/${change%% *} "${change#* }"
done
expect 200 "removing Bo" as first people/$(id Bo)/remove "{}"
expect 200 "a member again" sam "{\"role\":\"member\",\"expiresAt\":null}"
expect 200 "removing Kim" as first people/$kim/remove "{}"
logged "^Ann (device .*) removed Kim (member)$" || fail "removing someone is not in the log"
[ "$(sql "select count(*) from session where userId = \"$kim\"") $(sql "select count(*) from account where userId = \"$kim\"")" = "0 0" ] || fail "something is left of Kim"
echo "ok: everyone can do what their role allows, as long as it lasts"

called() { as stranger session >/dev/null; body "[.hostName, .name] | @json"; }
before=$(called); host=$(body .hostName)
[ "$(body "has(\"name\")")" = false ] && [ "$(erf name --json)" = "{\"name\":null}" ] || fail "a name that nobody gave: $before"
expect 401 "a stranger naming the box" as stranger look "{\"name\":\"x\"}"
in_as sam Sam >/dev/null; expect 403 "a member naming the box" as sam look "{\"name\":\"x\"}"
for body in "{}" "{\"name\":7}" "{\"name\":[\"x\"]}" "{\"color\":\"#0b5cad\"}"; do expect 400 "naming the box $body" as first look "$body"; done
refused name-invalid 400 "a long name for the box" as first look "{\"name\":\"$(printf "x%.0s" $(seq 41))\"}"
refused name-invalid 400 "a name of only control characters" as first look "{\"name\":\"\\u001b\\u0007\"}"
[ "$(called)" = "$before" ] || fail "changed by what was refused: $(called)"
expect 200 "naming the box" as first look "{\"name\":\"  Ann\\u0027s\\u001b[2J\\n\\u2028\\u202e <b>box</b> 🏡 \"}"
named="[\"$host\",\"Ann$(printf "\047")s[2J <b>box</b> 🏡\"]"; [ "$(called)" = "$named" ] || fail "the box is called $(called)"
as sam apps >/dev/null; [ "$(body .look.name)" = "$(erf name --json | jq -r .name)" ] || fail "a member sees another name: $(body .look)"
restart; [ "$(called)" = "$named" ] || fail "after a restart it is called $(called)"
expect 200 "an empty name" as first look "{\"name\":\" \"}"; [ "$(called)" = "$before" ] || fail "still called $(called)"
erf name set "Living room" | has "^Living room$" && [ "$(called)" = "[\"$host\",\"Living room\"]" ] || fail "erf name: $(called)"
for wrong in "Living room" "set Living room" "reset x" --nope; do code=0; erf name $wrong 2>/dev/null || code=$?; [ $code = 2 ] || fail "erf name $wrong ended with $code"; done
erf name reset | has "^$host$" && [ "$(called)" = "$before" ] || fail "erf name reset: $(called)"
echo "ok: a name for the box"

restart; sure first; expect 200 "signing in" in_as sam Sam; own=$(device sam)
# Starts while it is still in, and is done after it was signed out.
{ printf "{"; sleep 2; printf "}"; } | curl -s -m 10 -o /dev/null -w "%{http_code}" -b $work/sam -T - -X POST -H "Origin: $url" -H "X-Erf: 1" -H "Content-Type: application/json" $url/api/devices/$own/remove > $work/slow &
sleep 1
expect 200 "signing out another device" as first devices/$own/remove "{}"
expect 401 "apps right after" as sam apps
wait $!
[ "$(cat $work/slow)" = 401 ] || fail "a request from before that returned $(cat $work/slow)"
expect 404 "signing it out twice" as first devices/$own/remove "{}"

invite=$(erf people add Lee --role admin | found); expect 200 "added by root" use lee $invite "$good"; expect 200 "Lee, an Admin" as lee people
erf people | has "^Lee (admin)$" || fail "erf people: $(erf people)"
erf people | has "^  lee  Last used today. Signed in today.$" || fail "erf people: $(erf people)"
[ "$(erf people --json | jq -r ".[] | select(.name == \"Lee\") | .devices[].name")" = lee ] || fail "erf people --json: $(erf people --json)"
cp $work/lee $work/lee1; rm $work/lee; expect 200 "another device of that name" in_as lee Lee
two=$(erf people sign-out Lee --device lee 2>&1) && fail "signs out one of two: $two"
one=$(sql "select id from session where deviceName = \"lee\" order by rowid limit 1"); one=${one:0:8}
grep "^  $one  Last used" <<<"$two" >/dev/null || fail "two of that name: $two"
erf people | has "^  lee ($one)  Last used" || fail "erf people: $(erf people)"
erf people rename-device Lee --device $one --name "Old phone" | has "called Old phone now"
two=$(erf people sign-out Lee --device "old phone" 2>&1 </dev/null) && fail "signs out without a yes: $two"; [[ $two == *--yes* ]] || fail "what is missing: $two"
erf people sign-out Lee --device "old phone" --yes >/dev/null
expect 401 "the one that was renamed" as lee1 apps; expect 200 "the other one" as lee apps
two=$(erf people remove Lee 2>&1 </dev/null) && fail "removes without a yes: $two"; [[ $two == *--yes* ]] || fail "what is missing: $two"
erf people change Lee --support on | has "^Lee (admin, support)$" && erf people change Lee --support off | has "^Lee (admin)$" || fail "support: $(erf people)"
erf people change lee --name "Lee Ann"; erf people | has "^Lee Ann (admin)$" || fail "renamed by root: $(erf people)"
expect 200 "still signed in" as lee people; erf people change "lee ann" --name Lee
erf people change lee --role member; in_as lee Lee >/dev/null; expect 403 "a role from root" as lee people
erf people change Lee --last-day 2020-01-31; expect 401 "a last day from root" as lee apps
erf people | has "^Lee (member, ended 2020-01-31)$" || fail "erf people: $(erf people)"
[ -z "$(device lee)" ] || fail "still signed in after a last day in the past"
erf people change Lee --last-day none; restart; expect 200 "no last day from root" in_as lee Lee
erf people sign-out lee --device lee --yes; expect 401 "signed out by root" as lee apps
expect 200 "reset by root" use lee $(erf people reset lee | found) "other horse battery"
erf people | has "^Lee (member)$" || fail "erf people: $(erf people)"
restart; expect 200 "a claim code at the console" use max $({ sleep 1; echo; } | erf claim-code --console | found) "$good" Max
expect 200 "a new Admin" as max people
restart; expect 200 "a new password at the console" use max2 $({ sleep 1; echo ann; } | erf claim-code --console | found) "other horse battery"
[ "$(state first)" = signed-out ] || fail "Ann is still signed in"
as max2 session >/dev/null; [ "$(body .me.name)" = Ann ] || fail "the console made an invite for $(cat $work/body)"
invite=$(erf people reset Lee | found); erf people withdraw lee
refused code-refused 403 "withdrawn by root" as lee codes/look "{\"code\":\"$invite\"}"
erf people remove max --yes; erf people remove Lee --yes; expect 401 "removed by root" as lee apps
restart; good="other horse battery"; expect 200 "signing in" in_as ann Ann; sure ann
expect 200 "adding Bob" as ann people/add "{\"name\":\"Bob\",\"role\":\"admin\"}"; bob=$(body .id)
good="correct horse battery"; expect 200 "Bob" use bob $(body .code) "$good"; sure bob; bobs=$proof
# He keeps the box busy checking his password, so that his request still waits when he is removed.
for n in 1 2 3 4; do expect 200 "Bob on more devices" in_as busy$n Bob; done
mkdir $work/behind; cp $work/bob $work/busy? $work/behind/
(
  work=$work/behind proof=$bobs
  for n in 1 2 3 4; do for _ in 1 2 3; do as busy$n password/confirm "{\"password\":\"$good\"}" >/dev/null & done; done
  sleep 0.2; as bob people/add "{\"name\":\"Mallory\",\"role\":\"admin\"}" > $work/code
  wait
) & sleep 0.4; erf people remove Bob --yes; wait $!
[ "$(cat $work/behind/code) $(sql "select count(*) from user where name = \"Mallory\"")" = "401 0" ] || fail "someone who was removed still adds an Admin: $(cat $work/behind/code)"
good="other horse battery"
echo "ok: root and the console can let anyone in again"

restart; good="other horse battery"
expect 200 "the browser Ann uses" in_as known Ann
# Of the length of a real one in letters, but not in bytes.
expect 200 "with a strange cookie planted" ask -H "Cookie: erf-known=a.b.a$(printf "\303\251%.0s" $(seq 21))" -H "Origin: $url" -H "X-Erf: 1" -H "Content-Type: application/json" -d "{\"name\":\"Ann\",\"password\":\"$good\",\"device\":\"x\"}" $url/api/sign-in
for n in 1 2 3 4 5; do refused wrong-password 403 "guessing" in_as guesser Ann "guess number $n of many"; done
refused wait 429 "guessing too often" in_as guesser Ann "guess number 6 of many"
[ "$(body ".seconds > 50 and .seconds <= 60")" = true ] || fail "how long: $(cat $work/body)"
refused wait 429 "the right password after guessing" in_as guesser Ann
refused wait 429 "another name after guessing" in_as guesser Sam "correct horse battery"
refused wait 429 "a code after guessing" as guesser codes/look "{\"code\":\"1111-1111\"}"
# From another address: Ann has to wait where she never was, but not where she signed in before.
if [ "$(curl -s -4 -o /dev/null -w "%{http_code}" $url/api/session)$(curl -s -6 -o /dev/null -w "%{http_code}" $url/api/session)" = 200200 ]; then
  restart
  via=-6; for n in 1 2 3 4 5; do refused wrong-password 403 "guessing" in_as guesser Ann "guess number $n of many"; done
  via=-4; refused wait 429 "Ann on a new device" in_as fresh Ann
  expect 200 "Ann on a device where she was" in_as known Ann
  via=-6; refused wait 429 "whoever guessed" in_as guesser Ann
else fail "needs both 127.0.0.1 and ::1"; fi
via=-6; restart
for n in $(seq 19); do expect 200 "a member signing in often" in_as often Sam "correct horse battery"; done
in_as often Sam "correct horse battery" >/dev/null
refused wait 429 "a member signing in too often" in_as often Sam "correct horse battery"
via=-4; expect 200 "Ann, meanwhile" in_as fresh Ann
expect 200 "Ann where she was, meanwhile" in_as known Ann
# As if that went on for a while.
sql "with recursive n(i) as (select 1 union all select i + 1 from n where i < 60) insert into session (id, expiresAt, token, createdAt, updatedAt, userId, deviceName, hash, missed, used) select \"many\" || i, \"2030\", \"many\" || i, \"2026-01-01T00:00:00Z\", \"x\", \"$(id Ann)\", \"many\", \"many\" || i, 0, 1 from n"
expect 200 "Ann, on many devices" in_as fresh Ann
[ "$(sql "select count(*) from session where userId = \"$(id Ann)\"")" = 50 ] || fail "devices of one person: $(sql "select count(*) from session where userId = \"$(id Ann)\"")"
expect 200 "the newest" as fresh apps
via=; restart
for n in $(seq 20); do in_as guess$n Sam "guess number $n of many" >> $work/many & done 2>/dev/null; wait
[ "$(grep -o "403" $work/many | wc -l | tr -d " ")" -le 5 ] || fail "many at once get through: $(cat $work/many)"
restart
for n in 1 2 3 4 5; do refused code-refused 403 "guessing a code" as guesser codes/look "{\"code\":\"1111-111$n\"}"; done
refused wait 429 "guessing codes too often" as guesser codes/look "{\"code\":\"$(claim)\"}"
restart
# People type their password as their name, too.
via=-6; for n in 1 2 3 4 5; do in_as typo "my secret password" Ann >/dev/null; done
via=-4; refused wait 429 "a name that nobody has, too often" in_as typo "my secret password" Ann; via=
logged "wrong tries with a password for an unknown name" || fail "guessing names is not in the log"
[ "$(log | grep -c "wrong tries with a password for Ann")" -ge 1 ] || fail "guessing is not in the log"
! log | grep -F -e "$good" -e "correct horse" -e "guess number" -e "my secret" -e "$new" -e "$invite" -e "$(token known)" -e "$(token first)" || fail "a secret in the log"
echo "ok: guessing is limited"

claim=$(claim); touch "${file%.sqlite}.before-update.sqlite"
erf people remove --all --yes
expect 401 "apps after root removed all" as known apps
[ "$(erf people)" = nobody ] || fail "people left: $(erf people)"
! grep -qa -e argon2id -e people.invalid $file || fail "people are still in the file"
[ ! -e "${file%.sqlite}.before-update.sqlite" ] || fail "the copy from before an update is left"
restart; refused code-refused 403 "a code from before that" use first $claim "$good" Ann
as first session >/dev/null; [ "$(body .isNew)" = true ] || fail "not new after removing all"
restart
echo "ok: root can start over"
rm -rf $work
'

# What takes a server with other numbers in it. Strangers together: 8 tries a minute instead of 60, as this Mac has only two
# addresses.
changed='
cp $dir/server/api.js $dir/server/api.good.js; sed -i.bak "s/MAX_TOTAL = 60/MAX_TOTAL = 8/" $dir/server/api.js; restart
'"${steps%%erf people remove --all --yes; restart*}"'
expect 200 "claiming" use known $(claim) "$good" Ann
for n in $(seq 10); do expect 200 "signing in often" in_as known$n Ann; done
expect 200 "a new device after that" in_as known Ann
via=-6; for n in 1 2 3 4 5; do in_as stranger Nobody >/dev/null; done
via=-4; for n in 1 2 3; do in_as stranger Somebody >/dev/null; done
refused wait 429 "a new device, while strangers guess" in_as fresh Ann
expect 200 "where Ann signed in before" in_as known Ann
expect 200 "and with her password again" as known password/confirm "{\"password\":\"$good\"}"
logged "too many tries with a password, from all devices together" || fail "strangers are not in the log"
echo "ok: strangers together cannot keep out who is known"

# When a last day passes: for good after 4 seconds instead of 10 minutes.
sed -i.bak -e "s/CHECK_EVERY = [^;]*;/CHECK_EVERY = 1000;/" -e "s/FOR_GOOD_AFTER = [^;]*;/FOR_GOOD_AFTER = 4000;/" $dir/server/api.js; via=; restart
left() { sql "select (select count(*) from session where userId = \"$1\") || \" \" || (select count(*) from erf_code where person = \"$1\")"; }
use sam $(erf people add Sam | found) "$good" >/dev/null; erf people reset Sam >/dev/null; sam=$(id Sam)
over() { sql "update user set endsAt = unixepoch() + $1 where name = \"Sam\""; }
over -1; sleep 2; expect 401 "after a last day" as sam apps
[ "$(left $sam)" = "1 1" ] || fail "for good right away: $(left $sam)"
over 60; sleep 1.5; expect 200 "when the clock was only wrong for a moment" as sam apps
over -1; chmod 500 $dir/state; sleep 7; pid=$(cat $dir/pid)
kill -0 $pid && expect 200 "the page while nothing can be written" ask $url/ || fail "the server stopped"
logged "ending access:" || fail "control: it could write"
chmod 700 $dir/state; sleep 2
[ "$(left $sam)" = "0 0" ] || fail "sessions and invites left after a last day: $(left $sam)"
logged "^the last day of Sam (member, until .*) is over: signed out$" || fail "the end is not in the log"
expect 200 "others" as known apps
# As root writes them down; a box of the checks has keys of the installation as well.
mkdir -p $dir/lib/ssh; echo "ssh-ed25519 AAAA $(id Ann) 1 laptop" > $dir/lib/ssh/admin
erf ssh-keys | has "^laptop  Ann  Added " || fail "erf ssh-keys: $(erf ssh-keys)"
for asked in "ssh-keys remove laptop" "people change Ann --role member" "people change Ann --last-day 2020-01-31" "people remove Ann" "people remove --all"; do
  said=$(erf $asked 2>&1 </dev/null) && fail "does not ask: $asked"
  [[ $said == *"the last SSH key"*--yes* ]] || fail "$asked: $said"
done
rm -r $dir/lib/ssh
echo "{\"state\":\"on\",\"address\":\"100.64.0.7\"}" > $dir/run/erf/remote.json
erf people reset Ann | has "^    http://maple.local/#/invite/" || fail "the link for at home: $(erf people reset Ann)"
erf people change Ann --support on >/dev/null; said=$(erf people reset Ann); rm $dir/run/erf/remote.json
[[ $said == *"with Tailscale"*"http://100.64.0.7/#/invite/"* ]] || fail "the link for who helps from elsewhere: $said"
erf people remove --all --yes; rm -rf $work
cp $dir/server/api.good.js $dir/server/api.js; restart
echo "ok: a last day that passes ends access"

# A picture and a colour for an app.
work=$(mktemp -d); proof=
use known $(claim) "$good" Ann >/dev/null; use sam $(erf people add Sam | found) "$good" >/dev/null
box() { jq "$1" $dir/etc/apps.json > $work/box; cat $work/box > $dir/etc/apps.json; }
# picture <file> <side> [noise]: as large as such a PNG can get
picture() {
  bun -e "const [side, noise] = [$2, ${3:-0}], { deflateSync, crc32 } = require(\"node:zlib\");
    const part = (name, data) => { const all = Buffer.concat([Buffer.from(name), data]), ends = Buffer.alloc(8); ends.writeUInt32BE(data.length); ends.writeUInt32BE(crc32(all), 4); return Buffer.concat([ends.subarray(0, 4), all, ends.subarray(4)]); };
    const head = Buffer.alloc(13); head.writeUInt32BE(side); head.writeUInt32BE(side, 4); head.set([8, 6], 8);
    const pixels = noise ? require(\"node:crypto\").randomBytes(side * (4 * side + 1)) : Buffer.alloc(side * (4 * side + 1), 200); for (let y = 0; y < side; y++) pixels[y * (4 * side + 1)] = 0;
    process.stdout.write(Buffer.concat([Buffer.from(\"89504e470d0a1a0a\", \"hex\"), part(\"IHDR\", head), part(\"IDAT\", deflateSync(pixels)), part(\"IEND\", Buffer.alloc(0))]))" > $work/$1
  sent $1
}
# sent <file> [shape]: what a page sends of it
sent() { printf "{\"picture\":{\"shape\":\"${2-fills}\",\"png\":\"%s\"}}" "$(base64 < $work/$1 | tr -d "\n")" > $work/$1.json; }
tile() { as $1 apps/jackett/tile "$2"; }
now() { as sam apps > /dev/null; body ".apps.jackett | $1"; }
picture good.png 512 1; picture other.png 512; picture small.png 511
expect 409 "an app that is not installed" tile known "{\"color\":\"#0b5cad\"}"
box ".apps.jackett += { enabled: true, icon: \"apps/jackett/icon.png\" }"
expect 401 "a stranger" tile stranger "{\"color\":\"#0b5cad\"}"
expect 413 "a stranger, with a picture" tile stranger @$work/good.png.json
expect 403 "a member" tile sam @$work/good.png.json
expect 413 "a picture for something else" as known me/name @$work/good.png.json
expect 413 "the same, without saying how much it is" ask -H "Transfer-Encoding: chunked" -H "Origin: $url" -H "X-Erf: 1" -H "Content-Type: application/json" -d @$work/good.png.json $url/api/sign-in
expect 401 "a little, without saying how much it is" ask -H "Transfer-Encoding: chunked" -H "Origin: $url" -H "X-Erf: 1" -H "Content-Type: application/json" -d "{}" $url/api/apps/jackett/restart
for color in blue "#0B5CAD" "#0b5cad;x" "url(x)"; do expect 400 "the colour $color" tile known "{\"color\":\"$color\"}"; done
expect 400 "nothing" tile known "{}"
expect 400 "a small one" tile known @$work/small.png.json
echo "<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(1)</script></svg>" > $work/x.png; sent x.png; expect 400 "an SVG that is called PNG" tile known @$work/x.png.json
head -c 1200000 /dev/zero | cat $work/other.png - > $work/large.png; sent large.png; expect 413 "a large one" tile known @$work/large.png.json
for shape in wide toString; do sent other.png $shape; expect 400 "the shape $shape" tile known @$work/other.png.json; done; sent other.png fits
[ "$(now "[.icon, .tile] | @json")" = "[\"apps/jackett/icon.png\",null]" ] || fail "changed by what was refused: $(now .)"
expect 200 "a colour" tile known "{\"color\":\"#0b5cad\"}"
expect 200 "a picture" tile known @$work/good.png.json
[ "$(now ".tile | @json")" = "{\"color\":\"#0b5cad\",\"picture\":\"fills\"}" ] || fail "a member sees $(now .tile)"
icon=$(now .icon); curl -s -D $work/headers -o $work/got "$url/$icon"
cmp $work/got $work/good.png || fail "another picture"
for line in "content-type: image/png" "x-content-type-options: nosniff" "content-security-policy: .*sandbox"; do tr -d "\r" < $work/headers | has -ix "$line" || fail "no $line: $(cat $work/headers)"; done
restart; [ "$(now .icon)" = "$icon" ] || fail "gone after a restart"
# The same statement as in erf-backup, which keeps this table.
sql "vacuum into \"$work/backup.sqlite\""; [ "$(sqlite3 $work/backup.sqlite "$(tr "\042" "\047" <<<"select length(value) from erf_setting where name = \"picture:jackett\"")")" = $(wc -c < $work/good.png | xargs) ] || fail "not whole in the backup"
sed -i.bak "s/MIN_FREE = [^;]*;/MIN_FREE = Infinity;/" $dir/server/api.js; restart
expect 507 "a picture on a full box" tile known @$work/other.png.json; [ "$(now .icon)" = "$icon" ] || fail "a full box loses the picture"
cp $dir/server/api.good.js $dir/server/api.js; restart
sent other.png lines; expect 200 "an icon" tile known @$work/other.png.json; [ "$(now .tile.picture)" = lines ] || fail "an icon that is $(now .tile)"
sent other.png fits; expect 200 "another picture" tile known @$work/other.png.json
[ "$(now .tile.picture)" = fits ] && expect 404 "the one before" ask $url/$icon || fail "still the one before"
expect 200 "back to its own" tile known "{\"picture\":null,\"color\":null}"
[ "$(now "[.icon, .tile] | @json")" = "[\"apps/jackett/icon.png\",null]" ] || fail "not back: $(now .)"
expect 200 "a picture" tile known @$work/good.png.json; icon=$(now .icon)
status() { echo "{\"id\":\"x\",\"app\":\"jackett\",\"time\":$(($(date +%s) + $1)),\"state\":\"$2\",\"patch\":$3}" > $dir/lib/apply/x.json; }
box ".apps.jackett.enabled = false"
for other in "1 applied {\"enabled\":false}" "1 failed {\"deleteData\":true}" "-100 applied {\"deleteData\":true}"; do status $other; [ "$(now .icon)" = "$icon" ] || fail "gone after $other"; done
status 1 applied "{\"deleteData\":true}"
[ "$(now "[.icon, .tile] | @json")" = "[\"apps/jackett/icon.png\",null]" ] && expect 404 "its picture" ask $url/$icon && [ "$(sql "select count(*) from erf_setting where name like \"%:jackett\"")" = 0 ] || fail "left after its data was deleted"
erf people remove --all --yes; rm -rf $work $dir/lib/apply/x.json; restart
echo "ok: a picture and a colour for an app"
'

. "$repo/checks/local-box.sh"
local_box() {
  start_local_box
  (eval "$steps") || { tail -n 20 "$dir/log"; exit 1; }
  (eval "$changed") || { tail -n 20 "$dir/log"; exit 1; }
  address=$(bun -e 'console.log(Object.values(require("node:os").networkInterfaces()).flat().find((one) => one.family === "IPv4" && !one.internal).address)')
  [ "$(curl -s -o /dev/null -w "%{http_code}" "http://$address:$port/api/session")" = 403 ] || { echo "FAIL: the API answers the box's own address"; exit 1; }
  [ -n "${PLAYWRIGHT:-}" ] || return 0
  for browser in chromium webkit firefox; do erf people remove --all --yes; restart; URL=http://127.0.0.1:$port SERVER=$dir node "$repo/checks/16-browsers.mjs" $browser; done
}

# KEEP leaves it running, with a code to get in, to look at the UI.
(
  local_box
  [ -n "${KEEP:-}" ] || exit 0
  erf claim-code; echo "Really at $url, until Ctrl-C"
  while sleep 1; do :; done
)
echo "PASS on this Mac"
[ -z "${LOCAL:-}" ] || exit 0

[ -n "${SKIP_SWITCH:-}" ] || "$repo/checks/01-skeleton.sh" | tail -n 1
. "$repo/checks/target.sh"
box() { on_box bash -c "$prelude$(cat)"; }
prelude='
PATH=$PATH:$(nix build --no-link --print-out-paths nixpkgs#jq.bin)/bin
url=http://localhost file=/var/lib/erf/people/people.sqlite
sqlite=$(nix build --no-link --print-out-paths nixpkgs#sqlite.bin)/bin/sqlite3
sql() { $sqlite -cmd ".timeout 5000" $file "$(tr "\042" "\047" <<<"$1")"; }
log() { journalctl -q -o cat -u erf-dashboard; }
restart() { systemctl restart erf-dashboard; curl -s --retry 20 --retry-delay 1 --retry-connrefused -o /dev/null $url/api/session; }
'
box <<<"$steps"
box <<'EOF'
set -euo pipefail
fail() { echo "FAIL: $1"; exit 1; }
app() { runuser -u erf-jackett -- env DOCKER_HOST=unix:///run/user/39117/docker.sock DOCKER_CONFIG=/var/empty $docker "$@"; }
drop() { app rm -f check-16; app rmi check-16; } >/dev/null 2>&1
trap 'drop || true; systemctl is-active -q erf-app-jackett.target || systemctl stop user@39117; systemctl reload erf-egress; erf people remove --all --yes; restart' EXIT

# As in checks/10: an app on a network of its own, and one on the box's.
docker=$(nix build --no-link --print-out-paths nixpkgs#docker-client.out)/bin/docker nft=$(nix build --no-link --print-out-paths nixpkgs#nftables)/bin/nft
busybox=$(nix build --no-link --print-out-paths nixpkgs#busybox)/bin/busybox
systemctl start user@39117; drop || true
# An empty image: all it runs is in the store.
tar -cT /dev/null | app import - check-16 >/dev/null
app run -d --name check-16 -v /nix/store:/nix/store:ro --user 0 --entrypoint $busybox check-16 sleep 600 >/dev/null
own=$(ip -4 route get 1.1.1.1 | grep -o "src [0-9.]*" | cut -d" " -f2)
as_app() { setpriv --reuid 35700 --regid 35700 --clear-groups "$@"; }
# Which also shows that it can be reached there.
[ "$(curl -s -m 5 -o /dev/null -w "%{http_code}" http://$own/api/session)" = 403 ] || fail "the API answers the box's own address, $own"
[ "$(curl -s -m 5 -o /dev/null -w "%{http_code}" -H "X-Forwarded-For: 10.9.9.9" -H "Connection: X-Forwarded-For" http://$own/api/session)" = 403 ] || fail "a visitor chooses which address it has"
! app exec check-16 $busybox wget -q -T 5 -O - http://$own/api/session 2>/dev/null || fail "an app reaches the API"
! as_app curl -s -m 5 -o /dev/null http://$own/api/session || fail "an app on the box's network reaches the API"
$nft flush chain inet erf output
refused=$(app exec check-16 $busybox wget -T 5 -O - http://$own/api/session 2>&1 || true)
systemctl reload erf-egress
grep -q 403 <<<"$refused" || fail "without the firewall, an app gets: $refused"
socket=/run/erf-dashboard/admin.sock
curl -sf -o /dev/null --unix-socket $socket $url/api/apps || fail "control: root cannot use the socket"
! as_app curl -s -m 5 -o /dev/null --unix-socket $socket $url/api/apps || fail "an app uses root's socket"
curl -sf -o /dev/null --unix-socket /run/erf-https/http.sock $url/api/session || fail "control: root cannot use the proxy's socket"
! as_app curl -s -m 5 -o /dev/null --unix-socket /run/erf-https/http.sock $url/api/session || fail "an app uses the proxy's socket"
guesses() { for n in $(seq 6); do curl -s -m 5 -o /dev/null -w "%{http_code} " -H "X-Forwarded-For: 10.9.9.$n" -H "Origin: $url" -H "X-Erf: 1" -H "Content-Type: application/json" -d '{"code":"1111-1111"}' $url/api/codes/look; done; }
[ "$(guesses)" = "403 403 403 403 403 429 " ] || fail "who says it has another address can go on guessing: $(guesses)"
restart
[ "$(stat -c %U:%a $file ${file%/*} | paste -sd" ")" = "erf:600 erf:700" ] || fail "modes: $(stat -c %U:%a $file ${file%/*})"
! as_app cat $file 2>/dev/null || fail "an app reads the people"
echo "ok: apps cannot get in"

# Signing in to installed apps: checks/209.
[ "$(curl -s -o /dev/null -w "%{redirect_url}" "$url/auth/oauth2/authorize?client_id=https%3A%2F%2Fexample.org%2Ftool.json")" = "$url/?error=invalid_client" ] || fail "a tool that nobody installed can ask"
curl -sf $url/auth/.well-known/openid-configuration | jq -e '.issuer and (has("registration_endpoint") or has("client_id_metadata_document_supported") | not)' >/dev/null || fail "tools that nobody installed are invited"

# Bun runs what a bunfig.toml in the folder says, and an app can write one in its own.
dir=$(mktemp -d); printf 'preload = ["./evil.ts"]\n' > $dir/bunfig.toml; echo 'console.log("EVIL")' > $dir/evil.ts
[[ $(cd $dir && $(nix-build --no-out-link -E "(import <nixpkgs> {}).bun" 2>/dev/null || true)/bin/bun /dev/null 2>&1 || true) == *EVIL* ]] || echo "control: not shown that bun does that here"
[[ $(cd $dir && erf people 2>&1) != *EVIL* ]] || fail "erf runs code from the folder it is started in"
rm -r $dir

screen=$(systemctl cat erf-screen | sed -n 's/^ExecStart=//p')
enter=$(grep -o '/nix/store/[^ ]*-erf-cant-sign-in' "$screen") || fail "Enter on the first screen does nothing for who can't sign in"
[ "$(systemctl show -p MainPID --value erf-screen)" != 0 ] || fail "the first screen shows nothing"
shown=$(sleep 6 | timeout 8 script -qc "$screen" /dev/null || true)
[[ $shown == *"$(erf claim-code | grep -oE '[0-9A-Z]{5}-[0-9A-Z]{5}')"* ]] || fail "the first screen does not show the code for the first visit: $shown"
erf name set "Ann's box" > /dev/null
shown=$(sleep 6 | timeout 8 script -qc "$screen" /dev/null || true); erf name reset > /dev/null
[[ $shown == *"Ann's box"*"http://$(hostname).local"* ]] || fail "the first screen does not show the box's name and address: $shown"
# entered <typed>...: what the terminal shows after Enter on the first screen
entered() { { sleep 5; for typed; do printf "$typed"; sleep 5; done; } | script -qc "$enter" /dev/null; }
pattern='[0-9A-Z]{4,5}-[0-9A-Z]{4,5}'
post() { curl -s -H "Origin: $url" -H "X-Erf: 1" -H "Content-Type: application/json" -d "$2" $url/api/$1; }
shown=$(entered "\n")
claim=$(grep -oE $pattern <<<"$shown" | head -n 1) || fail "no code after Enter: $shown"
[[ ${shown##*"$claim"} == *$'\e[3J'* ]] || fail "the code stays on the screen"
[ "$(post codes/use "{\"code\":\"$claim\",\"password\":\"correct horse battery\",\"name\":\"Console\",\"device\":\"x\"}" | jq .seconds)" = 300 ] || fail "the console's code does not work"
shown=$({ sleep 4; printf "\n"; sleep 4; printf "\n"; sleep 4; printf "\n"; sleep 2; } | timeout 16 script -qc "$screen" /dev/null || true)
[[ $shown == *"Press Enter"* ]] || fail "the first screen does not say how to get a code: $shown"
[ "$(grep -cE $pattern <<<"$shown")" = 1 ] || fail "not one code on the first screen, after Enter: $shown"
[[ ${shown%%[0-9A-Z][0-9A-Z][0-9A-Z][0-9A-Z]-*} == *"Press Enter"* ]] || fail "the first screen shows a code before anyone asked"
shown=$(entered "console\n" "\n")
[[ $shown =~ /invite/($pattern) ]] || fail "no invite for who can't sign in: $shown"
[ "$(post codes/look "{\"code\":\"${BASH_REMATCH[1]}\"}" | jq -r .person)" = Console ] || fail "the invite from the console does not work"
[[ $(entered "console\n" "\003") =~ $pattern.*\[3J ]] || fail "the code stays on the screen after Ctrl-C"
echo "ok: a code from the first screen, only when asked for"

systemctl start getty@tty2
for _ in $(seq 10); do ! ps -t tty2 -o user=,comm= | grep -qE "^root +-?bash$" || break; sleep 1; done
ps -t tty2 -o user=,comm= | grep -qE "^root +-?bash$" || fail "no shell on Alt+F2: $(ps -t tty2 -o user=,comm=)"
getty=$(systemctl cat getty@tty2 | sed -n 's/^ExecStart=\(.\)/\1/p' | tail -n 1)
shown=$({ sleep 5; printf "erf people\n"; sleep 5; printf "exit\n"; } | timeout 20 script -qc "${getty%%%I*} - linux" /dev/null || true)
[[ $shown == *"Console (admin"* ]] || fail "erf does not work in the shell: $shown"
echo "ok: a shell on the other screens"
EOF
echo PASS
