#!/usr/bin/env bash
# The box's own address with HTTPS: what is wrong with a key or a name, setting it up, an app at its own name, a failing
# renewal, and removing it. With a Cloudflare and DNS of our own (103-names.mts) and Pebble as Let's Encrypt. Needs a box that
# checks/01 has been on. With PLAYWRIGHT, as for 198-first-day.mjs, also passkeys.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/checks/target.sh"

read -r -d '' own_lib <<'EOL' || true
domain=lab.brabo.test ca=/tmp/https/ca.pem me=10.66.9.1 me6=fd66:9::1 key=right-key-for-brabo-test
others="[\"used.brabo.test\",\"box2.brabo.test\"]" setup=/var/lib/erf/secrets/address.json
now() { jq -r .address /etc/erf/apps.json; }
# tries <domain> <key> [more JSON]: with the password typed just now.
tries() { confirms; does address/on "{\"domain\":\"$1\",\"key\":\"$2\"${3:-}}"; }
# refuses <domain> <key> <problem>
refuses() { tries "$1" "$2"; [ "$(jq -r .problem /tmp/body)" = "$3" ] || fail "$1 with $2: $(cat /tmp/body)"; }
fail() { echo "FAIL: $1"; journalctl -u erf-dashboard -u "erf-address*" -u caddy -u erf-apply -n 60 --no-pager -o cat | cut -c1-300; exit 1; }
is_state() { sees address ".state == \"$1\""; }
reaches() { until_true sees address ".state == \"$1\" or .state == \"failed\""; is_state $1 || fail "not $1: $(cat /tmp/body)"; }
# From another device at home.
home() { ip netns exec check-home curl -sS -m 20 --cacert $ca --resolve "$domain:443:$me" --resolve "$domain:80:$me" --resolve "echo.$domain:443:$me" --resolve "front.$domain:443:$me" --resolve "none.$domain:443:$me" "$@"; }
code() { home -o /dev/null -w "%{http_code}" "$@"; }
EOL
lib="$realm_lib$story_lib$own_lib"$'\n'
box() { on_box bash -c "$lib$(cat)"; }

box <<'EOF'
dir=/tmp/https; rm -rf $dir /tmp/revoked; mkdir -p $dir
ip netns add check-home 2>/dev/null || true
ip link add checkhome type veth peer name eth0 netns check-home 2>/dev/null || true
ip addr replace $me/24 dev checkhome; ip link set checkhome up
ip addr replace $me6/64 dev checkhome nodad; ip -n check-home addr replace fd66:9::2/64 dev eth0 nodad
ip -n check-home addr replace 10.66.9.2/24 dev eth0; ip -n check-home link set eth0 up

