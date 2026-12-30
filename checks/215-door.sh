#!/usr/bin/env bash
# 215-door.sh <app>: an app with one account for everybody, behind the box's sign-in. At its own address it asks for nothing
# itself, only an Admin gets there, and its port is closed. Without that address it has its own sign-in again, with the
# password that the box made. With a certificate of our own: 103-https.sh checks how the box gets one. 3 minutes.
# Needs a box that checks/01 has been on.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/checks/target.sh"
app=${1:?which app}

read -r -d '' door_lib <<'EOL' || true
domain=lab.brabo.test me=10.66.9.1 ca=/tmp/door/own.pem at=https://$app.$domain
port=$(jq -r ".apps.$app.port" /etc/erf/apps.json)
home() { ip netns exec check-home curl -s -m 20 --cacert $ca --resolve "$domain:443:$me" --resolve "$app.$domain:443:$me" "$@"; }
code() { home -o /dev/null -w "%{http_code}" "$@"; }
# As a page in a browser, and what it asks after that.
page() { home -H "Accept: text/html" -H "Sec-Fetch-Mode: navigate" "$@"; }
# enters <person>: through the box, to the app.
enters() {
  rm -f /tmp/door/$1
  home -c /tmp/door/$1 -o /dev/null -H "Origin: https://$domain" -H "X-Erf: 1" -H "Content-Type: application/json" -d "{\"name\":\"$1\",\"password\":\"correct horse battery\",\"device\":\"phone\"}" https://$domain/api/sign-in
  home -b /tmp/door/$1 -H "Origin: https://$domain" -H "X-Erf: 1" -H "Content-Type: application/json" -d "{\"to\":\"/\"}" https://$domain/api/apps/$app/open > /tmp/door/to
  local to; to=$(jq -r ".to // empty" /tmp/door/to); [ -n "$to" ] || return 0
  page -b /tmp/door/$1 -c /tmp/door/$1 -o /dev/null "$to"
}
# Without a sign-in of its own, so for everyone.
is_for_all() { [[ $app = @(stirlingpdf|searxng) ]]; }
# Whether whoever asks it without a password is in: at <address>, with more for curl.
is_in() {
  local to=$1; shift
  case $app in
    sonarr | radarr | prowlarr | lidarr) home "$@" $to/initialize.json | jq -e .apiKey > /dev/null 2>&1 ;;
    # Its page has the key, for who is in.
    bazarr) home "$@" $to/ | grep -Eq "\"apiKey\": ?\"" ;;
    qbittorrent) [ "$(code "$@" $to/api/v2/app/version)" = 200 ] ;;
    # Without a password its page for signing in lets anyone on.
    jackett)
      cp /tmp/door/Ann jar 2>/dev/null || touch jar
      home -c jar "$@" -L -o /dev/null "$to/UI/Login?cookiesChecked=1"; [ "$(code "$@" -b jar $to/api/v2.0/server/config)" = 200 ] ;;
    syncthing) home "$@" $to/meta.js | grep -Eq "\"authenticated\": ?true" ;;
    uptimekuma)
      local sid; sid=$(home "$@" "$to/socket.io/?EIO=4&transport=polling" | grep -o "\"sid\":\"[^\"]*" | cut -d "\"" -f 4)
      home "$@" -o /dev/null -d 40 "$to/socket.io/?EIO=4&transport=polling&sid=$sid"; sleep 1
      home "$@" "$to/socket.io/?EIO=4&transport=polling&sid=$sid" | grep -q autoLogin ;;
    stirlingpdf) home "$@" $to/ | grep -qi "stirling" ;;
    searxng) [ "$(home "$@" $to/healthz)" = OK ] ;;
    # Anyone else goes to its page for signing in.
    changedetection) [ "$(code "$@" $to/settings)" = 200 ] ;;
  esac
}
# With the password that the box shows.
knows_password() {
  local name password; confirms; does apps/$app/account "{}"; name=$(jq -r .name /tmp/body) password=$(jq -r .password /tmp/body)
  case $app in
    sonarr | radarr | prowlarr | lidarr) [ "$(curl -s -o /dev/null -w "%{redirect_url}" --data-urlencode "username=$name" --data-urlencode "password=$password" localhost:$port/login)" = http://localhost:$port/ ] ;;
    bazarr) [ "$(curl -s -o /dev/null -w "%{http_code}" -d action=login --data-urlencode "username=$name" --data-urlencode "password=$password" localhost:$port/api/system/account)" = 204 ] ;;
    qbittorrent) curl -s -o /dev/null -w "%{http_code}" --data-urlencode "username=$name" --data-urlencode "password=$password" localhost:$port/api/v2/auth/login | grep -q "^20" ;;
    jackett) curl -s -L -b "" -o /dev/null "localhost:$port/UI/Login?cookiesChecked=1" --next -s -b "" -o /dev/null -w "%{redirect_url}" -d "password=$password" localhost:$port/UI/Dashboard | grep -qv "Login" ;;
    syncthing) [ "$(curl -s -o /dev/null -w "%{http_code}" -u "$name:$password" localhost:$port/meta.js)" = 200 ] ;;
    changedetection)
      local csrf; csrf=$(curl -s -c jar localhost:$port/login | grep -o "name=\"csrf_token\" value=\"[^\"]*" | head -n 1 | cut -d "\"" -f 4)
      [ "$(curl -s -b jar -o /dev/null -w "%{redirect_url}" -d "csrf_token=$csrf" --data-urlencode "password=$password" localhost:$port/login)" = http://localhost:$port/ ] ;;
    uptimekuma) [ "$(d $app exec $app-uptimekuma-1 sqlite3 data/kuma.db "select username from user")" = "$name" ] ;;
  esac
}
settles() { until_true sees apps ".apps.$app.busy == null and .apps.$app.healthy"; sees apps ".apps.$app.failure == null" || fail "$(jq -c .apps.$app /tmp/body)"; }
address() { jq "$1" /etc/nixos/state.json > /tmp/door/state; cp /tmp/door/state /etc/nixos/state.json; switch; settles; }
EOL
lib="app=$app"$'\n'"$realm_lib$story_lib$door_lib"$'\n'
box() { on_box bash -c "$lib$(cat)"; }

