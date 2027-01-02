#!/usr/bin/env bash
# A box's whole life, with the CLI on this computer: new, install with jackett and skoop, an admin using the dashboard, pull,
# deploy, deploys that meet an app change or cut the box off, a power cut, handover.
# The box is a VM on lab that starts from the installer (dev/lab-vm.sh). Not covered: /dev/dri, <box>.local on a real network.
# Needs Nix. Without the fleet repo and ~/.config/erf/secrets/skoop it leaves skoop out.
# KEEP=1 leaves the machine running, and the way to it.
# VERSION=<branch>, already pushed, is what the last part puts on the box; else master.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
tmp=$(cd "${TMPDIR:-/tmp}" && pwd -P)
work=$tmp/erf-check-13
key=${ERF_KEY:-$HOME/.ssh/erf_admin}
token=~/.config/erf/secrets/skoop
fleet=${ERF_FLEET:-$HOME/projects/github/elsmr/erf-fleet}
skoop=$fleet/boxes/lab/apps/skoop
start=$(date +%s)
fail() { echo "FAIL: $1"; exit 1; }
ok() { echo "ok: $1 ($((($(date +%s) - start) / 60)) min)"; }
with_skoop=1
[ -s "$token" ] && [ -d "$skoop" ] || { with_skoop=; echo "note: WITHOUT skoop, so without an app that signs in: no token in $token, or no $skoop"; }

# Other installs on this computer may have left some.
leftovers() { ls -d "$tmp"/erf-install-* 2>/dev/null || true; }
before=$(leftovers)

ERF_TARGET=lab: . "$repo/checks/target.sh"
vm=check-13 on_lab=/var/lib/erf-test/check-13
# Before the clean-up below, which would end that one.
lab test ! -e $on_lab.port || fail "another checks/13 is running, or was cut short: dev/lab-vm.sh destroy $vm"

tunnel=
cleanup() {
  [ -z "$tunnel" ] || kill "$tunnel" 2>/dev/null || true
  # Below, ERF_FLEET becomes one that does not know lab.
  ERF_FLEET=$fleet "$repo/dev/lab-vm.sh" destroy $vm
  rm -rf "$work"
}
[ -n "${KEEP:-}" ] || trap cleanup EXIT
rm -rf "$work"
mkdir -p "$work"
"$repo/dev/lab-vm.sh" create $vm --iso "$key.pub"
# Of its SSH, dashboard, jackett and skoop: the same ones here as on lab.
port=$(lab cat $on_lab.port)
if [ "$lab_host" != localhost ]; then
  "${lab_ssh[@]}" -N -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 \
    $(for i in 0 1 2 3; do echo "-L 127.0.0.1:$((port + i)):127.0.0.1:$((port + i))"; done) "$lab_host" &
  tunnel=$!
fi
# How often the machine went off. It comes back by itself, from its disk once there is something on it.
times_off() { lab systemctl show -p NRestarts --value erf-test-$vm; }

# Away from the real fleet and the admin's git settings.
printf '[user]\nname = erf\nemail = erf@localhost\n' > "$work/gitconfig"
export GIT_CONFIG_GLOBAL=$work/gitconfig ERF_FLEET=$work/fleet ERF_KEY=$key ERF_UNDO_MINUTES=5
box=$ERF_FLEET/boxes/testbox
at="--target 127.0.0.1:$port"
out=$work/out
nix() { PATH=$PATH:/nix/var/nix/profiles/default/bin command nix "$@"; }
boxes() { local command=$1; shift; "$repo/packages/cli/erf.ts" boxes $command testbox "$@"; }
# What Nix says on the way is only for when it fails.
deploys() { boxes deploy $at > "$out" 2> "$work/deploy.err" || fail "the deploy: $(tail -n 20 "$out" "$work/deploy.err")"; }
its_own() { "$repo/packages/cli/erf.ts" --box testbox $at "$@"; }
ssh_to() { /usr/bin/ssh -F none -i "$key" -p "$port" -o IdentityAgent=none -o IdentitiesOnly=yes -o LogLevel=ERROR "$@"; }
installer() { ssh_to -o UserKnownHostsFile=/dev/null -o StrictHostKeyChecking=no root@127.0.0.1 "$@"; }
root() { ssh_to -o UserKnownHostsFile="$ERF_FLEET/known_hosts" -o HostKeyAlias=testbox.internal admin@127.0.0.1 sudo "$@"; }
# Up to $1 minutes for the box to be up with its apps.
healthy() { for _ in $(seq "$1"); do ! result=$(boxes check $at 2>&1) || return 0; done; fail "$result"; }
edit() { perl -pi -e "$1" "$box/host.nix"; }
add() { edit "s|^  system.stateVersion|  $1\n\$&|"; }

