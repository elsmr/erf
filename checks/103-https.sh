#!/usr/bin/env bash
# The box's own address with HTTPS: what is wrong with a key or a name, setting it up, an app at its own name, a failing
# renewal, and removing it. With a Cloudflare and DNS of our own (103-names.mts) and Pebble as Let's Encrypt. Needs a box that
# checks/01 has been on. With PLAYWRIGHT, as for the story first-day, also passkeys.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/checks/target.sh"

read -r -d '' own_lib <<'EOL' || true
others="[\"used.brabo.test\",\"box2.brabo.test\"]" setup=/var/lib/erf/secrets/address.json
now() { jq -r .address /etc/erf/apps.json; }
# refuses <domain> <key> <problem>
refuses() { tries "$1" "$2"; [ "$(jq -r .problem /tmp/body)" = "$3" ] || fail "$1 with $2: $(cat /tmp/body)"; }
fail() { echo "FAIL: $1"; journalctl -u erf-dashboard -u "erf-address*" -u caddy -u erf-apply -n 60 --no-pager -o cat | cut -c1-300; exit 1; }
code() { home -o /dev/null -w "%{http_code}" "$@"; }
EOL
# On GitHub: a tunnel there leads into nobody's home.
lib="$realm_lib$story_lib$names_lib$own_lib"$'\n'"quick=$([ "$lab_host" != localhost ] || echo 1)"$'\n'
box() { on_box bash -c "$lib$(cat)"; }

box <<'EOF'
serves_names

claims
# An app that says what it gets.
app=/etc/nixos/apps/echo; mkdir -p $app
printf "%s\n" "manifestVersion = 1" "version = \"1.0-1\"" "uid = 50103" "name = \"Echo\"" "ports.web.port = 3103" "signIn.callbacks = [\"/back\"]" "public = { paths = [\"/cgi-bin/\", \"/big\"], except = [\"/cgi-bin/closed\"], signIn = [\"/cgi-bin/enter\"] }" > $app/app.toml
cat > $app/compose.yml <<YML
name: echo
services:
  web:
    image: $(image busybox)
    init: true
    environment: ["AT=\${APP_URL}", "SIGN_IN=\${SIGN_IN_URL}", "PUBLIC=\${PUBLIC_URL}"]
    command: ["sh", "-c", "mkdir -p /www/cgi-bin; printf '#!/bin/sh\\\\necho; env\\\\n' > /www/cgi-bin/env; chmod +x /www/cgi-bin/env; cp /www/cgi-bin/env /www/cgi-bin/closed; cp /www/cgi-bin/env /www/cgi-bin/enter; dd if=/dev/zero of=/www/big bs=1M count=200 2>/dev/null; echo hi > /www/index.html; exec httpd -f -p 3103 -h /www"]
    ports: ["3103:3103"]
YML
# One that has the box's sign-in in front.
mkdir -p ${app%echo}front; sed "s/50103/50104/; s/Echo/Front/; s/3103/3104/; s|^signIn.*|signIn = { door = true, open = [\"/open/\"] }|" $app/app.toml > ${app%echo}front/app.toml
sed "s/^name: echo/name: front/; s/3103/3104/g; s|\"SIGN_IN=.*\"|\"DOOR=\${SIGN_IN_DOOR}\"|; s|mkdir -p /www/cgi-bin;|mkdir -p /www/cgi-bin /www/open; echo hi > /www/open/x;|" $app/compose.yml > ${app%echo}front/compose.yml
# One that only works with HTTPS.
mkdir -p ${app%echo}locked; printf "%s\n" "manifestVersion = 2" "version = \"1.0-1\"" "uid = 50105" "name = \"Locked\"" "ports.web.port = 3105" "needs.https.reason = \"It keeps passwords.\"" > ${app%echo}locked/app.toml
printf "name: locked\nservices: { web: { image: \"%s\", init: true, command: [httpd, -f, -p, \"3105\", -h, /etc], ports: [\"3105:3105\"] } }\n" "$(image busybox)" > ${app%echo}locked/compose.yml
switch
does apps/front/install "{}"; until_true sees apps ".apps.front.busy == null"; sees apps ".apps.front | .failure == null and .healthy" || fail "$(jq -c .apps.front /tmp/body)"
[ "$(home http://$me:3104)" = hi ] || fail "the port of an app that wants the sign-in in front is closed without an address"
! in_app front env | grep -q ^DOOR || fail "it hears of a sign-in in front that is not there"
does apps/echo/install "{}"; until_true sees apps ".apps.echo.busy == null"; sees apps ".apps.echo | .failure == null and .healthy" || fail "$(jq -c .apps.echo /tmp/body)"
in_app echo env | grep -q "^AT=http://$(hostname).local:3103$" || fail "echo has another address: $(in_app echo env)"
did "installs an app"

