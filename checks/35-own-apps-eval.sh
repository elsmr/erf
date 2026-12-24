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
printf '%s\n' 'format = 1' 'uid = 50001' 'name = "Own"' 'port = 3100' > "$work/base/apps/own/app.toml"
echo 'services: {}' > "$work/base/apps/own/compose.yml"
nix flake lock "path:$work/base" 2> /dev/null

on='{"own":{"enabled":true}}'
# box [line of own's app.toml, instead of the one with that key] [state.json apps]
box() {
  local line=${1:-}
  rm -rf "$work/box"; cp -R "$work/base" "$work/box"
  { echo "$line"; grep -v "^${line%% *} " "$work/base/apps/own/app.toml"; } > "$work/box/apps/own/app.toml"
  echo "{\"version\":1,\"apps\":${2:-$on}}" > "$work/box/state.json"
}
value() { nix eval --json "path:$work/box#nixosConfigurations.box.config.$1" 2> /dev/null; }
# expect <words|ok> <what it is about> [options of nix]: of the box as it is now
expect() {
  local out; out=$(nix eval "${@:3}" --raw "path:$work/box#nixosConfigurations.box.config.system.build.toplevel.drvPath" 2>&1) && out="ok"
  if [ "$1" = ok ] && [ "$out" = ok ] || { [ "$1" != ok ] && grep -qF -- "$1" <<<"$out"; }; then echo "ok    $2"; else echo "FAIL  $2: $(tail -n 3 <<<"$out")"; failed=1; fi
}
# off <words> <what it is about>: the box is fine, only its app is off; and its file is refused with these words
off() {
  local out; out=$(nix eval --raw "path:$work/box#nixosConfigurations.box.config.system.build.toplevel.drvPath" 2>&1) || { echo "FAIL  $2: the box as well: $(tail -n 3 <<<"$out")"; failed=1; return; }
  grep -qF "app 'own' is off" <<<"$out" || { echo "FAIL  $2: it is not off"; failed=1; return; }
  out=$(nix eval --impure --expr "(import $repo/lib/app-file.nix { inherit ((builtins.getFlake \"path:$repo\").inputs.nixpkgs) lib; }).read $work/box/apps/own/app.toml" 2>&1) || true
  if grep -qF -- "$1" <<<"$out"; then echo "ok    $2"; else echo "FAIL  $2: $(tail -n 3 <<<"$out")"; failed=1; fi
}
is() { if [ "$1" = "$2" ]; then echo "ok    $3"; else echo "FAIL  $3: $1"; failed=1; fi; }

box; expect ok "an own app"
box 'limits.memory = "25%\nTasksMax=infinity\n[Unit]\nConflicts=erf-dashboard.service"'; off "is not of type" "no more lines in its slice"
box 'limits.memory = "50%"'; expect ok "a limit"
box 'devices = ["/dev/null ]; id; [ -e /dev/null"]'; off "is not of type" "no commands in a device"
box 'devices = ["/dev/dri"]'; expect ok "a device"
box 'path = "@example.org/"'; off "is not of type" "no other host in its path"
box 'login = { registry = "registry.example", username = "x", secret = "recovery-code" }'; expect "can only sign in with the secret 'own'" "not the box's recovery code"
box 'login = { registry = "registry.example", username = "x", secret = "erf-backup-offsite" }'; expect "can only sign in with the secret 'own'" "not the sign-in of a backup"
box 'login = { registry = "docker.io", username = "x", secret = "own" }'; expect ok "its own sign-in"
box; ln -s /var/lib/erf/people/people.sqlite "$work/box/apps/own/icon.svg"; is "$(value erf.apps.own.icon)" null "no link as an icon"
box; echo '<svg/>' > "$work/box/apps/own/icon.svg"; is "$(value erf.apps.own.icon)" '"icon.svg"' "an icon"
box '' '{}'; mv "$work/box/apps/own" "$work/box/apps/realms"; expect "not be realms" "not the group of all apps"
box 'egress.apps = ["gone"]'; expect ok "may use an app that is gone"
box '' '{"own":{"enabled":true,"egress":{"apps":["gone"]}}}'; expect ok "was allowed an app that is gone"
box 'egress.apps = ["80 } accept"]'; off "is not of type" "no rules in the name of an app"
box 'uid = 39117'; expect ok "a catalog app with its uid makes way"
is "$(value 'erf.apps.jackett' 2> /dev/null || echo gone)" gone "and is not offered"
box 'uid = 39117' '{"own":{"enabled":true},"jackett":{"enabled":true}}'; expect "two apps share a uid" "unless it is installed"