# The platform comes from a private repo that the box cannot read: only what the install copied can satisfy this lock file,
# which names a commit that does not exist. A new one every time: Nix remembers what it saw in a commit.
boxes add --apps jackett --name home-13
if [ -n "$with_skoop" ]; then
  mkdir "$box/apps"; cp -R "$skoop" "$box/apps/"
  jq '.apps.skoop = { enabled: true }' "$box/state.json" > "$work/state.json"; mv "$work/state.json" "$box/state.json"
fi
# For what this script adds to it.
edit 's/^\{$/{ lib, ... }:\n{\n  imports = [ ];/'
# As dev/test-registry.nix does for the other checks: five minutes after each start the box would change itself, and a deploy refuses then.
add 'systemd.timers.erf-updates.enable = false;'
mkdir "$work/erf"
git -C "$repo" ls-files -z | (cd "$repo" && while IFS= read -r -d '' file; do [ ! -e "$file" ] || printf '%s\0' "$file"; done) |
  rsync -a --from0 --files-from=- "$repo/" "$work/erf/"
perl -pi -e "s|github:elsmr/erf|path:$work/erf|" "$box/flake.nix"
nix flake lock "path:$box" 2>/dev/null
perl -pi -e "s|path:$work/erf|github:elsmr/erf|" "$box/flake.nix"
jq --arg rev "$(openssl rand -hex 20)" '.nodes.erf |= (.original = { type: "github", owner: "elsmr", repo: "erf" }
  | .locked = { type: "github", owner: "elsmr", repo: "erf", rev: $rev,
      lastModified: .locked.lastModified, narHash: .locked.narHash })' "$box/flake.lock" > "$work/lock"
mv "$work/lock" "$box/flake.lock"
mkdir "$work/secrets"; echo not-a-real-token > "$work/secrets/x"; echo 'x = "not-a-real-token"' > "$box/note"; git -C "$ERF_FLEET" add -A
! ERF_SECRETS=$work/secrets git -C "$ERF_FLEET" commit -qm secret 2>/dev/null || fail "the fleet repo took a secret"
git -C "$ERF_FLEET" rm -qf --cached "$box/note"; rm "$box/note"
git -C "$ERF_FLEET" commit -qm "lock file"
ok "new"

for _ in $(seq 60); do ! installer true 2>/dev/null || break; sleep 3; done
installer 'mkfs.ext4 -qL Backup /dev/disk/by-id/usb-*backup*:0'
usb=$(installer 'echo /dev/disk/by-id/usb-*backup*:0')
nvme=/dev/disk/by-id/nvme-QEMU_NVMe_Ctrl_erf-test
# asks <disk>...: the confirmation names these disks as erased and no others.
asks() {
  ! echo wrong | boxes install $at > "$out" || fail "installed without confirmation"
  [ "$(grep -A1 ERASES "$out" | grep -o '/dev/disk/.*' | sort)" = "$(printf '%s\n' "$@" | sort)" ] || fail "does not say what gets erased: $(cat "$out")"
}
asks $nvme
[ -z "$(git -C "$ERF_FLEET" status --short)" ] || fail "something from a machine that was not confirmed is in the fleet repo: $(git -C "$ERF_FLEET" status --short)"
grep -q "ERASES QEMU NVMe Ctrl, 107 GB, looks empty" "$out" || fail "does not describe the disk: $(cat "$out")"
fingerprint=$(installer ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub | cut -d' ' -f2)
grep -qF "$fingerprint" "$out" || fail "does not show the installer's key"
grep -qF "$fingerprint" <<<"$(installer cat /dev/vcs1)" || fail "the installer does not show its key on the screen"

