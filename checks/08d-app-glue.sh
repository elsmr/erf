#!/usr/bin/env bash
# Checks the app glue with throwaway apps that exist only in the Lima box's copy of the platform: catalog assertions,
# images built by Nix (loaded once, not on every start). `--hang` adds a registry that never finishes answering,
# which must not hang the switch beyond the 10 min start timeout; takes that long.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)

box() { limactl shell --workdir / erf -- sudo bash -c "set -euo pipefail; $1"; }
jq='PATH=$PATH:$(nix build --no-link --print-out-paths nixpkgs#jq.bin)/bin'
cleanup() {
  box "$jq"'
[ -e /etc/nixos/state.json ] || exit 0
cd /etc/nixos
jq "del(.apps.checkstream, .apps.checktar, .apps.checkhang)" state.json > state.json.new; mv state.json.new state.json
git -c user.name=erf -c user.email=erf@localhost commit -qam "box: drop check apps" || true
systemctl stop erf-check-registry.service 2>/dev/null || true
'
  # Its rsync --delete drops the throwaway apps.
  "$repo/checks/01-skeleton.sh" | tail -n 1
  box 'systemctl start podman-prune.service'
}
# Also up front: an interrupted run leaves its apps enabled and their images loaded.
cleanup
trap cleanup EXIT

