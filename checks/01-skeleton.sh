#!/usr/bin/env bash
# Bootstraps the Lima dev box (`erf`) from templates/box, switches to it and checks the skeleton.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)

limactl shell --workdir / erf -- sudo bash -euo pipefail -c "
git() { command git -C /etc/nixos -c user.name=erf -c user.email=erf@localhost \"\$@\"; }

[ -e /dev/disk/by-label/erf-data ] || [ -n \"\$(blkid -o value -s TYPE /dev/vdb)\" ] || { mkfs.ext4 -q -L erf-data -O quota,project /dev/vdb; udevadm settle; }

# path: on the live repo would copy .git (its fsmonitor socket breaks nix), .scratch and build output.
# Not -a: chmod on a symlink fails here (rsync exit 23).
rsync -rlt --delete --exclude .git --exclude .scratch --filter=':- .gitignore' $repo/ /var/lib/erf-src/

if [ ! -d /etc/nixos/.git ]; then
  cp $repo/templates/box/flake.nix $repo/templates/box/state.json /etc/nixos/
  sed -i 's|github:elsmr/erf|path:/var/lib/erf-src|' /etc/nixos/flake.nix
  git init -q && git add -A && git commit -qm 'box: bootstrap'
fi

cp $repo/dev/lima-host.nix /etc/nixos/host.nix
cd /etc/nixos
nix flake update erf 2>&1 | tail -n 2
git add -A && { git diff --cached --quiet || git commit -qm 'box: update erf'; }
# The first switch replaces the image's GRUB, whose kernels would leave no room for a second one on the small ESP.
install=\$([ -d /boot/loader/entries ] || echo --install-bootloader)
nixos-rebuild switch \$install --flake /etc/nixos#box 2>&1 | tail -n 5
[ -z \"\$install\" ] || rm -rf /boot/grub /boot/kernels

findmnt -no FSTYPE,OPTIONS /data | grep -q '^ext4 .*prjquota' || { echo 'FAIL: /data is not ext4 with prjquota'; exit 1; }
findmnt -T $repo -t virtiofs >/dev/null || { echo 'FAIL: repo mount lost on switch'; exit 1; }
test -d /data/apps || { echo 'FAIL: /data/apps missing'; exit 1; }
curl -sf --retry 5 --retry-connrefused localhost/apps.json | grep -q '\"version\": *1' || { echo 'FAIL: dashboard did not serve apps.json'; exit 1; }
echo PASS
"