# However host.nix says it, and whatever else it has disko do.
cp "$box/host.nix" "$work/host.nix"
edit "s|erf.disk.device = .*|erf.disk = { device = lib.mkForce \"$usb\"; };|"
asks "$usb"
grep -q 'USB, holds ext4 "Backup"' "$out" || fail "does not say what is on the disk: $(cat "$out")"
cp "$work/host.nix" "$box/host.nix"
add "disko.devices.disk.media = { type = \"disk\"; device = \"$usb\"; content = { type = \"gpt\"; partitions = { }; }; };"
asks $nvme "$usb"
cp "$work/host.nix" "$box/host.nix"
edit 's|erf.disk.device = .*|erf.disk.device = "/dev/disk/by-id/nvme-gone";|'
! echo testbox | boxes install $at > "$out" 2>&1 || fail "installed on a disk that is not there"
grep -q "nvme-gone from the configuration is not a disk in this machine" "$out" || fail "wrong refusal: $(cat "$out")"
cp "$work/host.nix" "$box/host.nix"
# Another box that is called home-13 has its sign-in there under its own name.
add 'erf.backup.places.offsite.repository = "sftp://x@example.org/x";'
mkdir "$work/sign-ins"; echo x > "$work/sign-ins/home-13-backup-offsite"
! echo testbox | ERF_SECRETS=$work/sign-ins boxes install $at > "$out" 2>&1 && grep -q "needs a token in .*/testbox-backup-offsite" "$out" || fail "takes another box's sign-in: $(cat "$out")"
cp "$work/host.nix" "$box/host.nix"
edit 's|networking.hostName = .*|networking = { hostName = "home-13"; };|'
! echo testbox | boxes install $at > "$out" 2>&1 && grep -q "would be called home-13 at home" "$out" || fail "installs a box that it can't find afterwards: $(cat "$out")"
cp "$work/host.nix" "$box/host.nix"
[ "$(lab du -k "$on_lab/disk.qcow2" | cut -f1)" -lt 10000 ] || fail "wrote to the disk before confirmation"
# Ctrl-C at the question, from a terminal.
python3 - "$repo/packages/cli/erf.ts" "127.0.0.1:$port" <<'PY' || fail "Ctrl-C does not end the install"
import os, pty, sys
pid, terminal = pty.fork()
if pid == 0:
    os.execv(sys.argv[1], [sys.argv[1], "boxes", "install", "testbox", "--target", sys.argv[2]])
seen = b""
while b"to continue:" not in seen:
    seen += os.read(terminal, 4096)
os.write(terminal, b"\x03")
try:
    while os.read(terminal, 4096): pass
except OSError: pass
sys.exit(os.waitpid(pid, 0)[1] == 0)
PY
[ "$(leftovers)" = "$before" ] || fail "Ctrl-C leaves files behind"
ok "nothing happens without confirmation"

(while [ -e "$work" ] && [ ! -e "$work/done" ]; do
  ! { { [ -n "$with_skoop" ] && grep -rqsF -f "$token" "$tmp"/erf-install-*; } || grep -rqs "OPENSSH PRIVATE" "$tmp"/erf-install-*; } || touch "$work/leaked"; sleep 2
done) &
mkdir "$work/wifi"; echo "wifi password 13" > "$work/wifi/wifi-Home 13"; [ -z "$with_skoop" ] || cp "$token" "$work/wifi/skoop"; chmod 600 "$work/wifi/"*
# This computer goes away once it runs: with Ctrl-C, from a terminal. Then it comes back, and finds it still going.
TZ=Europe/Stockholm ERF_SECRETS=$work/wifi python3 - "$repo/packages/cli/erf.ts" "127.0.0.1:$port" > "$work/install.log" 2>&1 <<'PY' || { touch "$work/done"; tail -n 20 "$work/install.log"; fail "Ctrl-C does not end the watching"; }
import os, pty, sys, time
pid, terminal = pty.fork()
if pid == 0:
    os.execv(sys.argv[1], [sys.argv[1], "boxes", "install", "testbox", "--target", sys.argv[2], "--wifi", "Home 13"])
seen = b""
while b"to continue:" not in seen: seen += os.read(terminal, 4096)
os.write(terminal, b"testbox\n")
while b"now installs itself" not in seen: seen += os.read(terminal, 4096)
end = time.time() + 20
while time.time() < end: seen += os.read(terminal, 4096)
if os.waitpid(pid, os.WNOHANG)[0]: sys.exit(seen.decode(errors="replace") + "\nerf install ended by itself")
os.write(terminal, b"\x03")
end = time.time() + 15
try:
    while time.time() < end and (more := os.read(terminal, 4096)): seen += more
except OSError: pass
print(seen.decode(errors="replace"))
# It lets go of the terminal a moment before it has ended.
ended = 0
while not ended and time.time() < end:
    time.sleep(0.1)
    ended = os.waitpid(pid, os.WNOHANG)[0]
