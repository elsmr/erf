#!/usr/bin/env bash
# One account for the box and its apps: Ann installs Immich and is in it as its admin, Bob as an ordinary user, and out of it
# when she removes him. With another app after it, such as `openwebui`: the same of that one, shorter. Immich's server reaches the box for that, and nothing else of it. Needs a box that checks/01 has been on.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/checks/target.sh"

read -r -d '' home_lib <<'EOF' || true
box=$(hostname).local me=10.66.9.1 at=$(hostname).local
# Another device at home: the box refuses to show itself its page for signing in.
ip netns add check-home 2>/dev/null || true
ip link add checkhome type veth peer name eth0 netns check-home 2>/dev/null || true
ip addr replace $me/24 dev checkhome; ip link set checkhome up
ip -n check-home addr replace 10.66.9.2/24 dev eth0; ip -n check-home link set eth0 up
# As someone's browser there. <person> <arguments of curl>
web() { local who=$1; shift; ip netns exec check-home curl -s -m 30 --resolve "$at:80:$me" --resolve "$box:$port:$me" -b /root/web-$who -c /root/web-$who "$@"; }
# signs_in <person>
signs_in() {
  rm -f /root/web-$1
  [ "$(web $1 -o /dev/null -w "%{http_code}" -H "Origin: http://$at" -H "X-Erf: 1" -H "Content-Type: application/json" -d "{\"name\":\"$1\",\"password\":\"correct horse battery\",\"device\":\"phone\"}" "http://$at/api/sign-in")" = 200 ] || fail "$1 can't sign in"
}
# opens_immich <person>: through the box, without typing anything. The answer is in /tmp/<person>.json.
opens_immich() {
  local back
  start=$(web $1 -H "Content-Type: application/json" -d "{\"redirectUri\":\"http://$box:$port/auth/login\"}" http://$box:$port/api/oauth/authorize | jq -r .url)
  [[ $start = "http://$box/auth/oauth2/authorize?"* ]] || fail "Immich doesn't send $1 to the box: $start"
  back=$(web $1 -o /dev/null -w "%{redirect_url}" "$start")
  [[ $back = "http://$box:$port/auth/login?"*code=* ]] || fail "the box doesn't send $1 back: $back"
  web $1 -H "Content-Type: application/json" -d "{\"url\":\"$back\"}" http://$box:$port/api/oauth/callback > /tmp/$1.json
}
# goes_by <person> <page that sends to the box>: prints with what code the box sends back
goes_by() {
  local start; start=$(web $1 -o /dev/null -w "%{redirect_url}" "http://$box:$port$2")
  [[ $start = "http://$at/auth/oauth2/authorize?"* ]] || { echo "$app does not send $1 to the box: $start" >&2; return 1; }
  web $1 -o /dev/null -w "%{redirect_url}" "$start"
}
# <app>_opens <person>: prints admin, user or nothing
openwebui_opens() {
  web $1 -o /dev/null "$(goes_by $1 /oauth/oidc/login)"
  web $1 -H "Authorization: Bearer $(awk "\$6 == \"token\" { print \$7 }" /root/web-$1)" http://$box:$port/api/v1/auths/ | jq -r ".role // empty"
}
mealie_opens() {
  local back token; back=$(goes_by $1 /api/auth/oauth)
  token=$(web $1 "http://$box:$port/api/auth/oauth/callback?${back#*\?}" | jq -r ".access_token // empty")
  web $1 -H "Authorization: Bearer $token" http://$box:$port/api/users/self | jq -r "if .id then (if .admin then \"admin\" else \"user\" end) else empty end"
}
forgejo_opens() {
  local start; start=$(web $1 -o /dev/null -w "%{redirect_url}" http://$box:$port/)
  web $1 -o /dev/null "$(goes_by $1 "${start#http://$box:$port}")"
  # Its settings are for who is signed in, its administration only for who manages it.
  [ "$(web $1 -o /dev/null -w "%{http_code}" http://$box:$port/user/settings)" = 200 ] || return 1
  if [ "$(web $1 -o /dev/null -w "%{http_code}" http://$box:$port/admin)" = 200 ]; then echo admin; else echo user; fi
}
audiobookshelf_opens() {
  local back; back=$(web $1 -o /dev/null -w "%{redirect_url}" "$(goes_by $1 "/auth/openid?callback=/audiobookshelf/login")")
  web $1 -X POST -H "Authorization: Bearer $(sed -n "s/.*accessToken=\([^&]*\).*/\1/p" <<<"$back")" http://$box:$port/api/authorize | jq -r ".user.type | if . == \"root\" then \"admin\" else . // empty end"
}
freshrss_opens() {
  web $1 -o /dev/null "$(goes_by $1 /i/)"
  [ "$(web $1 -o /dev/null -w "%{http_code}" http://$box:$port/i/)" = 200 ] || return 1
  if [ "$(web $1 -o /dev/null -w "%{http_code}" "http://$box:$port/i/?c=user&a=manage")" = 200 ]; then echo admin; else echo user; fi
}
# by_better_auth <person> <what the app calls the box>: who they are in an app that is made with it, as the box is
by_better_auth() {
  local start; start=$(web $1 -H "Origin: http://$box:$port" -H "Content-Type: application/json" -d "{\"provider\":\"$2\",\"callbackURL\":\"/\"}" http://$box:$port/api/auth/sign-in/social | jq -r .url)
  [[ $start = "http://$at/auth/oauth2/authorize?"* ]] || { echo "$app does not send $1 to the box: $start" >&2; return 1; }
  web $1 -o /dev/null "$(web $1 -o /dev/null -w "%{redirect_url}" "$start")"
  web $1 http://$box:$port/api/auth/get-session
}
karakeep_opens() { by_better_auth $1 custom | jq -r ".user.role // empty"; }
norish_opens() { by_better_auth $1 oidc | jq -r "if .user then (if .user.isServerAdmin then \"admin\" else \"user\" end) else empty end"; }
skoop_opens() {
  web $1 -o /dev/null "$(goes_by $1 /oauth/oidc/start)"
  web $1 http://$box:$port/oauth/status | jq -r "if .user then (if .user.role == \"owner\" then \"admin\" else \"user\" end) else empty end"
}
is_in() { [ "$(web $1 -o /dev/null -w "%{http_code}" http://$box:$port/api/users/me)" = 200 ]; }
EOF
app=${1:-immich} port=$(sed -n '/^\[ports.web\]/,/^port/s/^port = //p' "$repo/apps/${1:-immich}/app.toml")
lib="app=$app port=$port; $realm_lib$story_lib$home_lib"$'\n'
box() { on_box bash -c "$lib$(cat)"; }

if [ $app != immich ]; then
  box <<'EOF'
adds() {
  local code; code=$(erf people add $1 | grep -oE "[0-9A-Z]{4}-[0-9A-Z]{4}" | head -n 1)
  [ "$(curl -s -o /tmp/body -w "%{http_code}" -H "Origin: http://localhost" -H "X-Erf: 1" -H "Content-Type: application/json" -d "{\"code\":\"$code\",\"password\":\"correct horse battery\",\"device\":\"laptop\"}" localhost/api/codes/use)" = 200 ] || fail "$1: $(cat /tmp/body)"
}
claims; adds Bob; acts $app install
did "installs $app"
# He comes first, and still doesn't manage it.
for who in Bob:user Ann:admin Bob:user; do
  signs_in ${who%:*}; is=$(${app}_opens ${who%:*}); [ "$is" = ${who#*:} ] || fail "${who%:*} is \"$is\" in $app"
done
did "manages $app, and Bob only uses it"
secret=$(sed -n "s/^SIGN_IN_SECRET=//p" /var/lib/erf/secrets/apps/$app.env) verifier=$(printf "a%.0s" $(seq 50)) callback=http://$box:$port$(jq -r ".apps.$app.signIn.callbacks[0]" /etc/erf/apps.json)
challenge=$(printf %s $verifier | sha256sum | cut -c 1-64 | tr a-f A-F | basenc --base16 -d | basenc --base64url | tr -d =)
# asks_token <arguments of curl>: prints with what code the box answers the app that says who it is with these
asks_token() {
  local back; back=$(web Ann -G -o /dev/null -w "%{redirect_url}" -d client_id=$app -d response_type=code -d scope=openid -d state=s -d code_challenge=$challenge -d code_challenge_method=S256 --data-urlencode "redirect_uri=$callback" http://$box/auth/oauth2/authorize)
  # Without her cookies, as from the app's server.
  ip netns exec check-home curl -s -m 30 --resolve "$box:80:$me" -o /tmp/token -w "%{http_code}" -d grant_type=authorization_code -d client_id=$app -d "code=$(grep -oP "[?&]code=\K[^&]+" <<<"$back")" -d code_verifier=$verifier --data-urlencode "redirect_uri=$callback" "$@" http://$box/auth/oauth2/token
}
[ "$(asks_token -u "$app:$secret")" = 200 ] || fail "the secret in the header: $(jq -c "{ error, error_description }" /tmp/token)"
[ "$(asks_token -d client_secret=$secret)" = 200 ] || fail "the secret in the form: $(jq -c "{ error, error_description }" /tmp/token)"
for wrong in "-d client_secret=wrong" "-d client_secret=" "-d client_secret=$secret -d client_secret=wrong" "-u $app:$secret -d client_secret=$secret" "-u $app:wrong -d client_secret=$secret" "-u nobody:wrong -d client_secret=$secret" ""; do
  [[ $(asks_token $wrong) = 40[01] ]] && [ "$(jq -r ".access_token // empty" /tmp/token)" = "" ] || fail "takes ${wrong//$secret/<secret>}"
done
did "has an app that the box knows by its secret, in the header or the form, not both"
cd /etc/nixos; cp host.nix host-before.nix; at=other.local
echo "{ imports = [ ./host-before.nix ]; erf.oauth.address = \"http://$at\"; erf.extraNames = [ \"$at\" ]; }" > host.nix; switch
until_true sees apps ".apps.$app.healthy"
for who in Bob:user Ann:admin; do
  signs_in ${who%:*}; is=$(${app}_opens ${who%:*}); [ "$is" = ${who#*:} ] || fail "${who%:*} is \"$is\" in $app after the box moved"
done
did "gives the box another address, and all are who they were in $app"
mv host-before.nix host.nix; switch
acts $app remove; confirms; does apps/$app/delete-data "{}"
EOF
  echo PASS; exit
fi

box <<'EOF'
claims
does apps/immich/install "{}"; until_true sees apps ".apps.immich.busy == null"; sees apps ".apps.immich | .failure == null and .healthy" || fail "$(jq -c .apps.immich /tmp/body)"
did "installs Immich"
signs_in Ann; opens_immich Ann; jq -e ".name == \"Ann\" and .isAdmin" /tmp/Ann.json >/dev/null || fail "Ann in Immich: $(cat /tmp/Ann.json)"
is_in Ann || fail "Ann is not in"
did "is in Immich, as its admin"

code=$(erf people add Bob | grep -oE "[0-9A-Z]{4}-[0-9A-Z]{4}" | head -n 1)
[ "$(curl -s -o /tmp/body -w "%{http_code}" -H "Origin: http://localhost" -H "X-Erf: 1" -H "Content-Type: application/json" -d "{\"code\":\"$code\",\"password\":\"correct horse battery\",\"device\":\"laptop\"}" localhost/api/codes/use)" = 200 ] || fail "Bob: $(cat /tmp/body)"
signs_in Bob; opens_immich Bob; jq -e ".name == \"Bob\" and (.isAdmin | not)" /tmp/Bob.json >/dev/null || fail "Bob in Immich: $(cat /tmp/Bob.json)"
is_in Bob || fail "Bob is not in"
acts immich stop
EOF
# The box gets to know an app when the app starts. It must not forget before that who is signed in there.
reboot_box
box <<'EOF'
until_true curl -sf -o /dev/null localhost/api/session
[ "$(web Bob -o /dev/null -w "%{http_code}" http://$box/auth/jwks)" = 200 ] || fail "the box does not answer"
acts immich start; is_in Bob || fail "control: Bob is out after a restart"
erf people remove Bob --yes
for _ in $(seq 50); do is_in Bob || break; sleep 0.2; done
! is_in Bob || fail "Bob is still in Immich"
is_in Ann || fail "Ann went with him"
did "gives Bob a place in it, and takes it away with his account, also after a restart"

server=$(d immich ps -qf name=immich-server)
asks() { d immich exec $server curl -s -m 5 -o /dev/null -w "%{http_code}" "$@" || true; }
[ "$(asks http://$box/auth/.well-known/openid-configuration)" = 200 ] || fail "Immich does not reach the box"
for path in /api/session /api/apps / /auth/oauth2/authorize /auth/oauth2/register /auth/oauth2/end-session /auth/sign-in/username; do
  [ "$(asks http://$box$path)" = 404 ] || fail "Immich reaches $path"
done
for path in /auth/jwks/../../api/session //api/session /auth/jwks/%2e%2e/%2e%2e/api/session /auth/jwks%2f..%2f..%2fapi/session /AUTH/jwks /auth/jwks/ "/auth/jwks;/api/session"; do
  [ "$(asks --path-as-is http://$box$path)" = 404 ] || fail "Immich gets something at $path"
done
[ "$(asks -H "Host: example.org" http://$box/auth/jwks)" = 404 ] || fail "the box answers to another name"
for to in http://$me/ http://$me:22 http://127.0.0.1:65080/auth/jwks http://$box:22 http://$box:$port; do [ "$(asks $to)" = 000 ] || fail "Immich reaches $to"; done
[ "$(web Ann -o /dev/null -w "%{http_code}" -H "Content-Type: application/json" -d "{\"redirect_uris\":[\"https://example.org/\"]}" http://$box/auth/oauth2/register)" = 404 ] || fail "anyone can register an app"
signs_in Ann; opens_immich Ann
[ "$(web Ann -o /dev/null -w "%{redirect_url}" "${start/client_id=immich/client_id=https%3A%2F%2Fexample.org%2Ftool.json}")" = "http://$box/?error=invalid_client" ] || fail "a tool that nobody installed can ask"
did "has an Immich that reaches only that of the box"

acts immich remove
[[ $(web Ann -o /dev/null -w "%{redirect_url}" "$start") = "http://$box/?error="* ]] || fail "the box still signs people in to Immich"
did "removes Immich, and the box forgets it"

# As if she had one from before this.
jq "del(.apps.immich)" /etc/nixos/state.json > /tmp/state.json; cp /tmp/state.json /etc/nixos/state.json; switch
sed -i "/^SIGN_IN_SECRET=/d" /var/lib/erf/secrets/apps/immich.env
sees apps ".apps.immich.signIn == null" || fail "an Immich with accounts of its own would get those of the box"
acts immich install; sees apps ".apps.immich.signIn == null" || fail "an Immich with accounts of its own got those of the box"
acts immich remove
confirms; does apps/immich/delete-data "{}"; until_true test ! -e /data/apps/immich; until_true sees apps ".apps.immich | .busy == null and .signIn"
acts immich install; signs_in Ann; opens_immich Ann; is_in Ann || fail "Ann is not in the new one"
did "installs it again without its data, and is in"
claims
for _ in $(seq 50); do is_in Ann || break; sleep 0.2; done
! is_in Ann || fail "who was there before is still in Immich"
signs_in Ann; opens_immich Ann; is_in Ann || fail "Ann is not in after the box started over"
did "starts over with the box, and is in the Immich that was there"
EOF
echo PASS
