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
printf '%s\n' 'manifestVersion = 1' 'version = "1.0-1"' 'uid = 50001' 'name = "Own"' 'ports.web.port = 3100' > "$work/base/apps/own/app.toml"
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
box $'needs.memory = "2G"\nneeds.disk = "500M"'; expect ok "what it needs"
box 'needs.memory = "50%"'; off "is not of type" "not as a part of the box"
box 'signIn.callbacks = ["/auth/login", "app.immich:///oauth-callback"]'; expect ok "people sign in with the box"
box 'signIn.callbacks = ["javascript:/x"]'; off "is not of type" "no code where people come back to"
box 'signIn.callbacks = ["https://example.org/"]'; off "is not of type" "nor another site"
box $'signIn.door = true\nsignIn.header = "Remote-User"\nsignIn.open = ["/rest/"]'; expect ok "the box's sign-in in front of it"
box $'signIn.callbacks = ["/login"]\nsignIn.part = "web"\nsignIn.command = ["sh", "-c", "tell $SIGN_IN_ID"]'; expect ok "with a command that tells the app about it"
box $'signIn.callbacks = ["/login"]\nsignIn.command = ["true"]'; off "signIn has a command without a part" "but not one that runs nowhere"
box 'signIn.header = "Remote-User"'; off "neither callbacks nor a door" "no header without that"
box $'signIn.door = true\nsignIn.header = "Cookie"'; off "is not of type" "nor just any header"
box $'signIn.door = true\nsignIn.open = ["/"]'; off "is not of type" "nor all of it open"
box 'public = { paths = ["/share/", "/api/"], except = ["/api/auth/"], signIn = ["/api/auth/login"] }'; expect ok "what is open to everyone"
box 'public.paths = ["/a b/*"]'; off "is not of type" "nothing that the proxy would read as more"
box 'public = { paths = ["/share"], except = ["/share/x"] }'; off "not under one of public.paths" "nor closed what isn't open"
box 'settings.PUBLIC_URL = "x"'; off "is not of type" "nor another address for that"
box 'settings.SIGN_IN_ID = "x"'; off "is not of type" "no name that the box gives itself"
box $'secrets.P = "${password:20}"\nsecrets.K = "${hex:16}"\naccount = { password = "P", key = "K", part = "web", command = ["sh", "-c", "make $P"] }'; expect ok "the box makes its first account"
box $'secrets.P = "${password:20}"\naccount.password = "P"'; expect ok "with only its compose.yml"
box 'account.password = "P"'; off "is not a password under [secrets]" "not without a password"
box $'secrets.P = "${password:20}"\naccount = { password = "P", key = "K" }'; off "is not under [secrets]" "nor with a key that nobody makes"
box $'secrets.P = "${password:20}"\naccount = { password = "P", command = ["true"] }'; off "a command without a part" "nor a command that runs nowhere"
box 'secrets.ACCOUNT_NAME = "${hex:16}"'; off "is not of type" "nor another name than who installs it"
box 'devices."/dev/null ]; id; [ -e /dev/null" = {}'; off "is not of type" "no commands in a device"
box 'devices."/dev/dri".reason = "To play films."'; expect ok "a device"
box 'ports.web.path = "@example.org/"'; off "is not of type" "no other host in its path"
box 'login = { registry = "registry.example", username = "x", secret = "recovery-code" }'; expect "can only sign in with the secret 'own'" "not the box's recovery code"
box 'login = { registry = "registry.example", username = "x", secret = "erf-backup-offsite" }'; expect "can only sign in with the secret 'own'" "not the sign-in of a backup"
box 'login = { registry = "docker.io", username = "x", secret = "own" }'; expect ok "its own sign-in"
box; ln -s /var/lib/erf/people/people.sqlite "$work/box/apps/own/icon.svg"; is "$(value erf.apps.own.icon)" null "no link as an icon"
box; echo '<svg/>' > "$work/box/apps/own/icon.svg"; is "$(value erf.apps.own.icon)" '"icon.svg"' "an icon"
box '' '{}'; mv "$work/box/apps/own" "$work/box/apps/realms"; expect "not be realms" "not the group of all apps"
box 'egress.apps.gone.reason = "To search with it."'; expect ok "may use an app that is gone"
box '' '{"own":{"enabled":true,"egress":{"apps":["gone"]}}}'; expect ok "was allowed an app that is gone"
box 'egress.apps."80 } accept" = {}'; off "is not of type" "no rules in the name of an app"
box 'uid = 39117'; expect ok "a catalog app with its uid makes way"
is "$(value 'erf.apps.jackett' 2> /dev/null || echo gone)" gone "and is not offered"
box 'uid = 39117' '{"own":{"enabled":true},"jackett":{"enabled":true}}'; expect "two apps share a uid" "unless it is installed"

