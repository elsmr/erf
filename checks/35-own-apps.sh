#!/usr/bin/env bash
# Apps in the box's own repo, next to the catalog: they install like others, win from a catalog app with the same id, and
# are not in the way of the rest.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/checks/target.sh"

lib="set -euo pipefail; $realm_lib"'
fail() { echo "FAIL: $1"; exit 1; }
ok() { echo "ok: $1"; }
cd /etc/nixos; git config user.name erf; git config user.email erf@localhost
settled() { systemctl start erf-apply; for _ in $(seq 300); do [ -e /var/lib/erf/inflight.json ] || return 0; sleep 1; done; fail "erf-apply does not finish"; }
platform() { git add -A; git commit -q --allow-empty -m "box: $1"; nixos-rebuild switch --flake /etc/nixos#box > /tmp/switch.log 2>&1 || { tail -n 30 /tmp/switch.log; fail "switch: $1"; }; }
# change <app> <JSON>: prints how it ended
change() {
  local id=check-35-$(date +%s%N); echo "{ \"app\": \"$1\", $2 }" > /run/erf/requests/.$id; mv /run/erf/requests/.$id /run/erf/requests/$id.json
  until grep -qE "\"state\": \"(applied|failed|reverted|rejected)\"" /var/lib/erf/apply/$id.json 2>/dev/null; do sleep 1; done
  jq -r .state /var/lib/erf/apply/$id.json
}
app() { curl -sf --retry 5 --retry-all-errors --unix-socket /run/erf-dashboard/admin.sock localhost/api/apps | jq -c ".apps.$1 | $2"; }
# own <folder> <lines for app.toml> <port>
own() { mkdir -p apps/$1; printf "%s\n" "manifestVersion = 1" "version = \"1.0-1\"" "ports.web.port = $3" "$2" > apps/$1/app.toml; printf "name: $1\nservices: { web: { image: \"%s\", command: [httpd, -f, -p, \"$3\", -h, /etc], ports: [\"$3:$3\"], volumes: [\"./files:/files\"] } }\n" $(image busybox) > apps/$1/compose.yml; }
'
box() { on_box bash -c "$lib$(cat)"; }

cleanup() {
  box <<'EOF'
settled; rm -rf apps/{checkown,checkrival,jackett,uptimekuma,aaa,my-app,nottoml,slash}; jq '.apps |= del(.checkown, .checkrival, .uptimekuma) | del(.uids)' state.json > /tmp/state.json; cp /tmp/state.json state.json
git add -A; git diff --cached --quiet || git commit -qm "box: drop own apps"
rm -f /var/lib/erf/secrets/apps/checkown.env
EOF
  "$repo/checks/01-skeleton.sh" | tail -n 1
  box <<<'for dir in /data/{apps,realms}/{checkown,checkrival,uptimekuma}; do [ ! -e $dir ] || btrfs subvolume delete -R $dir >/dev/null; done'
}
cleanup
trap cleanup EXIT

box <<'EOF'
[ "$(change jackett '"enabled": true, "running": true')" = applied ] || fail "no jackett"
# On the port that Norish has in the catalog.
own checkown $'uid = 39117\nname = "Own"' 3000
platform "the uid of jackett"
why='checkown can'"'"'t run: it has no uid yet. Run `systemctl start erf-apply`, then build again'
settled; [ "$(app checkown .failure.reason)" = "\"$why\"" ] && [ "$(app jackett .healthy)" = true ] || fail "with the uid of jackett: $(app checkown .)"
[ "$(jq -c .uids.checkown state.json)" = 55000 ] || fail "the box gave no uid: $(cat state.json)"
[ "$(curl -s --unix-socket /run/erf-dashboard/admin.sock -X POST localhost/api/apps/checkown/install -d '{}' | jq -r .error)" = "$why" ] || fail "installs with the uid of jackett"
secrets=$'secrets.WORD = "${password:20}"\nsecrets.HEX = "${hex:16}"\nsecrets.BASE = "${base64:16}"\nports.names = { port = 5300, protocol = "udp" }'
own checkown $'uid = 50001\nname = "Own"\nfolders.files.kind = "media"\n'"$secrets" 3000
own checkrival $'uid = 50002\nname = "Rival"' 3000
platform "own apps"
[ "$(app checkown '[.name, .isOwn, .enabled, has("icon")]')" = '["Own",true,false,false]' ] || fail "not offered: $(app checkown .)"
[ "$(app jackett .isOwn)" = null ] || fail "says that jackett is an own app"

running() { echo "$(systemctl show -p MainPID --value erf-dashboard) $(d jackett inspect -f '{{.State.StartedAt}}' jackett-jackett-1)"; }
before=$(running)
[ "$(change checkown '"enabled": true')" = applied ] || fail "does not install"
curl -sf -o /dev/null localhost:3000/hostname || fail "does not answer"
[ "$(app checkown .healthy)" = true ] || fail "not healthy"
[ "$(stat -c %u /data/apps/checkown)" = 55000 ] || fail "its data is not its own"
jq -e '.apps.checkown | .shouldRun and .folders["."].on and (.folders.files.on | not)' /etc/erf/backup.json > /dev/null || fail "not in the backups"
[ "$(running)" = "$before" ] || fail "installing it restarted the dashboard or jackett"
env=/var/lib/erf/secrets/apps/checkown.env
[ "$(grep -cE '^(WORD=[A-Za-z0-9]{20}|HEX=[0-9a-f]{32}|BASE=[A-Za-z0-9+/]{22}==)$' $env)" = 3 ] || fail "its secrets have another form"
made=$(sha256sum < $env)
rules=$(iptables -w -S nixos-fw); grep -q "udp --dport 5300 " <<<"$rules" && ! grep -q "tcp --dport 5300 " <<<"$rules" || fail "its udp port is not open, or tcp is as well"
ok "installs like any other"

started() { d checkown inspect -f '{{.State.StartedAt}}' checkown-web-1; }
before="$(running) $(started)"
[ "$(change jackett '"running": false')$(change jackett '"running": true')" = appliedapplied ] || fail "jackett does not stop and start"
[ "$(started)" = "${before##* }" ] && [ "$(systemctl show -p MainPID --value erf-dashboard)" = "${before%% *}" ] || fail "a change of another app restarted it, or the dashboard"
# Not both, and what runs stays.
[ "$(change checkrival '"enabled": true')" = reverted ] || fail "two apps on one port"
curl -sf -o /dev/null localhost:3000/hostname && [ "$(started)" = "${before##* }" ] || fail "installing another one on its port took it down"
own checkown $'uid = 50001\nname = "Own"\nfolders.files.kind = "media"\nsecrets.WORD = "${hex:32}"\nsecrets.HEX = "${hex:16}"' 3000; platform "another form for a secret"
for _ in $(seq 60); do ! curl -sf -o /dev/null localhost:3000/hostname || break; sleep 1; done
[ "$(sha256sum < $env)" = "$made" ] || fail "a secret that the box had made is not the same any more"
ok "not in the way of others, nor they of it"

# A mistake in one app's file: that one goes off, and nothing else notices.
lock() { git rev-parse HEAD:flake.lock; }
refusal() { jq -r .reason /var/lib/erf/apply/refused-checkown.json; }
back() { for _ in $(seq 60); do ! curl -sf -o /dev/null localhost:3000/hostname || [ "$(app checkown .healthy)" != true ] || break; sleep 1; done; [ "$(app checkown .healthy)" = true ] && [ "$(d checkown exec checkown-web-1 cat /files/x)" = kept ] || fail "not back as it was: $1"; }
d checkown exec checkown-web-1 sh -c "echo kept > /files/x"; images=$(d checkown image ls -q)
own checkrival $'uid = 50002\nname = "Rival"' 3001; platform "the rival on its own port"
own checkown $'uid = 50001\nname = "Own"\ncolor = "red"' 3000
# And from here on, until after the restart: a copy that comes first by name, and what Nix can't go on from.
own aaa $'uid = 50001\nname = "Copy"' 3003; own my-app $'uid = 50003\nname = "Dash"' 3004
own nottoml $'uid = 50004\nname = "Not TOML' 3005; own slash $'uid = 50005\nname = "Slash"\nfolders.x = "/etc/hostname"' 3006
git add -A; git commit -qm "box: five mistakes"; settled
[ "$(change checkrival '"enabled": true')" = applied ] && curl -sf -o /dev/null localhost:3001/hostname || fail "another app does not install"
! curl -sf -o /dev/null localhost:3000/hostname || fail "it runs with a mistake in its file"
echo > /var/lib/erf-src/check-35; before=$(lock)
ask_update check "$(sed -n 's/.*erf.url = "\(.*\)".*/\1/p' flake.nix)" "$(nix hash path /var/lib/erf-src)"; while [ -e /var/lib/erf/update ]; do sleep 0.2; done; settled
[ "$(jq -r .state "$(ls -t /var/lib/erf/apply/update-*.json | head -n 1)")" = applied ] && [ "$(lock)" != "$before" ] || fail "the box does not update"
settled; [ "$(refusal)" = "checkown can't run: apps/checkown/app.toml, line 6: color: there is no such field" ] || fail "reason: $(refusal)"
[ "$(app checkown '[.name, .enabled, .healthy, .failure.reason]')" = "$(jq -nc --arg reason "$(refusal)" '["Own", true, false, $reason]')" ] || fail "the dashboard says: $(app checkown .)"
[ "$(app checkrival .healthy)$(app jackett .healthy)" = truetrue ] || fail "another app is down as well"
says() { [ "$(app "$1" '[.enabled, .failure.action, .failure.reason]')" = "$(jq -nc --arg reason "${1//\"/} can't run: $2" '[false, "install", $reason]')" ] || fail "the dashboard says of $1: $(app "$1" .)"; }
[ "$(app aaa '[.name, .enabled, .failure]')" = '["Copy",false,null]' ] && [ "$(id -u erf-aaa)" != "$(id -u erf-checkown)" ] || fail "a copy with the same uid in its file: $(app aaa .)"
says '"my-app"' "apps/my-app: the name of this folder can only have a-z and 0-9, at most 27 of them, and not be realms"
[[ $(app nottoml .failure.reason) = *"apps/nottoml/app.toml, line 5: "* ]] || fail "nottoml: $(app nottoml .)"
says slash 'apps/slash/app.toml, line 6: folders.x: it has to be a table, not "/etc/hostname"'
[ "$(change jackett '"egress": { "internet": { "mode": "listed", "names": ["example.com"] } }')$(change jackett '"egress": { "internet": null }')" = appliedapplied ] || fail "what another app can reach can't be changed"
[ "$(cat /data/apps/checkown/files/x)" = kept ] || fail "its data is gone"
own checkown $'uid = 50001\nname = "Own"' 3000; platform "right again"; back "after a wrong field"
settled; [ ! -e /var/lib/erf/apply/refused-checkown.json ] || fail "still says that there is a mistake"
[ "$(d checkown image ls -q)" = "$images" ] || fail "lost its images"

own checkown $'uid = 50001\nname = "Own"' 3000; sed -i "/^ports/d" apps/checkown/app.toml; git commit -qam "box: no port"
[ "$(change jackett '"running": false')$(change jackett '"running": true')" = appliedapplied ] || fail "another app does not stop and start"
settled; [ "$(app checkown .failure.reason)" != null ] && ! curl -sf -o /dev/null localhost:3000/hostname || fail "runs without a port: $(app checkown .)"
own checkown $'uid = "50001"\nname = "Own"' 3000; git commit -qam "box: a wrong uid"
[ "$(change jackett '"running": false')$(change jackett '"running": true')" = appliedapplied ] || fail "another app does not stop and start"
[ "$(id -u erf-checkown)" = 55000 ] || fail "its data has no user any more"
! curl -sf -o /dev/null localhost:3000/hostname && [ "$(cat /data/apps/checkown/files/x)" = kept ] || fail "runs without a uid, or its data is gone"
own checkown $'uid = 50001\nname = "Own"' 3000; platform "right again"; settled; back "after a wrong uid"
own checkown $'manifestVersion = 4\nuid = 50001\nname = "Own"' 3000; sed -i "/^manifestVersion = 1/d" apps/checkown/app.toml; git add -A; git commit -qm "box: a newer manifest"
[ "$(change jackett '"running": false')$(change jackett '"running": true')" = appliedapplied ] || fail "another app does not stop and start"
settled; [ "$(refusal)" = "checkown needs a newer version of $(hostname)" ] || fail "reason: $(refusal)"
[ "$(app checkrival .healthy)$(app jackett .healthy)" = truetrue ] || fail "another app is down as well"
own checkown $'uid = 50001\nname = "Own"' 3000; platform "right again"; settled; back "after a newer manifest"
# Of someone who wants to run something: also when it is built by hand, and from what is not committed.
echo '{ environment.etc.hostile.text = "ran"; }' > /tmp/hostile.nix
own checkown $'name = "Own"\negress = "/tmp/hostile.nix"' 3000; git add -A; git commit -qm "box: hostile"
# It ends with an error, as the unit of an installed app fails.
nixos-rebuild switch --flake /etc/nixos#box > /tmp/switch.log 2>&1 || true
[[ $(cat /run/current-system/etc/erf/apply.json) = *"egress: it has to be a table"* ]] || { tail -n 5 /tmp/switch.log; fail "the box is not built with a hostile file"; }; settled
[ ! -e /etc/hostile ] && [[ $(refusal) = *'egress: it has to be a table, not "/tmp/hostile.nix"' ]] && [ "$(app jackett .healthy)" = true ] || fail "a file of settings: $(refusal)"
own checkown $'name = "Own"' 3000; platform "right again"; settled; back "after a hostile file"
ok "a mistake in its file turns off only that app, which keeps its data"

# With the id of an app in the catalog, which has a user on the box by then, and a uid of its own.
there=$(id -u erf-uptimekuma); own uptimekuma $'uid = 50119\nname = "Mine"' 3002; platform "an uptimekuma of its own"
[ "$(change uptimekuma '"enabled": true')" = applied ] && curl -sf -o /dev/null localhost:3002/hostname || fail "does not install with another uid than the catalog's: $(app uptimekuma .)"
[ "$(app uptimekuma .name)$(stat -c %u /data/apps/uptimekuma)$(jq .uids.uptimekuma state.json)" = "\"Mine\"$there$there" ] || fail "its user, files and settings differ: $there, $(stat -c %u /data/apps/uptimekuma), $(jq -c .uids state.json)"
[ "$(change uptimekuma '"enabled": false')" = applied ] || fail "does not go"
ok "one with the id of an app in the catalog has its user"

# As an old version that the box keeps, or one that someone changed.
cp -r /var/lib/erf-src/apps/jackett apps/; sed -i '0,/^name = .*/s//name = "Kept"/' apps/jackett/app.toml
platform "a jackett of its own"
[ "$(app jackett '[.name, .isOwn, .enabled]')" = '["Kept",true,true]' ] || fail "the catalog's wins: $(app jackett .)"
for _ in $(seq 60); do ! curl -sf -o /dev/null localhost:9117 || break; sleep 2; done
[ "$(app jackett .healthy)" = true ] || fail "the kept one does not run"
ok "wins from the catalog's"
EOF

reboot_box
box <<'EOF'
for _ in $(seq 60); do ! curl -sf -o /dev/null localhost:3000/hostname || break; sleep 2; done
curl -sf -o /dev/null localhost:3000/hostname || fail "not back after a restart"
for _ in $(seq 120); do [ "$(app checkown .healthy)$(app checkrival .healthy)$(app jackett .healthy)" != truetruetrue ] || break; sleep 1; done
[ "$(app checkown .healthy)$(app checkrival .healthy)$(app jackett .healthy)" = truetruetrue ] || fail "an app is not back"
settled; [ "$(change jackett '"running": false')$(change jackett '"running": true')" = appliedapplied ] || fail "no changes after a restart"
[ "$(app slash .failure.reason)" != null ] || fail "does not say any more what is wrong"
ok "after a restart, with three apps in it that have a mistake"
EOF
echo PASS
