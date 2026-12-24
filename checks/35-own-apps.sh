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
# own <folder> <JSON for app.json> [port]
own() { mkdir -p apps/$1; echo "$2" > apps/$1/app.json; printf "name: $1\nservices: { web: { image: \"%s\", command: [httpd, -f, -p, \"$3\", -h, /etc], ports: [\"$3:$3\"], volumes: [\"./files:/files\"] } }\n" $(image busybox) > apps/$1/compose.yml; }
'
box() { on_box bash -c "$lib$(cat)"; }

cleanup() {
  box <<'EOF'
settled; rm -rf apps/{checkown,checkrival,jackett}; jq '.apps |= del(.checkown, .checkrival)' state.json > /tmp/state.json; cp /tmp/state.json state.json
git add -A; git diff --cached --quiet || git commit -qm "box: drop own apps"
EOF
  "$repo/checks/01-skeleton.sh" | tail -n 1
  box <<<'for dir in /data/{apps,realms}/{checkown,checkrival}; do [ ! -e $dir ] || btrfs subvolume delete -R $dir >/dev/null; done'
}
cleanup
trap cleanup EXIT

box <<'EOF'
[ "$(change jackett '"enabled": true, "running": true')" = applied ] || fail "no jackett"
# On the port that Norish has in the catalog.
own checkown '{ "meta": { "name": "Own", "description": "", "port": 3000 } }' 3000
refuses "own app 'checkown' needs a \`uid\`"
own checkown '{ "uid": 39117, "meta": { "name": "Own", "description": "", "port": 3000 } }' 3000
refuses "two apps share a uid"
own checkown '{ "uid": 50001, "meta": { "name": "Own", "description": "", "port": 3000 }, "backup": { "files": { "policy": "optional" } } }' 3000
own checkrival '{ "uid": 50002, "meta": { "name": "Rival", "description": "", "port": 3000 } }' 3000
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
ok "installs like any other"

started() { d checkown inspect -f '{{.State.StartedAt}}' checkown-web-1; }
before="$(running) $(started)"
[ "$(change jackett '"running": false')$(change jackett '"running": true')" = appliedapplied ] || fail "jackett does not stop and start"
[ "$(started)" = "${before##* }" ] && [ "$(systemctl show -p MainPID --value erf-dashboard)" = "${before%% *}" ] || fail "a change of another app restarted it, or the dashboard"
# Not both, and what runs stays.
[ "$(change checkrival '"enabled": true')" = reverted ] || fail "two apps on one port"
curl -sf -o /dev/null localhost:3000/hostname && [ "$(started)" = "${before##* }" ] || fail "installing another one on its port took it down"
ok "not in the way of others, nor they of it"

# As an old version that the box keeps, or one that someone changed.
cp -r /var/lib/erf-src/apps/jackett apps/; jq '.uid = 39117 | .meta.name = "Kept"' apps/jackett/app.json > /tmp/kept.json; cp /tmp/kept.json apps/jackett/app.json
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