sys.exit(ended != pid)
PY
[ "$(installer systemctl is-active erf-install)" = active ] || fail "the install stopped with this computer"
# Any machine can say that it is installing this box. Only the one that was confirmed gets its keys into the fleet.
cp "$ERF_FLEET/known_hosts" "$work/known_hosts"
other=$(ssh-keygen -q -t ed25519 -N '' -f "$work/other" && cut -d' ' -f1,2 "$work/other.pub")
unchanged() { cmp -s "$work/tried" "$ERF_FLEET/known_hosts" || fail "$1 changed the fleet's keys"; }
grep -v '^testbox.installing' "$work/known_hosts" > "$work/tried"; echo "testbox.installing $other" >> "$work/tried"; cp "$work/tried" "$ERF_FLEET/known_hosts"
! echo testbox | boxes install $at > "$out" 2>&1 && grep -q "is not the one you confirmed" "$out" || fail "watches a machine with another key: $(cat "$out")"
unchanged "a machine with another key"
grep -v '^testbox.installing' "$work/known_hosts" > "$work/tried"; cp "$work/tried" "$ERF_FLEET/known_hosts"
! echo wrong | boxes install $at > "$out" 2>&1 && grep -qF "$fingerprint" "$out" || fail "watches a machine nobody confirmed: $(cat "$out")"
unchanged "a machine nobody confirmed"
sed "s|^testbox.local,.*|testbox.local,testbox.internal $other|" "$work/known_hosts" > "$work/tried"; cp "$work/tried" "$ERF_FLEET/known_hosts"
! boxes install $at < /dev/null > "$out" 2>&1 && grep -q "gives another key for testbox" "$out" || fail "takes a new key for the box: $(cat "$out")"
unchanged "a new key for the box"
cp "$work/known_hosts" "$ERF_FLEET/known_hosts"
boxes install $at < /dev/null > "$work/again.log" 2>&1 || { touch "$work/done"; grep -m 3 -A 12 "^error" "$work/again.log" || true; tail -n 5 "$work/again.log"; fail "the install failed"; }
! grep -q installing "$ERF_FLEET/known_hosts" || fail "the installer's key is still in the fleet repo"
grep -q "is installing testbox already" "$work/again.log" || fail "started over instead of looking at what was going on"
grep -q "connect a phone to home-13-setup, password [0-9A-Z]*-[0-9A-Z]*$" "$work/again.log" || fail "no text for a sticker"
touch "$work/done"
[ ! -e "$work/leaked" ] || fail "secrets were copied to a temporary directory"
[ "$(leftovers)" = "$before" ] || fail "temporary files left behind"
rm -r "$work/wifi"
! grep -q "wifi password" "$work/install.log" "$work/again.log" || fail "the install shows the Wi-Fi password"
for _ in $(seq 100); do [ "$(times_off)" = 0 ] || break; sleep 1; done
[ "$(times_off)" = 1 ] || fail "the machine does not turn itself off"
ok "installed"

healthy 20
# Waits for a Wi-Fi card, which this machine does not have.
[ "$(root cat /var/lib/erf/first-wifi.json | jq -r .name)" = "Home 13" ] || fail "the box did not get the Wi-Fi network"
[ "$(root stat -c %a /etc/wpa_supplicant)$(root stat -c %a /var/lib/erf/first-wifi.json)" = 700600 ] || fail "everyone on the box can read the Wi-Fi password"
! grep -rq "wifi password" "$ERF_FLEET" || fail "the Wi-Fi password ended up in the fleet repo"
[ "$(root hostname)" = home-13 ] || fail "wrong machine"
[ "$(root readlink /etc/localtime)" = /etc/zoneinfo/Europe/Stockholm ] || fail "the box does not have the time zone of this computer: $(root date)"
root findmnt -no FSTYPE /data | grep -qx btrfs || fail "/data is not set up"
[ "$(root stat -c %U:%a /var/lib/erf/secrets /etc/ssh/ssh_host_ed25519_key ${with_skoop:+/var/lib/erf/secrets/skoop} | paste -sd' ' -)" = "root:700 root:600${with_skoop:+ root:600}" ] || fail "secrets are readable"
[ -z "$with_skoop" ] || root cat /var/lib/erf/secrets/skoop | cmp -s - "$token" || fail "the token did not arrive"
[ "$(root stat -c %a / /etc /var/lib /var/lib/erf | sort -u)" = 755 ] || fail "wrong modes on the root filesystem"
[ -z "$with_skoop" ] || ! grep -rqF -f "$token" "$ERF_FLEET" || fail "the token ended up in the fleet repo"
! grep -rq "PRIVATE KEY-----" "$ERF_FLEET/boxes" "$ERF_FLEET/known_hosts" || fail "a key ended up in the fleet repo"
[ -z "$(git -C "$ERF_FLEET" status --short)" ] || fail "the install left the fleet repo dirty"
ssh-keygen -F testbox.local -f "$ERF_FLEET/known_hosts" >/dev/null || fail "the host key is not known as testbox.local"
! boxes install $at < /dev/null 2>/dev/null || fail "would reinstall a running box"
# As if this were the box of another home, that has the same name there.
commit=$(git -C "$ERF_FLEET" rev-parse HEAD)
perl -pi -e "s|^testbox.local,.*|testbox.local,testbox.internal $other|" "$ERF_FLEET/known_hosts"
for command in check pull deploy restore handover; do
  ! echo testbox | boxes $command $at > "$out" 2>&1 && grep -q "127.0.0.1 is not testbox" "$out" || fail "$command goes to another box: $(cat "$out")"
