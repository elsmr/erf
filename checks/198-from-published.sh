#!/usr/bin/env bash
# Someone has had a box for a while, with the newest version that is published. She gets one that can't start, and then the
# one that is about to be published, each by the erf-apply that she has. Then an address, one more update, and all of it on
# an empty box. Needs a box that checks/01 has been on, of which it leaves nothing. 15 minutes.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/checks/target.sh"

lib="$realm_lib$story_lib$names_lib"'
made=/root/made S=/var/lib/erf/secrets
of() { jq -r .$1 $made/version.json; }
git() { command git -C /etc/nixos -c user.name=erf -c user.email=erf@localhost "$@"; }
runs() { jq -r .version /run/current-system/etc/erf/apply.json; }
# norish <SQL>: in its database. Who signs in to it does that through the box, which checks/209 tries.
norish() { d norish exec norish-db-1 psql -U postgres -d norish -v ON_ERROR_STOP=1 -tAc "$1"; }
has_recipe() { [ "$(norish "select name from check_recipe")" = soup ]; }
# jackett [JSON]: its settings, or changes them. At an address of its own it has no password.
jackett() {
  rm -f /tmp/jackett
  curl -sL -m 30 -o /dev/null -b /tmp/jackett -c /tmp/jackett "localhost:9117/UI/Login?cookiesChecked=1"
  sed -n "s/^PASSWORD=/password=/p" $S/apps/jackett.env | tr -d "\n" | curl -s -m 30 -o /dev/null -b /tmp/jackett -c /tmp/jackett -d @- localhost:9117/UI/Dashboard
  curl -s -m 30 -b /tmp/jackett ${1:+-H "Content-Type: application/json" -d "$1"} localhost:9117/api/v2.0/server/config
}
# What an update leaves alone, whatever the version.
stays() {
  (cd /data/apps; stat -c "%n %u:%g %a" jackett norish photos)
  grep -E "^(MASTER_KEY|POSTGRES_PASSWORD|OBSCURA_CDP_TOKEN)=" $S/apps/norish.env | sort | sha256sum
  jq -c "[.APIKey, .CacheTtl]" /data/apps/jackett/config/Jackett/ServerConfig.json | sha256sum
  ann people > /dev/null; jq -c "[.. | objects | select(.role?) | [.id, .name, .role]] | sort" /tmp/body
}
# That there is a new SSH key, it says for a while.
is_quiet="([.notices[] | select(.kind != \"ssh-key\")] == []) and (.apps | all(.failure == null))"
healthy() { sees apps ".apps | ([.photos, .jackett] | all(.running and .healthy)) and (.norish | .running or .busy != null | not)"; }
# has_all: what Ann had, as she left it.
has_all() {
  settled; until_true healthy
  sees apps "$is_quiet and .me.name == \"Ann\"" || fail "the dashboard says: $(jq -c "del(.apps[].icon)" /tmp/body)"
  stays | diff /root/before - || fail "this is not as it was"
  [ "$(curl -s -o /tmp/body -w "%{http_code}" -b /root/tom -H "X-Erf: 1" localhost/api/apps)" = 200 ] && [ "$(jq -r .me.name /tmp/body)" = Tom ] || fail "Tom is signed out"
  has_data
}
has_data() {
  [ "$(in_app photos cat /data/note)" = "buy milk" ] && [ "$(curl -s localhost:9993/beach)" = beach ] || fail "her own app lost something"
  [ "$(jackett | jq .cache_ttl)" = 1234 ] || fail "jackett: $(jackett | cut -c 1-300)"
  [ -z "$(systemctl --failed --no-legend)" ] || fail "$(systemctl --failed --no-legend)"
  [ -z "$(git status --porcelain)" ] || fail "the settings have changes that are not in git"
}
# gets <version>: as erf-apply is told once the box found it in the list, which these are not in.
gets() { settled; ask_update $1 "file://$made/$1.tar.gz" "$(cat $made/$1.hash)"; settled; }
backs_up() {
  until_true sees backups ".running | not"; until_true sees apps ".apps | all(.busy == null)"
  local before=$(jq -n now); does backups "{}"
  until_true sees backups "(.running | not) and ([.apps.photos, .apps.jackett, .config] | all((.backups | map(if type == \"object\" then .time else . end | if type == \"string\" then (.[0:19] + \"Z\" | fromdate) else . end) | max) >= $before - 2))"
  sees backups "[.apps[], .config] | all(.warning == null)" || fail "a warning after a backup: $(jq -c . /tmp/body)"
}
'
box() { on_box bash -c "$lib$(cat)"; }