box 'ingress.from = "private"'; off "is not of type" "not open away from home by itself"
box '' '{"own":{"enabled":true,"ingress":{"from":"private"}}}'; expect ok "but people can choose that"

box 'color = "red"'; off "option \`color' does not exist" "no unknown field"
off "/apps/own/app.toml'" "and says in which file"
box 'ports.web.port = "3100"'; off "option \`ports.web.port' is not of type" "no wrong type"
box $'manifestVersion = 2\ncolor = "red"'; off "option \`manifestVersion' is not of type" "not a newer manifest, before anything else"
is "$(value erf.apps.own.compose.text)" '"own needs a newer version of erf"' "and says that the box is too old for it"
box '# manifestVersion'; sed -i.bak '/^manifestVersion/d' "$work/box/apps/own/app.toml"; off "option \`manifestVersion' was accessed but has no value" "not without the version of its manifest"
box $'format = 1'; off "option \`format' does not exist" "nor with the format of 0.1.0 as well"
box 'version = "4.0.1"'; off "option \`version' is not of type" "no version without our own number"
box 'version = "0.25.232-ls73-2"'; expect ok "a maker's version with a dash"
box 'inputs.KEY = { kind = "secret", name = "Key", link = "https://example.com" }'; expect ok "asks for a key"
box 'inputs.KEY = { kind = "secret", name = "Key", default = "x" }'; off "a default that it can't have" "no secret for everyone to read"
box 'inputs.A = { kind = "choices", name = "A", options = { x = "X", y = "Y" }, default = "x z" }'; off "a default that it can't have" "no default that is no choice"
box 'inputs.A = { kind = "choice", name = "A" }'; off "has no options" "no choice without choices"
box $'secrets.A = "${password:32}"\ninputs.A = { kind = "text", name = "A" }'; off "the name of a secret" "no input that is a secret as well"
box 'inputs.PATH = { kind = "text", name = "A" }'; off "is not of type" "nor one that changes what starts the app"
# Off, but still there: its user, the port that nobody else has, and what of its data belongs in a backup.
own() { nix eval --json "path:$work/box#nixosConfigurations.box.config.erf.apps.own" --apply 'app: with app; [ enable uid ports.web.port name (folders.films.kind or null) limits.memory ]' 2> /dev/null; }
box $'color = "red"\nlimits.memory = "50%"\nfolders.films.kind = "media"'; is "$(own)" '[true,50001,3100,"Own","media","25%"]' "keeps what its data hangs on, and nothing else"
is "$(value erf.apps.own.compose.text)" "\"own can't run: there is a mistake in its app.toml\"" "nothing of it runs, and it says why"
box 'color = "red"' '{}'; is "$(own)" '[false,50001,3100,"Own",null,"25%"]' "also when it isn't installed"
box '# port'; sed -i.bak '/^ports/d' "$work/box/apps/own/app.toml"; off "it has no [ports.web]" "not without a port"
cp -R "$work/box/apps/own" "$work/box/apps/other"; sed -i.bak 's/50001/50002/' "$work/box/apps/other/app.toml"; echo '{"version":1,"apps":{"own":{"enabled":true},"other":{"enabled":true}}}' > "$work/box/state.json"; expect ok "nor two of them"
# Another uid would stay with its user, also after the file is right again.
box 'uid = "50001"'; off "option \`uid' is not of type" "no wrong type of uid"
box 'uid = 62400'; off "option \`uid' is not of type" "nor one that others on the box have"
box '# uid'; sed -i.bak '/^uid/d' "$work/box/apps/own/app.toml"; expect ok "nothing about its uid"
is "$(value erf.apps | jq 'has("own")')" false "and then it is not there until the box gave it one"
uids() { jq -c ".uids = $1" "$work/box/state.json" > "$work/state"; mv "$work/state" "$work/box/state.json"; }
uids '{"own":55000}'; is "$(value erf.apps.own.uid)" 55000 "that the box gave it"
box; uids '{"own":55000}'; is "$(value erf.apps.own.uid)" 55000 "which it keeps, whatever its file says later"
box; uids '{"gone":50001}'; is "$(value erf.apps | jq 'has("own")')" false "not the uid of an app that is gone"
box '# version'; sed -i.bak '/^version/d' "$work/box/apps/own/app.toml"; expect ok "without a version"
box 'uid = "39117"' '{"jackett":{"enabled":true}}'; mv "$work/box/apps/own" "$work/box/apps/jackett"; expect ok "a catalog app that the box has a version of"
is "$(value erf.apps | jq 'has("jackett")')" false "does not run on the data of that one"

