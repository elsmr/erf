#!/usr/bin/env bash
# Rehearses a box's life with the CLI: installer, new, install, first boot, pull, deploy, a deploy that cuts the box off,
# handover. The machine is a QEMU VM on the Mac (ARM, so at full speed); the CLI runs in the Lima box, which has Nix.
# Real x86 hardware, <box>.local on a real network and the private repo's sign-in are not covered.
# KEEP=1 leaves the machine running. ISO=<file> keeps the installer and its throwaway key there for the next run.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
work=${TMPDIR:-/tmp}/erf-check-13
port=2213
fail() { echo "FAIL: $1"; exit 1; }
vm() { limactl shell --workdir / erf -- bash -c "$(cat)"; }

"$repo/checks/01-skeleton.sh" | tail -n 1

monitor() { echo "$1" | nc -U "$work/monitor" >/dev/null; }
cleanup() {
  monitor quit 2>/dev/null || true
  rm -rf "$work"
  vm <<<'rm -rf /var/tmp/erf-13'
}
[ -n "${KEEP:-}" ] || trap cleanup EXIT
cleanup
mkdir -p "$work"
share=$(brew --prefix)/share/qemu
iso=${ISO:-$work/installer.iso}
if [ ! -e "$iso" ]; then
  rm -f "$iso.key" "$iso.key.pub"; ssh-keygen -q -t ed25519 -N '' -f "$iso.key"
  ERF_KEY=$iso.key "$repo/cli/erf.ts" iso --system aarch64-linux
  mv ~/Downloads/erf-installer-aarch64.iso "$iso"
fi
cp "$share/edk2-aarch64-vars.fd" "$work/vars.fd"
qemu-img create -q -f qcow2 "$work/disk.qcow2" 100G
qemu-system-aarch64 -M virt -accel hvf -cpu host -smp 4 -m 4096 -display none -daemonize \
  -serial "file:$work/console" -monitor "unix:$work/monitor,server,nowait" \
  -drive "if=pflash,unit=0,format=raw,readonly=on,file=$share/edk2-aarch64-code.fd" \
  -drive "if=pflash,unit=1,format=raw,file=$work/vars.fd" \
  -drive "if=none,id=disk,format=qcow2,discard=unmap,file=$work/disk.qcow2" -device nvme,drive=disk,serial=erf-13 \
  -device virtio-scsi-pci -drive "if=none,id=stick,format=raw,readonly=on,file=$iso" -device scsi-cd,drive=stick \
  -netdev "user,id=net,hostfwd=tcp:127.0.0.1:$port-:22" -device virtio-net-pci,netdev=net

# What the CLI needs, away from the real fleet and keys. The box gets the platform as it does for real, from a private
# repo it cannot read: only what the install copied can satisfy the lock file.
tools=$(vm <<<'nix build --no-link --print-out-paths nixpkgs#bun nixpkgs#jq.bin' | sed 's|$|/bin|' | paste -sd: -)
vm <<EOF
set -euo pipefail
mkdir -p /var/tmp/erf-13/secrets; cd /var/tmp/erf-13
umask 077; echo '$(cat "$iso.key")' > key; echo '$(cat "$iso.key.pub")' > key.pub
echo not-a-real-token > secrets/skoop
printf '[user]\nname = erf\nemail = erf@localhost\n' > gitconfig
cat > env <<'ENV'
PATH=\$PATH:$tools
export GIT_CONFIG_GLOBAL=/var/tmp/erf-13/gitconfig ERF_FLEET=/var/tmp/erf-13/fleet ERF_KEY=/var/tmp/erf-13/key ERF_SECRETS=/var/tmp/erf-13/secrets
box=\$ERF_FLEET/boxes/testbox
erf() { command=\$1; shift; bun $repo/cli/erf.ts \$command testbox "\$@"; }
at="--target 192.168.5.2:$port"
root() { ssh -F none -i key -p $port -o UserKnownHostsFile=fleet/known_hosts -o HostKeyAlias=testbox.local -o LogLevel=ERROR admin@192.168.5.2 sudo "\$@"; }
fail() { echo "FAIL: \$1"; exit 1; }
# Up to \$1 minutes for the box to be up with its apps.
healthy() { for _ in \$(seq \$1); do result=\$(erf check \$at 2>&1) && return; done; fail "\$result"; }
cd /var/tmp/erf-13
ENV
EOF
cli() { vm <<<"set -euo pipefail; source /var/tmp/erf-13/env; $(cat)"; }

