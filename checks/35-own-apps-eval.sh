#!/usr/bin/env bash
# What a box makes of the app folders in its repo; checks/35-app-file.ts has what an app.toml can say. Only evaluates small
# box repos: Nix, no box.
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
# off <words> <what it is about> [app]: the box is fine, only that app is off; and these words say why
off() {
  local out; out=$(nix eval --raw "path:$work/box#nixosConfigurations.box.config.system.build.toplevel.drvPath" 2>&1) || { echo "FAIL  $2: the box as well: $(tail -n 3 <<<"$out")"; failed=1; return; }
  out=$(grep -F "erf: ${3:-own} " <<<"$out") || { echo "FAIL  $2: it is not off"; failed=1; return; }
  if grep -qF -- "$1" <<<"$out"; then echo "ok    $2"; else echo "FAIL  $2: $out"; failed=1; fi
}
is() { if [ "$1" = "$2" ]; then echo "ok    $3"; else echo "FAIL  $3: $1"; failed=1; fi; }
# more <lines at the end of app.toml>
more() { box; printf "$1\n" >> "$work/box/apps/own/app.toml"; }

# With all that an app.toml can say, or Nix could still refuse what was right.
box 'description = "Movies, séries"'; cat >> "$work/box/apps/own/app.toml" <<'TOML'
user = 911
startTimeout = 3600
leaveOut = ["docker.sock"]
hostNetwork.reason = "To find the TV."
devices."/dev/dri".reason = "To play films."
secrets = { PASSWORD = "${password:20}", KEY = "${hex:16}" }
settings.LEVEL = "info"
mounts."/path/to/media" = "media"
limits = { memory = "50%", disk = "50G" }
needs = { memory = "2G", disk = "5G" }
ports.dns = { port = 5300, protocol = "udp", name = "Names" }
links.website = "https://example.org"
public = { paths = ["/share/"], except = ["/share/x"], signIn = ["/login"] }
[login]
registry = "docker.io"
username = "x"
secret = "own"
[inputs.LANGUAGES]
kind = "choices"
name = "Languages"
options = { nld = "Dutch", eng = "English" }
default = "nld eng"
[signIn]
callbacks = ["/login", "app.own:///back"]
part = "web"
command = ["sh", "-c", "tell $SIGN_IN_ID"]
[account]
password = "PASSWORD"
key = "KEY"
[folders]
media = { kind = "media", name = "Movies", share = "useful", writes = false, reason = "To show them." }
[egress]
internet = { mode = "listed", names = ["example.com"], reason = "For posters." }
lan = { mode = "listed", devices = [{ id = "192.168.1.20", name = "TV" }] }
apps.jackett.reason = "To search."
TOML
expect ok "an own app with all that it can say"
is "$(value erf.apps.own | jq -c '[.mistake, .uid, .description, .user, .inputs.LANGUAGES.default, .limits.disk]')" '[null,50001,"Movies, séries",911,"nld eng","50G"]' "as it says"

# Off, but still there: its user, the port that nobody else has, and what of its data belongs in a backup.
own() { nix eval --json "path:$work/box#nixosConfigurations.box.config.erf.apps.own" --apply 'app: with app; [ enable uid ports.web.port name (folders.films.kind or null) limits.memory ]' 2> /dev/null; }
box $'color = "red"\nlimits.memory = "50%"\nfolders.films.kind = "media"'; off "own can't run: apps/own/app.toml, line 1: color: there is no such field" "a field that isn't there"
is "$(own)" '[true,50001,3100,"Own","media","25%"]' "keeps what its data hangs on, and nothing else"
is "$(value erf.apps.own.compose.text)" "\"own can't run: apps/own/app.toml, line 1: color: there is no such field\"" "nothing of it runs, and it says why"
box $'manifestVersion = 4\ncolor = "red"'; off "own needs a newer version of erf" "a newer manifest"
more 'description = "Own'; off "line 7: " "a file that is no TOML"; is "$(own)" '[true,50001,50001,"own",null,"25%"]' "but its data still has a user"
# Nix would read that file as settings, and run it if it were Nix.
echo '{ environment.etc.hostile.text = "ran"; }' > "$work/hostile.nix"
for field in folders.a egress limits 'devices."/dev/dri"'; do more "$field = \"$work/hostile.nix\""; off "$field: it has to be a table" "no file of settings for $field"; done
more 'mounts = { _type = "override", priority = 1, content = "/etc/hostname" }'; off "mounts._type: this can't be a name here" "nothing that means more to Nix"
more "a = $(printf '[%.0s' {1..30000})"; off "apps/own/app.toml" "nothing that is too much for what reads it"
box 'ports.web.port = 53'; off "53 is a port of the box itself" "no port of the box"
box 'login = { registry = "registry.example", username = "x", secret = "recovery-code" }'; off "login.secret: it can only be the app's id" "not the box's recovery code"

