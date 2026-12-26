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
platform() { git add -A; git commit -qm "box: $1"; nixos-rebuild switch --flake /etc/nixos#box > /tmp/switch.log 2>&1 || { tail -n 30 /tmp/switch.log; fail "switch: $1"; }; }
# evaluates <message>: the box as it is does not, and says this
refuses() { git add -A; ! out=$(nix eval --raw /etc/nixos#nixosConfigurations.box.config.system.build.toplevel.drvPath 2>&1) || fail "takes it: $1"; grep -qF -- "$1" <<<"$out" || fail "expected \"$1\": $(tail -n 5 <<<"$out")"; }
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
settled; rm -rf apps/{checkown,checkrival,jackett}; jq '.apps |= del(.checkown, .checkrival)' state.json > /tmp/state.json; cp /tmp/state.json state.json
git add -A; git diff --cached --quiet || git commit -qm "box: drop own apps"
rm -f /var/lib/erf/secrets/apps/checkown.env
EOF
  "$repo/checks/01-skeleton.sh" | tail -n 1
  box <<<'for dir in /data/{apps,realms}/{checkown,checkrival}; do [ ! -e $dir ] || btrfs subvolume delete -R $dir >/dev/null; done'
}
cleanup
trap cleanup EXIT

box <<'EOF'
[ "$(change jackett '"enabled": true, "running": true')" = applied ] || fail "no jackett"
# On the port that Norish has in the catalog.
own checkown $'uid = 39117\nname = "Own"' 3000
refuses "two apps share a uid"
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
[ "$(stat -c %u /data/apps/checkown)" = 50001 ] || fail "its data is not its own"
jq -e '.apps.checkown | .shouldRun and .folders["."].on and (.folders.files.on | not)' /etc/erf/backup.json > /dev/null || fail "not in the backups"
[ "$(running)" = "$before" ] || fail "installing it restarted the dashboard or jackett"
env=/var/lib/erf/secrets/apps/checkown.env
[ "$(grep -cE '^(WORD=[A-Za-z0-9]{20}|HEX=[0-9a-f]{32}|BASE=[A-Za-z0-9+/]{22}==)$' $env)" = 3 ] || fail "its secrets have another form"
made=$(sha256sum < $env)
rules=$(nft list table inet erf); grep -q "udp dport 5300 accept" <<<"$rules" && ! grep -q "tcp dport 5300" <<<"$rules" || fail "its udp port is not open, or tcp is as well"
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
back() { for _ in $(seq 60); do ! curl -sf -o /dev/null localhost:3000/hostname || break; sleep 1; done; [ "$(app checkown .healthy)" = true ] && [ "$(d checkown exec checkown-web-1 cat /files/x)" = kept ] || fail "not back as it was: $1"; }
d checkown exec checkown-web-1 sh -c "echo kept > /files/x"; images=$(d checkown image ls -q)
own checkrival $'uid = 50002\nname = "Rival"' 3001; platform "the rival on its own port"
own checkown $'uid = 50001\nname = "Own"\ncolor = "red"' 3000; git add -A; git commit -qm "box: a mistake"
[ "$(change checkrival '"enabled": true')" = applied ] && curl -sf -o /dev/null localhost:3001/hostname || fail "another app does not install"
! curl -sf -o /dev/null localhost:3000/hostname || fail "it runs with a mistake in its file"
echo > /var/lib/erf-src/check-35; before=$(lock)
ask_update check "$(sed -n 's/.*erf.url = "\(.*\)".*/\1/p' flake.nix)" "$(nix hash path /var/lib/erf-src)"; while [ -e /var/lib/erf/update ]; do sleep 0.2; done; settled
[ "$(jq -r .state "$(ls -t /var/lib/erf/apply/update-*.json | head -n 1)")" = applied ] && [ "$(lock)" != "$before" ] || fail "the box does not update"
settled; [ "$(refusal)" = "checkown can't run: there is a mistake in its app.toml" ] || fail "reason: $(refusal)"
[ "$(app checkown '[.name, .enabled, .healthy, .failure.reason]')" = "$(jq -nc --arg reason "$(refusal)" '["Own", true, false, $reason]')" ] || fail "the dashboard says: $(app checkown .)"
[ "$(app checkrival .healthy)$(app jackett .healthy)" = truetrue ] || fail "another app is down as well"
[ "$(cat /data/apps/checkown/files/x)" = kept ] || fail "its data is gone"
own checkown $'uid = 50001\nname = "Own"' 3000; platform "right again"; back "after a wrong field"
settled; [ ! -e /var/lib/erf/apply/refused-checkown.json ] || fail "still says that there is a mistake"
[ "$(d checkown image ls -q)" = "$images" ] || fail "lost its images"

own checkown $'uid = 50001\nname = "Own"' 3000; sed -i "/^ports/d" apps/checkown/app.toml; git commit -qam "box: no port"
[ "$(change jackett '"running": false')$(change jackett '"running": true')" = appliedapplied ] || fail "another app does not stop and start"
settled; [ "$(app checkown .failure.reason)" != null ] && ! curl -sf -o /dev/null localhost:3000/hostname || fail "runs without a port: $(app checkown .)"
own checkown $'uid = "50001"\nname = "Own"' 3000; platform "a wrong uid"
! curl -sf -o /dev/null localhost:3000/hostname && [ "$(cat /data/apps/checkown/files/x)" = kept ] || fail "runs without a uid, or its data is gone"
own checkown $'uid = 50001\nname = "Own"' 3000; platform "right again"; settled; back "after a wrong uid"
own checkown $'manifestVersion = 2\nuid = 50001\nname = "Own"' 3000; sed -i "/^manifestVersion = 1/d" apps/checkown/app.toml; git add -A; git commit -qm "box: a newer manifest"
[ "$(change jackett '"running": false')$(change jackett '"running": true')" = appliedapplied ] || fail "another app does not stop and start"
settled; [ "$(refusal)" = "checkown needs a newer version of $(hostname)" ] || fail "reason: $(refusal)"
[ "$(app checkrival .healthy)$(app jackett .healthy)" = truetrue ] || fail "another app is down as well"
own checkown $'uid = 50001\nname = "Own"' 3000; platform "right again"; settled; back "after a newer manifest"
ok "a mistake in its file turns off only that app, which keeps its data"

# As an old version that the box keeps, or one that someone changed.
cp -r /var/lib/erf-src/apps/jackett apps/; sed -i 's/^name = .*/name = "Kept"/' apps/jackett/app.toml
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
ok "after a restart"
EOF
echo PASS