# Only a release has what boxes download; without one, the same from the worktree.
[ -z "${ERF_FILE:-}" ] || on_box bash -c 'cat > /root/new.tar.gz' < "$ERF_FILE"
box <<EOF
file=${ERF_FILE:+/root/new.tar.gz}
$(cat <<'BOX'
rm -rf $made; mkdir $made
bun=$(nix build --no-link --print-out-paths nixpkgs#bun)/bin/bun
PATH=$PATH:$(nix build --no-link --print-out-paths nixpkgs#cosign)/bin $bun -e '
  import { INDEX_URL, openIndex } from "/var/lib/erf-src/packages/common/release.ts";
  const { versions } = openIndex(await (await fetch(INDEX_URL)).text()).erf;
  console.log(JSON.stringify(versions.find(({ withdrawn }) => !withdrawn)));' > $made/version.json
curl -sfL -o $made/published.tar.gz "$(of url)"
[ "$(sha256sum < $made/published.tar.gz)" = "$(of sha256)  -" ] || fail "the file of $(of version) is not the one that was published"

# version <version> [line for a module]
version() {
  local dir=/tmp/erf-$1; rm -rf $dir; mkdir $dir
  if [ -n "$file" ]; then tar -xzf $file --strip-components=1 -C $dir; else cp -r /var/lib/erf-src/. $dir; rm -rf $dir/{.changes,.github,checks,dev}; fi
  echo $1 > $dir/VERSION
  [ -z "${2:-}" ] || { echo "{ $2 }" > $dir/modules/check.nix; sed -i "s|^    ./apply.nix|&\n    ./check.nix|" $dir/modules/erf.nix; }
  nix hash path $dir > $made/$1.hash; tar -czf $made/$1.tar.gz -C /tmp erf-$1; rm -r $dir
}
new=$(if [ -n "$file" ]; then tar -xzOf $file --wildcards "*/VERSION"; else of version | awk -F. '{ print $1 "." $2 + 1 ".0" }'; fi)
echo $new > $made/new; echo ${new%.*}.99 > $made/next
version $new
version ${new%.*}.98 'boot.kernelParams = [ "rdinit=/nope" ];'; echo ${new%.*}.98 > $made/bad
version ${new%.*}.99 'environment.etc.check.text = "";'
BOX
)
EOF

# starts_with <file>: as erf install leaves an empty box.
starts_with() {
  box <<EOF
file=$1
$(cat <<'BOX'
settled
systemctl stop erf-apply.{timer,path} "erf-app-*.target" erf-dashboard "erf-backup*"; systemctl stop "user@[345]????.service"
rm -rf /etc/nixos/{*,.git}; tar -xzf $made/$file.tar.gz -C /etc/nixos --strip-components=3 --wildcards "*/templates/box/*"
cp /var/lib/erf-src/dev/test-vm.nix /etc/nixos/host.nix; sed -i "/test-registry/d" /etc/nixos/host.nix
git init -qb master; git add -A
url=file://$made/$file.tar.gz; [ $file != published ] || url=$(of url)
nix flake lock /etc/nixos --override-input erf "$url" 2>/dev/null
[ $file != published ] || [ "$(jq -r .nodes.erf.locked.narHash /etc/nixos/flake.lock)" = "$(of narHash)" ] || fail "what is in the file of $(of version) is not what was published"
git add -A; git commit -qm "box: install"
nixos-rebuild boot --flake /etc/nixos#box > /tmp/switch.log 2>&1 || { tail -n 30 /tmp/switch.log; fail "$file can't be built"; }
nix-env -p /nix/var/nix/profiles/system --delete-generations old; /nix/var/nix/profiles/system/bin/switch-to-configuration boot
for dir in /data/apps/* /data/realms/* /data/folders/* /data/.backup/*/* /data/.backup/*/*/*; do [ ! -e $dir ] || btrfs subvolume delete -R $dir > /dev/null || true; done
rm -rf /data/{*,.backup} /var/lib/erf /var/cache/erf /var/cache/private/erf* /root/{ann,tom}
BOX
)
EOF
  reboot_box
}
on_box rm -rf /var/lib/check-s3
starts_with published

box <<'EOF'
[ "$(runs)" = "$(of version)" ] || fail "runs $(runs)"
claims
confirms; does people/add '{"name":"Tom"}'
[ "$(curl -s -o /tmp/body -w '%{http_code}' -c /root/tom -H 'Origin: http://localhost' -H 'X-Erf: 1' -H 'Content-Type: application/json' -d "{\"code\":\"$(jq -r .code /tmp/body)\",\"password\":\"correct horse battery\",\"device\":\"phone\"}" localhost/api/codes/use)" = 200 ] || fail "Tom can't sign in: $(cat /tmp/body)"

write_app /etc/nixos/apps/photos 9993 public.ecr.aws/docker/library/busybox:1.37@sha256:5b0da975d434fb4475a57a353c505122dffbe8b066b7414a3a4391e20bc41028 "exec httpd -f -p 9993 -h /library"
sed -i 's|\["./data:/data"\]|["./data:/data", "./library:/library"]|' /etc/nixos/apps/photos/compose.yml
# As that version told people to write it.
tar -xzOf $made/published.tar.gz --wildcards "*/templates/fleet/README.md" | awk '/^```toml/ { on = 1; next } /^```/ { on = 0 } on' | sed 's/3000/9993/' > /etc/nixos/apps/photos/app.toml
grep -q 9993 /etc/nixos/apps/photos/app.toml || fail "the README of $(of version) has no example"
switch
does apps/norish/install "{}"; does apps/jackett/install "{}"; acts photos install
in_app photos sh -c "echo buy milk > /data/note; echo beach > /library/beach"
for app in jackett norish; do until_true sees apps ".apps.$app | .busy == null and .healthy"; sees apps ".apps.$app.failure == null" || fail "$(jq -c .apps.$app /tmp/body)"; done
norish "create table check_recipe as select 'soup' as name" > /dev/null; has_recipe || fail "control: norish keeps nothing"
until_true eval 'jackett | jq -e .port > /dev/null'; jackett "$(jackett | jq '.cache_ttl = 1234')" > /dev/null
did "has two apps and one of her own on $(of version)"

chooses_place
does backups/apps/photos/on '{"folder":"library"}'; settled; until_true sees backups '.apps.photos.folders.library.on'
backs_up
confirms; does backup-code/show "{}"; jq -r .code /tmp/body > /root/paper
acts norish stop
stays > /root/before; has_all
did "makes a backup, and stops an app"

gets $(cat $made/bad); [ "$(runs)" = "$(cat $made/bad)" ] || fail "control: runs $(runs)"
EOF
reboot_box
box <<'EOF'
serves_place; [ "$(runs)" = "$(of version)" ] || fail "runs $(runs)"
until_true sees apps ".updates.last | .version == \"$(cat $made/bad)\" and .failure.reverted"
sees apps '.notices | map(.kind) == ["update-failed"]' || fail "says $(jq -c .notices /tmp/body)"
does notices/$(jq -r '.notices[0].id' /tmp/body)/dismiss "{}"; has_all
did "gets a version that can't start, and is back on $(of version) with all of it"

gets $(cat $made/new); [ "$(runs)" = "$(cat $made/new)" ] || fail "runs $(runs)"
until_true sees apps ".updates | .installing == null and .available == null and .last.version == \"$(runs)\" and .last.failure == null"
has_all
acts norish start; until_true sees apps '.apps.norish.healthy'; has_recipe || fail "norish lost its recipe"; acts norish stop
did "has $(runs), with all of it"

backs_up; in_app photos rm /data/note
erf-backup list photos > /tmp/list
# The oldest, from before the photos themselves were in it: those stay.
erf-backup restore photos "" "$(tail -n 1 /tmp/list | cut -d " " -f 1)" > /tmp/out 2>&1 || { cat /tmp/out; fail "does not restore: $(cat /tmp/list)"; }
has_all
did "goes on with her backups, and gets something back from one of $(of version)"
EOF

box <<'EOF'
serves_names; cp /etc/resolv.conf /tmp/https/resolv.conf; echo "nameserver 127.0.0.2" > /etc/resolv.conf
tries $domain $key; reaches on; has_all; ann apps > /dev/null; jq .me /tmp/body > /root/me
[ "$(home -o /dev/null -w "%{http_code}" https://$domain/)" = 200 ] || fail "no dashboard at the address"
confirms; does people/$(jq -r ".id" /root/me)/ssh-key '{"key":"ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f laptop"}'
backs_up
did "has an address, and an SSH key"

gets $(cat $made/next); [ "$(runs)" = "$(cat $made/next)" ] || fail "runs $(runs)"
has_all; is_state on || fail "the address: $(cat /tmp/body)"
[ "$(home -o /dev/null -w "%{http_code}" https://$domain/)" = 200 ] || fail "no dashboard at the address"
backs_up; until_true sees backups '.running | not'; cp /tmp/https/resolv.conf /etc/resolv.conf
did "gets another version, and keeps the address"
EOF

starts_with "$(on_box bash -c 'cat /root/made/next')"
box <<'EOF'
serves_names; echo "nameserver 127.0.0.2" > /etc/resolv.conf
[ ! -e $S/address.json ] && [ ! -e /data/apps/photos ] || fail "control: this is no empty box"
# What a person types on a new box, before `erf backup restore <box> --config`.
claims "another horse battery"; confirms() { does password/confirm '{"password":"another horse battery"}'; proof=$(jq -r .proof /tmp/body); }
chooses_place; settled
erf-backup restore-config < /root/paper > /tmp/out 2>&1 || { cat /tmp/out; fail "does not restore the settings"; }
# As tryOut in packages/cli/erf.ts.
$(realpath /var/lib/erf/deploy-system)/bin/switch-to-configuration test > /tmp/switch.log 2>&1 || { tail -n 30 /tmp/switch.log; fail "the settings do not start"; }
git pull -q --ff-only /var/lib/erf/deploy HEAD
erf-backup finish-restore; settled
until_true curl -sf -o /dev/null localhost; rm -f /root/ann
[ "$(ann sign-in '{"name":"Tom","password":"correct horse battery","device":"phone"}')" = 200 ] || fail "Tom can't sign in: $(cat /tmp/body)"
[ "$(ann sign-in '{"name":"Ann","password":"another horse battery","device":"laptop"}')" = 200 ] || fail "Ann can't sign in: $(cat /tmp/body)"
ann apps > /dev/null; jq .me /tmp/body | diff /root/me - || fail "Ann is someone else"
grep -q " $(jq -r .id /root/me) .*laptop$" /var/lib/erf/ssh/admin || fail "her SSH key is gone"
until_true sees address '.state == "on" and .problem == null and .until != null'
for app in photos jackett norish; do erf-backup restore $app > /tmp/out 2>&1 || { cat /tmp/out; fail "$app does not come back"; }; done
until_true healthy; sees apps "$is_quiet" || fail "the dashboard says: $(jq -c '.notices, (.apps | map_values(.failure))' /tmp/body)"
[ "$(home -o /dev/null -w "%{http_code}" https://$domain/)" = 200 ] || fail "the address is not back: $(cat /tmp/body)"
has_data
# The first time it has to be downloaded, which the dashboard says.
ann apps/norish/start "{}" > /dev/null; for _ in $(seq 60); do ! sees apps '.apps.norish.healthy' || break; sleep 5; sees apps '.apps.norish | .running or .busy != null' || ann apps/norish/start "{}" > /dev/null; done
has_recipe || fail "norish lost its recipe"
did "has all of it on an empty box, with the address"
cp /tmp/https/resolv.conf /etc/resolv.conf
EOF
echo PASS
