#!/usr/bin/env bash
# What an app folder in a box's repo can and can't say. Only evaluates small box repos: Nix, no box, a minute.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd -P)
work=$(cd "$(mktemp -d)" && pwd -P)
trap 'rm -rf "$work"' EXIT
failed=0

mkdir -p "$work/base/apps/own"
cp "$repo"/templates/box/{host.nix,state.json} "$work/base"
perl -pi -e 's/authorizedKeys = \[ \]/authorizedKeys = [ "ssh-ed25519 AAAA example" ]/; s/^  system.stateVersion/  nixpkgs.hostPlatform = "x86_64-linux";\n$&/' "$work/base/host.nix"
sed "s|github:elsmr/erf|path:$repo|" "$repo/templates/box/flake.nix" > "$work/base/flake.nix"
echo '{ "uid": 50001, "meta": { "name": "Own", "description": "", "port": 3100 } }' > "$work/base/apps/own/app.json"
echo 'services: {}' > "$work/base/apps/own/compose.yml"
nix flake lock "path:$work/base" 2> /dev/null

on='{"own":{"enabled":true}}'
# box [jq filter for own's app.json] [state.json apps]
box() { rm -rf "$work/box"; cp -R "$work/base" "$work/box"; jq "${1:-.}" "$work/base/apps/own/app.json" > "$work/box/apps/own/app.json"; echo "{\"version\":1,\"apps\":${2:-$on}}" > "$work/box/state.json"; }
value() { nix eval --json "path:$work/box#nixosConfigurations.box.config.$1" 2> /dev/null; }
# expect <words|ok> <what it is about>: of the box as it is now
expect() {
  local out; out=$(nix eval --raw "path:$work/box#nixosConfigurations.box.config.system.build.toplevel.drvPath" 2>&1) && out="ok"
  if [ "$1" = ok ] && [ "$out" = ok ] || { [ "$1" != ok ] && grep -qF -- "$1" <<<"$out"; }; then echo "ok    $2"; else echo "FAIL  $2: $(tail -n 3 <<<"$out")"; failed=1; fi
}
is() { if [ "$1" = "$2" ]; then echo "ok    $3"; else echo "FAIL  $3: $1"; failed=1; fi; }

box; expect ok "an own app"
box '.limits.memory = "25%\nTasksMax=infinity\n[Unit]\nConflicts=erf-dashboard.service"'; expect "is not of type" "no more lines in its slice"
box '.limits.memory = "50%"'; expect ok "a limit"
box '.devices = ["/dev/null ]; id; [ -e /dev/null"]'; expect "is not of type" "no commands in a device"
box '.devices = ["/dev/dri"]'; expect ok "a device"
box '.meta.path = "@example.org/"'; expect "is not of type" "no other host in its path"
box '.login = { registry: "registry.example", username: "x", secret: "recovery-code" }'; expect "can only sign in with the secret 'own'" "not the box's recovery code"
box '.login = { registry: "registry.example", username: "x", secret: "erf-backup-offsite" }'; expect "can only sign in with the secret 'own'" "not the sign-in of a backup"
box '.login = { registry: "docker.io", username: "x", secret: "own" }'; expect ok "its own sign-in"
box '.meta.icon = "../../../../var/lib/erf/people/people.sqlite"'; is "$(value erf.apps.own.meta.icon)" null "no icon outside of its folder"
box; ln -s /var/lib/erf/people/people.sqlite "$work/box/apps/own/icon.svg"; is "$(value erf.apps.own.meta.icon)" null "no link as an icon"
box; echo '<svg/>' > "$work/box/apps/own/icon.svg"; is "$(value erf.apps.own.meta.icon)" '"icon.svg"' "an icon"
box . '{}'; mv "$work/box/apps/own" "$work/box/apps/realms"; expect "not be realms" "not the group of all apps"
box '.egress.apps = ["gone"]'; expect ok "may use an app that is gone"
box . '{"own":{"enabled":true,"egress":{"apps":["gone"]}}}'; expect ok "was allowed an app that is gone"
box '.egress.apps = ["80 } accept"]'; expect "is not of type" "no rules in the name of an app"
box '.uid = 39117'; expect ok "a catalog app with its uid makes way"
is "$(value 'erf.apps.jackett' 2> /dev/null || echo gone)" gone "and is not offered"
box '.uid = 39117' '{"own":{"enabled":true},"jackett":{"enabled":true}}'; expect "two apps share a uid" "unless it is installed"
[ $failed = 0 ] && echo PASS
exit $failed
