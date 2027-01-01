#!/usr/bin/env bash
# Someone copies the Compose files of Uptime Kuma and Portainer next to an app.toml, as they are on the websites. The box
# writes down which exact images it got, and keeps to them; Portainer's wish for control over Docker is refused until
# app.toml leaves it out, and the box says so. Downloads about 300 MB.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/checks/target.sh"

lib="set -euo pipefail; $realm_lib"'
fail() { echo "FAIL: $1"; journalctl -u "erf-app-*" -u erf-apply -n 30 --no-pager -o cat | cut -c1-300; exit 1; }
ok() { echo "ok: $1"; }
cd /etc/nixos; git config user.name erf; git config user.email erf@localhost
settled() { systemctl start erf-apply; for _ in $(seq 300); do [ -e /var/lib/erf/inflight.json ] || return 0; sleep 1; done; fail "erf-apply does not finish"; }
deployed() { git add -A; git commit -qm "$1"; nixos-rebuild switch --flake /etc/nixos#box > /tmp/switch.log 2>&1 || { tail -n 30 /tmp/switch.log; fail "switch"; }; settled; }
# install <app>: prints how it went.
install() {
  local id; id=check-$1-$(date +%s)
  echo "{ \"app\": \"$1\", \"enabled\": true }" > /run/erf/requests/.$id; mv /run/erf/requests/.$id /run/erf/requests/$id.json
  until grep -qE "\"state\": \"(applied|failed|reverted|rejected)\"" /var/lib/erf/apply/$id.json 2>/dev/null; do sleep 1; done
  jq -r "[.state, .reason // empty] | join(\": \")" /var/lib/erf/apply/$id.json
}
detail() { curl -sf --unix-socket /run/erf-dashboard/admin.sock localhost/api/apps/$1; }
has() { d $1 image inspect -f "{{index .RepoDigests 0}}" "$2" | sed "s/.*@//"; }
kuma=apps/uptimekuma/images.json
'
box() { on_box bash -c "$lib$(cat)"; }

cleanup() {
  box <<'EOS'
settled; rm -rf apps/uptimekuma apps/portainer; jq '.apps |= del(.uptimekuma, .portainer)' state.json > /tmp/state.json; cp /tmp/state.json state.json
git add -A; git diff --cached --quiet || git commit -qm "box: drop the apps of the check"
EOS
  "$repo/checks/01-skeleton.sh" | tail -n 1
  box <<'EOS'
rm -f /var/lib/erf/secrets/apps/{uptimekuma,portainer}.env
for dir in /data/{apps,realms}/{uptimekuma,portainer}; do [ ! -e $dir ] || btrfs subvolume delete -R $dir >/dev/null; done
EOS
}
cleanup
[ -n "${KEEP:-}" ] || trap cleanup EXIT

box <<'EOS'
mkdir -p apps/{uptimekuma,portainer}
# The first is in the catalog as well, with another uid.
cat > apps/uptimekuma/compose.yml <<'YML'
services:
  uptime-kuma:
    container_name: uptime-kuma
    image: louislam/uptime-kuma:2
    restart: unless-stopped
    volumes: ["./data:/app/data"]
    ports: ["3001:3001"]
YML
printf '%s\n' 'manifestVersion = 1' 'version = "1-1"' 'name = "uptimekuma"' 'uid = 50119' 'ports.web.port = 3001' > apps/uptimekuma/app.toml
cat > apps/portainer/compose.yml <<'YML'
services:
  portainer:
    container_name: portainer
    image: portainer/portainer-ce:lts
    restart: always
    volumes: ["/var/run/docker.sock:/var/run/docker.sock", "portainer_data:/data"]
    ports: ["9443:9443", "8000:8000"]
volumes:
  portainer_data: { name: portainer_data }
networks:
  default: { name: portainer_network }
YML
# Its page is https only, which the box doesn't look at yet; the other port answers as well.
printf '%s\n' 'manifestVersion = 1' 'version = "1-1"' 'name = "portainer"' 'uid = 50117' 'ports.web.port = 8000' 'ports.edge.port = 9443' > apps/portainer/app.toml
deployed "box: two apps"
[ ! -e $kuma ] || fail "knows the image before the download"

said=$(install uptimekuma); [ "$said" = applied ] || fail "Uptime Kuma: $said"
digest=$(jq -r '."louislam/uptime-kuma:2"' $kuma)
[[ $digest = sha256:* && $digest = $(has uptimekuma louislam/uptime-kuma:2) ]] || fail "wrote down $digest"
[ -z "$(git status --porcelain)" ] || fail "not in git: $(git status --porcelain)"
detail uptimekuma | jq -e --arg image "louislam/uptime-kuma:2@$digest" '.parts[0].image == $image' > /dev/null || fail "does not run that one"
curl -sfL localhost:3001 | grep -i "uptime kuma" > /dev/null || fail "Uptime Kuma does not answer"
ok "Uptime Kuma runs, and the box wrote down its image"

# Without its images, as on a new box with the settings restored.
systemctl stop erf-app-uptimekuma.target "user@$(id -u erf-uptimekuma)"; btrfs subvolume delete -R /data/realms/uptimekuma > /dev/null
settled; systemctl start erf-app-uptimekuma.target
for _ in $(seq 120); do ! curl -sfL localhost:3001 > /dev/null || break; sleep 1; done
curl -sfL localhost:3001 > /dev/null && [ "$(has uptimekuma "louislam/uptime-kuma:2@$digest")" = "$digest" ] || fail "does not come back with the same image"
ok "the same image after losing it"
# Someone asks for a newer one.
echo '{ "louislam/uptime-kuma:2": "" }' > $kuma; deployed "box: a newer Uptime Kuma"
curl -sfL --retry 30 --retry-all-errors localhost:3001 > /dev/null || fail "Uptime Kuma is gone"
[ "$(jq -r '."louislam/uptime-kuma:2"' $kuma)" = "$(has uptimekuma louislam/uptime-kuma:2)" ] && [ -z "$(git status --porcelain)" ] || fail "does not look again: $(cat $kuma)"
ok "downloaded again when asked"

said=$(install portainer); [[ $said = *"docker.sock"*'leaveOut = ["docker.sock"]'* ]] || fail "Portainer with control over Docker: $said"
echo 'leaveOut = ["docker.sock"]' | cat - apps/portainer/app.toml > /tmp/app.toml; cp /tmp/app.toml apps/portainer/app.toml
deployed "box: Portainer without Docker"
detail portainer | jq -e '.leftOut == ["portainer: control over its own Docker (docker.sock)"]' > /dev/null || fail "is silent about it: $(detail portainer)"
said=$(install portainer); [ "$said" = applied ] || fail "Portainer: $said"
[ "$(d portainer inspect -f '{{json .Mounts}}' portainer | grep -c docker.sock)" = 0 ] || fail "Portainer has docker.sock"
page=$(curl -skfL --retry 30 --retry-all-errors https://localhost:9443); [[ $page = *Portainer* ]] || fail "Portainer does not answer"
[ "$(jq length apps/portainer/images.json)" = 1 ] || fail "wrote down $(cat apps/portainer/images.json)"
detail portainer | jq -c '{leftOut, changed, parts}'
ok "Portainer runs without control over Docker, and the box says so"
EOS
echo PASS
