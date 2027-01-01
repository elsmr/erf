#!/usr/bin/env bash
# An app with a Compose file as its makers publish it: n8n, which has its own user, named volumes and a script for its
# database. Someone adds it, makes a workflow, restarts the box, loses the data and restores the backup.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/checks/target.sh"

lib="set -euo pipefail; $realm_lib"'
fail() { echo "FAIL: $1"; journalctl -u erf-app-n8n -u erf-apply -u erf-backup -n 30 --no-pager -o cat | cut -c1-300; exit 1; }
ok() { echo "ok: $1"; }
cd /etc/nixos; git config user.name erf; git config user.email erf@localhost
settled() { systemctl start erf-apply; for _ in $(seq 300); do [ -e /var/lib/erf/inflight.json ] || return 0; sleep 1; done; fail "erf-apply does not finish"; }
data=/data/apps/n8n me="{\"email\":\"ann@example.com\",\"firstName\":\"Ann\",\"lastName\":\"Lee\",\"password\":\"Correct-horse-1\"}"
# n8n <path> [body]: as Ann in her browser
n8n() { curl -sf -b /tmp/ann -c /tmp/ann -H "browser-id: check" -H "Content-Type: application/json" ${2:+-d "$2"} "localhost:5678/rest/$1"; }
# While it starts, n8n says yes to everything.
up() { for _ in $(seq 120); do ! n8n settings | grep -q "\"data\"" || return 0; sleep 1; done; fail "n8n does not answer"; }
# Her workflow, and the key that n8n needs for the passwords in its database.
owners() { stat -c "%u:%g %n" $data/* $data/n8n_storage/config; sha256sum $data/n8n_storage/config; }
all_there() {
  up; rm -f /tmp/ann; n8n login "{\"emailOrLdapLoginId\":\"ann@example.com\",\"password\":\"Correct-horse-1\"}" > /dev/null || fail "Ann can not sign in $1"
  n8n workflows | grep -q "\"name\":\"Groceries\"" || fail "her workflow is gone $1"
  owners | diff /root/n8n-owners - || fail "other owners or another key $1"
  ok "all there $1"
}
'
box() { on_box bash -c "$lib$(cat)"; }

cleanup() {
  box <<'EOS'
settled; rm -rf apps/n8n; jq '.apps |= del(.n8n)' state.json > /tmp/state.json; cp /tmp/state.json state.json
git add -A; git diff --cached --quiet || git commit -qm "box: drop n8n"
EOS
  "$repo/checks/01-skeleton.sh" | tail -n 1
  box <<'EOS'
umount -l /mnt/backup-usb 2>/dev/null || true
for loop in $(losetup -j /var/lib/check-37.img -O NAME -n); do losetup -d $loop; done
rm -f /var/lib/check-37.img /var/lib/erf/secrets/apps/n8n.env /root/n8n-owners
# Or it waits for the backups that were on the last run's disk.
rm -rf /var/lib/erf/backup/* /data/.backup/replaced/n8n-*
for dir in /data/{apps,realms}/n8n; do [ ! -e $dir ] || btrfs subvolume delete -R $dir >/dev/null; done
EOS
}
cleanup
[ -n "${KEEP:-}" ] || trap cleanup EXIT

box <<'EOS'
truncate -s 2G /var/lib/check-37.img; mkfs.ext4 -q -U 37373737-3737-3737-3737-373737373737 /var/lib/check-37.img
cp host.nix host-base.nix
cat > host.nix <<'NIX'
{ pkgs, ... }: {
  imports = [ ./host-base.nix ];
  systemd.services.check-usb = {
    wantedBy = [ "multi-user.target" ];
    serviceConfig = { Type = "oneshot"; RemainAfterExit = true; };
    script = "${pkgs.util-linux}/bin/losetup -f /var/lib/check-37.img";
  };
  erf.backup.places.usb.disk = "37373737-3737-3737-3737-373737373737";
}
NIX
# As published, but for which images: an app says exactly which. It is in the catalog as well, with another uid.
mkdir -p apps/n8n
for file in docker-compose.yml init-data.sh; do
  curl -sfL --retry 5 -o apps/n8n/$file https://raw.githubusercontent.com/n8n-io/n8n-hosting/fc0b09455883f663ce736ef3ff4eec76a0c203bb/docker-compose/withPostgres/$file
done
mv apps/n8n/docker-compose.yml apps/n8n/compose.yml
sed -i 's|image: postgres:18|&@sha256:6ffe8a1f493d046f17c6ba72238347d9b9c63bf90d1dd385ecee394942eaf8bc|
  s|image: docker.n8n.io/n8nio/n8n:.*|image: n8nio/n8n:3.7.6@sha256:159f0a34add1ebc16dfc788997f2c2d7efafc505527ce735564245520df7d7b4|
  s|image: n8nio/runners:.*|image: n8nio/runners:3.7.6@sha256:1f05131bfb134baeb44e393528e178e5d3e85457fa1b47312c089198035f0c44|' apps/n8n/compose.yml
[ "$(grep -c "image: .*@sha256" apps/n8n/compose.yml)" = 3 ] || fail "other images than expected"
{
  printf '%s\n' 'manifestVersion = 1' 'version = "3.7.6-1"' 'uid = 50003' 'name = "n8n"' 'ports.web.port = 5678' 'startTimeout = 300'
  for name in POSTGRES_{USER,DB,PASSWORD,NON_ROOT_USER,NON_ROOT_PASSWORD} RUNNERS_AUTH_TOKEN; do echo "secrets.$name = \"\${hex:16}\""; done
} > apps/n8n/app.toml
# Its .env; the box makes what is not in there.
(umask 077; mkdir -p /var/lib/erf/secrets/apps; printf '%s\n' POSTGRES_USER=postgres POSTGRES_DB=n8n POSTGRES_NON_ROOT_USER=n8n > /var/lib/erf/secrets/apps/n8n.env)
git add -A; git commit -qm "box: n8n"; nixos-rebuild switch --flake /etc/nixos#box > /tmp/switch.log 2>&1 || { tail -n 30 /tmp/switch.log; fail "switch"; }
settled

# As a power cut leaves it just before Docker saves which folder a volume is.
systemctl start "user@$(id -u erf-n8n)"; d n8n volume create n8n_n8n_storage > /dev/null
id=check-37-$(date +%s); echo '{ "app": "n8n", "enabled": true }' > /run/erf/requests/.$id; mv /run/erf/requests/.$id /run/erf/requests/$id.json
until grep -qE '"state": "(applied|failed|reverted|rejected)"' /var/lib/erf/apply/$id.json 2>/dev/null; do sleep 1; done
[ "$(jq -r .state /var/lib/erf/apply/$id.json)" = applied ] || fail "does not install: $(jq -r .reason /var/lib/erf/apply/$id.json)"
up; rm -f /tmp/ann
n8n owner/setup "$me" | grep -q ann@example.com || fail "Ann can not make an account"
n8n workflows '{"name":"Groceries","nodes":[],"connections":{},"settings":{}}' | grep -q Groceries || fail "Ann can not make a workflow"
d n8n exec n8n-postgres-1 test -f /docker-entrypoint-initdb.d/init-data.sh && [ ! -e $data/init-data.sh ] || fail "its script is not a file"
[ -s $data/n8n_storage/config ] && [ -e $data/db_storage/PG_VERSION ] || fail "its data is not in the app's folder: $(ls -A $data $data/*)"
[ "$(find /data/realms/n8n/docker/volumes -path '*n8n_*/_data/*' | wc -l)" = 0 ] || fail "there is data among the images"
owners > /root/n8n-owners
all_there "at first"
ok "n8n runs, as its own user and with its script"
EOS

reboot_box
box <<'EOS'
all_there "after a restart"
systemctl start erf-backup-config; systemctl start erf-backup
curl -sf --unix-socket /run/erf-dashboard/admin.sock localhost/api/backups | jq -e '.apps.n8n.warning == null' > /dev/null || fail "no backup"
systemctl stop erf-app-n8n.target "user@$(id -u erf-n8n)"; rm -rf $data/*
erf-backup restore n8n || fail "does not restore"
all_there "after restoring the backup"
# As on another box, where Docker knows nothing of it yet.
d n8n rm -f $(d n8n ps -aq) > /dev/null; d n8n volume rm $(d n8n volume ls -q --filter name=n8n_) > /dev/null
systemctl restart erf-app-n8n
all_there "with new volumes on the old data"
EOS
echo PASS