box '
src=$(mktemp -d); trap "rm -rf $src" EXIT
# expect <message|ok> <state.json apps> [sed expression for jackett/*.nix]
expect() {
  rm -rf $src/erf; cp -r /var/lib/erf-src $src/erf
  sed -i "${3:-}" $src/erf/apps/jackett/*.nix
  echo "{\"version\":1,\"apps\":$2}" > $src/erf/templates/box/state.json
  out=$(nix eval --raw "path:$src/erf#nixosConfigurations.example.config.system.build.toplevel.drvPath" 2>&1) && out="$out ok"
  grep -qF -- "$1" <<<"$out" || { echo "FAIL: expected \"$1\" for $2 ${3:-}"; tail -n 5 <<<"$out"; exit 1; }
}
on="{\"jackett\":{\"enabled\":true}}"
expect " ok" "$on"
expect "ignoring unknown app '\''gone'\''" "{\"gone\":{\"enabled\":false}}"
expect " ok" "{\"gone\":{\"enabled\":false}}"
expect "enables unknown app '\''gone'\''" "{\"gone\":{\"enabled\":true}}"
expect "must run as uid and gid 39117" "$on" "s/39117/1000/"
expect "must run as uid and gid 39117" "$on" "s/39117/nobody/"
expect "share a uid" "$on" "s/39117/35700/; s/port = 9117/port = 5700/"
expect "has uid 62400, outside 31000-59999" "$on" "s/39117/62400/; s/port = 9117/port = 32400/"
expect "has uid 30080, outside 31000-59999" "$on" "s/39117/30080/; s/port = 9117/port = 80/"
expect " ok" "$on" "s/39117/40000/; s/port = 9117/port = 32400/; s/compose = /uid = 40000; compose = /"
expect "uses the host'\''s network" "$on" "s/--network=jackett_default/--network=host/"
expect "not directories under /data/apps/jackett" "$on" "s|/jackett/config:|/jackett/../../etc:|"
expect "not directories under /data/apps/jackett" "$on" "s|/jackett/config:|/jackett/app.yml:|"
nix eval --json path:/var/lib/erf-src#nixosConfigurations.example.config.system.extraDependencies --apply "map toString" > $src/deps
lima=$(nix eval --raw --impure --expr "(builtins.getFlake \"path:/var/lib/erf-src\").inputs.nixos-lima.outPath")
! grep -qF "$lima" $src/deps || { echo "FAIL: nixos-lima source on real boxes"; exit 1; }
echo "ok: assertions"
'

set_apps='
set_apps() {
  cd /etc/nixos
  jq ".apps += $1" state.json > state.json.new; mv state.json.new state.json
  git -c user.name=erf -c user.email=erf@localhost commit -qam "box: $1" || true
  nixos-rebuild switch --flake /etc/nixos#box 2>&1 | tail -n 3
}
'

box "$jq; hang=${1:-}; $set_apps"'
container() { cat <<NIX
{ lib, ... }: {
  virtualisation.oci-containers.containers.$1 = { image = "$2"; user = "$3"; cmd = [ "sleep" "infinity" ]; };
  systemd.services."podman-$1".serviceConfig.Restart = lib.mkOverride 90 "always";
}
NIX
}
app() {
  mkdir -p /var/lib/erf-src/apps/$1
  cp /var/lib/erf-src/apps/jackett/icon.png /var/lib/erf-src/apps/$1/
  container $1 "$2" "$3:$3" > /var/lib/erf-src/apps/$1/compose.nix
  echo "{ meta = { name = \"$1\"; description = \"\"; icon = ./icon.png; port = $(($3 - 30000)); }; compose = ./compose.nix; $4 }" > /var/lib/erf-src/apps/$1/default.nix
}
image="name = \"erf-check\"; contents = [ pkgs.busybox ];"
app checkstream unused 39991 "images = { pkgs, ... }: { checkstream = pkgs.dockerTools.streamLayeredImage { $image }; };"
app checktar unused 39992 "images = { pkgs, ... }: { checktar = pkgs.dockerTools.buildLayeredImage { $image maxLayers = 2; }; };"
app checkhang localhost:5999/erf/check:1 39993 "module = _: { virtualisation.oci-containers.containers.checkhang.extraOptions = [ \"--tls-verify=false\" ]; };"
nix flake update erf --flake /etc/nixos 2>/dev/null

set_apps "{ checkstream: { enabled: true }, checktar: { enabled: true } }"
loads() { journalctl -u podman-$1 _SYSTEMD_INVOCATION_ID=$(systemctl show -p InvocationID --value podman-$1) | grep -c "Loaded image" || true; }
for id in checkstream checktar; do
  systemctl is-active -q podman-$id || { echo "FAIL: $id did not start"; journalctl -n 20 -u podman-$id; exit 1; }
  [ "$(loads $id)" = 1 ] || { echo "FAIL: $id did not load its image on first start"; exit 1; }
  systemctl restart erf-app-$id.target
  systemctl is-active -q podman-$id || { echo "FAIL: $id did not restart"; exit 1; }
  [ "$(loads $id)" = 0 ] || { echo "FAIL: $id loaded its image again on restart"; exit 1; }
  [ "$(systemctl show -p TimeoutStartUSec --value podman-$id)" = 10min ] || { echo "FAIL: $id has no start timeout"; exit 1; }
done
echo "ok: local images load once"

if [ "$hang" = --hang ]; then
  python=$(systemctl cat erf-dashboard | grep -o "/nix/store/[^ ]*/bin/python3")
  systemd-run -q --collect --unit erf-check-registry "$python" -c "
import http.server, time
class H(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        if self.path == \"/v2/\":
            self.send_header(\"Content-Length\", \"0\"); self.end_headers(); return
        self.send_header(\"Content-Type\", \"application/vnd.oci.image.manifest.v1+json\")
        self.send_header(\"Content-Length\", \"1000\"); self.end_headers(); self.wfile.flush(); time.sleep(1e6)
    do_HEAD = do_GET
http.server.ThreadingHTTPServer((\"127.0.0.1\", 5999), H).serve_forever()"
  start=$SECONDS
  set_apps "{ checkhang: { enabled: true } }" || true
  took=$((SECONDS - start))
  journalctl -u podman-checkhang --since "-${took}s" | grep -q "start operation timed out" || { echo "FAIL: the hung pull did not time out"; journalctl -n 20 -u podman-checkhang; exit 1; }
  systemctl is-active -q podman-checkstream || { echo "FAIL: hung app took another one down"; exit 1; }
  echo "ok: switch with a hung registry returned after ${took}s, build included"
fi

set_apps "{ checkstream: { enabled: false }, checktar: { enabled: false } }"
systemctl start podman-prune.service
! podman images --format "{{.Repository}}" | grep -q erf-check || { echo "FAIL: disabled local images survived prune"; exit 1; }
'
echo PASS