cli <<'EOF'
erf new --apps jackett
sed -i 's/x86_64-linux/aarch64-linux/; /intel/d' $box/host.nix
sed -i 's|github:elsmr/erf|path:/var/lib/erf-src|' $box/flake.nix
nix flake lock path:$box
sed -i 's|path:/var/lib/erf-src|github:elsmr/erf|' $box/flake.nix
jq '.nodes.erf |= (.original = { type: "github", owner: "elsmr", repo: "erf" }
  | .locked = { type: "github", owner: "elsmr", repo: "erf", rev: "0000000000000000000000000000000000000000",
      lastModified: .locked.lastModified, narHash: .locked.narHash })' $box/flake.lock > lock
mv lock $box/flake.lock
mkdir -p fleet/secrets; echo x > fleet/secrets/token; git -C fleet add -f secrets
! git -C fleet commit -qm secret 2>/dev/null || fail "the fleet repo took a secret"
git -C fleet rm -rqf secrets
echo "ok: new"

for _ in $(seq 60); do ssh-keyscan -p ${at##*:} 192.168.5.2 2>/dev/null | grep -q ed25519 && break; sleep 3; done
! echo wrong | erf install $at > out || fail "installed without confirmation"
grep "This ERASES QEMU NVMe Ctrl, 107 GB (/dev/disk/by-id/nvme-QEMU_NVMe_Ctrl_erf-13)" out || fail "did not ask for confirmation: $(cat out)"
EOF
[ "$(du -k "$work/disk.qcow2" | cut -f1)" -lt 10000 ] || fail "wrote to the disk before confirmation"
echo "ok: nothing happens without confirmation"

start=$(date +%s)
cli <<<'echo testbox | erf install $at'
echo "ok: installed in $((($(date +%s) - start) / 60)) min"

cli <<'EOF'
healthy 20
[ "$(root hostname)" = testbox ] || fail "wrong machine"
root findmnt -no OPTIONS /data | grep -q prjquota || fail "/data is not set up"
[ "$(root stat -c %U:%a /var/lib/erf/secrets /var/lib/erf/secrets/skoop /etc/ssh/ssh_host_ed25519_key | paste -sd' ' -)" = "root:700 root:600 root:600" ] || fail "secrets are readable"
[ "$(root stat -c %a / /etc /var/lib | sort -u)" = 755 ] || fail "wrong modes on the root filesystem"
! grep -rq "PRIVATE KEY\|not-a-real" fleet || fail "a secret ended up in the fleet repo"
[ -z "$(git -C fleet status --short)" ] || fail "the install left the fleet repo dirty"
echo "ok: first boot"
! erf install $at < /dev/null 2>/dev/null || fail "would reinstall a running box"

act() {
  root curl -sf -o /dev/null -d '{}' -H "'Origin: http://localhost'" -H "'X-Erf: 1'" -H "'Content-Type: application/json'" localhost/api/apps/jackett/$1
  for _ in $(seq 150); do
    [ "$(root curl -sf localhost/api/apps | jq '.apps.jackett.busy == null')" != true ] || break; sleep 2
  done
  [ "$(root curl -sf localhost/api/apps | jq -c .apps.jackett.failure)" = null ] || fail "$1: $(root curl -sf localhost/api/apps | jq -c .apps.jackett.failure)"
}
act stop
erf pull $at
[ "$(jq .apps.jackett.running $box/state.json)" = false ] || fail "pull did not bring the box's state"
act start
echo "ok: the box rebuilds itself without access to the platform's repo; pull"

sed -i 's|^  system.stateVersion|  environment.etc.check-13.text = "deployed";\n&|' $box/host.nix
erf deploy $at
[ "$(root cat /etc/check-13)" = deployed ] || fail "deploy did not change the box"
[ "$(jq .apps.jackett.running $box/state.json)" = true ] || fail "deploy went by an old state"
root git -C /etc/nixos log -1 --format=%s | grep -qx "box: deploy" || fail "the box did not record the deploy"
sed -i 's|^  system.stateVersion|  services.openssh.enable = lib.mkForce false;\n&|' $box/host.nix
! erf deploy $at || fail "a deploy that cuts the box off counts as a success"
EOF
monitor system_reset
cli <<'EOF'
sleep 20; healthy 5
[ "$(root cat /etc/check-13)" = deployed ] || fail "the box lost the previous deploy"
echo "ok: deploy; a bad one is gone after a power cut"

root touch /data/apps/jackett/config/check-13
! echo wrong | erf handover $at || fail "wiped without confirmation"
root test -e /data/apps/jackett/config/check-13 || fail "wiped without confirmation"
echo testbox | erf handover $at
! root test -e /data/apps/jackett/config/check-13 || fail "handover kept data"
root test -e /data/apps/jackett/config/Jackett || fail "jackett did not start over"
echo "ok: handover"
EOF
echo PASS