box; ln -s /var/lib/erf/people/people.sqlite "$work/box/apps/own/icon.svg"; is "$(value erf.apps.own.icon)" null "no link as an icon"
box; echo '<svg/>' > "$work/box/apps/own/icon.svg"; is "$(value erf.apps.own.icon)" '"icon.svg"' "an icon"
box; ln -sf /etc/hostname "$work/box/apps/own/app.toml"; off "there is no app.toml in this folder" "no link as app.toml"

# Next to another app, which stays as it is.
beside() { cp -R "$work/box/apps/own" "$work/box/apps/$1"; }
fine() { is "$(value erf.apps.own.mistake)$(value erf.broken | jq -c 'keys')" "null$1" "and only that one"; }
box; beside my-app; off "apps/my-app: the name of this folder can only have a-z and 0-9" "no folder with a dash" my-app; fine '["my-app"]'
is "$(value 'environment.etc."erf/apps.json".text' | jq -c 'fromjson.apps."my-app" | [.enabled, .refused, .uid]')" "[false,\"my-app can't run: apps/my-app: the name of this folder can only have a-z and 0-9, at most 27 of them, and not be realms\",null]" "the page has it, with why"
box '' '{}'; beside 'a b;$(id)'; beside realms; expect ok "nor other odd names"
box; mkdir "$work/box/apps/gone"; echo '{}' > "$work/box/apps/gone/images.json"; off "apps/gone: there is no app.toml in this folder" "no folder without app.toml" gone; fine '["gone"]'
box; beside other; rm "$work/box/apps/other/compose.yml"; off "apps/other: there is no compose.yml in this folder" "nor without compose.yml" other

uids() { jq -c ".uids = $1" "$work/box/state.json" > "$work/state"; mv "$work/state" "$work/box/state.json"; }
box '# uid'; sed -i.bak '/^uid/d' "$work/box/apps/own/app.toml"; off "it has no uid yet" "nothing about its uid"
is "$(value erf.apps | jq 'has("own")')" false "and then it is not there until the box gave it one"
uids '{"own":55000}'; is "$(value erf.apps.own.uid)" 55000 "that the box gave it"
box; uids '{"own":55000}'; is "$(value erf.apps.own.uid)" 55000 "which it keeps, whatever its file says later"
box; uids '{"gone":50001}'; off "it has no uid yet" "not the uid of an app that is gone"
box; uids '{"own":"x","gone":[],"../x":50001}'; is "$(value erf.apps.own.uid)" 50001 "nothing odd in state.json"
box; beside aaa; off "it has no uid yet" "two with one uid" aaa
uids '{"own":50001}'; off "it has no uid yet" "of which one had it" aaa; fine '["aaa"]'
box '# version'; sed -i.bak '/^version/d' "$work/box/apps/own/app.toml"; expect ok "without a version"
box 'uid = 39117'; expect ok "a catalog app with its uid makes way"
is "$(value 'erf.apps.jackett' 2> /dev/null || echo gone)" gone "and is not offered"
box 'uid = 39117' '{"own":{"enabled":true},"jackett":{"enabled":true}}'; off "it has no uid yet" "unless it is installed"
box 'uid = "39117"' '{"jackett":{"enabled":true}}'; mv "$work/box/apps/own" "$work/box/apps/jackett"; expect ok "a catalog app that the box has a version of"
is "$(value 'environment.etc."erf/apps.json".text' | jq -c 'fromjson.apps.jackett | [.isOwn, .uid]')" '[true,39117]' "takes its place, with its user"
box 'uid = "x"'; echo '{ erf.apps.own.limits.memory = "50%"; imports = [ ./host-base.nix ]; }' > "$work/box/host-new.nix"; mv "$work/box/host.nix" "$work/box/host-base.nix"; mv "$work/box/host-new.nix" "$work/box/host.nix"; off "uid: it has to be a number" "one without a uid that host.nix says more about"

