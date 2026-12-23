#!/usr/bin/env bash
# Apps as realms (modules/realms.nix) in their own Lima box, `erf-b`: what a realm refuses, isolation both ways, limits,
# updates and undoing them, removal, power cuts, reboot, backups of a busy database.
#
#   checks/23-realms.sh [section...]    sections: refusals isolation names limits updates remove cuts reboot backup numbers
#
# Needs Norish and Jackett to be downloadable (1.5 GB the first time). NORISH_MCP=<dir> builds that instead of the
# stand-in in apps/norish/mcp.
set -euo pipefail
vm=${ERF_VM:-erf-b}
repo=$(cd "$(dirname "$0")/.." && pwd)
sections=${*:-refusals isolation names limits updates remove cuts reboot backup numbers}

lib='
set -Eeuo pipefail
trap "echo \"FAIL: line \$LINENO: \$BASH_COMMAND\"" ERR
export NIX_CONFIG="experimental-features = nix-command flakes"
PATH=$PATH:$(nix build --no-link --print-out-paths nixpkgs#{jq.bin,nftables,docker-client,docker-compose,bun,skopeo,restic} 2>/dev/null | sed "s|$|/bin|" | paste -sd:)
src=/var/lib/erf-src
busybox=busybox:1.37@sha256:5b0da975d434fb4475a57a353c505122dffbe8b066b7414a3a4391e20bc41028
older=busybox:1.36@sha256:73aaf090f3d85aa34ee199857f03fa3a95c8ede2ffd4cc2cdb5b94e566b11662
fail() { echo "FAIL: $1"; journalctl -u erf-apply -n 30 --no-pager -o cat | cut -c1-200; exit 1; }
ok() { echo "ok: $1"; }
git() { command git -C /etc/nixos -c user.name=erf -c user.email=erf@localhost "$@"; }
request() {
  runuser -u erf -- sh -c "printf %s \"\$2\" > /run/erf/requests/.\$1.tmp && mv /run/erf/requests/.\$1.tmp /run/erf/requests/\$1.json" - "$1" "$2"
}
status() { jq -r ".$2 // empty" /var/lib/erf/apply/$1.json 2>/dev/null || true; }
await() {
  for _ in $(seq 2400); do case $(status $1 state) in ""|applying) sleep 1 ;; *) break ;; esac; done
  [ "$(status $1 state)" = "$2" ] || fail "$1 is \"$(status $1 state)\" ($(status $1 reason)), expected $2"
}
settled() { while [ -e /var/lib/erf/inflight.json ] || [ -n "$(ls /run/erf/requests)" ]; do sleep 1; done; }
# change <app> <json>: and wait until it is applied
change() { settled; local id=c$(date +%s%N); request $id "{\"app\":\"$1\",$2}"; await $id applied; }
install() { change $1 "\"enabled\":true,\"running\":true"; }
# d <app> <docker arguments>: as whoever controls the realm, so without what compose.ts refuses
d() { local uid=$(id -u erf-$1) user=erf-$1; shift; runuser -u $user -- env DOCKER_HOST=unix:///run/user/$uid/docker.sock DOCKER_CONFIG=/run/user/$uid/cli docker "$@"; }
slice() { echo /sys/fs/cgroup/user.slice/user-$(id -u erf-$1).slice; }
answers() { curl -s -m 5 -o /dev/null localhost:$1; }
own() { ip -4 route get 1.1.1.1 | grep -o "src [0-9.]*" | cut -d" " -f2; }
# app <id> <attributes of default.nix> < compose.yml
app() {
  mkdir -p $src/apps/$1; cat > $src/apps/$1/compose.yml
  cp $src/apps/jackett/icon.png $src/apps/$1/
  echo "{ meta = { name = \"$1\"; description = \"\"; icon = ./icon.png; port = $2; }; driver = \"realm\"; startTimeout = 40; $3 }" > $src/apps/$1/default.nix
}
platform() {
  settled
  nix flake update erf --flake /etc/nixos 2>/dev/null; git commit -qam "box: $1" || true
  nixos-rebuild switch $([ -d /boot/EFI/systemd ] || echo --install-bootloader) --flake /etc/nixos#box > /tmp/switch.log 2>&1 || { tail -n 30 /tmp/switch.log; fail "switch: $1"; }
}
'
vm() { limactl shell --workdir /var/tmp "$vm" -- sudo "$@"; }
now() { vm bash -c "$lib$(cat)"; }
# On its own in the box, so that it survives losing the connection.
box() {
  { echo "$lib"; cat; } | vm sh -c 'rm -f /tmp/box.rc; cat > /tmp/box.sh
    systemd-run -q --collect --setenv=PATH="$PATH" --setenv=HOME=/root -p StandardOutput=truncate:/tmp/box.log -p StandardError=append:/tmp/box.log sh -c "bash /tmp/box.sh; echo \$? > /tmp/box.rc"'
  until rc=$(vm cat /tmp/box.rc 2>/dev/null) && [ -n "$rc" ]; do sleep 2; done
  vm cat /tmp/box.log
  return "$rc"
}
wants() { [[ " $sections " == *" $1 "* ]]; }
power_cut() { limactl stop -f "$vm" >/dev/null 2>&1; limactl start --tty=false "$vm" >/dev/null 2>&1; }

setup() {
  limactl shell --workdir /var/tmp "$vm" -- sudo sh -c 'while [ -e /var/lib/erf/inflight.json ]; do sleep 1; done; rm -rf /tmp/src; mkdir /tmp/src'
  (cd "$repo" && git ls-files -co --exclude-standard | while read -r f; do [ ! -e "$f" ] || echo "$f"; done | tar --no-xattrs --no-mac-metadata -cz -T -) |
    limactl shell --workdir /var/tmp "$vm" -- sudo tar xz --no-same-owner -C /tmp/src
  if [ -n "${NORISH_MCP:-}" ]; then
    tar --no-xattrs --no-mac-metadata -cz -C "$NORISH_MCP" . | limactl shell --workdir /var/tmp "$vm" -- sudo sh -c 'rm -r /tmp/src/apps/norish/mcp; mkdir /tmp/src/apps/norish/mcp; tar xz --no-same-owner -C /tmp/src/apps/norish/mcp'
  fi
  box <<'EOF'
rsync -rlpc --delete /tmp/src/ $src/
if [ ! -d /etc/nixos/.git ]; then
  mkdir -p /etc/nixos; rm -f /etc/nixos/*.nix
  sed 's|github:elsmr/erf|path:/var/lib/erf-src|' $src/templates/box/flake.nix > /etc/nixos/flake.nix
  cp $src/templates/box/state.json /etc/nixos/
  git init -q
fi
cp $src/dev/lima-host-b.nix /etc/nixos/host.nix
git add -A
if [ ! -e /dev/disk/by-partlabel/disk-data-data ]; then
  $(nix build --no-link --print-out-paths /etc/nixos#nixosConfigurations.box.config.system.build.formatScript) >/dev/null
  udevadm settle
fi
if [ ! -d /boot/EFI/systemd ]; then
  # The image's GRUB, whose kernels leave no room for a second one on the small ESP.
  rm -rf /boot/grub /boot/kernels /boot/EFI /boot/loader
fi

# On a compose network, may talk to nobody.
app checka 9991 'limits.memory = "300M";' <<YML
name: checka
services:
  web:
    image: $busybox
    restart: unless-stopped
    command: ["sh", "-c", "mkdir -p /www; echo A > /www/index.html; exec httpd -f -vv -p 9991 -h /www"]
    ports: ["9991:9991"]
    volumes: ["./data:/data"]
    healthcheck: { test: ["CMD", "wget", "-qO-", "http://127.0.0.1:9991/"], interval: 2s }
  # Eats all memory there is when told to, and is back afterwards.
  hog:
    image: $busybox
    restart: unless-stopped
    init: true
    command: ["sh", "-c", "until [ -e /tmp/go ]; do sleep 0.2; done; rm /tmp/go; exec tail /dev/zero"]
YML
# On the box's network, may talk to nobody either.
app checkb 9992 'network.host = true;' <<YML
name: checkb
services:
  web:
    image: $busybox
    restart: unless-stopped
    network_mode: host
    command: ["httpd", "-f", "-p", "9992", "-h", "/etc"]
YML
app checkn 9993 'network.domains = [ "example.com" ];' <<YML
name: checkn
services:
  web:
    image: $busybox
    restart: unless-stopped
    command: ["httpd", "-f", "-p", "9993", "-h", "/etc"]
    ports: ["9993:9993"]
YML
systemctl is-active -q docker-registry || platform "first switch, for the registry"
if [ ! -e /var/lib/check-cut ]; then
  skopeo copy -q --dest-tls-verify=false docker://$(sed -n 's/.*image: \(lscr.io[^:]*\):[^@]*\(@.*\)/\1\2/p' $src/apps/jackett/compose.yml) docker://localhost:5999/erf/cut:1
  skopeo inspect --tls-verify=false --format '{{.Digest}}' docker://localhost:5999/erf/cut:1 > /tmp/cut; mv /tmp/cut /var/lib/check-cut
fi
# Many small files, from a registry on the box.
app checkcut 9994 'network.allow = [ { to = "127.0.0.1"; port = 5999; } ];' <<YML
name: checkcut
services:
  web:
    image: localhost:5999/erf/cut:1@$(cat /var/lib/check-cut)
    restart: unless-stopped
    environment: { PUID: 0, PGID: 0 }
    ports: ["9994:9117"]
YML
platform "setup for checks/23"
[ -s /var/lib/erf/secrets/backup ] || (umask 077; head -c 24 /dev/urandom | base64 > /var/lib/erf/secrets/backup)
findmnt -no FSTYPE /data | grep -q btrfs || fail "/data is not btrfs"
# Room for the others: this box has little memory.
for app in norish skoop; do [ "$(jq ".apps.$app.enabled" /etc/nixos/state.json)" != true ] || change $app '"running":false'; done
for app in jackett checka checkb checkn; do install $app; done
ok "setup"
EOF
}

cleanup() {
  box <<'EOF'
nix-env -p /nix/var/nix/profiles/system --delete-generations +2
/run/current-system/bin/switch-to-configuration boot >/dev/null 2>&1
nix-collect-garbage 2>&1 | tail -n 1
fstrim -a
EOF
}
[ -n "${SKIP_SETUP:-}" ] || setup

! wants refusals || box <<'EOF'
# refused <words> <service as JSON> [policy]
refused() {
  jq -n --argjson service "$2" --arg image $busybox '{ services: { part: ({ image: $image } + $service) } }' > /tmp/compose.json
  mkdir -p /tmp/out
  ! out=$(bun $src/server/compose.ts /tmp/compose.json "$(jq -n --argjson more "${3:-{\}}" '{ id: "x", dataDir: "/data/apps/x", source: "/x", host: false, devices: [] } + $more')" /tmp/out 2>&1) || fail "accepted: $2"
  grep -qF "$1" <<<"$out" || fail "refused $2 with: $out"
}
refused "(privileged)" '{"privileged":true}'
refused "(privileged)" '{"privileged":"${X}"}'
refused "(pid: host)" '{"pid":"host"}'
refused "(pid: host)" '{"pid":"${X}"}'
refused "(ipc: host)" '{"ipc":"host"}'
refused "(cgroup: host)" '{"cgroup":"host"}'
refused "(network_mode: host)" '{"network_mode":"host"}'
refused "(cap_add)" '{"network_mode":"host","cap_add":["NET_ADMIN"]}' '{"host":true}'
refused "the device /dev/kvm" '{"devices":[{"source":"/dev/kvm","target":"/dev/kvm"}]}'
for path in / /etc /data/apps/jackett /data/apps/xy; do refused "outside of its own" '{"volumes":[{"type":"bind","source":"'$path'","target":"/h"}]}'; done
refused "a named volume" '{"volumes":[{"type":"volume","source":"db","target":"/db"}]}'
refused "can change" '{"image":"busybox:latest"}'

# As someone at the dashboard gets to see it, and without anything having changed.
sed 's/restart: unless-stopped/&\n    pid: host/' $src/apps/checkn/compose.yml > /tmp/pid.yml; cp $src/apps/checkn/compose.yml /tmp/good.yml
cp /tmp/pid.yml $src/apps/checkn/compose.yml
settled; before=$(git rev-parse HEAD:flake.lock); touch /var/lib/erf/update
until ls -t /var/lib/erf/apply/update-*.json >/dev/null 2>&1 && [ ! -e /var/lib/erf/update ]; do sleep 1; done; settled
id=$(basename $(ls -t /var/lib/erf/apply/update-*.json | head -n 1) .json)
await $id reverted
[ "$(status $id reason)" = "checkn can't be installed: its part \"web\" wants to see all programs on the box (pid: host)" ] || fail "reason: $(status $id reason)"
[ "$(git rev-parse HEAD:flake.lock)" = "$before" ] || fail "the refused version stays in git"
answers 9993 || fail "the app is gone"
cp /tmp/good.yml $src/apps/checkn/compose.yml
ok "refusals"
EOF

! wants isolation || box <<'EOF'
me=$(own)
cleanup() { ip netns pids check-lan 2>/dev/null | xargs -r kill || true; ip netns del check-lan 2>/dev/null || true; ip link del checklan 2>/dev/null || true; systemctl reload erf-egress; }
trap cleanup EXIT; cleanup
# A device on the LAN.
ip netns add check-lan; ip link add checklan type veth peer name eth0 netns check-lan
ip link set checklan up; ip -n check-lan link set eth0 up; ip -n check-lan link set lo up
ip addr add 10.66.0.1/24 dev checklan; ip -n check-lan addr add 10.66.0.2/24 dev eth0
ip addr add fd66::1/64 dev checklan nodad; ip -n check-lan addr add fd66::2/64 dev eth0 nodad
bb=$(nix build --no-link --print-out-paths nixpkgs#pkgsStatic.busybox)/bin/busybox
ip netns exec check-lan $bb httpd -p 80 -h /etc; ip netns exec check-lan $bb httpd -p "[::]:81" -h /etc

# Whoever has the realm's Docker can do more than the app: privileged, all processes, all of the disk.
mighty() { local app=$1; shift; timeout 60 runuser -u erf-$app -- env DOCKER_HOST=unix:///run/user/$(id -u erf-$app)/docker.sock docker run --rm --privileged --pid=host -v /:/h ${net:-} $busybox "$@" 2>&1; }
for target in "ls /h/data/apps/jackett" "ls /h/run/user/39117" "cat /h/var/lib/erf/secrets/skoop" "cat /h/etc/shadow" "ls /h/root"; do
  out=$(mighty checka $target || true); grep -q "Permission denied" <<<"$out" || fail "$target: $out"
done
out=$(mighty checka touch /h/etc/nixos/x || true); grep -q "Permission denied" <<<"$out" || fail "writes to /etc/nixos: $out"
victim=$(pgrep -u erf-jackett -x dockerd | head -n 1); [ -n "$victim" ]
out=$(mighty checka kill -9 $victim || true); grep -qi "not permitted" <<<"$out" || fail "kill: $out"
out=$(mighty checka mount -t ext4 /h/dev/vda2 /tmp || true); grep -qiE "denied|not permitted" <<<"$out" || fail "mount: $out"
out=$(mighty checka head -c 1 /h/dev/vda2 || true); grep -q "Permission denied" <<<"$out" || fail "reads the disk: $out"
out=$(mighty jackett ls /h/data/apps/checka || true); grep -q "Permission denied" <<<"$out" || fail "the other way: $out"
nft=$(readlink -f $(command -v nft))
out=$(net=--network=host mighty checkb /h$nft list ruleset || true)
out2=$(net="--network=host -v /nix/store:/nix/store" mighty checkb $nft flush ruleset || true); grep -qi "not permitted" <<<"$out2" || fail "a realm changes the firewall: $out2"
ok "files, sockets, processes, disks, the firewall"

# What an app can have running: nothing that lets it pass for Docker, whose downloads the firewall lets through.
[ "$(d checkb exec checkb-web-1 sh -c 'grep -E "CapEff|CapBnd|NoNewPrivs" /proc/self/status | tr -d "\n\t "')" = CapEff:0000000000000000CapBnd:0000000000000000NoNewPrivs:1 ] || fail "an app on the box's network has rights left"

reach() { d $1 exec $1-${3:-web}-1 wget -T 3 -qO /dev/null $2 2>/dev/null; }
targets="$me:9117 127.0.0.1:9117 $me:80 127.0.0.1:80 $me:22 127.0.0.1:22 10.66.0.1:80 10.66.0.2:80 192.168.5.2:53 1.1.1.1:80 10.0.2.2:80 [::1]:80 [fd66::1]:80 [fd66::2]:81"
# connects <app> <host:port>: refused or not, whatever the protocol. nc -z has no IPv6 brackets.
connects() { local host=${2%:*} port=${2##*:}; d $1 exec $1-web-1 nc -w 3 ${host//[\[\]]/} $port </dev/null >/dev/null 2>&1; }
start=$(date +%s)
for app in checka checkb; do for target in $targets; do
  # In a container on a compose network 127.0.0.1 is the container.
  ! connects $app $target || fail "$app reaches $target"
done; done
! d checkb exec checkb-web-1 nslookup example.com >/dev/null 2>&1 || fail "checkb looks up names"
! d checka exec checka-web-1 nslookup example.com 1.1.1.1 >/dev/null 2>&1 || fail "checka looks up names"
! d checkb exec --user 1000 checkb-web-1 nc -w 3 127.0.0.1 9117 </dev/null 2>/dev/null || fail "another user in the realm gets past the rules"
echo "$((2 * $(wc -w <<<"$targets"))) refusals in $(($(date +%s) - start)) s"
d checka exec checka-hog-1 wget -T 3 -qO- http://web:9991/ | grep -q A || fail "containers of one app don't reach each other"
connects checka $me:9991 || fail "an app does not reach itself by the box's address"
ok "an app reaches neither the box, other apps, the LAN nor the internet"

# Visitors, by their own address.
for port in 9117 9991 9992; do ip netns exec check-lan curl -s -m 5 -o /dev/null http://10.66.0.1:$port/ || fail "the LAN does not reach :$port"; done
grep -q "10\.66\.0\.2" <<<"$(d checka logs --tail 20 checka-web-1 2>&1)" || fail "the app does not see a visitor's address: $(d checka logs --tail 5 checka-web-1 2>&1)"
ok "the LAN reaches apps"

# Control: it is these rules that refuse.
nft flush chain inet erf output
# modules/erf.nix has its own rule for the dashboard.
iptables -I OUTPUT -o lo -j ACCEPT
for target in $me:9117 $me:80 $me:22 10.66.0.2:80; do connects checka $target || fail "control: checka does not reach $target without the rules"; done
for target in 127.0.0.1:9117 127.0.0.1:80; do connects checkb $target || fail "control: checkb does not reach $target without the rules"; done
iptables -D OUTPUT -o lo -j ACCEPT; systemctl reload erf-egress
! connects checka $me:9117 || fail "a reload does not bring the rules back"

# No rules, no apps.
systemctl stop erf-apply.timer erf-apply.path; while systemctl is-active -q erf-apply; do sleep 1; done
mkdir -p /run/systemd/system/erf-egress.service.d; printf '[Service]\nExecStart=\nExecStart=/run/current-system/sw/bin/false\n' > /run/systemd/system/erf-egress.service.d/x.conf
systemctl daemon-reload; systemctl stop erf-egress; sleep 1
! systemctl start erf-app-checka.target 2>/dev/null || ! answers 9991 || fail "an app runs without the rules"
rm -r /run/systemd/system/erf-egress.service.d; systemctl daemon-reload; systemctl reset-failed
systemctl start erf-egress erf-apply.timer erf-apply.path
for app in $(jq -r '.apps | to_entries[] | select(.value.enabled and .value.running != false) | .key' /etc/nixos/state.json); do systemctl start erf-app-$app.target; done
answers 9991 || fail "checka is not back"
ok "no firewall, no apps"
EOF

! wants names || box <<'EOF'
get() { d checkn exec checkn-web-1 wget -T 8 -qO /dev/null "$@" 2>/dev/null; }
get http://example.com/ || fail "a listed name is not reachable"
! get http://example.org/ || fail "an unlisted name is reachable"
! d checkn exec checkn-web-1 nslookup example.org 1.1.1.1 >/dev/null 2>&1 || fail "asking another server helps"
! get http://1.1.1.1/ || fail "an address without a name is reachable"
nft list set inet erf names_checkn | grep -q expires || fail "the resolver did not open the firewall"
systemctl reload erf-egress
nft list set inet erf names_checkn | grep -q expires || fail "a reload forgets open names"
journalctl -u erf-names-checkn -o cat -n 50 --no-pager | grep -q "query\[A\] example.org" || fail "blocked names are not logged"
ok "allowlist by name"
EOF

! wants limits || box <<'EOF'
engine=$(systemctl show -p InvocationID --value user@$(id -u erf-checka)); pid=$(pgrep -u erf-checka -x dockerd | head -n 1)
web=$(d checka inspect -f '{{.State.StartedAt}}' checka-web-1)
restarts() { d checka inspect -f '{{.RestartCount}}' checka-hog-1; }
slowest=0
for i in 1 2 3 4 5; do
  until [ "$(d checka inspect -f '{{.State.Status}}' checka-hog-1)" = running ]; do sleep 0.5; done
  n=$(restarts); start=$(date +%s%N); d checka exec checka-hog-1 touch /tmp/go
  until [ "$(restarts)" -gt $n ]; do
    [ $(( ($(date +%s%N) - start) / 1000000000 )) -lt 60 ] || fail "the hog neither dies nor stops: $(cat $(slice checka)/memory.events | tr '\n' ' ')"
    ms=$(curl -s -m 10 -o /dev/null -w '%{time_total}' localhost/api/apps | awk '{ print int($1 * 1000) }'); [ $ms -le $slowest ] || slowest=$ms
    answers 9117 || fail "a neighbour does not answer"
    sleep 0.1
  done
  echo "memory hog $i killed after $(( ($(date +%s%N) - start) / 1000000 )) ms"
done
[ "$(pgrep -u erf-checka -x dockerd | head -n 1)" = "$pid" ] || fail "Docker died instead"
[ "$(d checka inspect -f '{{.State.StartedAt}}' checka-web-1)" = "$web" ] || fail "another container died"
grep -E "^(max|oom_kill) " $(slice checka)/memory.events | tr '\n' ' '; echo "dashboard's slowest answer: $slowest ms"
[ $slowest -lt 1000 ] || fail "the dashboard was too slow"

until [ "$(d checka inspect -f '{{.State.Status}}' checka-hog-1)" = running ]; do sleep 0.5; done
d checka exec -d checka-hog-1 sh -c 'f() { f | f & }; f; sleep 5; kill -9 -1' || true
for _ in $(seq 10); do answers 9117 || fail "a neighbour does not answer during a fork bomb"; sleep 0.5; done
echo "fork bomb: $(cat $(slice checka)/pids.peak) processes at most"
d checka restart -t 1 checka-hog-1 >/dev/null
[ "$(pgrep -u erf-checka -x dockerd | head -n 1)" = "$pid" ] || fail "Docker died of a fork bomb"
answers 9991 || fail "the app does not answer after a fork bomb"
[ "$(systemctl show -p InvocationID --value user@$(id -u erf-checka))" = "$engine" ] || fail "the realm restarted"

# Its share of the disk, images included; the count is what the dashboard shows.
btrfs=$(nix build --no-link --print-out-paths nixpkgs#btrfs-progs.out)/bin/btrfs; u=$(id -u erf-checka)
$btrfs qgroup limit 200M 1/$u /data
out=$(d checka exec checka-web-1 dd if=/dev/zero of=/data/big bs=1M count=300 2>&1 || true); grep -q "quota exceeded" <<<"$out" || fail "writes past its disk limit: $out"
systemctl start erf-disk-usage; awk -F, -v id="#$u" '$1 == id { print "disk used at a limit of 200 MiB: " int($4 / 1024) " MiB"; found = $4 > 190000 && $4 < 210000 } END { exit !found }' /run/erf/disk.csv || fail "the count is off: $(cat /run/erf/disk.csv)"
answers 9991 || fail "an app with a full disk is gone"
d checka exec checka-web-1 rm /data/big; $btrfs qgroup limit none 1/$u /data

# The numbers people see come from the slice.
d checka exec -d checka-web-1 timeout 12 sh -c 'while :; do :; done'
before=$(awk '/^usage_usec/ { print $2 }' $(slice checka)/cpu.stat); sleep 5
used=$(( ($(awk '/^usage_usec/ { print $2 }' $(slice checka)/cpu.stat) - before) / 50000 ))
docker=$(d checka stats --no-stream --format '{{.CPUPerc}}' checka-web-1)
echo "a busy loop: slice $used %, docker stats $docker"
[ $used -gt 85 ] && [ $used -lt 125 ] || fail "the slice counts $used % of a CPU"
ok "limits"
EOF

! wants updates || box <<'EOF'
# An update is a new version of the platform, with everything the box had running.
update() {
  settled; old=$(ls /var/lib/erf/apply | wc -l); touch /var/lib/erf/update
  until id=$(basename "$(ls -t /var/lib/erf/apply/update-*.json 2>/dev/null | head -n 1)" .json) && [ ! -e /var/lib/erf/update ]; do sleep 1; done
  settled; await $id $1
}
system() { readlink -f /run/current-system; }
version() { d checka exec checka-web-1 busybox | sed -n '1s/.*v\([0-9.]*\).*/\1/p'; }
images() { d checka image ls -q | sort -u | wc -l; }
yml=$src/apps/checka/compose.yml
cp $yml /tmp/yml
trap 'cp /tmp/yml $yml' EXIT
grep -q "^1.37" <<<"$(version)" || fail "version $(version) before the check"
data=$(date +%s); d checka exec checka-web-1 sh -c "echo $data > /data/x"

sed -i "s|$busybox|$older|" $yml
update applied
grep -q "^1.36" <<<"$(version)" || fail "still version $(version)"
[ "$(images)" = 1 ] || fail "the previous version's images are still there"
ok "a good update"

good=$(system); lock=$(git rev-parse HEAD:flake.lock)
same() {
  [ "$(system)" = "$good" ] || fail "not back on the previous system"
  [ "$(git rev-parse HEAD:flake.lock)" = "$lock" ] || fail "the broken version stays in git"
  grep -q "^1.36" <<<"$(version)" || fail "version $(version) after undoing"
  answers 9991 || fail "the app does not answer after undoing"
  [ "$(d checka exec checka-web-1 cat /data/x)" = $data ] || fail "lost data"
}
web=$(d checka inspect -f '{{.State.StartedAt}}' checka-web-1)
sed -i "s|image: .*|image: busybox:1.37@sha256:$(printf '%064d' 0)|" $yml
update reverted; [ "$(status $id reason)" = "checka: couldn't download the app" ] || fail "reason: $(status $id reason)"
same; [ "$(d checka inspect -f '{{.State.StartedAt}}' checka-web-1)" = "$web" ] || fail "the app stopped for a version that could not be downloaded"
ok "a broken digest: undone, the app never stopped"

sed "s|\"wget\", .*\]|\"false\"]|" /tmp/yml > $yml
start=$(date +%s); update reverted; [ "$(status $id reason)" = "checka: the app keeps crashing" ] || fail "reason: $(status $id reason)"
same; ok "a version that never gets healthy: undone in $(($(date +%s) - start)) s"

cp /tmp/yml $yml; update applied
grep -q "^1.37" <<<"$(version)" || fail "version $(version) at the end"
ok "updates"
EOF

! wants remove || box <<'EOF'
d checka exec checka-web-1 sh -c 'echo kept > /data/kept'
change checka '"enabled":false'
! answers 9991 || fail "a removed app answers"
! systemctl is-active -q user@$(id -u erf-checka) || fail "a removed app's realm still runs"
[ "$(cat /data/apps/checka/data/kept)" = kept ] || fail "removing deleted data"
[ ! -e /data/apps/checka/docker ] || fail "removing kept the images"
install checka
[ "$(d checka exec checka-web-1 cat /data/kept)" = kept ] || fail "reinstalled without its data"
ok "remove, reinstall"
EOF

if wants cuts; then
  box <<'EOF'
install checkcut
# Every file in the image, to compare with after a power cut.
d checkcut exec checkcut-web-1 sh -c 'find /app /usr /bin /lib -xdev -type f -exec md5sum {} + | sort -k 2' > /var/lib/check-cut.md5
wc -l < /var/lib/check-cut.md5
EOF
  for moment in "during 0.2" "during 0.6" "during 1" "during 1.5" "during 2.5" "after 0" "after 0.5" "after 2" "after 6" "after 15"; do
    read -r when seconds <<<"$moment"
    id=cut$(date +%s)
    { echo "id=$id when=$when seconds=$seconds"; cat <<'EOF'; } | now
change checkcut '"enabled":false'
request $id '{"app":"checkcut","enabled":true,"running":true}'
downloading() { grep -q elements <<<"$(nft list set inet erf downloading)"; }
until downloading; do sleep 0.02; done
[ $when = during ] || while downloading; do sleep 0.02; done
sleep $seconds
echo "state at the cut: $(status $id state), $(downloading && echo downloading || echo downloaded)"
EOF
    power_cut
    { echo "id=$id moment='$moment'"; cat <<'EOF'; } | box
start=$(date +%s); await $id applied
for _ in $(seq 60); do answers 9994 && break; sleep 1; done
answers 9994 || fail "checkcut does not answer"
d checkcut exec checkcut-web-1 sh -c 'find /app /usr /bin /lib -xdev -type f -exec md5sum {} + | sort -k 2' | cmp - /var/lib/check-cut.md5 || fail "a power cut damaged the image"
btrfs=$(nix build --no-link --print-out-paths nixpkgs#btrfs-progs.out)/bin/btrfs
[ "$($btrfs device stats /data | awk '{ n += $2 } END { print n }')" = 0 ] || fail "btrfs found errors"
echo "ok: power cut ($moment), running $(($(date +%s) - start)) s after login"
EOF
  done
fi

if wants reboot; then
  box <<<'change checka "\"running\":false"; answers 9117 || fail "jackett is down before the reboot"'
  limactl stop "$vm" >/dev/null 2>&1; limactl start --tty=false "$vm" >/dev/null 2>&1
  box <<'EOF'
systemctl is-system-running --wait >/dev/null || true
! answers 9991 && ! systemctl is-active -q user@$(id -u erf-checka) || fail "a stopped app came back"
for port in 9117 9992 9993; do answers $port || fail ":$port did not come back"; done
change checka '"running":true'; answers 9991 || fail "checka does not start again"
ok "reboot"
EOF
fi

! wants backup || box <<'EOF'
install norish
pg() { d norish exec -u postgres norish-db-1 "$@"; }
pg dropdb --if-exists -f bench; pg createdb bench; pg pgbench -i -q -s 10 bench 2>&1 | tail -n 1
pg sh -c 'pkill pgbench' || true
# Often moves on in its log, as a database with more to do would; that is what a slow copy cannot follow.
settings() { pg psql -qc "alter system $1 checkpoint_timeout $2" -c "alter system $1 max_wal_size $3" -c "select pg_reload_conf()" >/dev/null; }
settings set "= '30s'" "= '64MB'"
(pg pgbench -n -c 4 -T 3000 bench >/dev/null 2>&1 &)
image=$(sed -n 's/.*image: \(postgres.*\)/\1/p' $src/apps/norish/compose.yml)
sums="select (select sum(abalance) from pgbench_accounts) = (select sum(bbalance) from pgbench_branches) and (select sum(abalance) from pgbench_accounts) = (select sum(tbalance) from pgbench_tellers)"
[ "$(pg psql -Atc "$sums" bench)" = t ] || fail "the source is inconsistent"
v=/data/apps/norish/verify
# verify <directory of a database>: starts it as after a power cut and checks every sum, index and block
verify() {
  d norish run --rm --network none -v $1:/var/lib/postgresql/data --entrypoint sh $image -c '
    chown -R postgres /var/lib/postgresql/data 2>/dev/null; rm -f /var/lib/postgresql/data/postmaster.pid
    su postgres -c "pg_ctl start -w -t 120 -l /tmp/log" >/dev/null || { grep -E "PANIC|FATAL" /tmp/log; exit 1; }
    [ "$(psql -U postgres -Atc "'"$sums"'" bench)" = t ] || { echo sums differ; exit 1; }
    pg_amcheck -U postgres --all --install-missing --heapallindexed || exit 1
    su postgres -c "pg_ctl stop -m fast" >/dev/null; su postgres -c "pg_checksums -D /var/lib/postgresql/data" | grep "Bad checksums"
    tx=$(grep -c "database system was not properly shut down" /tmp/log); echo "recovered: $tx"' 2>&1
}
export RESTIC_REPOSITORY=/var/lib/erf/backup RESTIC_PASSWORD_FILE=/var/lib/erf/secrets/backup RESTIC_CACHE_DIR=/var/cache/erf-backup
drop() { rm -rf $v; }
trap 'drop; pg pkill pgbench || true; settings reset "" "" || true' EXIT
for i in 1 2 3 4 5; do
  drop; start=$(date +%s); systemctl start erf-backup@norish || { journalctl -u erf-backup@norish -n 20 --no-pager -o cat; fail "backup $i"; }
  journalctl -u erf-backup@norish -o cat --no-pager | grep "stood still" | tail -n 1
  took=$(($(date +%s) - start))
  restic restore -q latest --tag norish --include /db --target $v >/dev/null; chmod 755 $v
  out=$(verify $v/db) || fail "restore $i: $out"
  echo "backup $i, $took s: $(tr '\n' ' ' <<<"$out")"
done
[ "$(cat $(slice norish)/cgroup.freeze)" = 0 ] || fail "norish is frozen"
[ ! -e /data/.backup/norish ] || fail "the snapshot is still there"

# Control: reading the same database while it is written to, at the speed of an upload.
bad=0
for i in 1 2 3 4 5; do
  drop; mkdir -p $v; chmod 755 $v; rsync -aHq --bwlimit=20000 /data/apps/norish/db $v/ || true
  out=$(verify $v/db) || { bad=$((bad + 1)); echo "live $i: $(head -n 2 <<<"$out" | tr '\n' ' ')"; }
done
echo "control, without snapshots: $bad of 5 damaged"
[ $bad -gt 0 ] || fail "the control is fine as well, so this proves nothing"

# A backup that dies halfway must not leave the app frozen.
systemctl start --no-block erf-backup@norish; until [ "$(cat $(slice norish)/cgroup.freeze)" = 1 ] || [ -e /data/.backup/norish ]; do sleep 0.002; done
systemctl kill -s KILL erf-backup@norish; sleep 2
[ "$(cat $(slice norish)/cgroup.freeze)" = 0 ] && [ ! -e /data/.backup/norish ] || fail "a killed backup leaves a frozen app or a snapshot"

# The whole app back to its last backup.
pg pkill pgbench || true; sleep 1
pg psql -qc "create table if not exists marker(at text)" bench; pg psql -qc "insert into marker values ('before')" bench
systemctl start erf-backup@norish; pg psql -qc "insert into marker values ('after')" bench
settled; systemctl stop erf-app-norish.target
restic restore -q latest --tag norish --exclude /docker --delete --target /data/apps/norish 2>&1 | tail -n 3
systemctl start erf-app-norish.target
[ "$(pg psql -Atc 'select string_agg(at, $$,$$) from marker' bench)" = before ] || fail "not back to the backup: $(pg psql -Atc 'select * from marker' bench)"
curl -sf -m 10 -o /dev/null localhost:3000/api/v1/health/live || fail "norish is not healthy after a restore"
pg dropdb -f bench
ok "backup and restore"
EOF

! wants numbers || box <<'EOF'
echo "engine only (checkcut's realm, nothing installed):"
change checkcut '"enabled":false'
u=$(id -u erf-checkcut)
for i in 1 2 3 4 5; do
  systemctl stop user@$u; sleep 1; s=$(date +%s%N); systemctl start user@$u; d checkcut info >/dev/null; echo "  ready after $((($(date +%s%N) - s) / 1000000)) ms"
done
sleep 60; awk '/^(anon|file|kernel) / { printf "  %s %d MiB", $1, $2 / 1048576 }' $(slice checkcut)/memory.stat; echo; ps -u erf-checkcut -o rss=,comm= | sort -rn | head -n 6
systemctl stop user@$u
for app in jackett checka norish skoop; do
  [ -e $(slice $app) ] || continue
  echo "$app: slice $(($(cat $(slice $app)/memory.current) / 1048576)) MiB, anon $(awk '/^anon / { print int($2 / 1048576) }' $(slice $app)/memory.stat) MiB"
  d $app stats --no-stream --format '  {{.Name}} {{.MemUsage}} {{.CPUPerc}}'
done
for app in checka jackett; do s=$(date +%s%N); systemctl restart erf-app-$app.target; systemctl start erf-app-$app.service; echo "$app restarts in $((($(date +%s%N) - s) / 1000000)) ms"; done
free -m; df -h / /data
EOF
[ -n "${SKIP_SETUP:-}" ] || cleanup
echo PASS