sees apps ".apps.locked | .needsHttps.reason == \"It keeps passwords.\" and .url == null" || fail "the page does not know: $(jq -c .apps.locked /tmp/body)"
[ "$(ann apps/locked/install "{}")" = 409 ] && grep -q "only works with HTTPS" /tmp/body || fail "it installs without an address: $(cat /tmp/body)"
# Past the dashboard, as someone who broke into it could.
asked=check-locked-$(date +%s); echo "{\"app\":\"locked\",\"enabled\":true}" | runuser -u erf -- sh -c "cat > /run/erf/requests/.$asked && mv /run/erf/requests/.$asked /run/erf/requests/$asked.json"
until_true [ -e /var/lib/erf/apply/$asked.json ]
jq -e ".state == \"failed\" and (.reason | contains(\"only works with HTTPS\"))" /var/lib/erf/apply/$asked.json > /dev/null || fail "root installs it: $(cat /var/lib/erf/apply/$asked.json)"
[ "$(jq ".apps.locked.enabled // false" /etc/nixos/state.json)" = false ] || fail "it is in state.json"
did "can not install one that only works with HTTPS yet"

refuses "not a domain" $key domain-wrong
refuses $domain 1234567890abcdef1234567890abcdef12345 key-global
refuses $domain some-key-nobody-ever-made key-wrong
refuses $domain key-that-can-only-look-on key-cant-change
refuses lab.elsewhere.test $key domain-not-there
refuses used.brabo.test $key name-in-use
refuses box2.brabo.test $key name-in-use
is_state off || fail "something began: $(cat /tmp/body)"
tries $domain wide-key-for-both-of-them; [ "$(jq -c .others /tmp/body)" = "[\"other.test\"]" ] || fail "a wide key: $(cat /tmp/body)"
is_state off || fail "a wide key is not asked about"
says() { local wanted=$1 code=0; shift; "$@" > /tmp/said 2>&1 || code=$?; [ $code = $wanted ] || fail "$*: $code, $(cat /tmp/said)"; }
says 2 erf address on $domain <<< wide-key-for-both-of-them; grep -q other.test /tmp/said && is_state off || fail "erf does not ask about a wide key: $(cat /tmp/said)"
says 1 erf address on $domain <<< some-key-nobody-ever-made; is_state off || fail "erf takes any key"
did "hears what is wrong with a key or a name"

says 1 erf address on $domain <<< $key; grep -q "erf address again" /tmp/said || fail "erf does not say what to do: $(cat /tmp/said)"
sees address ".problem == \"router-blocks\"" || fail "the router: $(cat /tmp/body)"
[ "$(now)" = null ] || fail "the address changed already"
says 0 erf address off; is_state off; [ ! -e /var/lib/erf/secrets/address.json ] || fail "cancelling leaves the key"
[ "$(jq -c "map(.name)" /tmp/https/records.json)" = "$others" ] || fail "cancelling leaves records: $(cat /tmp/https/records.json)"
tries $domain $key; until_true is_state failed
# Cut off in the middle, as by a power cut.
echo "nameserver 127.0.0.2" > /etc/resolv.conf
does address/again "{}"; until_true sees address ".step == \"certificate\" or .step == \"router\" or .step == \"switch\" or .state == \"on\""
systemctl kill -s KILL erf-address; sleep 1; systemctl start --no-block erf-address
says 0 erf address again; reaches on; [ "$(now)" = $domain ] || fail "it says on, and is not"
did "sets up the address"

[ "$(code https://$domain/)" = 200 ] || fail "no dashboard"
[ "$(home -o /dev/null -w "%{redirect_url}" http://$domain/x)" = https://$domain/x ] || fail "http there does not lead to https"
[ "$(code https://none.$domain/)" = 404 ] || fail "a name that is no app"
home -c /tmp/https/jar -b /tmp/https/jar -o /tmp/https/in -H "Origin: https://$domain" -H "X-Erf: 1" -H "Content-Type: application/json" -d "{\"name\":\"Ann\",\"password\":\"correct horse battery\",\"device\":\"phone\"}" https://$domain/api/sign-in
[ "$(home -b /tmp/https/jar https://$domain/api/session | jq -r .state)" = signed-in ] || fail "Ann is not signed in: $(cat /tmp/https/in)"
[ "$(grep -c "__Host-" /tmp/https/jar)" = 3 ] && ! grep -v "__Host-" /tmp/https/jar | grep -q erf- || fail "cookies: $(cut -f 1-6 /tmp/https/jar)"
[ "$(home -b /tmp/https/jar -H "Origin: https://echo.$domain" -H "X-Erf: 1" -H "Content-Type: application/json" -d "{}" -o /dev/null -w "%{http_code}" https://$domain/api/sign-out)" = 403 ] || fail "an app's page can sign Ann out"
home -b /tmp/https/jar -H "X-Forwarded-For: 1.2.3.4" https://echo.$domain/cgi-bin/env > /tmp/https/env
grep -qx "AT=https://echo.$domain" /tmp/https/env && grep -qx "SIGN_IN=https://$domain/auth" /tmp/https/env || fail "the app does not know its address: $(cat /tmp/https/env)"
! grep -q erf- /tmp/https/env || fail "the app gets a cookie of the dashboard"
[ "$(curl -s localhost:3103)" = hi ] || fail "the port is closed"
[ "$(curl -s -o /dev/null -w "%{http_code}" localhost/)" = 200 ] || fail "the old address is gone"
sees address ".breaks == []" || fail "what breaks without the address: $(jq -c .breaks /tmp/body)"
does apps/locked/install "{}"; until_true sees apps ".apps.locked.busy == null"
sees apps ".apps.locked | .failure == null and .healthy and .url == \"https://locked.$domain\"" || fail "$(jq -c .apps.locked /tmp/body)"
[ "$(code --resolve "locked.$domain:443:$me" https://locked.$domain/hostname)" = 200 ] || fail "it is not at its https address"
did "is at the new address, and her app at its own"

in_app echo wget -q --no-check-certificate -O - https://$domain/auth/.well-known/openid-configuration > /tmp/https/meta || fail "the app can not ask the box who signed in"
[ "$(jq -r .issuer /tmp/https/meta)" = https://$domain/auth ] || fail "the box calls itself $(jq -r .issuer /tmp/https/meta)"
! in_app echo wget -q --no-check-certificate -O - https://$domain/ 2>/dev/null | grep -q . || fail "the app gets the dashboard"
! in_app echo nc -z -w 3 $me 443 || fail "the app reaches the proxy"
did "keeps the app out of the dashboard"

proof_key=$(printf "a%.0s" $(seq 50)) back=https%3A%2F%2Fecho.$domain%2Fback
challenge=$(printf %s $proof_key | sha256sum | cut -c 1-64 | tr a-f A-F | basenc --base16 -d | basenc --base64url | tr -d =)
to=$(home -b /tmp/https/jar -o /dev/null -w "%{redirect_url}" "https://$domain/auth/oauth2/authorize?client_id=echo&response_type=code&scope=openid%20profile&state=s&code_challenge=$challenge&code_challenge_method=S256&redirect_uri=$back")
[[ $to = "https://echo.$domain/back?"*code=* ]] || fail "the box does not send Ann to her app: $to"
login=$(printf "echo:%s" "$(sed -n "s/^SIGN_IN_SECRET=//p" $(jq -r .apps.echo.secretsFile /run/current-system/etc/erf/apply.json))" | base64 -w0)
in_app echo wget -q --no-check-certificate -O - --header "Authorization: Basic $login" --post-data "grant_type=authorization_code&code=$(grep -oP "[?&]code=\K[^&]+" <<< "$to")&redirect_uri=$back&code_verifier=$proof_key" https://$domain/auth/oauth2/token > /tmp/https/token || fail "the app gets no answer about Ann"
[ "$(jq -r .id_token /tmp/https/token | cut -d . -f 2 | basenc --base64url -di 2>/dev/null | jq -r ".iss, .preferred_username" | xargs)" = "https://$domain/auth ann" ] || fail "who the app hears it is: $(jq -r .id_token /tmp/https/token | cut -d . -f 2 | basenc --base64url -di 2>/dev/null)"
did "signs in to her app with the box"

at=https://front.$domain; as_page=(-H "Accept: text/html" -H "Sec-Fetch-Mode: navigate")
! home -o /dev/null http://$me:3104 2>/dev/null || fail "its port is open"
[ "$(curl -s localhost:3104)" = hi ] || fail "control: nothing is at that port"
for path in / /cgi-bin/env /open /opened/ /open/../cgi-bin/env /open/%2e%2e/cgi-bin/env /open%2f../cgi-bin/env //open/../cgi-bin/env /.erf/door/../../cgi-bin/env; do
  [ "$(code --path-as-is $at$path)" = 401 ] || fail "$path: $(code --path-as-is $at$path)"
done
over6() { ip netns exec check-home curl -s -m 20 --cacert $ca --resolve "front.$domain:443:[$me6]" -o /dev/null -w "%{http_code}" "$@" || true; }
[ "$(over6 $at/)" = 401 ] || fail "over IPv6: $(over6 $at/)"
[ "$(over6 "http://[$me6]:3104/")" = 000 ] || fail "its port is open over IPv6"
[ "$(home "$at/open/x?to=/a//b")" = hi ] || fail "a path that is open asks to sign in"
# The app gets a path as it was sent, and may read it in another way than the proxy.
for path in /cgi-bin/env/../../open/x /cgi-bin//../open/x //open/x /open/./x /open/%78 "/open/a;b"; do
  [ "$(code --path-as-is "$at$path")" = 401 ] || fail "$path is open: $(code --path-as-is "$at$path")"
done
to=$(home "${as_page[@]}" -o /dev/null -w "%{redirect_url}" "$at/cgi-bin/env?a=b"); [ "$to" = "https://$domain/?door=front&to=%2Fcgi-bin%2Fenv%3Fa%3Db" ] || fail "leads to $to"
opens() { home -b /tmp/https/jar -H "Origin: https://$domain" -H "X-Erf: 1" -H "Content-Type: application/json" -d "{\"to\":\"$1\"}" https://$domain/api/apps/front/open | jq -r .to; }
to=$(opens /cgi-bin/env); [[ $to = $at/.erf/door?code=* ]] || fail "opening it leads to $to"
[ "$(home -c /tmp/https/door -o /dev/null -w "%{redirect_url}" "$to")" = $at/cgi-bin/env ] || fail "and does not go on"
[[ $(home -o /dev/null -w "%{redirect_url}" "$to") = https://$domain/* ]] || fail "a code works twice"
for bad in https://evil.example/ //evil.example /\\\\evil.example; do
  [[ $(home -o /dev/null -w "%{redirect_url}" "$(opens "$bad")") = $at/* ]] || fail "leads to $bad"
done
home -b /tmp/https/door -b "a=b" $at/cgi-bin/env > /dev/null
home -b /tmp/https/door -H "Cookie: c=d" $at/cgi-bin/env > /tmp/https/env; grep -qx DOOR=true /tmp/https/env && ! grep -q "erf-door" /tmp/https/env || fail "the app gets: $(cat /tmp/https/env)"
[ "$(code -b "$(grep -oP "__Host-erf-door\t\K.*" /tmp/https/door | sed "s/^/__Host-erf-door=/")" https://echo.$domain/)" = 200 ] || fail "control: another app"
[ "$(code --path-as-is -b /tmp/https/door $at//open/x)" = 200 ] || fail "Ann can not open an odd path"
[ "$(over6 -b /tmp/https/door $at/)" = 200 ] || fail "control: Ann is not in over IPv6"
for header in "Sec-Fetch-Site: same-site" "Sec-Fetch-Site: cross-site" "Origin: https://echo.$domain" "Origin: null"; do
  [ "$(code -b /tmp/https/door -H "$header" $at/)" = 403 ] || fail "$header gets in"
done
[ "$(code -b /tmp/https/door -H "Origin: $at" -d x=y $at/)" != 403 ] || fail "its own page can not send anything"
# From a page that sends no referrer, browsers call its own origin null too.
sends() { code -H "Origin: null" -d x=y "$@" $at/cgi-bin/env; }
[ "$(sends -b /tmp/https/door -H "Sec-Fetch-Site: same-origin")" = 200 ] || fail "its own page without a referrer can not send anything"
[ "$(sends -H "Sec-Fetch-Site: same-origin")" = 401 ] || fail "Origin: null gets in without signing in"
[ "$(sends -b /tmp/https/door)" = 403 ] || fail "Origin: null gets in when the browser does not say from where"
for from in same-site cross-site none "same-origin, cross-site"; do
  [ "$(sends -b /tmp/https/door -H "Sec-Fetch-Site: $from")" = 403 ] || fail "Origin: null from $from gets in"
done
[ "$(code -b /tmp/https/door -H "Origin: https://echo.$domain" -H "Sec-Fetch-Site: same-origin" -d x=y $at/cgi-bin/env)" = 403 ] || fail "another origin gets in as same-origin"
for forged in "X-Forwarded-Uri: /open/x" "X-Forwarded-Method: GET" "X-Forwarded-Host: $domain"; do [ "$(code -H "$forged" $at/)" = 401 ] || fail "$forged gets in"; done
home -b /tmp/https/jar -c /tmp/https/jar -o /dev/null -H "Origin: https://$domain" -H "X-Erf: 1" -H "Content-Type: application/json" -d "{}" https://$domain/api/sign-out
[ "$(code -b /tmp/https/door $at/)" = 401 ] || fail "still in after signing out"
did "opens an app with the box's sign-in in front, and nobody else does"

open=echo-lab.brabo.test
# As cloudflared does it: only root and the tunnel get to that socket.
stranger() { curl -s -m 60 --unix-socket /run/erf-public/caddy.sock -H "Host: ${host-$open}" -H "CF-Connecting-IP: ${ip-203.0.113.9}" "$@"; }
stranger_code() { stranger -o /dev/null -w "%{http_code}" --path-as-is "$@"; }
lets() { confirms; does apps/echo/network "{\"ingress\":{\"from\":\"$1\"${2:-}}}"; }
names() { jq -c "map(select(.type == \"CNAME\") | .name)" /tmp/https/records.json; }
sees apps/echo ".network.publicNeeds == \"tunnel\" and (.network.exposures | index(\"public\") == null)" || fail "it can open without a tunnel: $(jq -c .network /tmp/body)"
confirms; does address/tunnel "{\"key\":\"$key\"}"; [ "$(jq -r .problem /tmp/body)" = key-cant-tunnel ] || fail "a key that can not make a tunnel: $(cat /tmp/body)"
# Instead of cloudflared, in its place: what it could get to if someone else told it what to do.
mkdir -p /run/systemd/system/erf-tunnel.service.d; cat > /tmp/https/tunnel.sh <<SH
tried=\$(for one in http://127.0.0.1/ http://$me/ https://$me/ http://\$(cat /tmp/https/gateway)/; do curl -sk -m 3 -o /dev/null -w "%{http_code} " \$one; done
  for one in erf-dashboard/admin.sock erf-https/dashboard.sock erf-https/http.sock caddy/admin.sock; do curl -s -m 3 -o /dev/null -w "%{http_code} " --unix-socket /run/\$one http://x/; done
  curl -s -m 3 -o /dev/null -w "%{http_code} " --unix-socket /run/erf-public/caddy.sock -H "Host: $open" http://x/big)
echo "tried: \$tried"; systemd-notify --ready; exec sleep infinity
SH
ip route show default | grep -oP "via \K[0-9.]+" | head -n 1 > /tmp/https/gateway
printf "[Service]\nExecStart=\nExecStart=$(command -v bash) /tmp/https/tunnel.sh\nEnvironment=PATH=/run/current-system/sw/bin\nPrivateTmp=false\nBindReadOnlyPaths=/tmp/https\n" > /run/systemd/system/erf-tunnel.service.d/check.conf; systemctl daemon-reload
confirms; does address/tunnel "{\"key\":\"key-that-can-only-tunnel\"}"; until_true sees address .hasTunnel || fail "no tunnel: $(cat /tmp/body)"
! grep -rq "key-that-can-only-tunnel" /var/lib/erf /etc/nixos || fail "the box keeps the key for tunnels"
[ -z "$(names)" ] || [ "$(names)" = "[]" ] || fail "something is open: $(names)"
did "makes a tunnel, and forgets the key"

# Whoever only has her cookie, such as an app: not by the page for that, nor by installing once more what is there.
public="{\"ingress\":{\"from\":\"public\"}}"
proof=; for asked in "network $public" "install {\"network\":$public}"; do
  [ "$(ann apps/echo/${asked%% *} "${asked#* }")" = 403 ] && [ "$(jq -r .code /tmp/body)" = password-needed ] || fail "without the password: $asked: $(cat /tmp/body)"
done
lets public; until_true eval '[ "$(names)" = "[\"$open\"]" ]'; until_true [ -e /run/erf/tunnel-up ]
jq -e "map(select(.type == \"CNAME\"))[0] | .proxied and (.content | endswith(\".cfargotunnel.com\"))" /tmp/https/records.json > /dev/null || fail "the record: $(cat /tmp/https/records.json)"
until_true eval 'stranger http://x/cgi-bin/env | grep -qx "PUBLIC=https://$open"' || fail "the app does not know where it is open: $(stranger http://x/cgi-bin/env)"
stranger -H "X-Forwarded-For: 10.0.0.1" -H "X-Forwarded-Proto: http" http://x/cgi-bin/env > /tmp/https/env
grep -qx "HTTP_X_FORWARDED_FOR=203.0.113.9" /tmp/https/env && grep -qx "HTTP_X_FORWARDED_PROTO=https" /tmp/https/env || fail "who it is, for the app: $(grep -i forwarded /tmp/https/env)"
for path in / /index.html /cgi-bin/closed /CGI-BIN/CLOSED /cgi-bin//closed /cgi-bin/./closed /cgi-bin/x/../closed /cgi-bin/%2e%2e/index.html /cgi-bin/x%2f..%2fclosed /cgi-bin/%63losed /cgi-bin/env/x%5cy "/cgi-bin/..\\index.html" /big/../index.html; do
  [ "$(stranger_code "http://x$path")" = 404 ] || fail "strangers get $path: $(stranger_code "http://x$path")"
done
for host in lab.brabo.test echo.lab.brabo.test other-lab.brabo.test localhost ""; do [ "$(stranger_code http://x/cgi-bin/env)" != 200 ] && [ "$(stranger_code http://x/api/session)" != 200 ] || fail "strangers get $host"; done; unset host
[ "$(code https://$domain/)" = 200 ] && [ "$(home -o /dev/null -w "%{http_code}" https://echo.$domain/index.html)" = 200 ] || fail "at home it changed"
[ "$(home -o /dev/null -w "%{http_code}" --resolve "$open:443:$me" -k https://$open/cgi-bin/env 2>/dev/null)" != 200 ] || fail "the name for strangers works at home's door"
tried=$(journalctl -u erf-tunnel -o cat --no-pager | grep "^tried: " | tail -n 1)
[ "$tried" = "tried: 000 000 000 000 000 000 000 000 200" ] || fail "what the tunnel gets to: $tried"
until_true sees history "any(.lines[]; .from == \"public\")"
did "opens the links of her app to everyone, and nothing else"

if [ -n "$quick" ]; then
  # A tunnel for trying out, which takes no account: who it is, as Cloudflare really says it.
  systemd-run -q --collect --unit=check-socket "$(nix build --no-link --print-out-paths nixpkgs#socat)/bin/socat" TCP-LISTEN:5210,bind=127.0.0.1,fork UNIX-CONNECT:/run/erf-public/caddy.sock
  systemd-run -q --collect --unit=check-quick -E HOME=/root "$(nix build --no-link --print-out-paths nixpkgs#cloudflared)/bin/cloudflared" tunnel --no-autoupdate --url http://127.0.0.1:5210 --http-host-header $open
  until_true eval 'journalctl -u check-quick -o cat --no-pager | grep -q "Registered tunnel connection"'
  quick=$(journalctl -u check-quick -o cat --no-pager | grep -oE "https://[a-z0-9-]+[.]trycloudflare[.]com" | head -n 1)
  # Not the name server on the way, which can remember for long that there was no such name yet.
  outside() { curl -s -m 20 --doh-url https://9.9.9.9/dns-query "$@"; }
  until_true outside -f -o /tmp/https/env -H "X-Forwarded-For: 10.0.0.1" $quick/cgi-bin/env
  until_true outside -f -o /tmp/https/trace $quick/cdn-cgi/trace; me_outside=$(sed -n "s/^ip=//p" /tmp/https/trace)
  grep -qx "HTTP_X_FORWARDED_FOR=$me_outside" /tmp/https/env || fail "not who Cloudflare says it is, $me_outside: $(grep -i forwarded /tmp/https/env)"
  # Cloudflare refuses who says that themselves.
  until_true eval '[ "$(outside -o /dev/null -w "%{http_code}" -H "CF-Connecting-IP: 10.0.0.1" $quick/cgi-bin/env)" = 403 ]'
  until_true eval '[ "$(outside -o /dev/null -w "%{http_code}" $quick/index.html)" = 404 ]'
  systemctl stop check-quick check-socket
  did "gets there through Cloudflare"
fi

sees apps/front ".network.opens == [\"public\"]" || fail "all of an app with the sign-in of the box in front: $(jq -c .network /tmp/body)"
[ "$(stranger_code http://x/index.html)" = 404 ] || fail "control: it is open as a whole already"
lets public ",\"whole\":true"; until_true eval '[ "$(stranger http://x/)" = hi ]'
[ "$(stranger_code http://x/cgi-bin/env/x%5cy) $(host=lab.brabo.test stranger_code http://x/) $(host=front-lab.brabo.test stranger_code http://x/)" = "404 404 404" ] || fail "strangers get more than the app"
# tries_from <address> [curl's]: a wrong password
tries_from() { ip=$1 stranger_code -d "x=y" "${@:2}"; }
many() { for i in $(seq $1); do "${@:2}"; echo; done | sort | uniq -c | xargs; }
[ "$(many 13 tries_from 203.0.113.20 http://x/cgi-bin/enter)" = "10 200 3 429" ] || fail "one address can go on guessing"
for path in enter/ ENTER %65nter "enter?a=b"; do [ "$(tries_from 203.0.113.20 -H "X-Forwarded-For: 1.2.3.4" "http://x/cgi-bin/$path")" = 429 ] || fail "$path is no sign-in"; done
[ "$(ip=203.0.113.20 stranger_code http://x/cgi-bin/enter)" = 200 ] || fail "it can't even see the page"
for i in $(seq 12); do tries_from 2001:db8:1:1::$i http://x/cgi-bin/enter; echo; done | sort | uniq -c | xargs | grep -qx "10 200 2 429" || fail "one line has many addresses"
for i in $(seq 250); do tries_from 198.51.100.$i http://x/cgi-bin/enter; done > /dev/null & guessing=$!
[ "$(many 5 tries_from 203.0.113.21 http://x/cgi-bin/enter)" = "5 200" ] || fail "Ann can't sign in while others guess"
wait $guessing; [ "$(tries_from 203.0.113.22 http://x/cgi-bin/enter)" = 200 ] || fail "nor after it"
[ "$(for i in $(seq 15); do ip=203.0.113.23 stranger_code -u a:b http://x/cgi-bin/env; echo; done | sort | uniq -c | xargs)" = "15 200" ] || fail "a password that goes along every time counts every time"
[ "$(for i in $(seq 15); do ip=203.0.113.23 stranger_code -u a:$i http://x/cgi-bin/env; echo; done | sort | uniq -c | xargs)" = "9 200 6 429" ] || fail "guessing in the header"
[ "$(ip=203.0.113.24 stranger_code http://x/.env) $(many 4 tries_from 203.0.113.24 http://x/cgi-bin/enter)" = "404 2 200 2 429" ] || fail "no less for a bot"
until_true sees apps "any(.notices[]; .kind == \"guessing\" and .app == \"echo\")"
until_true sees history "any(.lines[]; .from == \"whole\")"
lets public; until_true eval '[ "$(stranger_code http://x/index.html)" = 404 ]'
did "opens all of her app, and nobody can go on guessing or keep her out"

stranger --limit-rate 100k -o /dev/null http://x/big & slow=$!; sleep 2
lets lan; until_true eval '[ "$(names)" = "[]" ]'; until_true [ ! -e /run/erf/tunnel-up ]
[ "$(stranger_code http://x/cgi-bin/env)" != 200 ] || fail "strangers still get there"
systemctl -q is-active erf-tunnel && fail "the tunnel still runs"; kill $slow 2>/dev/null || true
until_true eval 'in_app echo env | grep -q "^PUBLIC=https://echo.$domain$"'
# Only for other apps: the ways in that realms/who.test.ts doesn't have. The proxy keeps what is open for a day, and must not here.
# This one while it is not open to everyone: closing that starts the app again, which ends connections too.
runs_since() { d echo inspect -f "{{.State.StartedAt}}" echo-web-1; }
# Not whether curl still writes: that can be what it got before. Its time limit is longer than all of this.
ended() { timeout 60 tail -f --pid=$1 /dev/null || fail "what was open goes on"; }
ip netns exec check-home sysctl -qw net.ipv4.tcp_rmem="4096 65536 65536"
until_true eval '[ "$(home -o /dev/null -w "%{http_code}" https://echo.$domain/index.html)" = 200 ]'
{ home -m 600 --limit-rate 100k -o /tmp/https/slow https://echo.$domain/big 2>/dev/null || true; } & slow=$!; sleep 3
[ -s /tmp/https/slow ] && kill -0 $slow || fail "control: nothing is open"
start=$(runs_since); lets apps; settled; ended $slow
[ "$(runs_since)" = "$start" ] || fail "control: the app started again"
lets public; until_true eval '[ "$(names)" = "[\"$open\"]" ]'
did "closes them, and opens them again"

until_true eval '[ "$(stranger_code http://x/cgi-bin/env)" = 200 ]'
{ stranger -m 600 --limit-rate 100k -o /tmp/https/slower http://x/big || true; } & slower=$!; sleep 3
[ -s /tmp/https/slower ] && kill -0 $slower || fail "control: nothing is open"
lets apps; until_true eval '[ "$(names)" = "[]" ]'; until_true [ ! -e /run/erf/tunnel-up ]
ended $slower
[ "$(home https://echo.$domain/ -w "%{http_code}" | tail -c 3)" = 403 ] && home https://echo.$domain/ | grep -q "only open to your other apps" || fail "its https address: $(home https://echo.$domain/)"
[ "$(code http://$me:3103/)" = 000 ] && [ "$(stranger_code http://x/cgi-bin/env)" != 200 ] || fail "another way in is open"
[ "$(curl -s localhost:3103)" = hi ] || fail "control: nothing is there"
does apps/front/network "{\"ingress\":{\"from\":\"apps\"}}"; settled; until_true sees apps ".apps.front.healthy"
[ "$(code https://front.$domain/) $(code https://front.$domain/open/x) $(code http://$me:3104/)" = "403 403 000" ] || fail "one with the sign-in in front: $(code https://front.$domain/) $(code https://front.$domain/open/x)"
does apps/front/network "{\"ingress\":null}"; settled; until_true eval '[ "$(code https://front.$domain/)" = 401 ]'
lets public; until_true eval '[ "$(names)" = "[\"$open\"]" ]'; until_true eval '[ "$(code https://echo.$domain/)" = 200 ]'
did "closes them to all but her other apps, at every address"

[ "$(stat -c "%a %U" /var/lib/erf/secrets /var/lib/erf/tls/box.pem | paste -sd " ")" = "700 root 640 root" ] || fail "who can read the key: $(stat -c "%n %a %U" /var/lib/erf/secrets /var/lib/erf/tls/box.pem)"
touch /tmp/revoked; jq ".looked = 0" $setup > $setup.new; mv $setup.new $setup; systemctl start erf-address
sees address ".state == \"on\" and .problem == \"key-wrong\"" || fail "a key that is gone: $(cat /tmp/body)"
[ "$(code https://$domain/)" = 200 ] || fail "it stopped with the key"
rm /tmp/revoked; tries $domain $key; until_true sees address ".state == \"on\" and .problem == null"
did "gives it a new key"
EOF

if [ -n "${PLAYWRIGHT:-}" ]; then
  "${ssh_keyed[@]}" "${target_ssh[@]}" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -N -L 8443:127.0.0.1:443 "admin@$target_host" & tunnel=$!
  trap 'kill $tunnel' EXIT
  # Chrome trusts it by its key: where someone clicks a warning away, there are no passkeys.
  key_of() { openssl s_client -connect 127.0.0.1:8443 -servername lab.brabo.test </dev/null 2>/dev/null | openssl x509 -pubkey -noout 2>/dev/null; }
  for _ in $(seq 50); do ! key_of >/dev/null || break; sleep 0.2; done
  PORT=8443 KEY=$(key_of | openssl pkey -pubin -outform der | openssl dgst -sha256 -binary | base64) node "$repo/checks/103-passkeys.mjs"
  box <<'EOF'
ask() { curl -s -o /dev/null -w "%{http_code}" -H "Origin: http://localhost" -H "X-Erf: 1" -H "Content-Type: application/json" -d "{}" localhost/$1; }
[ "$(ask api/passkeys/ask) $(ask api/passkeys/sign-in)" = "404 404" ] || fail "passkeys without HTTPS"
[ "$(code https://$domain/auth/passkey/generate-authenticate-options)" = 404 ] || fail "Better Auth's own paths are open"
sees passkeys "map(.name) == [\"Another\"]" || fail "her list: $(cat /tmp/body)"
sees people "map(select(.name == \"Ann\"))[0].hasPasskey" || fail "an Admin does not see who has one"
id=$(jq -r "map(select(.name == \"Ann\"))[0].id" /tmp/body)
confirms; does people/$id/invite "{}"
does codes/use "{\"code\":\"$(jq -r .code /tmp/body)\",\"password\":\"correct horse battery\",\"device\":\"laptop\"}"
sees passkeys "length == 0" || fail "an invite link leaves them: $(cat /tmp/body)"
did "loses her passkeys with an invite link"

bun=$(nix build --no-link --print-out-paths nixpkgs#bun)/bin/bun
# after <SQL>: the dashboard starts again after a change to its people.
after() { $bun -e "new (require(\"bun:sqlite\").Database)(\"/var/lib/erf/people/people.sqlite\").run(process.argv[1])" "$1"; systemctl restart erf-dashboard; until_true sees session ".state == \"signed-in\""; }
after "insert into passkey (id, name, publicKey, userId, credentialID, counter, deviceType, backedUp) values ('k', 'Old', '', '$id', 'k', 0, 'singleDevice', 0)"
sees passkeys "length == 1" || fail "a restart loses them: $(cat /tmp/body)"
after "update erf_setting set value = 'elsewhere.test' where name = 'passkey-domain'"
sees passkeys "length == 0" || fail "one of another domain stays: $(cat /tmp/body)"
did "keeps her passkeys, but not at another domain"
EOF
fi

box <<'EOF'
sees address ".breaks == [\"Locked\"]" || fail "it does not say what stops working: $(cat /tmp/body)"
code=0; erf address off < /dev/null > /tmp/said 2>&1 || code=$?; [ $code = 2 ] && grep -q Locked /tmp/said || fail "erf address off does not ask: $(cat /tmp/said)"
erf address off --yes > /tmp/said 2>&1 || fail "erf address off: $(cat /tmp/said)"; is_state off
sees apps ".apps.locked | .enabled and .needsHttps != null and .url == null" || fail "$(jq -c .apps.locked /tmp/body)"
acts locked remove
[ "$(jq -c .apps.echo.ingress /etc/nixos/state.json)" = null ] || fail "it would be open again with the next address"
[ ! -e /var/lib/erf/secrets/tunnel.json ] && ! systemctl -q is-active erf-tunnel || fail "the tunnel is left"
[ "$(now)" = null ] && [ ! -e $setup ] && [ ! -e /var/lib/erf/tls/box.pem ] || fail "something is left"
[ "$(jq -c "map(.name)" /tmp/https/records.json)" = "$others" ] || fail "records: $(cat /tmp/https/records.json)"
until_true eval 'in_app echo env | grep -q "^AT=http://$(hostname).local:3103$"'
until_true eval '[ "$(home http://$me:3104)" = hi ]'
code=0; home -o /dev/null https://$domain/ 2> /dev/null || code=$?; [ $code = 7 ] || fail "https is not refused: curl ends with $code"
[ "$(curl -s -o /dev/null -w "%{http_code}" localhost/)" = 200 ] || fail "no dashboard"
sees history "[.lines[].what] | index(\"address-off\") != null and index(\"address-on\") != null" || fail "not in the history"
did "removes it, and all is as before"

cp /tmp/https/resolv.conf /etc/resolv.conf; systemctl stop check-names check-pebble
rm -rf /run/systemd/system/erf-{address,address-ask@,apply,tunnel}.service.d; systemctl daemon-reload
EOF
echo PASS