(cd "$repo"; git ls-files -z | tar --null -T - -cf -) | (mkdir "$work/erf"; tar -xf - -C "$work/erf")
{ echo 'color = "red"'; cat "$repo/apps/jackett/app.toml"; } > "$work/erf/apps/jackett/app.toml"
box; expect "option \`color' does not exist" "a mistake in the catalog stops the build" --override-input erf "path:$work/erf"
grep -v '^uid' "$repo/apps/jackett/app.toml" > "$work/erf/apps/jackett/app.toml"; expect "it needs a uid and a version" "and so does one without a uid" --override-input erf "path:$work/erf"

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
box 'folders."../norish".kind = "data"'; off "is not of type" "no folder of another app"
box 'folders = { a = { kind = "data" }, "a/b" = { kind = "cache" } }'; off "is not of type" "no folder inside another one"
box 'folders.a = { kind = "data", share = "yes" }'; off "is not of type" "no other hint about sharing"
box 'folders.a = { kind = "data", share = "risky", writes = false, reason = "To show it." }'; expect ok "hints about a folder"

ports() { value erf.apps.own.ports | jq -c 'map_values([.port, .protocol, .name, .path])'; }
box $'ports.dns = { port = 5300, protocol = "udp", name = "Names" }\nports.more.port = 5300'
is "$(ports)" '{"dns":[5300,"udp","Names",null],"more":[5300,"tcp",null,null],"web":[3100,"tcp",null,"/"]}' "more ports"
is "$(value networking.firewall.allowedUDPPorts | jq -c 'map(select(. == 5300))')$(value networking.firewall.allowedTCPPorts | jq -c 'map(select(. == 5300 or . == 3100)) | sort')" '[5300][3100,5300]' "each open for its own protocol"
for port in 5353/udp 53/udp 53/tcp; do box "ports.more = { port = ${port%/*}, protocol = \"${port#*/}\" }"; expect "use the same port" "not a port of the box itself: $port"; done
box 'ports.more.port = 3100'; off "it has a port twice" "no port twice"
box 'ports.web = { port = 3100, protocol = "udp" }'; sed -i.bak '/^ports.web.port/d' "$work/box/apps/own/app.toml"; off "ports.web is not tcp" "no page over udp"
box 'ports.other.port = 3100'; sed -i.bak '/^ports.web.port/d' "$work/box/apps/own/app.toml"; off "it has no [ports.web]" "not without a page"
box '' '{}'; echo '{ erf.apps.own.ports.web.port = 3200; imports = [ ./host-base.nix ]; }' > "$work/box/host-new.nix"; mv "$work/box/host.nix" "$work/box/host-base.nix"; mv "$work/box/host-new.nix" "$work/box/host.nix"
is "$(value erf.apps.own | jq -c '[.ports.web.port, .ports.web.path, .uid]')" '[3200,"/",50001]' "another port in host.nix changes nothing else"

box 'hostNetwork.reason = "To find the TV."' '{}'; cp "$work/box/host.nix" "$work/box/host-base.nix"; echo '{ erf.apps.own.hostNetwork = null; imports = [ ./host-base.nix ]; }' > "$work/box/host.nix"
is "$(value erf.apps.own.hostNetwork)" null "host.nix can turn off hostNetwork"

# As 0.1.0 had it, from before manifestVersion: kept, as people have files like this one.
box '' '{"own":{"enabled":true},"jackett":{"enabled":true}}'
cat > "$work/box/apps/own/app.toml" <<'TOML'
#:schema https://raw.githubusercontent.com/elsmr/erf/master/apps/app-1.schema.json
format = 1
uid = 35700
name = "Own"
description = "Movies and shows"
port = 5700
path = "/web"
ports = [5701, 5353]
devices = ["/dev/dri"]
hostNetwork = true
secrets = { KEY = "base64", TOKEN = "hex" }
limits.memory = "50%"

[login]
registry = "docker.io"
username = "x"
secret = "own"

[egress]
internet.mode = "open"
lan.mode = "all"
apps = ["jackett"]

[folders]
media = { kind = "media", name = "Movies and shows" }
TOML
expect ok "a file of 0.1.0"
is "$(nix eval --json "path:$work/box#nixosConfigurations.box.config.erf.apps.own" --apply 'app: with app; { inherit isBroken uid secrets; ports = builtins.mapAttrs (_: port: [ port.port port.protocol port.path ]) ports; asks = [ (hostNetwork != null) (builtins.attrNames devices) (builtins.attrNames egress.apps) egress.internet.mode egress.lan.mode ]; kept = [ limits.memory login.username folders.media.kind ]; }' 2> /dev/null)" \
  '{"asks":[true,["/dev/dri"],["jackett"],"open","all"],"isBroken":false,"kept":["50%","x","media"],"ports":{"tcp-5353":[5353,"tcp",null],"tcp-5701":[5701,"tcp",null],"udp-5701":[5701,"udp",null],"web":[5700,"tcp","/web"]},"secrets":{"KEY":"${base64:32}","TOKEN":"${hex:32}"},"uid":35700}' "says the same as before"
