#!/usr/bin/env bash
# What the catalog and compose.yml of an app may say (modules/apps.nix, modules/egress.nix, packages/box/compose.ts), with
# changed copies of the platform that are only evaluated, never run.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/checks/target.sh"

"$repo/checks/01-skeleton.sh" | tail -n 1

box() { on_box bash -c "set -euo pipefail; $realm_lib$(cat)"; }

box <<'EOF'
src=$(mktemp -d); trap "rm -rf $src" EXIT
# expect <message|ok> <state.json apps> [lines of jackett's app.toml, instead of those with the same key]
expect() {
  rm -rf $src/erf; cp -r /var/lib/erf-src $src/erf
  for line in "${@:3}"; do
    if [[ $line = secrets.* ]]; then awk -v line="${line#secrets.}" '{ print } $0 == "[secrets]" { print line }' $src/erf/apps/jackett/app.toml
    else echo "$line"; grep -v "^${line%% *} " $src/erf/apps/jackett/app.toml; fi > $src/app.toml; mv $src/app.toml $src/erf/apps/jackett/
  done
  echo "{\"version\":1,\"apps\":$2}" > $src/erf/templates/box/state.json
  out=$(nix eval --raw "path:$src/erf?dir=dev#nixosConfigurations.example.config.system.build.toplevel.drvPath" 2>&1) && out="$out ok"
  grep -qF -- "$1" <<<"$out" || { echo "FAIL: expected \"$1\" for $2 ${*:3}"; tail -n 5 <<<"$out"; exit 1; }
}
on='{"jackett":{"enabled":true}}'
expect " ok" "$on"
expect "ignoring unknown app 'gone'" '{"gone":{"enabled":false}}'
expect " ok" '{"gone":{"enabled":false}}'
expect "enables unknown app 'gone'" '{"gone":{"enabled":true}}'
both='{"jackett":{"enabled":true},"norish":{"enabled":true}}'
expect "share a uid" "$on" "uid = 33000"
expect "use the same port" "$both" "ports.more.port = 3000"
# Of one that is not installed.
expect " ok" "$on" "ports.more.port = 3000"
expect " ok" "$both" "ports.more = { port = 3000, protocol = \"udp\" }"
expect "use the same port" "$on" "ports.more.port = 80"
expect "use the same port" "$on" "ports.more.port = 22"
expect "has uid 50001, outside 31000-49999" "$on" "uid = 50001"
expect " ok" "$on" "uid = 40000"
expect "nope" "$on" "nope = 1"

expect "is not of type" "$on" "secrets.LD_PRELOAD = '\${hex:32}'"
expect " ok" "$on" "secrets.LDAP_ENV = '\${hex:32}'"

# state.json of other versions of erf.
echo '{"version":2,"apps":{}}' > $src/erf/templates/box/state.json
! out=$(nix eval --raw "path:$src/erf?dir=dev#nixosConfigurations.example.config.system.build.toplevel.drvPath" 2>&1) && grep -q "from a newer erf" <<<"$out" || { echo "FAIL: takes the state.json of a newer erf"; exit 1; }
steps='{ "1" = s: { apps = { }; was = s.apps; }; "2" = s: s // { x = 1; }; }'
out=$(nix eval --impure --json --expr "let lib = (builtins.getFlake \"path:/var/lib/erf-src\").inputs.nixpkgs.lib; in
  map (import /var/lib/erf-src/lib/state.nix { inherit lib; steps = $steps; }) [ { version = 1; apps.a = 1; } { version = 2; } { version = 3; } ]")
[ "$out" = '[{"apps":{},"version":3,"was":{"a":1},"x":1},{"version":3,"x":1},{"version":3}]' ] || { echo "FAIL: state.json across versions: $out"; exit 1; }

# egress <JSON>: chosen on the box
egress() { echo '{"jackett":{"enabled":true,"egress":'"$1"'}}'; }
expect " ok" "$(egress '{"internet":{"mode":"listed","names":["example.com"]},"lan":{"mode":"listed","devices":[{"id":"192.168.1.20","name":"TV"}]},"apps":["norish"]}')"
expect "is not of type" "$(egress '{"internet":{"mode":"listed","names":["example.com/#/1.1.1.1"]}}')"
expect "is not of type" "$(egress '{"lan":{"mode":"listed","devices":[{"id":"0.0.0.0/0"}]}}')"
expect " ok" "$(egress '{"apps":["gone"]}')"
expect "is not of type" "$(egress '{"apps":["80 }"]}')"
# That closes it, see realms/who.test.ts.
expect " ok" '{"jackett":{"enabled":true,"ingress":{"from":"nowhere"}}}'

inputs=$(nix eval --json --impure --expr 'builtins.attrNames (builtins.getFlake "path:/var/lib/erf-src").inputs')
[ "$inputs" = '["disko","nixpkgs"]' ] || { echo "FAIL: every box gets $inputs"; exit 1; }
echo "ok: the catalog"
EOF

