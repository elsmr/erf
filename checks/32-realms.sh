#!/usr/bin/env bash
# What keeps apps apart (modules/realms.nix, modules/egress.nix), tried with throwaway apps that exist only in the test
# box's copy of the platform: isolation both ways, the network, limits, updates and undoing them, power cuts.
#
#   checks/32-realms.sh [section...]    sections: isolation tricks names limits updates cuts
#
# Cuts the box's power. The first run takes images from the internet; later downloads come from the box itself.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/checks/target.sh"
sections=${*:-isolation tricks names limits updates cuts}

lib="set -Eeuo pipefail; $realm_lib"'
trap "echo \"FAIL: line \$LINENO: \$BASH_COMMAND\"" ERR
src=/var/lib/erf-src
fail() { echo "FAIL: $1"; journalctl -u erf-apply -n 30 --no-pager -o cat | cut -c1-200; exit 1; }
ok() { echo "ok: $1"; }
git() { command git -C /etc/nixos -c user.name=erf -c user.email=erf@localhost "$@"; }
request() {
  runuser -u erf -- sh -c "printf %s \"\$2\" > /run/erf/requests/.\$1.tmp && mv /run/erf/requests/.\$1.tmp /run/erf/requests/\$1.json" - "$1" "$2"
}
status() { jq -r ".$2 // empty" /var/lib/erf/apply/$1.json 2>/dev/null || true; }
# await <request> <state>
await() {
  for _ in $(seq 2400); do case $(status $1 state) in ""|applying) sleep 0.5 ;; *) break ;; esac; done
  [ "$(status $1 state)" = "$2" ] || fail "$1 is \"$(status $1 state)\" ($(status $1 reason)), expected $2"
}
settled() { while [ -e /var/lib/erf/inflight.json ] || [ -n "$(ls /run/erf/requests)" ]; do sleep 0.5; done; }
# change <app> <json>: and wait until it is applied
change() { settled; local id=c$(date +%s%N); request $id "{\"app\":\"$1\",$2}"; await $id applied; }
install() { change $1 "\"enabled\":true,\"running\":true"; }
answers() { curl -s -m 5 -o /dev/null localhost:$1; }
own() { ip -4 route get 1.1.1.1 | grep -o "src [0-9.]*" | cut -d" " -f2; }
platform() {
  settled; nix flake update erf --flake /etc/nixos 2>/dev/null; git commit -qam "box: $1" || true
  nixos-rebuild switch --flake /etc/nixos#box > /tmp/switch.log 2>&1 || { tail -n 30 /tmp/switch.log; fail "switch: $1"; }
}
# app <id> <port> <attributes of default.nix> < compose.yml
app() {
  mkdir -p $src/apps/$1; cat > $src/apps/$1/compose.yml; cp $src/apps/jackett/icon.png $src/apps/$1/
  echo "{ meta = { name = \"$1\"; description = \"\"; icon = ./icon.png; port = $2; }; startTimeout = 60; $3 }" > $src/apps/$1/default.nix
}
'
box() { on_box bash -c "$lib$(cat)"; }
wants() { [[ " $sections " == *" $1 "* ]]; }

cleanup() {
  box <<'EOF'
settled
jq '.apps |= with_entries(select(.key | startswith("check") | not))' /etc/nixos/state.json > /tmp/state.json; cp /tmp/state.json /etc/nixos/state.json
git commit -qam "box: drop check apps" || true
EOF
  out=$("$repo/checks/01-skeleton.sh") || { echo "$out"; return 1; }
  box <<'EOF'
for dir in /data/{apps,realms}/check*; do [ ! -e $dir ] || btrfs subvolume delete -R $dir >/dev/null; done
rm -rf /var/lib/check-*
nix-env -p /nix/var/nix/profiles/system --delete-generations +3
/run/current-system/bin/switch-to-configuration boot >/dev/null 2>&1
nix-collect-garbage 2>&1 | tail -n 1
fstrim -a
EOF
}
cleanup
[ -n "${KEEP:-}" ] || trap cleanup EXIT