bun=$(nix build --no-link --print-out-paths nixpkgs#bun)/bin/bun
pebble=$(nix build --no-link --print-out-paths nixpkgs#pebble)/bin/pebble
$(nix build --no-link --print-out-paths nixpkgs#openssl.bin)/bin/openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 30 -subj /CN=pebble \
  -addext "subjectAltName=IP:127.0.0.1" -keyout $dir/key.pem -out $dir/cert.pem 2>/dev/null
echo '{"pebble":{"listenAddress":"127.0.0.1:14000","managementListenAddress":"127.0.0.1:15000","certificate":"/tmp/https/cert.pem","privateKey":"/tmp/https/key.pem","httpPort":5002,"tlsPort":5001}}' > $dir/pebble.json
cp /etc/resolv.conf $dir/resolv.conf
systemctl stop check-names check-pebble 2>/dev/null || true
systemd-run -q --collect --unit=check-names $bun /var/lib/erf-src/checks/103-names.mts "$(sed -nE "s/^nameserver ([0-9.]+)$/\1/p" /etc/resolv.conf | head -n 1)" $dir/records.json
systemd-run -q --collect --unit=check-pebble -E PEBBLE_VA_NOSLEEP=1 $pebble -config $dir/pebble.json -dnsserver 127.0.0.1:5533
until_true curl -sf --cacert $dir/cert.pem -o $dir/root.pem https://127.0.0.1:15000/roots/0
cat /etc/ssl/certs/ca-certificates.crt $dir/root.pem > $ca
for unit in erf-address erf-address-ask@ erf-apply; do
  mkdir -p /run/systemd/system/$unit.service.d
  printf "[Service]\nEnvironment=%s\n" "LEGO_SERVER=https://127.0.0.1:14000/dir LEGO_CA_CERTIFICATES=$dir/cert.pem LEGO_DNS_RESOLVERS=127.0.0.1:5533 LEGO_DNS_PROPAGATION_DISABLE_ANS=true CLOUDFLARE_BASE_URL=http://127.0.0.1:8053 SSL_CERT_FILE=$ca" > /run/systemd/system/$unit.service.d/check.conf
done
systemctl daemon-reload

claims
# An app that says what it gets.
app=/etc/nixos/apps/echo; mkdir -p $app
printf "%s\n" "manifestVersion = 1" "version = \"1.0-1\"" "uid = 50103" "name = \"Echo\"" "ports.web.port = 3103" "signIn.callbacks = [\"/back\"]" > $app/app.toml
cat > $app/compose.yml <<YML
name: echo
services:
  web:
    image: $(image busybox)
    init: true
    environment: ["AT=\${APP_URL}", "SIGN_IN=\${SIGN_IN_URL}"]
    command: ["sh", "-c", "mkdir -p /www/cgi-bin; printf '#!/bin/sh\\\\necho; env\\\\n' > /www/cgi-bin/env; chmod +x /www/cgi-bin/env; echo hi > /www/index.html; exec httpd -f -p 3103 -h /www"]
    ports: ["3103:3103"]
YML
# One that has the box's sign-in in front.
mkdir -p ${app%echo}front; sed "s/50103/50104/; s/Echo/Front/; s/3103/3104/; s|^signIn.*|signIn = { door = true, open = [\"/open/\"] }|" $app/app.toml > ${app%echo}front/app.toml
sed "s/^name: echo/name: front/; s/3103/3104/g; s|\"SIGN_IN=.*\"|\"DOOR=\${SIGN_IN_DOOR}\"|; s|mkdir -p /www/cgi-bin;|mkdir -p /www/cgi-bin /www/open; echo hi > /www/open/x;|" $app/compose.yml > ${app%echo}front/compose.yml
switch
does apps/front/install "{}"; until_true sees apps ".apps.front.busy == null"; sees apps ".apps.front | .failure == null and .healthy" || fail "$(jq -c .apps.front /tmp/body)"
[ "$(home http://$me:3104)" = hi ] || fail "the port of an app that wants the sign-in in front is closed without an address"
! in_app front env | grep -q ^DOOR || fail "it hears of a sign-in in front that is not there"
does apps/echo/install "{}"; until_true sees apps ".apps.echo.busy == null"; sees apps ".apps.echo | .failure == null and .healthy" || fail "$(jq -c .apps.echo /tmp/body)"
in_app echo env | grep -q "^AT=http://$(hostname).local:3103$" || fail "echo has another address: $(in_app echo env)"
did "installs an app"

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
did "hears what is wrong with a key or a name"

tries $domain $key; until_true is_state failed
sees address ".problem == \"router-blocks\"" || fail "the router: $(cat /tmp/body)"
[ "$(now)" = null ] || fail "the address changed already"
does address/off "{}"; reaches off; [ ! -e /var/lib/erf/secrets/address.json ] || fail "cancelling leaves the key"
[ "$(jq -c "map(.name)" /tmp/https/records.json)" = "$others" ] || fail "cancelling leaves records: $(cat /tmp/https/records.json)"
tries $domain $key; until_true is_state failed
# Cut off in the middle, as by a power cut.
echo "nameserver 127.0.0.2" > /etc/resolv.conf
does address/again "{}"; until_true sees address ".step == \"certificate\" or .step == \"router\" or .step == \"switch\" or .state == \"on\""
systemctl kill -s KILL erf-address; sleep 1; systemctl start --no-block erf-address
reaches on; [ "$(now)" = $domain ] || fail "it says on, and is not"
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
[ "$(home $at/open/x)" = hi ] || fail "a path that is open asks to sign in"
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
[ "$(over6 -b /tmp/https/door $at/)" = 200 ] || fail "control: Ann is not in over IPv6"
for header in "Sec-Fetch-Site: same-site" "Sec-Fetch-Site: cross-site" "Origin: https://echo.$domain" "Origin: null"; do
  [ "$(code -b /tmp/https/door -H "$header" $at/)" = 403 ] || fail "$header gets in"
done
[ "$(code -b /tmp/https/door -H "Origin: $at" -d x=y $at/)" != 403 ] || fail "its own page can not send anything"
for forged in "X-Forwarded-Uri: /open/x" "X-Forwarded-Method: GET" "X-Forwarded-Host: $domain"; do [ "$(code -H "$forged" $at/)" = 401 ] || fail "$forged gets in"; done
home -b /tmp/https/jar -c /tmp/https/jar -o /dev/null -H "Origin: https://$domain" -H "X-Erf: 1" -H "Content-Type: application/json" -d "{}" https://$domain/api/sign-out
[ "$(code -b /tmp/https/door $at/)" = 401 ] || fail "still in after signing out"
did "opens an app with the box's sign-in in front, and nobody else does"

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

does address/off "{}"; reaches off
[ "$(now)" = null ] && [ ! -e $setup ] && [ ! -e /var/lib/erf/tls/box.pem ] || fail "something is left"
[ "$(jq -c "map(.name)" /tmp/https/records.json)" = "$others" ] || fail "records: $(cat /tmp/https/records.json)"
until_true eval 'in_app echo env | grep -q "^AT=http://$(hostname).local:3103$"'
until_true eval '[ "$(home http://$me:3104)" = hi ]'
! systemctl -q is-active caddy || fail "the proxy still runs"
[ "$(curl -s -o /dev/null -w "%{http_code}" localhost/)" = 200 ] || fail "no dashboard"
sees history "[.lines[].what] | index(\"address-off\") != null and index(\"address-on\") != null" || fail "not in the history"
did "removes it, and all is as before"

cp /tmp/https/resolv.conf /etc/resolv.conf; systemctl stop check-names check-pebble
rm -rf /run/systemd/system/erf-{address,address-ask@,apply}.service.d; systemctl daemon-reload
EOF
echo PASS
