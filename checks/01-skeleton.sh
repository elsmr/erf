#!/usr/bin/env bash
# Bootstraps the Lima dev box (`erf`) from templates/box, switches to it and checks the skeleton.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)

# The skoop input is private and the box has no GitHub credentials (nor does the branch need to be pushed):
# put the locked rev's source into the store at the path its narHash names, as an installing laptop would.
# Nix then uses it without fetching. GitHub serves `git archive` of the rev, so the hashes should agree (unverified until pushed).
skoop_repo=${SKOOP_REPO:-$HOME/projects/github/elsmr/skoop}
read -r skoop_rev skoop_hash < <(jq -r '.nodes.skoop.locked | "\(.rev) \(.narHash)"' "$repo/flake.lock")
git -C "$skoop_repo" archive "$skoop_rev" | limactl shell --workdir / erf -- sudo bash -euo pipefail -c "
d=\$(mktemp -d); trap 'rm -rf \$d' EXIT; mkdir \$d/source; tar -xf - -C \$d/source
[ \"\$(nix hash path \$d/source)\" = $skoop_hash ] || { echo 'FAIL: skoop $skoop_rev does not match flake.lock narHash'; exit 1; }
nix store add --name source \$d/source >/dev/null
"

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
nixos-rebuild switch --flake /etc/nixos#box 2>&1 | tail -n 5

findmnt -no FSTYPE,OPTIONS /data | grep -q '^ext4 .*prjquota' || { echo 'FAIL: /data is not ext4 with prjquota'; exit 1; }
findmnt -T $repo -t virtiofs >/dev/null || { echo 'FAIL: repo mount lost on switch'; exit 1; }
test -d /data/apps || { echo 'FAIL: /data/apps missing'; exit 1; }
curl -sf --retry 5 --retry-connrefused localhost/apps.json | grep -q '\"version\": *1' || { echo 'FAIL: dashboard did not serve apps.json'; exit 1; }
echo PASS
"