# As the CLI does it on a Mac.
box; is "$(nix eval --json "path:$work/box#nixosConfigurations.box" --apply 'box: (box.extendModules { modules = [ { erf.checkedApps = builtins.fromJSON "{\"own\":{\"app\":{\"name\":\"Known\",\"ports\":{\"web\":{\"port\":3100}}},\"uid\":55001}}"; } ]; }).config.erf.apps.own.name' --option allow-import-from-derivation false 2> /dev/null)" '"Known"' "what a computer found that can't build for the box"

box '' '{"own":{"enabled":true,"egress":{"apps":["gone"]}}}'; expect ok "was allowed an app that is gone"
box '' '{"own":{"enabled":true,"ingress":{"from":"private"}}}'; expect ok "open away from home, when people choose that"

# opens <ingress in state.json>: who gets to each of its ports, on a box that can still change
opens() {
  box 'manifestVersion = 2' "{\"own\":{\"enabled\":true,\"ingress\":$1}}"
  printf '%s\n' 'ports.more = { port = 3101, name = "More" }' 'ports.voice = { port = 3102, protocol = "udp", name = "Voice" }' 'ingress.ports = { more = "apps", voice = "apps" }' >> "$work/box/apps/own/app.toml"
  nix eval --json "path:$work/box#nixosConfigurations.box.config" --apply 'config: builtins.mapAttrs (_: port: builtins.seq config.system.build.toplevel.drvPath port.from) config.erf.apps.own.opens' 2> /dev/null
}
is "$(opens '{"from":"private"}')" '{"more":"apps","voice":"apps","web":"private"}' "ports that differ stay as the app came, as an older version wrote it"
is "$(opens '{"from":"lan","ports":{"web":"apps"}}')" '{"more":"lan","voice":"lan","web":"apps"}' "a page that state.json closes"
is "$(opens '{"from":"apps","ports":{"web":"private","gone":"lan"}}')" '{"more":"apps","voice":"apps","web":"apps"}' "but never one that it opens further than the app"
is "$(opens '{"from":"everyone","whole":"yes","odd":1,"ports":{"more":"public","voice":3}}')" '{"more":"apps","voice":"apps","web":"apps"}' "what is not right there closes"
for odd in '"lan"' null '[]'; do is "$(opens "$odd")" '{"more":"apps","voice":"apps","web":"apps"}' "also when nothing of it is: $odd"; done
is "$(opens '{"from":"lan","ports":"all"}')" '{"more":"apps","voice":"apps","web":"lan"}' "or only its ports are not"

# addresses [address of the box]: where its name for everyone is, and what the app hears of its own
addresses() {
  box '' '{"own":{"enabled":true,"ingress":{"from":"public","name":"own-lab.example.com"}}}'
  [ -z "${1:-}" ] || sed -i.bak "s/^{/{\"address\":\"$1\",/" "$work/box/state.json"
  value systemd.services.erf-app-own.environment | jq -c --argjson name "$(value erf.apps.own.publicName)" '[$name, .APP_URL, .PUBLIC_URL]'
}
is "$(addresses)" '[null,"http://erf.local:3100","http://erf.local:3100"]' "open to everyone on a box without an address: only at home"
is "$(addresses lab.example.com)" '["own-lab.example.com","https://own.lab.example.com","https://own-lab.example.com"]' "and with one"

(cd "$repo"; git ls-files -z | tar --null -T - -cf -) | (mkdir "$work/erf"; tar -xf - -C "$work/erf")
{ echo 'color = "red"'; cat "$repo/apps/jackett/app.toml"; } > "$work/erf/apps/jackett/app.toml"
box; expect "option \`color' does not exist" "a mistake in the catalog stops the build" --override-input erf "path:$work/erf"
grep -v '^uid' "$repo/apps/jackett/app.toml" > "$work/erf/apps/jackett/app.toml"; expect "it needs a uid and a version" "and so does one without a uid" --override-input erf "path:$work/erf"

