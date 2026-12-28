# Installs a box on the machine that runs this, from /run/erf-install: box/ (its repo), tokens/, first-wifi.json and
# help-key. `erf install` puts them there, has the box's keys made, then starts the rest as a service, so that it goes on
# and finishes when the computer that runs it goes away. The screen shows `status`.
# /run is in memory: tokens and keys are only written to the box's own disk.
set -euo pipefail
what=$1
name=$2
export NIX_CONFIG="extra-experimental-features = nix-command flakes"
cd /run/erf-install

if [ "$what" = keys ]; then
  umask 077
  # Made here, so that the secret half never exists anywhere else.
  ssh-keygen -q -t ed25519 -N "" -C "$name" -f host-key
  # For its own Wi-Fi network, when it is on no other (server/wifi-service.ts), and for the sticker.
  letters=$(head -c 1000 /dev/urandom | tr -dc 23456789ABCDEFGHJKMNPQRSTVWXYZ)
  echo "${letters:0:5}-${letters:5:5}" > setup-code
  echo "$name" > name
  exit
fi

home=$3
source="git+file://$PWD/box#nixosConfigurations.box.config.system.build"
steps=5
step=0

say() { printf '%s\n' "$@" > status.new; mv status.new status; }
next() { step=$((step + 1)); doing=$1; echo "step $step of $steps: $doing"; say "Installing $name: step $step of $steps" "$doing" "" "Leave the machine on."; }
failed() {
  [ ! -e outcome ] || return 0
  say "Installing $name did not work. It stopped at $doing." "" "On your computer, run erf install again."
  echo "it stopped at $doing" > outcome
}
progress=
trap '[ -z "$progress" ] || kill "$progress" 2>/dev/null || true; failed' EXIT

next "preparing the disk"
disko=$(nix build --no-link --print-out-paths "$source.diskoScript")
umount -R /mnt 2>/dev/null || true
"$disko"
mountpoint -q /mnt

next "finding out what to download"
# The platform is what `erf install` sent, and satisfies the lock file.
nix copy --no-check-sigs --to /mnt "$(cat platform)"
# Only for the screen; whatever is wrong shows in the next step.
size=$(nix build --store /mnt --dry-run "$source.toplevel" 2>&1 | sed -n 's/.*, \([0-9.]* .iB\) unpacked.*/\1/p' | head -n 1) || true

next "downloading and building"
used() { df --output=used -B 1M /mnt | tail -n 1; }
start=$(used)
(while sleep 5; do say "Installing $name: step $step of $steps" "$doing: $(($(used) - start)) MiB, about ${size:-?} to do" "" "Leave the machine on."; done) &
progress=$!
system=$(nix build --store /mnt --no-link --print-out-paths "$source.toplevel")
kill $progress

next "making it start by itself"
mkdir -p /mnt/etc
cp -r box /mnt/etc/nixos
chown -R root:root /mnt/etc/nixos
nixos-install --no-root-passwd --no-channel-copy --system "$system"

next "giving it its keys"
cd /mnt
install -d -m 755 etc/ssh var/lib/erf
install -d -m 700 var/lib/erf/secrets
rm -f etc/ssh/ssh_host_*
install -m 600 /run/erf-install/host-key etc/ssh/ssh_host_ed25519_key
install -m 644 /run/erf-install/host-key.pub etc/ssh/ssh_host_ed25519_key.pub
cp -r /run/erf-install/tokens/. var/lib/erf/secrets/
chmod -R u=rwX,go= var/lib/erf/secrets
install -m 600 /run/erf-install/setup-code var/lib/erf/setup-code
[ ! -e /run/erf-install/first-wifi.json ] || install -m 600 /run/erf-install/first-wifi.json var/lib/erf/first-wifi.json
# The key works once, for this, and stays in memory: the box keeps one that only says which box it is.
if [ -e /run/erf-install/help-key ]; then
  nixos-enter --root /mnt --silent -c "erf-help join" < /run/erf-install/help-key ||
    echo "note: the box is not prepared for help from outside. After this: erf-help join on the box, with a new key"
fi
sync
cd /run/erf-install
rm -rf tokens first-wifi.json help-key host-key
say "Done. $name is installed." "" "1. This machine turns itself off within a minute." "2. Take the USB stick out." "3. Turn it on, and open http://$home.local after a minute."
echo "done" > outcome
# Off, not a restart: with the stick still in, many machines would start the installer again. The minute is for `erf
# install`, to see that it is done.
sleep 60
systemctl --no-block poweroff
