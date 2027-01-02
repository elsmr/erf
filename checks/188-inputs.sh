#!/usr/bin/env bash
# Someone enters what an app asks for, over the dashboard's API: when installing it and later, also something wrong, and
# together with what the app can reach. And where that must not end up. Takes a few minutes, and the internet.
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
settled; rm -rf apps/checkasks; jq '.apps |= del(.checkasks)' state.json > /tmp/state.json; cp /tmp/state.json state.json
git add -A; git diff --cached --quiet || git commit -qm "box: drop own apps"
rm -rf /tmp/check-188*; ! command -v erf >/dev/null || erf people remove --all --yes
EOF
  out=$("$repo/checks/01-skeleton.sh") || { echo "$out"; return 1; }
  box <<<'for dir in /data/{apps,realms}/checkasks; do [ ! -e $dir ] || btrfs subvolume delete -R $dir >/dev/null; done; rm -f /var/lib/erf/secrets/apps/checkasks.env'
}
on_box test -e /etc/nixos/.git || "$repo/checks/01-skeleton.sh" | tail -n 1
cleanup
[ -n "${KEEP:-}" ] || trap cleanup EXIT

box <<'EOF'
mkdir -p apps/checkasks; mkdir -m 700 /tmp/check-188
cat > apps/checkasks/app.toml <<'TOML'
manifestVersion = 1
version = "1.0-1"
name = "Asks"
uid = 50014
ports.web.port = 9984
secrets.OWN = "${password:32}"
[inputs]
PASSWORD = { kind = "secret", name = "Password", required = true }
KEY = { kind = "secret", name = "Key", link = "https://example.com/keys" }
NOTE = { kind = "text", name = "Note", default = "100% \"sure\"" }
LANGUAGES = { kind = "choices", name = "Languages", required = true, default = "eng nld", options = { eng = "English", nld = "Dutch", deu = "German" } }
SIZE = { kind = "choice", name = "Size", options = { s = "Small", l = "Large" } }
OPEN = { kind = "yes-no", name = "Open" }
TOML
cat > apps/checkasks/compose.yml <<YAML
name: checkasks
services:
  web:
    image: "$(image busybox)"
    restart: unless-stopped
    stop_grace_period: 1s
    command: [sh, -c, 'case "\$\$PASSWORD" in bad*) exit 1;; site*) nc -w 5 example.com 80 < /dev/null || exit 1;; esac; exec httpd -f -p 9984 -h /etc']
    ports: ["9984:9984"]
    environment: { PASSWORD: "\${PASSWORD}", KEY: "\${KEY}", NOTE: "\${NOTE}", LANGUAGES: "\${LANGUAGES}", SIZE: "\${SIZE}", OPEN: "\${OPEN}", OWN: "\${OWN}" }
YAML
git add -A; git commit -qm "box: own apps"
nixos-rebuild switch --flake /etc/nixos#box > /tmp/check-188/switch 2>&1 || { tail -n 30 /tmp/check-188/switch; fail "switch"; }

# In every secret that is entered. Only in files and in Bash itself, as this looks for it in the list of processes.
since=$(date +%s) marker=zebra$RANDOM$RANDOM$RANDOM; printf %s $marker > /tmp/check-188/marker
(while [ -e /tmp/check-188 ]; do ! grep -lsaF -f /tmp/check-188/marker /proc/[0-9]*/cmdline >> /tmp/check-188/seen || true; done) > /dev/null 2>&1 &
watcher=$!
sh -c "sleep 3; :" $marker & control=$!; wait $control; [ -s /tmp/check-188/seen ] || fail "control: it does not see a process"
: > /tmp/check-188/seen