box 'folders = { a = { kind = "settings" }, b = { kind = "data" }, c = { kind = "media", name = "Films" }, d = { kind = "cache" } }'
is "$(value 'environment.etc."erf/backup.json".text' | jq -c 'fromjson.apps.own.folders | map_values([.policy, .on, .name])')" \
  '{".":["required",true,null],"a":["required",true,null],"b":["required",true,null],"c":["optional",false,"Films"],"d":["none",false,null]}' "what is backed up of each kind"

ports() { value erf.apps.own.ports | jq -c 'map_values([.port, .protocol, .name, .path])'; }
box $'ports.dns = { port = 5300, protocol = "udp", name = "Names" }\nports.more.port = 5300'
is "$(ports)" '{"dns":[5300,"udp","Names",null],"more":[5300,"tcp",null,null],"web":[3100,"tcp",null,"/"]}' "more ports"
is "$(value networking.firewall.allowedUDPPorts | jq -c 'map(select(. == 5300))')$(value networking.firewall.allowedTCPPorts | jq -c 'map(select(. == 5300 or . == 3100)) | sort')" '[5300][3100,5300]' "each open for its own protocol"
box '' '{}'; echo '{ erf.apps.own.ports.web.port = 3200; imports = [ ./host-base.nix ]; }' > "$work/box/host-new.nix"; mv "$work/box/host.nix" "$work/box/host-base.nix"; mv "$work/box/host-new.nix" "$work/box/host.nix"
is "$(value erf.apps.own | jq -c '[.ports.web.port, .ports.web.path, .uid]')" '[3200,"/",50001]' "another port in host.nix changes nothing else"

# with_ports <its ports, instead of ports.web>: on a box with an address
with_ports() {
  box 'manifestVersion = 2'; { echo "$1"; grep -v '^ports' "$work/box/apps/own/app.toml"; } > "$work/ports"; mv "$work/ports" "$work/box/apps/own/app.toml"
  echo '{"version":1,"address":"lab.example.com","apps":{"own":{"enabled":true}}}' > "$work/box/state.json"
}
page() { value 'environment.etc."erf/apps.json".text' | jq -c 'fromjson.apps.own | [.port, .path, .url, (.ports | map_values(.type))]'; }
with_ports 'ports.api = { port = 3100, type = "api", name = "Programs" }'; expect ok "an app without a page"
is "$(page)" '[null,null,null,{"api":"api"}]' "has nothing to open"
is "$(value networking.firewall.allowedTCPPorts | jq -c 'map(select(. == 3100))')" '[3100]' "but its port"
with_ports $'ports.ui = { port = 3100, type = "web" }\nports.game = { port = 3101, name = "The game" }'; expect ok "a page with another name"
is "$(page)" '[3100,"/","https://own.lab.example.com",{"game":null,"ui":"web"}]' "is its page all the same"
with_ports 'ports.web = { port = 3100, path = "/web" }'
is "$(page)" '[3100,"/web","https://own.lab.example.com",{"web":"web"}]' "one called web is that by itself"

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
is "$(nix eval --json "path:$work/box#nixosConfigurations.box.config.erf.apps.own" --apply 'app: with app; { inherit mistake uid secrets; ports = builtins.mapAttrs (_: port: [ port.port port.protocol port.path ]) ports; asks = [ (hostNetwork != null) (builtins.attrNames devices) (builtins.attrNames egress.apps) egress.internet.mode egress.lan.mode ]; kept = [ limits.memory login.username folders.media.kind ]; }' 2> /dev/null)" \
  '{"asks":[true,["/dev/dri"],["jackett"],"open","all"],"kept":["50%","x","media"],"mistake":null,"ports":{"tcp-5353":[5353,"tcp",null],"tcp-5701":[5701,"tcp",null],"udp-5701":[5701,"udp",null],"web":[5700,"tcp","/web"]},"secrets":{"KEY":"${base64:32}","TOKEN":"${hex:32}"},"uid":35700}' "says the same as before"

# Whoever writes state.json by hand: only that app is off, see checks/183.
for folders in '{"media":"k3f9"}' '{"media":{"use":{},"can":"read"}}' '{"media":null}' null '[]' '"k3f9"'; do
  box '' "{\"own\":{\"enabled\":true,\"folders\":$folders}}"; expect ok "a mistake in its shared folders does not stop the box: $folders"
