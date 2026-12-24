#!/usr/bin/env bash
# Disposable x86 test boxes on lab, for ERF_TARGET=lab:<name>:
#   lab-vm.sh create <name> [--iso <file>]   with --iso: an empty disk and this installer instead of an installed box
#   lab-vm.sh list
#   lab-vm.sh destroy <name>
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
command=${1:-} name=${2:-} iso=
usage() { sed -n '2,5s/^# \{0,1\}//p' "$0" >&2; exit 1; }
[ "${3:-}" != --iso ] || iso=${4:?}
[ "$command" = list ] || [[ $name =~ ^[a-z][a-z0-9-]{0,20}$ ]] || usage

ERF_TARGET=lab: . "$repo/checks/target.sh"

case $command in
  create)
    lab test ! -e "/var/lib/erf-test/$name.port" || { echo "$name exists; destroy it first" >&2; exit 1; }
    # The image only has to have the right disk layout: checks/01 brings everything else up to date.
    key=$(cat "$repo/modules/disk.nix" "$repo/modules/machine.nix" "$repo/dev/test-vm.nix" "$repo/flake.lock" | shasum | cut -c1-12)
    if ! lab test -e "/var/lib/erf-test/.base-$key"; then
      echo "building the image $key on lab"
      source_tar | lab bash -c "$unpack" "/var/tmp/erf-test-src-$key"
    fi
    [ -z "$iso" ] || lab bash -c 'mkdir -p /var/lib/erf-test; cat > "$0"' "/var/lib/erf-test/$name.iso" < "$iso"
    lab bash -s "$name" "$key" "${iso:+iso}" <<'LAB'
set -euo pipefail
name=$1 key=$2 iso=$3
dir=/var/lib/erf-test base=/var/lib/erf-test/.base-$2 src=/var/tmp/erf-test-src-$2
fail() { echo "$1" >&2; exit 1; }
mkdir -p $dir
exec 9> /run/erf-test.lock; flock 9
[ $(ls $dir/*.port 2>/dev/null | wc -l) -lt 3 ] || fail "3 test VMs already: $(cd $dir; ls *.port | sed 's/.port//' | paste -sd' ')"
[ $(awk '/MemAvailable/ { print $2 }' /proc/meminfo) -ge $((4 * 1024 * 1024)) ] || fail "less than 4 GiB of memory available on lab"
if [ ! -e $base ]; then
  # root builds without the daemon, so inside this unit.
  systemd-run -q --collect --wait --pipe -p CPUWeight=20 -p IOWeight=20 -p Nice=19 \
    /run/current-system/sw/bin/nix build --out-link $base "path:$src?dir=dev#nixosConfigurations.testvm.config.system.build.testVm" </dev/null
fi
rm -rf $src

for slot in 0 1 2; do
  port=$((22000 + slot * 10))
  grep -qsx $port $dir/*.port || break
done
# Keeps it from being garbage-collected while this VM's disk builds on it.
nix build --out-link $dir/$name.base $(readlink -f $base)
echo $port > $dir/$name.port

cat > $dir/$name.sh <<'VM'
set -eu
cd $STATE_DIRECTORY
base=$1 port=$2 iso=$3
[ -e vars.fd ] || install -m 600 $base/firmware/FV/OVMF_VARS.fd vars.fd
if [ -n "$iso" ]; then
  [ -e disk.qcow2 ] || $base/qemu/bin/qemu-img create -q -f qcow2 disk.qcow2 100G
  disk="nvme,serial=erf-test"
  set -- -drive if=none,id=stick,format=raw,readonly=on,file=$iso -device virtio-scsi-pci -device scsi-cd,drive=stick,bootindex=2
else
  [ -e disk.qcow2 ] || $base/qemu/bin/qemu-img create -q -f qcow2 -F qcow2 -b $(readlink -f $base/image)/main.qcow2 disk.qcow2
  disk=virtio-blk-pci
  set --
fi
forward=$(i=0; for to in 22 80 9117 5700; do printf ',hostfwd=tcp:127.0.0.1:%s-:%s' $((port + i)) $to; i=$((i + 1)); done)
exec $base/qemu/bin/qemu-system-x86_64 -M q35 -accel kvm -cpu host -smp 2 -m 3072 -display none -monitor none -serial stdio \
  -drive if=pflash,unit=0,format=raw,readonly=on,file=$base/firmware/FV/OVMF_CODE.fd -drive if=pflash,unit=1,format=raw,file=vars.fd \
  -drive if=none,id=disk,format=qcow2,discard=unmap,detect-zeroes=unmap,file=disk.qcow2 -device $disk,drive=disk,bootindex=1 \
  -device virtio-balloon-pci,free-page-reporting=on -device virtio-rng-pci \
  -netdev user,id=net$forward -device virtio-net-pci,netdev=net "$@"
VM
# Restart: a power cut is one kill. The user exists only while the VM does.
systemd-run -q --unit=erf-test-$name -p DynamicUser=yes -p StateDirectory=erf-test/$name -p Restart=always -p RestartSec=0 \
  -p CPUWeight=20 -p IOWeight=20 -E PATH=/run/current-system/sw/bin \
  /run/current-system/sw/bin/bash $dir/$name.sh $(readlink -f $base) $port "${iso:+$dir/$name.iso}"
LAB
    [ -n "$iso" ] || { ERF_TARGET=lab:$name; . "$repo/checks/target.sh"; wait_for_box; }
    echo "ERF_TARGET=lab:$name"
    ;;
  list)
    lab bash -s <<'LAB'
cd /var/lib/erf-test 2>/dev/null || exit 0
for port in *.port; do
  [ -e "$port" ] || continue
  name=${port%.port}
  echo "$name $(systemctl is-active erf-test-$name) port=$(cat $port) memory=$(ps -o rss= -p $(systemctl show -p MainPID --value erf-test-$name) | awk '{ print int($1 / 1024) }')M disk=$(du -shL $name 2>/dev/null | cut -f1)"
done
LAB
    ;;
  destroy)
    lab bash -s "$name" <<'LAB'
systemctl stop erf-test-$1 2>/dev/null
cd /var/lib/erf-test && rm -rf ../private/erf-test/$1 $1 $1.port $1.base $1.sh $1.iso
LAB
    ;;
  *) usage ;;
esac