sed -i.bak 's/^ports = .*/ports = ["5701"]/' "$work/box/apps/own/app.toml"; off "is not of type" "a mistake in a file of 0.1.0"

# Whoever writes state.json by hand: only that app is off, see checks/183.
for folders in '{"media":"k3f9"}' '{"media":{"use":{},"can":"read"}}' '{"media":null}' null '[]' '"k3f9"'; do
  box '' "{\"own\":{\"enabled\":true,\"folders\":$folders}}"; expect ok "a mistake in its shared folders does not stop the box: $folders"
done
for folders in '[]' null '{"k3f9":"Films"}' '{"k3f9":{"limit":{}}}'; do
  box; echo "{\"version\":1,\"folders\":$folders,\"apps\":{\"own\":{\"enabled\":true,\"folders\":{\"media\":{\"use\":\"k3f9\",\"can\":\"read\"}}}}}" > "$work/box/state.json"
  expect ok "nor one in the shared folders themselves: $folders"
done

for link in http://example.org 'javascript:alert(1)' https://example.org@evil 'https://example.org/ x' https://localhost; do box "links.docs = \"$link\""; off "option \`links.docs' is not of type" "not a link: $link"; done
box $'links.website = "https://example.org"\nlinks.source = "https://example.org/x?y=1"'
is "$(value 'environment.etc."erf/apps.json".text' | jq -c 'fromjson.apps.own.links')" '{"website":"https://example.org"}' "links, of which the page gets the two for people"
for value in hex 'password:32' '${password:4}' '${jwt:32}' '${password:32} x' '${password}'; do box "secrets.TOKEN = '$value'"; off "is not of type" "not a secret: $value"; done
for value in '${password:32}' '${hex:16}' '${base64:999}'; do box "secrets.TOKEN = '$value'"; expect ok "a secret: $value"; done
for name in "A; touch x" 1A LD_PRELOAD BASH_ENV PATH; do box "secrets.\"$name\" = '\${hex:32}'"; off "option \`secrets' is not of type" "not the name of a secret: $name"; done
box $'egress.internet = { mode = "open", reason = "Any website." }\negress.apps.jackett.reason = "To search."\nhostNetwork.reason = "To find the TV."' '{"own":{"enabled":true,"egress":{"lan":{"mode":"all"}}}}'
is "$(value 'environment.etc."erf/apps.json".text' | jq -c 'fromjson.apps.own | [.network, .standard] | map(.egress)')" \
  '[{"apps":["jackett"],"internet":{"mode":"open","names":[]},"lan":{"devices":[],"mode":"all"}},{"apps":["jackett"],"internet":{"mode":"open","names":[]},"lan":{"devices":[],"mode":"none"}}]' "reasons change nothing in what is allowed"
box $'egress.internet = { mode = "open", reason = "Any website." }\negress.apps = { jackett.reason = "To search.", gone = {} }\ndevices."/dev/dri".reason = "To play films."\nhostNetwork = {}' '{"own":{"enabled":true,"egress":{"internet":{"mode":"none"},"apps":[]}}}'
is "$(value 'environment.etc."erf/apps.json".text' | jq -c 'fromjson.apps.own | [.network.egress.internet.mode, .reasons]')" \
  '["none",{"apps":{"gone":null,"jackett":"To search."},"devices":{"/dev/dri":"To play films."},"hostNetwork":{"reason":null},"internet":"Any website.","lan":null}]' "the page gets the reasons, also of what someone changed"
box 'egress.internet = { mode = "open", reason = "Two\nlines" }'; off "is not of type" "a reason is one line"

# For editors, made from the same fields. After changing those: this command, with > apps/manifest-1.schema.json
schema=$(nix eval --json --impure --expr "(import $repo/lib/app-file.nix { inherit ((builtins.getFlake \"path:$repo\").inputs.nixpkgs) lib; }).schema" 2> /dev/null | jq .) || true
is "$(diff <(echo "$schema") "$repo/apps/manifest-1.schema.json" > /dev/null 2>&1 && echo same)" same "apps/manifest-1.schema.json has the same fields"
[ $failed = 0 ] && echo PASS
exit $failed