done
for folders in '[]' null '{"k3f9":"Films"}' '{"k3f9":{"limit":{}}}' '{"k3f9":{"limit":null}}' '{"k3f9":{"drive":5}}' '{"k3f9":{"drive":"ab12","path":["x"]}}'; do
  box; echo "{\"version\":1,\"folders\":$folders,\"apps\":{\"own\":{\"enabled\":true,\"folders\":{\"media\":{\"use\":\"k3f9\",\"can\":\"read\"}}}}}" > "$work/box/state.json"
  expect ok "nor one in the shared folders themselves: $folders"
done
for drives in '[]' null '{"ab12":"x"}' '{"ab12":{"uuid":5}}' '{"ab12":{"uuid":"x; reboot"}}' '{"../x":{"uuid":"ABCD-1234"}}' '{"ab12":{"uuid":"ABCD-1234","name":{}}}'; do
  box; echo "{\"version\":1,\"drives\":$drives,\"folders\":{\"k3f9\":{\"limit\":\"none\",\"drive\":\"ab12\"}},\"apps\":{\"own\":{\"enabled\":true,\"folders\":{\"media\":{\"use\":\"k3f9\",\"can\":\"read\"}}}}}" > "$work/box/state.json"
  expect ok "nor one in the drives: $drives"
done
for path in '"../../root"' '"Films\nk9f3 ab12/..\nz"' '""'; do
  box; echo "{\"version\":1,\"drives\":{\"ab12\":{\"uuid\":\"ABCD-1234\"}},\"folders\":{\"good\":{\"drive\":\"ab12\",\"path\":\"Été & co\"},\"k3f9\":{\"drive\":\"ab12\",\"path\":$path}},\"apps\":{}}" > "$work/box/state.json"
  is "$(value 'environment.etc."erf/drives.json".text' | jq -c 'fromjson.folders')" '{"good":"ab12/Été & co"}' "root does not look in $path on a drive"
done

box $'links.website = "https://example.org"\nlinks.source = "https://example.org/x?y=1"'
is "$(value 'environment.etc."erf/apps.json".text' | jq -c 'fromjson.apps.own.links')" '{"website":"https://example.org"}' "links, of which the page gets the two for people"
box $'egress.internet = { mode = "open", reason = "Any website." }\negress.apps.jackett.reason = "To search."\nhostNetwork.reason = "To find the TV."' '{"own":{"enabled":true,"egress":{"lan":{"mode":"all"}}}}'
is "$(value 'environment.etc."erf/apps.json".text' | jq -c 'fromjson.apps.own | [.network, .standard] | map(.egress)')" \
  '[{"apps":["jackett"],"internet":{"mode":"open","names":[]},"lan":{"devices":[],"mode":"all"}},{"apps":["jackett"],"internet":{"mode":"open","names":[]},"lan":{"devices":[],"mode":"none"}}]' "reasons change nothing in what is allowed"
box $'egress.internet = { mode = "open", reason = "Any website." }\negress.apps = { jackett.reason = "To search.", gone = {} }\ndevices."/dev/dri".reason = "To play films."\nhostNetwork = {}' '{"own":{"enabled":true,"egress":{"internet":{"mode":"none"},"apps":[]}}}'
is "$(value 'environment.etc."erf/apps.json".text' | jq -c 'fromjson.apps.own | [.network.egress.internet.mode, .reasons]')" \
  '["none",{"apps":{"gone":null,"jackett":"To search."},"devices":{"/dev/dri":"To play films."},"hostNetwork":{"reason":null},"internet":"Any website.","lan":null}]' "the page gets the reasons, also of what someone changed"

# For editors, made from the same fields. After changing those: this command, with > apps/manifest-3.schema.json
schema=$(nix eval --json --impure --expr "(import $repo/lib/app-file.nix { inherit ((builtins.getFlake \"path:$repo\").inputs.nixpkgs) lib; }).schema" 2> /dev/null | jq .) || true
is "$(diff <(echo "$schema") "$repo/apps/manifest-3.schema.json" > /dev/null 2>&1 && echo same)" same "apps/manifest-3.schema.json has the same fields"
[ $failed = 0 ] && echo PASS
exit $failed