box <<'EOF'
# On a compose network, may talk to nobody. Busybox does not stop when asked to.
app checka 9991 'limits.memory = "300M"; secrets.TOKEN = "hex";' <<YML
name: checka
services:
  web:
    image: $(image busybox)
    restart: unless-stopped
    command: ["sh", "-c", "mkdir -p /www; echo A > /www/index.html; exec httpd -f -vv -p 9991 -h /www"]
    ports: ["9991:9991"]
    volumes: ["./data:/data"]
    environment: { TOKEN: "\${TOKEN}", APP_URL: "\${APP_URL}" }
    healthcheck: { test: ["CMD", "wget", "-qO-", "http://127.0.0.1:9991/"], interval: 2s }
    stop_grace_period: 1s
  # Eats all memory there is when told to, and is back afterwards.
  hog:
    image: $(image busybox)
    restart: unless-stopped
    init: true
    stop_grace_period: 1s
    command: ["sh", "-c", "until [ -e /tmp/go ]; do sleep 0.2; done; rm /tmp/go; exec tail /dev/zero"]
YML
# On the box's network, may talk to nobody either.
app checkb 9992 'hostNetwork = true;' <<YML
name: checkb
services:
  web:
    image: $(image busybox)
    user: "0:0"
    restart: unless-stopped
    network_mode: host
    command: ["httpd", "-f", "-p", "9992", "-h", "/etc"]
YML
app checkn 9993 'egress = {
  internet = { mode = "listed"; names = [ "example.com" ]; };
  lan = { mode = "listed"; devices = [ { id = "10.66.0.2"; } ]; };
  apps = [ "checka" ];
};' <<YML
name: checkn
services:
  web:
    image: $(image busybox)
    restart: unless-stopped
    command: ["httpd", "-f", "-p", "9993", "-h", "/etc"]
    ports: ["9993:9993"]
YML
app checkcut 9994 "" <<YML
name: checkcut
services:
  web:
    image: $(image jackett)
    restart: unless-stopped
    environment: { PUID: 0, PGID: 0 }
    ports: ["9994:9117"]
YML
app checklink 9995 "" <<YML
name: checklink
services:
  web:
    image: $(image busybox)
    user: "1000:1000"
    restart: unless-stopped
    command: ["httpd", "-f", "-p", "9995", "-h", "/etc"]
    ports: ["9995:9995"]
    volumes: ["./media:/media", "./media/downloads:/downloads"]
YML
platform "check apps"
for app in checka checkb checkn; do install $app; done
ok "setup"
EOF