box <<'EOF'
out=$(mktemp -d); trap "rm -rf $out" EXIT
bun=$(nix build --no-link --print-out-paths nixpkgs#bun)/bin/bun
image=busybox@sha256:$(printf '%064d' 0) none='{}'
# resolve <service as JSON> [policy] [rest of compose.yml]
resolve() {
  jq -n --argjson service "$1" --argjson rest "${3:-$none}" --arg image $image '{ name: "x", services: { part: ({ image: $image } + $service) } } + $rest' > $out/in.json
  $bun /var/lib/erf-src/packages/box/compose.ts $out/in.json "$(jq -n --argjson more "${2:-$none}" '{ id: "x", dataDir: "/data/apps/x", source: "/nonexistent", hostNetwork: false, devices: [], ports: ["9000/tcp", "53/udp"], entered: ["KEY"] } + $more')" $out 2>&1
}
# refused <words> <service> [policy] [rest]
refused() {
  ! text=$(resolve "${@:2}") || { echo "FAIL: accepted $2"; exit 1; }
  grep -qF "$1" <<<"$text" || { echo "FAIL: refused $2 with: $text"; exit 1; }
}
accepted() { text=$(resolve "$@") || { echo "FAIL: refused $1 with: $text"; exit 1; }; }
# volume <path on the box>
volume() { echo '{"volumes":[{"type":"bind","source":"'$1'","target":"/x"}]}'; }

accepted "$(volume /data/apps/x/db)"
refused "(docker.sock)" "$(volume /var/run/docker.sock)"
accepted '{"ports":[{"target":80,"published":"9000"}],"cap_add":["CHOWN"],"security_opt":["no-new-privileges:true"],"x-note":1,"networks":{"default":null}}' "$none" '{"networks":{"default":{"name":"x_default"}},"x-note":1}'
for nothing in '{"name":"x"}' '{"name":"x","services":{}}'; do
  echo "$nothing" > $out/in.json; ! text=$($bun /var/lib/erf-src/packages/box/compose.ts $out/in.json '{"id":"x","entered":[]}' $out 2>&1) && [[ $text == "erf: x can't be installed:"*"nothing to run"* ]] || { echo "FAIL: $nothing: $text"; exit 1; }
done
refused "port 9117" '{"ports":[{"target":80,"published":"9117"}]}'
accepted '{"ports":[{"target":53,"published":"53","protocol":"udp"}]}'
refused "port 53/tcp" '{"ports":[{"target":53,"published":"53","protocol":"tcp"}]}'
refused "port 9000/udp" '{"ports":[{"target":80,"published":"9000","protocol":"udp"}]}'
refused "port of Docker's choice" '{"ports":[{"target":80}]}'
# Not thought about, so not allowed.
for key in post_start provider use_api_socket secrets configs runtime sysctls device_cgroup_rules credential_spec something_new; do refused "does not know ($key)" '{"'$key'":[]}'; done
for key in secrets configs models something_new; do refused "does not know ($key)" "$none" "$none" '{"'$key'":{}}'; done
for cap in SYS_ADMIN NET_ADMIN CAP_SYS_PTRACE ALL '${X}'; do refused "(cap_add: $cap)" '{"cap_add":["'$cap'"]}'; done
for option in seccomp=unconfined systempaths=unconfined apparmor=unconfined no-new-privileges=false; do refused "(security_opt: $option)" '{"security_opt":["'$option'"]}'; done
refused "a network that is not its own" "$none" "$none" '{"networks":{"n":{"external":true,"name":"host"}}}'
refused "a network that is not its own" "$none" "$none" '{"networks":{"n":{"driver":"macvlan"}}}'
accepted "$none" "$none" '{"networks":{"n":{"name":"host"}}}'
[ "$(jq -r .networks.n.name $out/compose.json)" = x_n ] || { echo "FAIL: a network with the name of another"; exit 1; }
refused "not fixed (network_mode)" '{"network_mode":"${NET}"}' '{"hostNetwork":true}'
refused "(network_mode: host)" '{"network_mode":"${NET:-host}"}'
# Other ways to write a path, which would hide that one is inside another.
for dir in "" . media/ ./media /media media/../db; do refused "outside of its own" "$(volume "/data/apps/x/$dir")"; done
refused "inside another one" '{"volumes":[{"type":"bind","source":"/data/apps/x/media","target":"/a"},{"type":"bind","source":"/data/apps/x/media/downloads","target":"/b"}]}'
accepted '{"devices":[{"source":"/dev/dri","target":"/dev/dri"}]}' '{"devices":["/dev/dri"]}'
refused "the device /dev/dri" '{"devices":[{"source":"/dev/dri","target":"/dev/dri"}]}'
refused "(privileged)" '{"privileged":true}'
refused "(privileged)" '{"privileged":"${X}"}'
refused "(pid: host)" '{"pid":"host"}'
refused "(pid: host)" '{"pid":"${X}"}'
refused "(ipc: host)" '{"ipc":"host"}'
refused "(cgroup: host)" '{"cgroup":"host"}'
refused "(uts: host)" '{"uts":"host"}'
refused "(userns_mode: host)" '{"userns_mode":"host"}'
refused "(cgroup_parent)" '{"cgroup_parent":"/"}'
refused "(build)" '{"build":{"context":"."}}'
refused "(network_mode: host)" '{"network_mode":"host"}'
refused "(network_mode: host)" '{"network_mode":"${X}"}'
for path in / /etc /data/apps/jackett /data/apps/xy /data/apps/x/../jackett '/data/apps/x/${X}'; do refused "outside of its own" "$(volume $path)"; done
# named <volume> [its settings]
named() { echo '{"volumes":{"'$1'":'"${2:-$none}"'}}'; }
use() { echo '{"volumes":[{"type":"volume","source":"'$1'","target":"/x"}]}'; }
accepted "$(use db)" "$none" "$(named db '{"name":"x_db","driver":"local"}')"
[ "$(jq -c .volumes.db $out/compose.json)$(cat $out/directories)" = '{"driver":"local","driver_opts":{"type":"none","o":"bind","device":"/data/apps/x/db"}}- /data/apps/x/db' ] || { echo "FAIL: a named volume is not a folder of the app"; exit 1; }
accepted "$(use db | jq '.user = "5:5"')" "$none" "$(named db)"
[ "$(cat $out/directories)" = "- /data/apps/x/db" ] || { echo "FAIL: at each start a volume gets the owner of one of the parts that use it"; exit 1; }
refused "a volume that is not under \`volumes\` (db)" "$(use db)"
for name in . .. '${X}'; do refused "outside of its own" "$(use "$name")" "$none" "$(named "$name")"; done
for other in '{"external":true}' '{"driver":"nfs"}' '{"driver_opts":{"type":"none","o":"bind","device":"/etc"}}'; do refused "not its own, or of another kind (db)" "$(use db)" "$none" "$(named db "$other")"; done
refused "the same directory for a volume and for ./db" '{"volumes":[{"type":"volume","source":"db","target":"/a"},{"type":"bind","source":"/data/apps/x/db","target":"/b"}]}' "$none" "$(named db)"
refused "inside another one" '{"volumes":[{"type":"volume","source":"db","target":"/a"},{"type":"bind","source":"/data/apps/x/db/more","target":"/b"}]}' "$none" "$(named db)"
refused "a volume without a name" '{"volumes":[{"type":"volume","target":"/x"}]}'
# A file that the app brings along, and links that only look like one.
mkdir -p $out/app; echo hi > $out/app/init.sh; ln -s /etc/passwd $out/app/link; ln -s /etc $out/app/dir
brings='{"source":"'$out/app'"}'
accepted "$(volume /data/apps/x/init.sh)" "$brings"
[ "$(jq -c '.services.part.volumes[0] | [.source, .read_only]' $out/compose.json)" = "[\"$out/app/init.sh\",true]" ] && [ ! -s $out/directories ] || { echo "FAIL: a file of the app is not mounted from there"; exit 1; }
for path in link dir/passwd; do
  accepted "$(volume /data/apps/x/$path)" "$brings"
  [ "$(jq -r '.services.part.volumes[0].source' $out/compose.json)" = /data/apps/x/$path ] || { echo "FAIL: follows a link: $path"; exit 1; }
done
refused "someone entered (KEY)" '{"command":["x","--key=${KEY}"]}'
refused "someone entered (KEY)" '{"healthcheck":{"test":"x $$$KEY"}}'
accepted '{"command":["sh","-c","x < $$KEY"],"environment":{"KEY":"${KEY}","KEYS":"${KEY:-}"},"labels":{"a":"${KEYS}"}}'
for name in "" --all-tags 'busybox:${TAG}'; do refused "an image " '{"image":"'$name'"}'; done

on_box='{"hostNetwork":true}'
accepted '{"network_mode":"host","user":"0:0"}' "$on_box"
refused "(cap_add)" '{"network_mode":"host","user":"0:0","cap_add":["NET_ADMIN"]}' "$on_box"
refused "(group_add)" '{"network_mode":"host","user":"0:0","group_add":["65535"]}' "$on_box"
# The group of the app's Docker, which the firewall lets through during downloads; see packages/checks/realms.
accepted '{"network_mode":"host"}' "$on_box"
[ "$(jq -r .services.part.user $out/compose.json)" = 0:0 ] || { echo "FAIL: on the box's network without saying as who"; exit 1; }
for service in '"network_mode":"host","user":"0"' '"network_mode":"host","user":"0:65535"' '"network_mode":"service:other","user":"1000:65535"'; do
  refused "without saying as who" "{$service}" "$on_box"
done
echo "ok: compose.yml"
EOF
echo PASS