box <<'EOF'
rm -rf /tmp/door; mkdir -p /tmp/door; cd /tmp/door
ip netns add check-home 2>/dev/null || true
ip link add checkhome type veth peer name eth0 netns check-home 2>/dev/null || true
ip addr replace $me/24 dev checkhome; ip link set checkhome up
ip -n check-home addr replace 10.66.9.2/24 dev eth0; ip -n check-home link set eth0 up
$(nix build --no-link --print-out-paths nixpkgs#openssl.bin)/bin/openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -keyout own.key -out own.pem -days 30 -subj /CN=$domain -addext "subjectAltName=DNS:$domain,DNS:*.$domain" 2>/dev/null
cat own.pem own.key > /var/lib/erf/tls/box.pem; chgrp caddy /var/lib/erf/tls/box.pem; chmod 640 /var/lib/erf/tls/box.pem
claims
for person in Ben Cas; do
confirms; does people/add "{\"name\":\"$person\",\"role\":\"$([ $person = Ben ] && echo member || echo admin)\"}"
[ "$(curl -s -o /dev/null -w "%{http_code}" -H "Origin: http://localhost" -H "X-Erf: 1" -H "Content-Type: application/json" -d "{\"code\":\"$(jq -r .code /tmp/body)\",\"password\":\"correct horse battery\",\"device\":\"laptop\"}" localhost/api/codes/use)" = 200 ] || fail "$person"
done
does apps/$app/install "{}"; settles
is_for_all || ! is_in http://$me:$port || fail "it is open to all at home"
home -o /dev/null http://$me:$port/ || fail "its port is closed"
did "installs $app"

address ".address = \"$domain\""
[ "$(code $at/)" = 401 ] || fail "open to all at its address: $(code $at/)"
[[ $(page -o /dev/null -w "%{redirect_url}" $at/a?b=c) = "https://$domain/?door=$app&to=%2Fa%3Fb%3Dc" ]] || fail "leads to $(page -o /dev/null -w "%{redirect_url}" $at/a?b=c)"
! home -o /dev/null http://$me:$port/ || fail "its port is open"
enters Ann; until_true is_in $at -b /tmp/door/Ann
[ "$(code -b /tmp/door/Ann -H "Sec-Fetch-Site: same-site" $at/)" = 403 ] || fail "the page of another app gets in"
if [ $app = searxng ]; then
  # Its pages hide their referrer, and then a browser says that a form comes from nowhere.
  saves() { code -b /tmp/door/Ann -c /tmp/door/saved -H "Origin: null" -H "Sec-Fetch-Site: $1" -d simple_style=dark $at/preferences; }
  [ "$(saves cross-site)" = 403 ] || fail "a form of another site gets in"
  [ "$(saves same-origin)" = 302 ] || fail "its own form does not get in"
  home -b /tmp/door/saved $at/ | grep "theme-dark" > /dev/null || fail "it does not save its preferences"
fi
enters Ben; if is_for_all; then is_in $at -b /tmp/door/Ben; else [ "$(jq -r .code /tmp/door/to)" = app-for-admins ] && ! is_in $at -b /tmp/door/Ben; fi || fail "Ben: $(cat /tmp/door/to)"
enters Cas; is_in $at -b /tmp/door/Cas || fail "Cas is not in"
if [ $app = uptimekuma ]; then
  stays() { ip netns exec check-home timeout 60 curl -sN --http1.1 --cacert $ca --resolve "$app.$domain:443:$me" -b /tmp/door/$1 -H "Connection: Upgrade" -H "Upgrade: websocket" -H "Sec-WebSocket-Version: 13" -H "Sec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==" "$at/socket.io/?EIO=4&transport=websocket" > /tmp/door/stream; }
  stays Cas & open=$!; sleep 5; kill -0 $open && [ -s /tmp/door/stream ] || fail "control: nothing stays open"
fi
erf people remove Cas; [ "$(code -b /tmp/door/Cas $at/)" = 401 ] || fail "Cas is still in after he was removed"
if [ $app = uptimekuma ]; then sleep 5; ! kill -0 $open 2>/dev/null || fail "what Cas had open stays open"; fi
until_true is_in $at -b /tmp/door/Ann
did "is in it with her account of the box, Ben as he may, and Cas until he is removed"

address "del(.address)"
home -o /dev/null http://$me:$port/ || fail "its port stays closed"
is_for_all || { ! is_in http://$me:$port || fail "it is open to all at home after that"; knows_password || fail "its own password is gone"; }
did "has it with its own sign-in again"

confirms; does apps/$app/remove "{\"deleteData\":true}"; until_true sees apps ".apps.$app | .busy == null and (.enabled | not)"
address_now() { jq ".address = \"$domain\"" /etc/nixos/state.json > state; cp state /etc/nixos/state.json; switch; }
# The dashboard starts again with it.
address_now; until_true sees apps true; does apps/$app/install "{}"; settles
enters Ann; until_true is_in $at -b /tmp/door/Ann
address "del(.address)"
is_for_all || { ! is_in http://$me:$port || fail "installed at its address, it is open to all without"; knows_password || fail "installed at its address, its own password is not there"; }
did "installs it at its address too"
rm /var/lib/erf/tls/box.pem
EOF
echo PASS