box 'color = "red"'; off "option \`color' does not exist" "no unknown field"
off "/apps/own/app.toml'" "and says in which file"
box 'port = "3100"'; off "option \`port' is not of type" "no wrong type"
box $'format = 2\ncolor = "red"'; off "option \`format' is not of type" "not another format, before anything else"
box '# format'; sed -i.bak '/^format/d' "$work/box/apps/own/app.toml"; off "option \`format' was accessed but has no value" "not without a format"
# Off, but still there: its user, the port that nobody else has, and what of its data belongs in a backup.
own() { value erf.apps.own | jq -c '[.enable, .uid, .port, .name, .folders.films.kind, .limits.memory]'; }
box $'color = "red"\nlimits.memory = "50%"\nfolders.films.kind = "media"'; is "$(own)" '[true,50001,3100,"Own","media","25%"]' "keeps what its data hangs on, and nothing else"
is "$(value erf.apps.own.compose.text)" "\"own can't run: there is a mistake in its app.toml, or it is made for another version\"" "nothing of it runs, and it says why"
box 'color = "red"' '{}'; is "$(own)" '[false,50001,3100,"Own",null,"25%"]' "also when it isn't installed"
box '# port'; sed -i.bak '/^port/d' "$work/box/apps/own/app.toml"; off "option \`port' was accessed but has no value" "not without a port"
cp -R "$work/box/apps/own" "$work/box/apps/other"; sed -i.bak 's/50001/50002/' "$work/box/apps/other/app.toml"; echo '{"version":1,"apps":{"own":{"enabled":true},"other":{"enabled":true}}}' > "$work/box/state.json"; expect ok "nor two of them"
# Another uid would stay with its user, also after the file is right again.
box 'uid = "50001"'; off "option \`uid' is not of type" "no wrong type of uid"
is "$(value erf.apps | jq 'has("own")')" false "and then it has no user"
box 'uid = "39117"' '{"jackett":{"enabled":true}}'; mv "$work/box/apps/own" "$work/box/apps/jackett"; expect ok "a catalog app that the box has a version of"
is "$(value erf.apps | jq 'has("jackett")')" false "does not run on the data of that one"

(cd "$repo"; git ls-files -z | tar --null -T - -cf -) | (mkdir "$work/erf"; tar -xf - -C "$work/erf")
{ echo 'color = "red"'; cat "$repo/apps/jackett/app.toml"; } > "$work/erf/apps/jackett/app.toml"
box; expect "option \`color' does not exist" "a mistake in the catalog stops the build" --override-input erf "path:$work/erf"

# What the box computes or finds is no field, or an app could say that it is somewhere else.
for line in 'icon = "../../x"' 'source = "/etc"' 'dataDir = "/data/apps/norish"' 'isOwn = false' 'enable = true' 'dockerSocket = true'; do
  box "$line"; off "option \`${line%% *}' does not exist" "not a field: ${line%% *}"
done
box 'login = { registry = "docker.io", username = "x", secret = "own", passwordFile = "/x" }'; off "option \`login.passwordFile' does not exist" "not a field: login.passwordFile"
box; mv "$work/box/apps/own/app.toml" "$work/box/apps/own/app.json"; expect "app.toml" "nothing reads app.json"

box 'folders = { a = { kind = "settings" }, b = { kind = "data" }, c = { kind = "media", name = "Films" }, d = { kind = "cache" } }'
is "$(value 'environment.etc."erf/backup.json".text' | jq -c 'fromjson.apps.own.folders | map_values([.policy, .on, .name])')" \
  '{".":["required",true,null],"a":["required",true,null],"b":["required",true,null],"c":["optional",false,"Films"],"d":["none",false,null]}' "what is backed up of each kind"
box 'folders.a.kind = "films"'; off "is not of type" "no other kind"
box 'folders."../norish".kind = "data"'; expect "not a plain relative path" "no folder of another app"

# For editors, made from the same fields. After changing those: this command, with > apps/app-1.schema.json
schema=$(nix eval --json --impure --expr "(import $repo/lib/app-file.nix { inherit ((builtins.getFlake \"path:$repo\").inputs.nixpkgs) lib; }).schema" 2> /dev/null | jq .) || true
is "$(diff <(echo "$schema") "$repo/apps/app-1.schema.json" > /dev/null 2>&1 && echo same)" same "apps/app-1.schema.json has the same fields"
[ $failed = 0 ] && echo PASS
exit $failed