done
! its_own claim-code > "$out" 2>&1 && grep -q "127.0.0.1 is not testbox" "$out" || fail "the box's own commands go to another box: $(cat "$out")"
git -C "$ERF_FLEET" diff --quiet "$commit" -- boxes || fail "another box changed the fleet"
git -C "$ERF_FLEET" reset -q --hard "$commit"
ok "first boot, jackett${with_skoop:+ and skoop} up"

# What a user's browser does, from outside the box.
dashboard=http://127.0.0.1:$((port + 1))
app() { curl -sf -b "$work/cookies" $dashboard/api/apps | jq -r ".apps.$1 | $2"; }
post() { curl -sf -o /dev/null -b "$work/cookies" -c "$work/cookies" -d "$2" -H "Origin: $dashboard" -H "X-Erf: 1" -H "Content-Type: application/json" $dashboard/api/$1; }
# act <app> <action>: prints why it failed, if it did.
act() {
  post apps/$1/$2 '{}' || fail "the dashboard refused to $2 $1"
  for _ in $(seq 300); do [ "$(app $1 '.busy == null')" != true ] || break; sleep 1; done
  app $1 '.failure // empty'
}
succeeds() { result=$(act $1 $2); [ -z "$result" ] || fail "$2 $1: $result"; }
opens() { curl -sf -m 10 --retry 10 --retry-all-errors --retry-delay 2 -o /dev/null http://127.0.0.1:$1; }
curl -sf $dashboard/ | grep -q "<html" || fail "no dashboard"
sign_in() { post codes/use "{\"code\":\"$(grep -m 1 -owE '[0-9A-Z]{4,5}-[0-9A-Z]{4,5}' "$1")\",\"password\":\"correct horse battery\",\"name\":\"Check\",\"device\":\"check\"}"; }
its_own claim-code > "$out"; sign_in "$out" || fail "the code from erf claim-code --box testbox does not work"
opens $((port + 2)) || fail "jackett does not open"
[ -z "$with_skoop" ] || opens $((port + 3)) || fail "skoop does not open"
succeeds jackett remove
[ "$(app jackett .enabled)" = false ] || fail "jackett is still installed"
! curl -sf -m 5 -o /dev/null http://127.0.0.1:$((port + 2)) || fail "jackett still opens after it was removed"
root iptables -I OUTPUT -p tcp --dport 443 -j REJECT
result=$(act jackett install)
root iptables -D OUTPUT -p tcp --dport 443 -j REJECT
[[ $result == *"couldn't download the app"* ]] || fail "installing without internet says: $result"
[ "$(app jackett .enabled)" = false ] || fail "the failed install was not undone"
[ "$(root git -C /etc/nixos show HEAD:state.json | jq .apps.jackett.enabled)" = false ] || fail "the box still wants the app that failed"
[ -z "$with_skoop" ] || [ "$(app skoop .healthy)" = true ] || fail "the failed install took skoop down"
succeeds jackett install
[ "$(app jackett '.enabled and .running and .healthy')" = true ] || fail "jackett is installed but not healthy"
opens $((port + 2)) || fail "jackett does not open after installing it"
succeeds jackett stop
succeeds jackett start
succeeds jackett remove
boxes pull $at
[ "$(jq .apps.jackett.enabled "$box/state.json")" = false ] || fail "pull did not bring the box's state"
succeeds jackett install
ok "the dashboard removes, installs, stops and starts an app; a failed install is undone; pull"

add 'environment.etc.check-13.text = "deployed";'
edit 's|^  imports = \[|$& ./media.nix|'
echo '{ environment.etc.check-13-media.text = "one"; }' > "$box/media.nix"
deploys
[ "$(root cat /etc/check-13 /etc/check-13-media)" = deployedone ] || fail "deploy did not change the box"
[ "$(jq .apps.jackett.enabled "$box/state.json")" = true ] || fail "deploy went by an old state"
root git -C /etc/nixos log -1 --format=%s | grep -qx "box: deploy" || fail "the box did not record the deploy"

# settled: what runs is what boots.
settled() {
  root bash -s <<<'[ $(realpath /run/current-system) = $(realpath /nix/var/nix/profiles/system) ]' || fail "the box runs something else than it boots"
  ! root systemctl is-active -q erf-deploy-undo.timer || fail "the undo is still pending"
}
settled
# The same deploy takes a file away again and meets an app change: that one wins.
edit 's| ./media.nix||; s|= "deployed"|= "raced"|'; rm "$box/media.nix"
root bash -s <<'BOX'
cat > /run/race <<'RACE'
PATH=/run/current-system/sw/bin
until systemctl is-active -q erf-deploy-undo.timer; do sleep 0.1; done
git -C /etc/nixos -c user.name=x -c user.email=x commit -q --allow-empty -m race
RACE
systemd-run -q --collect /run/current-system/sw/bin/bash /run/race
BOX
! boxes deploy $at > "$out" 2>&1 || fail "kept a deploy over an app change"
grep -q "an app was changed on the box" "$out" || fail "wrong reason: $(cat "$out")"
[ "$(root cat /etc/check-13)" = deployed ] || fail "the deploy that was not kept still runs"
settled
deploys
[ "$(root cat /etc/check-13)" = raced ] || fail "deploying again after an app change did not work"
! root test -e /etc/nixos/media.nix -o -e /etc/check-13-media || fail "deploy left a deleted file on the box"
settled

# Both sides change things: what was changed on the box stays, the admin's changes come on top.
from_box() { git -C "$ERF_FLEET" show "HEAD:boxes/testbox/$1"; }
on_box() { root bash -s; }
in_step() { [ "$(from_box .pulled)" = "$(root git -C /etc/nixos rev-parse HEAD)" ] && [ -z "$(git -C "$ERF_FLEET" status --short)" ] || fail "the fleet repo is not in step with the box"; }
in_step
succeeds jackett stop
on_box <<<'cd /etc/nixos; echo from the box > note.txt; git add note.txt; git -c user.name=x -c user.email=x commit -qm "a file the box made"'
edit 's|= "raced"|= "together"|'
echo '{ "version": 1, "apps": {} }' > "$box/state.json"
deploys
grep -q "on the box, .*: a file the box made" "$out" || fail "deploy does not say what had changed on the box: $(cat "$out")"
[ "$(root cat /etc/check-13)" = together ] || fail "the admin's change is not on the box"
[ "$(root cat /etc/nixos/note.txt)" = "from the box" ] && [ "$(from_box note.txt)" = "from the box" ] || fail "the box's file got lost"
[ "$(from_box state.json | jq .apps.jackett.enabled)" = true ] && [ "$(app jackett .running)" = false ] || fail "deploy went over the box's apps"
settled; in_step
# The same line: nothing happens to the box until the admin chose.
on_box <<<'cd /etc/nixos; sed -i "s/= \"together\"/= \"box\"/" host.nix; git -c user.name=x -c user.email=x commit -qam "the same line"'
edit 's|= "together"|= "fleet"|'
! boxes deploy $at > "$out" 2>&1 || fail "deployed over a change on the box"
grep -q "both changed host.nix" "$out" && grep -q '^<<<<<<<' "$box/host.nix" || fail "does not let the admin choose: $(cat "$out")"
[ "$(root cat /etc/check-13)" = together ] || fail "a conflict changed the box"
! boxes deploy $at > "$out" 2>&1 || fail "deployed conflict marks"
grep -q "still has both versions" "$out" || fail "wrong refusal: $(cat "$out")"
perl -0pi -e 's/<<<<<<<.*?\n(.*?)=======\n.*?>>>>>>>.*?\n/$1/s' "$box/host.nix"
git -C "$ERF_FLEET" commit -qam "chose the fleet's"
deploys
[ "$(root cat /etc/check-13)" = fleet ] || fail "the admin's choice is not on the box"
settled; in_step
on_box <<<'cd /etc/nixos; git rm -q note.txt; git -c user.name=x -c user.email=x commit -qm "file gone"'
boxes pull $at > /dev/null
! [ -e "$box/note.txt" ] || fail "pull keeps a file the box removed"
in_step
# A box from before this was written down: from its install on, so changes next to earlier ones would count as a conflict.
git -C "$ERF_FLEET" rm -q "$box/.pulled"; edit 's/^\{ lib/# mine\n$&/'; git -C "$ERF_FLEET" commit -qam "as it was before"
boxes pull $at > /dev/null
in_step; grep -q "^# mine" "$box/host.nix" || fail "pull lost the admin's change"
edit 's|= "fleet"|= "raced"|'; boxes deploy $at > /dev/null 2>&1
succeeds jackett start
ok "deploy; an app change during a deploy wins; the box's changes come along"

add 'services.openssh.enable = lib.mkForce false;'
! boxes deploy $at > "$out" 2>&1 || fail "a deploy that cuts the box off counts as a success"
grep -q "no SSH.*Back on the previous configuration" "$out" || fail "wrong outcome: $(cat "$out")"
settled
ok "a deploy that cuts the box off undoes itself"

lab systemctl kill -s KILL erf-test-$vm
sleep 20; healthy 5
[ "$(root cat /etc/check-13)" = raced ] || fail "the box lost the previous deploy"
ok "power cut"

# What people leave on a box, each with this in its name or in it.
mark=mark$(openssl rand -hex 6)
# It cut the box off, above.
edit '$_ = "" if /openssh.enable/; s|= "raced"|= "used"|'
add 'erf.apps.jackett.secrets.CHECK = "\\\${hex:32}";'
usb=$(root lsblk -dno UUID /dev/disk/by-label/Backup)
root cat /etc/nixos/state.json | jq --arg name "$mark" --arg disk "$usb" '.backup.places[$name] = { disk: $disk } | .apps.jackett.backup = { ".": true }' > "$work/state.json"
root tee /etc/nixos/state.json < "$work/state.json" > /dev/null
on_box <<<'cd /etc/nixos; git -c user.name=x -c user.email=x commit -qam "a place for backups"'
deploys
root systemctl start erf-backup.service
root erf-backup status > "$out" || fail "no backup to hand over: $(cat "$out")"
on_box <<BOX
set -e
mark=$mark
erf people add \$mark > /dev/null
echo \$mark > /var/lib/erf/secrets/home-13-backup-\$mark
printf 'network={\n ssid="%s"\n psk="%s-password"\n}\n' \$mark \$mark | tee -a /etc/wpa_supplicant/imperative.conf > /etc/wpa_supplicant/imperative.conf.tmp
echo \$mark > /var/lib/dhcpcd/wlan0-\$mark.lease
for home in /root /home/admin; do echo "ssh \$mark" >> \$home/.bash_history; done
echo \$mark | tee /tmp/\$mark /var/tmp/\$mark /data/apps/jackett/config/\$mark /data/realms/jackett/\$mark > /dev/null
echo \$mark | systemd-cat
mkdir -p /nix/var/nix/profiles/system-profiles
nix-env -p /nix/var/nix/profiles/system-profiles/before-update --set \$(realpath /run/current-system)
systemd-run -q --wait -p LogNamespace=erf-names echo \$mark
btrfs -q subvolume create /data/apps/jackett/config/own
mkdir -p /data/.backup/replaced
btrfs -q subvolume snapshot -r /data/apps/jackett /data/.backup/replaced/jackett-1
sync
BOX
# Not a short one, such as the account name admin: that is in every image.
{ echo "$mark"; root cat /var/lib/erf/secrets/recovery-code /var/lib/erf/setup-code; root cat /var/lib/erf/secrets/apps/jackett.env | cut -d= -f2; root git -C /etc/nixos rev-parse HEAD; } | grep ...... > "$work/marks"
[ "$(wc -l < "$work/marks")" -eq 7 ] || fail "nothing to look for: $(cat "$work/marks")"
# Where any of these is on the box. They go in by stdin, as sudo writes its arguments to the log.
left() {
  on_box <<BOX
cd /
marks=\$(cat <<'MARKS'
$(cat "$work/marks")
MARKS
)
places=\$(ls | grep -vxE 'proc|sys|dev')
grep -rlaF -D skip -e "\$marks" \$places 2>/dev/null
find \$places -name "*$mark*" 2>/dev/null
BOX
}
[ "$(left | wc -l)" -gt 20 ] || fail "does not find what is there: $(left)"

! echo wrong | boxes handover $at || fail "wiped without confirmation"
root test -e /data/apps/jackett/config/$mark || fail "wiped without confirmation"
edit 's|^  system.stateVersion|  erf.backup.places.mine.disk = "0000";\n$&|'
git -C "$ERF_FLEET" commit -qam "a place in host.nix"; deploys
! echo testbox | boxes handover $at > "$out" 2>&1 && grep -q "erf.backup.places" "$out" || fail "hands over a box with the admin's backup place: $(cat "$out")"
root test -e /data/apps/jackett/config/$mark || fail "wiped before it was sure"
edit '$_ = "" if /places.mine/'; git -C "$ERF_FLEET" commit -qam "and gone"; deploys

# An app that takes its time to stop and saves something at the end. And when the apps' data is gone, so is the power.
root bash -s <<'BOX'
mkdir -p /run/systemd/system/user@39117.service.d
cat > /run/late <<'LATE'
PATH=/run/current-system/sw/bin
sleep 10; mkdir -p /data/apps/jackett; touch /data/apps/jackett/late /run/late-done
LATE
printf '[Service]\nExecStopPost=+/run/current-system/sw/bin/bash /run/late\n' > /run/systemd/system/user@39117.service.d/check.conf
systemctl daemon-reload
cat > /run/cut <<'CUT'
PATH=/run/current-system/sw/bin
until [ -e /run/late-done ] && [ ! -e /data/apps/jackett ]; do sleep 0.02; done
echo b > /proc/sysrq-trigger
CUT
systemd-run -q --collect --unit=cut /run/current-system/sw/bin/bash /run/cut
BOX
! echo testbox | boxes handover $at > "$out" 2>&1 || fail "handover did not wait for the app to stop, or does not notice a power cut"
grep -q "run it again" "$out" || fail "wrong reason: $(cat "$out")"
[ "$(root cat /var/lib/erf/handover)" = started ] || fail "the power cut was not halfway: $(cat "$out")"
# As if it stopped later, at an app that did not come up, and someone went in to solve that.
for _ in $(seq 60); do ! root erf people add "$mark-later" > /dev/null 2>&1 || break; sleep 2; done
root erf people | grep "$mark-later" > /dev/null || fail "nobody came in between the two"
echo erased | root tee /var/lib/erf/handover > /dev/null
echo testbox | boxes handover $at > "$out"
grep -q "^Done: testbox" "$out" || fail "does not say that it is done: $(cat "$out")"

found=$(left)
[ -z "$found" ] || fail "handover left something behind: $found"
[ "$(root git -C /etc/nixos rev-list --all --count)" = 1 ] || fail "handover kept the history"
[ "$(root cat /etc/erf/backup.json | jq -c .places)" = '{}' ] || fail "handover kept the backup place"
[ "$(root bash -c "'ls -d /nix/var/nix/profiles/system-*-link | wc -l'")" = 1 ] || fail "handover kept older systems"
! root test -e /nix/var/nix/profiles/system-profiles || fail "handover kept the system from before an update"
! root test -e /var/lib/erf/handover || fail "handover did not finish"
root cat /var/lib/erf/secrets/apps/jackett.env | grep -q ^CHECK= || fail "jackett has no new password"
root test -e /data/apps/jackett/config/Jackett || fail "jackett did not start over"
[ -z "$with_skoop" ] || root test -e /data/apps/skoop/config/config.toml || fail "skoop did not start over"
grep -q "^  home-13.local$" "$out" && grep -qF "home-13-setup, password $(root cat /var/lib/erf/setup-code)" "$out" || fail "no text for a new sticker: $(cat "$out")"
[ -z "$with_skoop" ] || grep -q "secrets/skoop" "$out" || fail "does not say that skoop's sign-in stays: $(cat "$out")"
in_step; settled; healthy 5
! app jackett .enabled 2>/dev/null || fail "someone from before the handover is still signed in"
sign_in "$out" || fail "the code from the handover does not work"
ok "handover, with a power cut halfway"

# Last, as what runs from here on is not this worktree.
# That erf may not know how a password is written here.
edit '$_ = "" if /secrets.CHECK/'
version=${VERSION:-master} old_lock=$(git -C "$ERF_FLEET" rev-parse HEAD)
before=$(root cat /etc/nixos/flake.lock | jq -r .nodes.erf.locked.rev)
boxes deploy $at --version "$version"
after=$(root cat /etc/nixos/flake.lock | jq -r .nodes.erf.locked.rev)
[ "$after" != "$before" ] && [ "$after" = "$(git -C "$repo" ls-remote https://github.com/elsmr/erf.git "refs/heads/$version" | cut -f1)" ] || fail "asked for $version, and got $after"
settled; in_step; healthy 5
# Not back by itself: neither with the next deploy nor with an old lock in the fleet repo.
git -C "$ERF_FLEET" show "$old_lock:boxes/testbox/flake.lock" > "$box/flake.lock"; add 'environment.etc.check-13-last.text = "x";'
boxes deploy $at
[ "$(root cat /etc/nixos/flake.lock | jq -r .nodes.erf.locked.rev)" = "$after" ] && root test -e /etc/check-13-last || fail "a deploy changed which erf the box has"
ok "another version of erf, only when asked"
[ -n "$with_skoop" ] && echo PASS || echo "PASS, without skoop"