browser=(-s -H "Origin: http://localhost" -H "X-Erf: 1" -H "Content-Type: application/json")
join() { curl -f "${browser[@]}" -o /dev/null -c /tmp/check-188/$1 -d "{\"code\":\"$2\",\"password\":\"correct horse battery\",\"device\":\"check\"$3}" localhost/api/codes/use; }
join admin $(erf claim-code | grep -oE "[0-9A-Z]{4,5}-[0-9A-Z]{4,5}") ',"name":"Check"'
join member $(curl -sf --unix-socket /run/erf-dashboard/admin.sock -H "Content-Type: application/json" -d '{"name":"Member"}' localhost/api/people/add | jq -r .code) ""
# post <person> <action> <JSON>: prints the status code
post() { printf %s "$3" > /tmp/check-188/sent; curl "${browser[@]}" -H "X-Erf-Proof: ${proof-}" -o /tmp/check-188/body -w "%{http_code}" -b /tmp/check-188/$1 -d @/tmp/check-188/sent localhost/api/apps/checkasks/$2; }
confirms() { proof=$(curl -f "${browser[@]}" -b /tmp/check-188/admin -d '{"password":"correct horse battery"}' localhost/api/password/confirm | jq -r .proof); }
refuses() { local code; code=$(post $1 $2 "$3"); [ $code = $4 ] || fail "$1, $2 returned $code instead of $4: $(cat /tmp/check-188/body)"; }
app() { curl -s -b /tmp/check-188/admin localhost/api/apps | jq -c ".apps.checkasks | $1"; }
input() { curl -s -b /tmp/check-188/admin localhost/api/apps/checkasks | jq -c ".inputs[] | select(.id == \"$1\") | $2"; }
idle() { settled; while [ "$(app '.busy == null')" != true ]; do sleep 0.5; done; }
act() { confirms; refuses admin "$1" "$2" 202; idle; }
works() { act "$@"; [ "$(app '.enabled and .failure == null')" = true ] || fail "$1: $(app .failure)"; }
in_app() { d checkasks exec checkasks-web-1 printenv $1; }
has() { local now; now=$(in_app $1) || fail "no $1 in the app"; [ "$now" = "$2" ] || fail "$1 in the app is not what was entered"; }
# Docker starts the container from before by itself, and then the app's service makes the new one.
back() { for _ in $(seq 90); do systemctl -q is-active erf-app-checkasks && curl -sf -o /dev/null localhost:9984/hostname && return; sleep 1; done; fail "it does not work again"; }
file=/var/lib/erf/secrets/apps/checkasks.env

refuses admin install '{}' 400; grep -q '"Password\\"' /tmp/check-188/body || fail "does not say what is missing: $(cat /tmp/check-188/body)"
for wrong in '"PASSWORD":""' '"PASSWORD":null' '"PASSWORD":"a\nb"' '"PASSWORD":"x "' '"PASSWORD":1' '"PASSWORD":"x","OTHER":"x"' '"PASSWORD":"x","LANGUAGES":"eng fra"' '"PASSWORD":"x","SIZE":"s l"' '"PASSWORD":"x","OPEN":"maybe"'; do
  refuses admin install "{\"inputs\":{$wrong}}" 400
done
confirms; refuses admin inputs '{"KEY":"x"}' 409
refuses member install '{"inputs":{"PASSWORD":"x"}}' 403
refuses member inputs '{"PASSWORD":"x"}' 403
[ "$(curl -s -o /dev/null -w "%{http_code}" -b /tmp/check-188/member localhost/api/apps/checkasks)" = 403 ] || fail "a Member sees what it asks for"
[ "$(app .enabled)" = false ] || fail "it is installed"
ok "not without what is required, nor with what can't be, nor by a Member"

act install "{\"inputs\":{\"PASSWORD\":\"bad $marker\"}}"
[ "$(app '.enabled == false and .failure.reverted')" = true ] || fail "not undone: $(app .)"
! grep -q ^PASSWORD= $file || fail "what was entered is still there"
own=$(grep ^OWN= $file) || fail "the app's own password is gone, which its data can have by now"
refuses admin install '{}' 400
ok "an install with something wrong is undone"