! wants isolation || box <<'EOF'
install jackett
me=$(own) busybox=$(image busybox)
cleanup() {
  ip netns pids check-lan 2>/dev/null | xargs -r kill || true
  ip netns del check-lan 2>/dev/null || true; ip link del checklan 2>/dev/null || true
  systemctl reload erf-egress
}
trap cleanup EXIT; cleanup
# Two devices at home.
ip netns add check-lan; ip link add checklan type veth peer name eth0 netns check-lan
ip link set checklan up; ip -n check-lan link set eth0 up; ip -n check-lan link set lo up
ip addr add 10.66.0.1/24 dev checklan; for n in 2 3; do ip -n check-lan addr add 10.66.0.$n/24 dev eth0; done
ip addr add fd66::1/64 dev checklan nodad; ip -n check-lan addr add fd66::2/64 dev eth0 nodad
# And a home network that uses addresses of the internet.
ip addr add 203.0.113.1/24 dev checklan; ip -n check-lan addr add 203.0.113.2/24 dev eth0
bb=$(nix build --no-link --print-out-paths nixpkgs#pkgsStatic.busybox)/bin/busybox
ip netns exec check-lan $bb httpd -p 80 -h /etc; ip netns exec check-lan $bb httpd -p "[::]:81" -h /etc
systemctl reload erf-egress

# Whoever has the realm's Docker can do more than the app: privileged, all processes, all of the disk.
mighty() { local app=$1; shift; d $app run --rm --privileged --pid=host -v /:/h ${net:-} $busybox "$@" 2>&1; }
denied() { grep -qiE "$1" <<<"$2" || fail "$3: $2"; }
jackett=$(id -u erf-jackett)
for target in "ls /h/data/apps/jackett" "ls /h/data/realms/jackett" "ls /h/run/user/$jackett" "ls /h/var/lib/erf/secrets" "cat /h/etc/shadow" "ls /h/root"; do
  denied "Permission denied" "$(mighty checka $target || true)" "$target"
done
denied "Permission denied" "$(mighty checka touch /h/etc/nixos/x || true)" "writes to /etc/nixos"
denied "Permission denied" "$(mighty checka touch /h/data/apps/x || true)" "writes next to the other apps"
victim=$(pgrep -u erf-jackett -x dockerd | head -n 1); [ -n "$victim" ]
denied "not permitted" "$(mighty checka kill -9 $victim || true)" "stops another app"
root=$(findmnt -no SOURCE /)
denied "denied|not permitted" "$(mighty checka mount -t ext4 /h$root /tmp || true)" "mounts the disk"
denied "Permission denied" "$(mighty checka head -c 1 /h$root || true)" "reads the disk"
denied "Permission denied" "$(d jackett run --rm --privileged --pid=host -v /:/h --entrypoint ls $(d jackett inspect -f '{{.Image}}' jackett-jackett-1) /h/data/apps/checka 2>&1 || true)" "the other way"
nft=$(readlink -f $(command -v nft))
denied "not permitted" "$(net="--network=host -v /nix/store:/nix/store" mighty checkb $nft flush ruleset || true)" "changes the firewall"
ok "files, sockets, processes, disks, the firewall"

[ "$(d checkb exec checkb-web-1 sh -c 'grep -E "CapEff|CapBnd|NoNewPrivs" /proc/self/status | tr -d "\n\t "')" = CapEff:0000000000000000CapBnd:0000000000000000NoNewPrivs:1 ] || fail "an app on the box's network has rights left"

# connects <app> <host:port>: refused or not, whatever the protocol. nc has no IPv6 brackets.
connects() { local host=${2%:*} port=${2##*:}; d $1 exec $1-web-1 nc -w 3 ${host//[\[\]]/} $port </dev/null >/dev/null 2>&1; }
targets="$me:9117 127.0.0.1:9117 $me:80 127.0.0.1:80 $me:22 127.0.0.1:22 $me:5999 10.66.0.1:80 10.66.0.2:80 203.0.113.2:80 $(ip route show default | awk '{ print $3; exit }'):53 1.1.1.1:80 10.0.2.2:80 [::1]:80 [fd66::1]:80 [fd66::2]:81"
start=$(date +%s)
for app in checka checkb; do for target in $targets; do ! connects $app $target || fail "$app reaches $target"; done; done
echo "$((2 * $(wc -w <<<"$targets"))) refusals in $(($(date +%s) - start)) s"
for server in "" 1.1.1.1; do for app in checka checkb; do
  ! d $app exec $app-web-1 nslookup example.com $server >/dev/null 2>&1 || fail "$app looks up names ($server)"
done; done
! d checkb exec --user 1000:1000 checkb-web-1 nc -w 3 127.0.0.1 9117 </dev/null 2>/dev/null || fail "another user in the realm gets past the rules"
d checka exec checka-hog-1 wget -T 3 -qO- http://web:9991/ | grep -q A || fail "containers of one app don't reach each other"
connects checka $me:9991 || fail "an app does not reach itself by the box's address"
ok "an app reaches neither the box, other apps, the home network nor the internet"

connects checkn $me:9991 || fail "an app does not reach one it may use"
! connects checkn $me:9117 || fail "an app reaches one it may not use"
connects checkn 10.66.0.2:80 || fail "an app does not reach a device it may use"
! connects checkn 10.66.0.3:80 || fail "an app reaches a device it may not use"
# jackett may use all of the internet.
! d jackett exec jackett-jackett-1 curl -s -m 5 -o /dev/null http://203.0.113.2/ || fail "the internet includes a home network with unusual addresses"
! d jackett exec jackett-jackett-1 curl -s -m 5 -o /dev/null http://$me/ || fail "the internet includes the box"
d jackett exec jackett-jackett-1 curl -s -m 10 -o /dev/null http://example.org/ || fail "jackett does not reach the internet"
ok "what is granted, and no more"

# Visitors, by their own address.
for port in 9117 9991 9992; do ip netns exec check-lan curl -s -m 5 -o /dev/null http://10.66.0.1:$port/ || fail "the home network does not reach :$port"; done
grep -q "10\.66\.0\.2" <<<"$(d checka logs --tail 20 checka-web-1 2>&1)" || fail "the app does not see a visitor's address: $(d checka logs --tail 5 checka-web-1 2>&1)"
ok "the home network reaches apps"

# Control: it is these rules that refuse.
nft flush chain inet erf output
for target in $me:9117 $me:80 $me:22 10.66.0.2:80; do connects checka $target || fail "control: checka does not reach $target without the rules"; done
for target in 127.0.0.1:9117 127.0.0.1:80; do connects checkb $target || fail "control: checkb does not reach $target without the rules"; done
systemctl reload erf-egress
! connects checka $me:9117 || fail "a reload does not bring the rules back"

# No rules, no apps.
systemctl stop erf-apply.timer erf-apply.path; while systemctl is-active -q erf-apply; do sleep 1; done
mkdir -p /run/systemd/system/erf-egress.service.d; printf '[Service]\nExecStart=\nExecStart=/run/current-system/sw/bin/false\n' > /run/systemd/system/erf-egress.service.d/x.conf
systemctl daemon-reload; systemctl stop erf-egress; sleep 1
! systemctl start erf-app-checka.service 2>/dev/null || ! answers 9991 || fail "an app runs without the rules"
rm -r /run/systemd/system/erf-egress.service.d; systemctl daemon-reload; systemctl reset-failed
systemctl start erf-egress erf-apply.timer erf-apply.path
for app in $(jq -r '.apps | to_entries[] | select(.value.enabled and .value.running != false) | .key' /etc/nixos/state.json); do systemctl start erf-app-$app.target; done
systemctl start erf-app-checka.service; answers 9991 || fail "checka is not back"
ok "no firewall, no apps"
EOF

! wants tricks || box <<'EOF'
# A link in the app's data, where the box makes a directory of the app belong to it.
install checklink
[ "$(stat -c %u /data/apps/checklink/media/downloads)" = $(($(sed -n 's/^erf-checklink:\(.*\):.*/\1/p' /etc/subuid) + 999)) ] || fail "the app's directory belongs to $(stat -c %u /data/apps/checklink/media/downloads)"
rm -rf /var/lib/check-victim; mkdir /var/lib/check-victim
d checklink exec checklink-web-1 sh -c 'rmdir /media/downloads && ln -s /var/lib/check-victim /media/downloads'
[ -L /data/apps/checklink/media/downloads ] || fail "the trick was not set up"
systemctl restart erf-app-checklink.service 2>/dev/null || true
[ "$(stat -c %U /var/lib/check-victim)" = root ] || fail "an app got a directory of the box: it belongs to $(stat -c %U /var/lib/check-victim) now"
rm /data/apps/checklink/media/downloads
change checklink '"enabled":false'
# It keeps its generated secrets; nobody else can read them.
token() { d checka exec checka-web-1 printenv TOKEN; }
before=$(token); [[ $before =~ ^[0-9A-F]{64}$ ]] || fail "the app's secret is \"$before\""
systemctl restart erf-app-checka.target; systemctl start erf-app-checka.service
[ "$(token)" = "$before" ] || fail "the app's secret changed"
[ "$(stat -c %U:%a /var/lib/erf/secrets/apps/checka.env)" = root:600 ] || fail "others can read the app's secrets"
[ "$(d checka exec checka-web-1 printenv APP_URL)" = "http://$(hostname).local:9991" ] || fail "the app does not know its address"
ok "generated secrets; a link does not get an app someone else's directory"

# The group that the firewall lets through during a download. compose.ts keeps it from apps; see checks/08d.
busybox=$(image busybox) gid=$(($(sed -n 's/^erf-checkb:\(.*\):.*/\1/p' /etc/subgid) + 65534))
as() { d checkb run --rm --network host --cap-drop ALL --user $1 $busybox nc -w 3 1.1.1.1 80 </dev/null >/dev/null 2>&1; }
! as 1000:65535 || fail "Docker's group is let through without a download"
nft add element inet erf downloading "{ $gid timeout 1m }"
as 1000:65535 || fail "control: Docker's group is not let through during a download, so this proves nothing"
! as 1000:1000 || fail "another group is let through during a download"
nft delete element inet erf downloading "{ $gid }"
ok "only Docker's group gets out during a download"
EOF

! wants names || box <<'EOF'
get() { d checkn exec checkn-web-1 wget -T 8 -qO /dev/null "$@" 2>/dev/null; }
get http://example.com/ || fail "a listed name is not reachable"
get http://www.example.com/ || fail "a name below a listed one is not reachable"
! get http://example.org/ || fail "an unlisted name is reachable"
! d checkn exec checkn-web-1 nslookup example.org 1.1.1.1 >/dev/null 2>&1 || fail "asking another server helps"
! get http://1.1.1.1/ || fail "an address without a name is reachable"
open() { nft list set inet erf names_checkn | grep -q expires; }
open || fail "the resolver did not open the firewall"
systemctl reload erf-egress
open || fail "a reload forgets open names"
log() { journalctl --namespace=erf-names -u erf-names-checkn -o cat --no-pager; }
for name in example.com example.org; do grep -q "query\[A\] $name" < <(log) || fail "$name is not in the log"; done
! journalctl -b -o cat --no-pager | grep -q "query\[A\]" || fail "names are in the box's own log as well, which keeps them longer"
[ "$(systemd-analyze cat-config systemd/journald@erf-names.conf | grep -c '^MaxRetentionSec=30day')" = 1 ] || fail "the log of names has no end"
ok "names: the listed ones, and a log of all"

# What people choose wins from the catalog, part by part.
choose() { settled; jq "$1" /etc/nixos/state.json > /tmp/state.json; cp /tmp/state.json /etc/nixos/state.json; platform "$1"; }
choose '.apps.checkn.egress = { internet: { mode: "none" } }'
systemctl start erf-app-checkn.service
! get http://example.com/ || fail "an app reaches what people took away"
grep -q 'ip daddr { 10.66.0.2 }\|ip daddr 10.66.0.2' < <(nft list chain inet erf app_checkn) || fail "choosing one part changed another"
jq '.apps.checkn.ingress = { from: "public" }' /etc/nixos/state.json > /tmp/state.json; cp /tmp/state.json /etc/nixos/state.json
out=$(nixos-rebuild build --flake /etc/nixos#box 2>&1) && fail "an app is said to be public"
grep -q 'ingress.from' <<<"$out" || fail "refused public with: $out"
git checkout -q state.json; choose 'del(.apps.checkn.egress)'
systemctl start erf-app-checkn.service; get http://example.com/ || fail "the catalog's choice is not back"
ok "choices in state.json"
EOF

! wants limits || box <<'EOF'
engine=$(systemctl show -p InvocationID --value user@$(id -u erf-checka)); pid=$(pgrep -u erf-checka -x dockerd | head -n 1)
web=$(d checka inspect -f '{{.State.StartedAt}}' checka-web-1)
restarts() { d checka inspect -f '{{.RestartCount}}' checka-hog-1; }
running() { until [ "$(d checka inspect -f '{{.State.Status}}' checka-hog-1)" = running ]; do sleep 0.5; done; }
slowest=0
for i in 1 2 3; do
  running; n=$(restarts); start=$(date +%s%N); d checka exec checka-hog-1 touch /tmp/go
  until [ "$(restarts)" -gt $n ]; do
    [ $(( ($(date +%s%N) - start) / 1000000000 )) -lt 60 ] || fail "the hog neither dies nor stops: $(tr '\n' ' ' < $(slice checka)/memory.events)"
    ms=$(curl -s -m 10 -o /dev/null -w '%{time_total}' --unix-socket /run/erf-dashboard/admin.sock localhost/api/apps | awk '{ print int($1 * 1000) }'); [ $ms -le $slowest ] || slowest=$ms
    answers 9992 || fail "a neighbour does not answer"
    sleep 0.1
  done
  echo "memory hog $i killed after $(( ($(date +%s%N) - start) / 1000000 )) ms"
done
[ "$(pgrep -u erf-checka -x dockerd | head -n 1)" = "$pid" ] || fail "Docker died instead"
[ "$(d checka inspect -f '{{.State.StartedAt}}' checka-web-1)" = "$web" ] || fail "another container died"
echo "dashboard's slowest answer: $slowest ms"
[ $slowest -lt 1000 ] || fail "the dashboard was too slow"

running
d checka exec -d checka-hog-1 sh -c 'f() { f | f & }; f; sleep 5; kill -9 -1' || true
for _ in $(seq 10); do answers 9992 || fail "a neighbour does not answer during a fork bomb"; sleep 0.5; done
echo "fork bomb: $(cat $(slice checka)/pids.peak) processes at most"
d checka restart -t 1 checka-hog-1 >/dev/null
[ "$(pgrep -u erf-checka -x dockerd | head -n 1)" = "$pid" ] || fail "Docker died of a fork bomb"
answers 9991 || fail "the app does not answer after a fork bomb"
[ "$(systemctl show -p InvocationID --value user@$(id -u erf-checka))" = "$engine" ] || fail "the realm restarted"

# Its share of the disk; the count is what the dashboard shows.
u=$(id -u erf-checka)
used() { sync -f /data; systemctl start erf-disk-usage; awk -F, -v id=$u '$1 == id { print int($2 / 1048576) }' /run/erf/disk.csv; }
before=$(used); limit=$((before + 100))
btrfs qgroup limit ${limit}M 1/$u /data
# Also from a place that did not exist when the limit was set.
runuser -u erf-checka -- $(command -v btrfs) subvolume create /data/apps/checka/more >/dev/null
for dir in data more; do
  out=$(runuser -u erf-checka -- dd if=/dev/zero of=/data/apps/checka/$dir/big bs=1M count=300 2>&1 || true)
  grep -qi "quota exceeded" <<<"$out" || fail "writes past its disk limit in $dir: $out"
done
now=$(used); [ $now -gt $((limit - 10)) ] && [ $now -le $limit ] || fail "the count is off: $now MiB at a limit of $limit"
answers 9991 || fail "an app with a full disk is gone"
btrfs qgroup limit none 1/$u /data; rm -f /data/apps/checka/{data,more}/big
btrfs subvolume delete /data/apps/checka/more >/dev/null

# The numbers people see come from the slice.
d checka exec -d checka-web-1 timeout 12 sh -c 'while :; do :; done'
usage() { awk '/^usage_usec/ { print $2 }' $(slice checka)/cpu.stat; }
before=$(usage); sleep 5; share=$(( ($(usage) - before) / 50000 ))
[ $share -gt 80 ] && [ $share -lt 130 ] || fail "the slice counts $share % of a CPU for a busy loop"
ok "limits"
EOF

! wants updates || box <<'EOF'
# An update is a new version of the platform, with everything the box had running.
update() {
  settled; touch /var/lib/erf/update; while [ -e /var/lib/erf/update ]; do sleep 0.2; done
  settled; id=$(basename "$(ls -t /var/lib/erf/apply/update-*.json | head -n 1)" .json); await $id $1
}
system() { readlink -f /run/current-system; }
version() { d checka exec checka-web-1 busybox | sed -n '1s/.*v\([0-9.]*\).*/\1/p'; }
yml=$src/apps/checka/compose.yml
cp $yml /tmp/yml
trap 'cp /tmp/yml $yml' EXIT
grep -q "^1.37" <<<"$(version)" || fail "version $(version) before the check"
data=$(date +%s); d checka exec checka-web-1 sh -c "echo $data > /data/x"

sed -i "s|$(image busybox)|$(image older)|" $yml
update applied
grep -q "^1.36" <<<"$(version)" || fail "still version $(version)"
[ "$(d checka image ls -q | sort -u | wc -l)" = 1 ] || fail "the previous version's images are still there"
ok "a good update"

good=$(system); lock=$(git rev-parse HEAD:flake.lock)
same() {
  [ "$(system)" = "$good" ] || fail "not back on the previous system"
  [ "$(git rev-parse HEAD:flake.lock)" = "$lock" ] || fail "the broken version stays in git"
  grep -q "^1.36" <<<"$(version)" || fail "version $(version) after undoing"
  answers 9991 || fail "the app does not answer after undoing"
  [ "$(d checka exec checka-web-1 cat /data/x)" = $data ] || fail "lost data"
}
reason() { [ "$(status $id reason)" = "$1" ] || fail "reason: $(status $id reason)"; }
web=$(d checka inspect -f '{{.State.StartedAt}}' checka-web-1)
sed -i "s|image: .*|image: localhost:5999/check/busybox@sha256:$(printf '%064d' 0)|" $yml
update reverted; reason "checka: couldn't download the app"
same; [ "$(d checka inspect -f '{{.State.StartedAt}}' checka-web-1)" = "$web" ] || fail "the app stopped for a version that could not be downloaded"
ok "a broken digest: undone, the app never stopped"

sed 's/restart: unless-stopped/&\n    pid: host/' /tmp/yml > $yml
update reverted; reason "checka can't be installed: its part \"hog\" wants to see all programs on the box (pid: host); its part \"web\" wants to see all programs on the box (pid: host)"
same; ok "a version that wants too much: undone"

# However long it may take to start: once Docker says that it is not healthy, it is over.
sed 's|"wget", .*\]|"false"]|' /tmp/yml > $yml
sed -i 's/startTimeout = 60/startTimeout = 600/' $src/apps/checka/default.nix
start=$(date +%s); update reverted; reason "checka: the app keeps crashing"
same
unhealthy=$(grep -m 1 "is unhealthy" < <(journalctl -u erf-app-checka --since "@$start" -o short-unix --no-pager) | cut -d. -f1)
seconds=$(($(status $id time) - unhealthy))
echo "a version that never gets healthy: undone, and the old one healthy again, after $seconds s"
[ $seconds -le 15 ] || fail "undoing it takes too long"
ok "a version that never gets healthy: undone at once"

cp /tmp/yml $yml; update applied
grep -q "^1.37" <<<"$(version)" || fail "version $(version) at the end"
ok "updates"
EOF

if wants cuts; then
  box <<'EOF'
install checkcut
# Every file in the image, to compare with after a power cut.
d checkcut exec checkcut-web-1 sh -c 'find /app /usr /bin /lib -xdev -type f -exec md5sum {} + | sort -k 2' > /var/lib/check-cut.md5
EOF
  for moment in "during 0.2" "during 0.6" "during 1.5" "after 0" "after 1" "after 4" "after 15"; do
    read -r when seconds <<<"$moment"
    id=cut$(date +%s)
    { echo "id=$id when=$when seconds=$seconds"; cat <<'EOF'; } | { box || true; } | cut_power_on_cue
change checkcut '"enabled":false'
request $id '{"app":"checkcut","enabled":true,"running":true}'
downloading() { nft list set inet erf downloading | grep -q elements; }
until downloading; do sleep 0.02; done
[ $when = during ] || while downloading; do sleep 0.02; done
sleep $seconds
echo cue; sleep 60
EOF
    { echo "id=$id moment='$moment'"; cat <<'EOF'; } | box
start=$(date +%s); await $id applied
for _ in $(seq 60); do answers 9994 && break; sleep 1; done
answers 9994 || fail "checkcut does not answer"
d checkcut exec checkcut-web-1 sh -c 'find /app /usr /bin /lib -xdev -type f -exec md5sum {} + | sort -k 2' | cmp - /var/lib/check-cut.md5 || fail "a power cut damaged the image"
[ "$(btrfs device stats /data | awk '{ n += $2 } END { print n }')" = 0 ] || fail "btrfs found errors"
echo "ok: power cut ($moment), running $(($(date +%s) - start)) s after login"
EOF
  done
fi
echo PASS
