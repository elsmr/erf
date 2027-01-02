#!/usr/bin/env bash
# Bootstraps the test box from templates/box, switches to it and checks the skeleton.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/checks/target.sh"

sync_source
# Lima is no machine that erf installs on, so it needs a flake of its own; the others have the one of a real box.
flake_dir=$([[ $target != lima:* ]] || echo '?dir=dev')
# Mounted at its path on the Mac; only Lima has it.
mount=$([[ $target != lima:* ]] || dirname "$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir)")

on_box bash -euo pipefail -c "
git() { command git -C /etc/nixos -c user.name=erf -c user.email=erf@localhost \"\$@\"; }

# Of a check that stopped halfway; see impatient in target.sh.
rm -f /run/systemd/system/*.service.d/patience.conf; systemctl daemon-reload

# Only Lima has a disk of its own for the data, perhaps still from before realms.
if [ -e /dev/vdb ] && ! blkid -t TYPE=btrfs /dev/vdb >/dev/null; then
  systemctl stop 'erf-app-*.target' erf-app.slice || true
  ! mountpoint -q /data || umount /data
  \$(nix build --no-link --print-out-paths nixpkgs#btrfs-progs.out)/bin/mkfs.btrfs -qf -L erf-data -O squota /dev/vdb; udevadm settle
fi

if [ ! -d /etc/nixos/.git ]; then
  mkdir -p /etc/nixos; cp /var/lib/erf-src/templates/box/state.json /etc/nixos/
  git init -q && git add -A && git commit -qm 'box: bootstrap'
  # It failed at boot, without a repo. A switch while it waits for its next try counts as failed.
  systemctl stop erf-apply
fi

sed 's|github:elsmr/erf|path:/var/lib/erf-src$flake_dir|' /var/lib/erf-src/templates/box/flake.nix > /etc/nixos/flake.nix
# The one that image() in target.sh put on the box itself: lscr.io sometimes takes for ever. Not when the catalog has another by now.
jackett=/var/lib/erf-src/apps/jackett/compose.yml check=/var/lib/erf-check
if [ -s \$check/jackett ] && grep -q \"lscr.io/[^@]*@\$(cat \$check/jackett)\" \$jackett; then
  cp \$jackett \$check/jackett.yml; sed -i 's|lscr.io/[^@]*@|localhost:5999/check/jackett@|' \$jackett
else
  rm -f \$check/jackett.yml
fi
cp /var/lib/erf-src/$host_config /etc/nixos/host.nix; cp /var/lib/erf-src/dev/test-registry.nix /etc/nixos/
cd /etc/nixos
# Nix only sees what git knows.
git add -A
nix flake update erf 2>&1 | tail -n 2
git add -A && { git diff --cached --quiet || git commit -qm 'box: update erf'; }
# The first switch replaces the image's GRUB, whose kernels would leave no room for a second one on the small ESP.
install=\$([ -d /boot/loader/entries ] || echo --install-bootloader)
nixos-rebuild switch \$install --flake /etc/nixos#box > /tmp/switch.log 2>&1 || { tail -n 60 /tmp/switch.log; exit 1; }
tail -n 5 /tmp/switch.log
[ -z \"\$install\" ] || rm -rf /boot/grub /boot/kernels

findmnt -no FSTYPE /data | grep -qx btrfs || { echo 'FAIL: /data is not btrfs'; exit 1; }
[ -z \"$mount\" ] || findmnt -T $mount -t virtiofs >/dev/null || { echo 'FAIL: repo mount lost on switch'; exit 1; }
! systemctl is-active -q erf-updates.timer || { echo 'FAIL: this box changes itself during a check, see dev/test-registry.nix'; exit 1; }
test -d /data/apps || { echo 'FAIL: /data/apps missing'; exit 1; }
curl -sf --retry 5 --retry-all-errors --unix-socket /run/erf-dashboard/admin.sock localhost/api/apps | grep -q '\"version\": *1' || { echo 'FAIL: dashboard did not serve /api/apps'; exit 1; }
echo PASS
"