hard="$marker \"q\" 'a' \\ \\n \$HOME \${KEY} \$(id) \`id\` #%n é ="
json=${hard//\\/\\\\}; json=${json//\"/\\\"}
works install "{\"inputs\":{\"PASSWORD\":\"$json\"}}"
has PASSWORD "$hard"; has NOTE '100% "sure"'; has LANGUAGES "eng nld"; has OPEN false; has KEY ""; has SIZE ""
[ "OWN=$(in_app OWN)" = "$own" ] || fail "the app's own password changed"
[ "$(input PASSWORD '[.isSet, has("value"), .required]')" = '[true,false,true]' ] || fail "PASSWORD: $(input PASSWORD .isSet)"
[ "$(input LANGUAGES '[.isSet, .default]')" = '[false,"eng nld"]' ] || fail "LANGUAGES: $(input LANGUAGES .)"
ok "installed with it, and the app has it to the letter"

works inputs "{\"PASSWORD\":\"second $marker\",\"KEY\":\"key $marker\",\"LANGUAGES\":\"deu nld\",\"SIZE\":\"l\",\"OPEN\":\"true\"}"
has PASSWORD "second $marker"; has KEY "key $marker"; has LANGUAGES "deu nld"; has SIZE l; has OPEN true
[ "$(input LANGUAGES .value)" = '"deu nld"' ] || fail "LANGUAGES: $(input LANGUAGES .)"
works inputs '{"KEY":null,"LANGUAGES":null}'
has KEY ""; has LANGUAGES "eng nld"; has PASSWORD "second $marker"
confirms; refuses admin inputs '{"PASSWORD":null}' 400
ok "replaced, and taken away again"

proof=
for wanted in 'inputs {"PASSWORD":"x"}' 'inputs {"KEY":"x"}' 'install {"inputs":{"PASSWORD":"x"}}'; do
  refuses admin ${wanted%% *} "${wanted#* }" 403; [ "$(jq -r .code /tmp/check-188/body)" = password-needed ] || fail "$wanted: $(cat /tmp/check-188/body)"
done
settled; has PASSWORD "second $marker"
ok "not with only the cookie of an Admin"

act inputs "{\"PASSWORD\":\"bad $marker\",\"SIZE\":\"s\"}"
[ "$(app '.failure | .action == "inputs" and .reverted')" = true ] || fail "not undone: $(app .)"
back; has PASSWORD "second $marker"; has SIZE l
ok "something wrong is undone: $(app .failure.reason)"

confirms; refuses admin inputs "{\"PASSWORD\":\"bad again $marker\"}" 202
for _ in $(seq 100); do grep -q "bad again" $file && break; sleep 0.1; done
grep -q "bad again" $file || fail "control: it was not there yet"
systemctl kill -s KILL erf-apply; systemctl reset-failed erf-apply; systemctl start --no-block erf-apply; idle
[ "$(app .failure.reverted)" = true ] || fail "not undone after erf-apply was cut off: $(app .)"
back; has PASSWORD "second $marker"
ok "also when erf-apply is cut off in between"

printf 'third %s\n' $marker | erf apps settings checkasks --set PASSWORD > /tmp/check-188/list; has PASSWORD "third $marker"
tail -n 1 /tmp/check-188/list | grep -q "^PASSWORD  Password: set$" || fail "erf apps settings --set PASSWORD: $(cat /tmp/check-188/list)"
! printf 'bad %s\n' $marker | erf apps settings checkasks --set PASSWORD > /dev/null 2>&1 || fail "erf says that a password works with which the app does not start"
idle; back; has PASSWORD "third $marker"
for nothing in "" "\n"; do
  code=0; printf "$nothing" | erf apps settings checkasks --set PASSWORD > /tmp/check-188/list 2>&1 || code=$?
  [ $code = 2 ] && grep -q -- --clear /tmp/check-188/list || fail "erf apps settings with nothing in the pipe ends with $code: $(cat /tmp/check-188/list)"; has PASSWORD "third $marker"
done
printf 'PASSWORD=fourth %s\nKEY=key %s\n' $marker $marker | erf apps settings checkasks --set-all > /dev/null; has PASSWORD "fourth $marker"; has KEY "key $marker"
erf apps settings checkasks --clear KEY > /tmp/check-188/list; grep -q "^KEY .*not set$" /tmp/check-188/list || fail "erf apps settings --clear: $(cat /tmp/check-188/list)"
erf apps settings checkasks > /tmp/check-188/list; grep -q "^PASSWORD  Password: set$" /tmp/check-188/list || fail "erf apps settings: $(cat /tmp/check-188/list)"
# Many changes in a row, as a script makes them: each starts the app again.
for n in $(seq 6); do systemctl restart erf-app-checkasks || fail "it does not start the time $n in a row: $(journalctl -u erf-secrets-checkasks -n 3 --no-pager -o cat)"; done
back; has PASSWORD "fourth $marker"
act stop '{}'; works inputs "{\"KEY\":\"later $marker\"}"
[ "$(app .running)" = false ] || fail "it runs again"
works start '{}'; back; has KEY "later $marker"
ok "with erf, and while the app is stopped"

# with <website>: the part of a request that is about the network
with() { printf '"egress":{"internet":{"mode":"listed","names":["%s"]}}' $1; }
get() { d checkasks exec checkasks-web-1 nc -w 5 $1 80 </dev/null >/dev/null 2>&1; }
reaches_only() { get $1 || fail "it does not reach $1"; ! get $2 || fail "it reaches $2"; }
started() { d checkasks inspect -f '{{.State.StartedAt}}' checkasks-web-1; }
last() { jq -sc 'map(select(.app == "checkasks")) | max_by(.time) | '"$1" /var/lib/erf/apply/*.json; }
act remove '{}'
act install "{\"network\":{$(with example.org)},\"inputs\":{\"PASSWORD\":\"both $marker\"}}"
[ "$(app '.enabled and .failure == null')" = true ] || fail "install: $(app .failure)"
back; has PASSWORD "both $marker"; reaches_only example.org example.com
[ "$(jq -c .apps.checkasks state.json)" = "{\"enabled\":true,$(with example.org)}" ] || fail "in state.json: $(jq -c .apps.checkasks state.json)"
[ "$(git log -1 --format=%s)" = "checkasks: enabled=true, running=true, $(with example.org | sed 's/"egress":/egress=/'), inputs=[\"PASSWORD\"] (by erf)" ] || fail "in git: $(git log -1 --format=%s)"
[ "$(last '[.state, .patch.inputs, (.patch.egress | keys)]')" = '["applied",["PASSWORD"],["internet"]]' ] || fail "its status: $(last .)"
ok "installed with a website and a password in one request"

act remove '{}'
act install "{\"network\":{$(with example.com)},\"inputs\":{\"PASSWORD\":\"bad $marker\"}}"
[ "$(app '.enabled == false and .failure.reverted')" = true ] || fail "not undone: $(app .)"
[ "$(jq -c .apps.checkasks state.json)" = "{\"enabled\":false,$(with example.org)}" ] || fail "in state.json: $(jq -c .apps.checkasks state.json)"
[ "$(last '[.state, .patch.inputs, (.patch.egress | keys)]')" = '["reverted",["PASSWORD"],["internet"]]' ] || fail "its status: $(last .)"
works install '{}'
back; has PASSWORD "both $marker"; reaches_only example.org example.com
ok "one that fails is undone, and both are back"

before=$(started)
works network "{$(with example.com)}"
reaches_only example.com example.org; [ "$(started)" = "$before" ] || fail "another website restarts it"
# together <website> <password>: two requests that wait for the same moment
together() {
  confirms; refuses admin network '{"egress":{"apps":[]}}' 202
  while [ -n "$(ls /run/erf/requests)" ]; do sleep 0.1; done
  refuses admin network "{$(with $1)}" 202; refuses admin inputs "{\"PASSWORD\":\"$2 $marker\"}" 202
  [ -e /var/lib/erf/inflight.json ] && [ "$(ls /run/erf/requests | wc -l)" = 2 ] || fail "control: they are not one change"
  idle
}
works network "{$(with example.org)}"
together example.com site
[ "$(app '.failure == null')" = true ] || fail "together: $(app .failure)"
[ "$(d checkasks inspect -f '{{.RestartCount}}' checkasks-web-1)" = 0 ] || fail "it started with the password before it had the website"
has PASSWORD "site $marker"; reaches_only example.com example.org
together example.org bad
[ "$(app '.failure | .action == "inputs" and .reverted')" = true ] || fail "not undone: $(app .)"
back; has PASSWORD "site $marker"; reaches_only example.com example.org
ok "a website alone restarts nothing; together with a password it is one change, and one undo"
act network '{"egress":{"internet":null,"apps":null}}'

# Past the dashboard, as someone who broke into it could.
n=0
for inputs in '{"KEY":"a\nOWN=b"}' '{"KEY\nOWN":"b"}' '{"OWN":"b"}' '{"PASSWORD":null}' "{\"KEY\":\"$(printf '%02001d' 0)\"}"; do
  id=check-188-$((n += 1))-$(date +%s); printf '{"app":"checkasks","inputs":%s}' "$inputs" > /tmp/check-188/sent
  runuser -u erf -- sh -c "cat > /run/erf/requests/.$id && mv /run/erf/requests/.$id /run/erf/requests/$id.json" < /tmp/check-188/sent
  for _ in $(seq 60); do [ -e /var/lib/erf/apply/$id.json ] && break; sleep 0.5; done
  [ "$(jq -r .state /var/lib/erf/apply/$id.json)" = rejected ] || fail "root takes $inputs"
done
[ "$(grep ^OWN= $file)" = "$own" ] || fail "the app's own password changed"
ok "root checks it again"

[ "$(jq -c .apps.checkasks state.json)" = '{"enabled":true}' ] || fail "in state.json: $(jq -c .apps.checkasks state.json)"
# A look that was going on can still write down the control after the list was emptied.
kill $watcher; seen=$(grep -vxF "/proc/$control/cmdline" /tmp/check-188/seen | sort -u) || true; [ -z "$seen" ] || fail "in the list of processes: $(head -n 3 <<< "$seen"), and the control was $control"
nowhere() { ! grep -qsaF -f /tmp/check-188/marker || fail "it is in $1"; }
git log --all -p | nowhere git
journalctl --since=@$since -o export | nowhere "the journal"
journalctl --namespace=erf-apps --since=@$since -o export | nowhere "what apps write"
curl -s -b /tmp/check-188/admin localhost/api/apps/checkasks | nowhere "an answer of the API"
grep -rsaF -f /tmp/check-188/marker /etc/nixos /etc/erf /run/erf /var/lib/erf --exclude-dir=secrets -l | grep . && fail "it is there"
find /nix/store -maxdepth 1 -newer /tmp/check-188/marker -exec grep -rlsaF -f /tmp/check-188/marker {} + | grep . && fail "it is in the store"
grep -qF -f /tmp/check-188/marker $file || fail "control: not in the app's secrets either"
[ "$(stat -c '%a %U' $file)" = "600 root" ] || fail "others can read it: $(stat -c '%a %U' $file)"
for user in erf erf-jackett; do ! runuser -u $user -- cat $file > /dev/null 2>&1 || fail "$user can read it"; done
ok "not in git, state.json, the journal, the store, an answer, or a list of processes"
EOF
echo PASS
