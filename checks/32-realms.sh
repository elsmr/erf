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
# choose <jq filter>: what people choose, in state.json
choose() { settled; jq "$1" /etc/nixos/state.json > /tmp/state.json; cp /tmp/state.json /etc/nixos/state.json; platform "$1"; }
answers() { curl -s -m 5 -o /dev/null localhost:$1; }
# names <app>: its set of opened addresses in use
names() { nft list chain inet erf app_$1 | grep -o "names_$1_[0-9a-f]*"; }
own() { ip -4 route get 1.1.1.1 | grep -o "src [0-9.]*" | cut -d" " -f2; }
platform() {
  settled; nix flake update erf --flake /etc/nixos 2>/dev/null; git commit -qam "box: $1" || true
  nixos-rebuild switch --flake /etc/nixos#box > /tmp/switch.log 2>&1 || { tail -n 30 /tmp/switch.log; fail "switch: $1"; }
}
# app <id> <port> <more lines for app.toml> < compose.yml
app() {
  mkdir -p $src/apps/$1; cat > $src/apps/$1/compose.yml; cp $src/apps/jackett/icon.png $src/apps/$1/
  printf "%s\n" "manifestVersion = 1" "version = \"1.0-1\"" "uid = $((30000 + $2))" "name = \"$1\"" "ports.web.port = $2" "startTimeout = 60" "$3" > $src/apps/$1/app.toml
}
# alter <line>: in the app.toml of checka, instead of the one with that key
alter() { { echo "$1"; grep -v "^${1%% *} " $src/apps/checka/app.toml; } > /tmp/altered.toml; cp /tmp/altered.toml $src/apps/checka/app.toml; }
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
app checka 9991 $'limits.memory = "300M"\nsecrets.TOKEN = "${hex:32}"' <<YML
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
app checkb 9992 'hostNetwork = { }' <<YML
name: checkb
services:
  web:
    image: $(image busybox)
    user: "0:0"
    restart: unless-stopped
    network_mode: host
    command: ["httpd", "-f", "-p", "9992", "-h", "/etc"]
YML
app checkn 9993 '
[egress]
internet = { mode = "listed", names = ["example.com"] }
lan = { mode = "listed", devices = [{ id = "10.66.0.2" }] }
apps.checka = { }' <<YML
name: checkn
services:
  web:
    image: $(image busybox)
    restart: unless-stopped
    command: ["httpd", "-f", "-p", "9993", "-h", "/etc"]
    stop_grace_period: 1s
    ports: ["9993:9993"]
YML
# Only its rules are tried, so it is not installed.
app checkhome 9996 'egress = { internet.mode = "open", lan.mode = "all", apps.jackett = { } }' <<YML
name: checkhome
services: { web: { image: "$(image busybox)" } }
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
# When told to, it needs longer than the 60 seconds that it gets.
app checkslow 9997 "" <<YML
name: checkslow
services:
  web:
    image: $(image busybox)
    restart: unless-stopped
    command: ["sh", "-c", "[ ! -e /data/slow ] || sleep 80; exec httpd -f -p 9997 -h /etc"]
    stop_grace_period: 1s
    ports: ["9997:9997"]
    volumes: ["./data:/data"]
    healthcheck: { test: ["CMD", "nc", "-z", "127.0.0.1", "9997"], interval: 2s, start_period: 10m }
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
    volumes: ["./media:/media"]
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
# The home network is not the box itself, which is on it. As checkhome, which may use all of it.
as() { setpriv --reuid $(id -u erf-$1) --regid $(id -g erf-$1) --clear-groups bash -c "$2" 2>/dev/null; }
opens() { as $1 "timeout 3 bash -c '</dev/tcp/$2/$3'"; }
opens checkhome 10.66.0.2 80 && opens checkhome fd66::2 81 || fail "checkhome does not reach the home network"
opens checkhome $me 9117 || fail "checkhome does not reach jackett"
linklocal=$(ip -6 -br addr show dev checklan scope link | grep -om1 'fe80[^/ ]*' | head -n 1)%checklan
for host in $me 127.0.0.1 10.66.0.1 203.0.113.1 ::1 fd66::1 $linklocal; do
  for port in 80 22 9991 5999; do ! opens checkhome $host $port || fail "an app with the home network reaches the box on $host, port $port"; done
done
# Nor do others get to shout there.
for group in 224.0.0.251/5353 239.255.255.250/1900; do
  as checkhome "echo x > /dev/udp/$group" || fail "control: checkhome can't send to $group"
  ! as checkb "echo x > /dev/udp/$group" || fail "an app without the home network sends to $group"
done
nft add element inet erf $(names checkn) '{ 239.255.255.250 }'
! as checkn "echo x > /dev/udp/239.255.255.250/1900" || fail "a site's address opens the home network"
nft delete element inet erf $(names checkn) '{ 239.255.255.250 }'
# Builds run outside of all rules and limits.
! runuser -u erf-checka -- nix store info --store daemon >/dev/null 2>&1 || fail "an app may use the box's Nix"
runuser -u admin -- nix store info --store daemon >/dev/null 2>&1 || fail "control: nobody may use the box's Nix"
! setpriv --reuid 45000 --regid 45000 --clear-groups curl -s -m 3 -o /dev/null http://10.66.0.2/ || fail "an app that the rules don't know reaches the home network"
ok "what is granted, and no more"

# What people take away ends at once, also in the middle of it: TCP, UDP, and to another app.
ip netns exec check-lan $bb nc -l -p 82 > /tmp/got-tcp & ip netns exec check-lan $bb nc -u -l -p 83 > /tmp/got-udp &
talks() { d checkn exec -d checkn-web-1 sh -c "while :; do printf x; sleep 0.1; done | nc $*"; }
talks 10.66.0.2 82; talks -u 10.66.0.2 83; talks $me 9991
got() { stat -c %s /tmp/got-tcp /tmp/got-udp; d checkn exec checkn-web-1 pgrep -f "^nc $me 9991" || true; }
sleep 2; [ "$(got | awk '$1 > 0' | wc -l)" = 3 ] || fail "the connections were not set up: $(got)"
started=$(d checkn inspect -f '{{.State.StartedAt}}' checkn-web-1)
choose '.apps.checkn.egress = { lan: { mode: "none" }, apps: [] }'
[ "$(d checkn inspect -f '{{.State.StartedAt}}' checkn-web-1)" = "$started" ] || fail "the app was restarted, so this proves nothing"
before=$(got); sleep 2; [ "$(got)" = "$before" ] && [ $(wc -l <<<"$before") = 2 ] || fail "an open connection outlives its grant: $before, then $(got)"
ip netns pids check-lan | xargs -r ps -o pid=,args= -p | awk '/ nc /{ print $1 }' | xargs -r kill || true
choose 'del(.apps.checkn.egress)'
ok "what is taken away ends at once"

# Visitors, by their own address.
for port in 9117 9991 9992; do ip netns exec check-lan curl -s -m 5 -o /dev/null http://10.66.0.1:$port/ || fail "the home network does not reach :$port"; done
said=$(journalctl --namespace=erf-apps -q -o cat -n 20 --no-pager CONTAINER_NAME=checka-web-1)
grep -q "10\.66\.0\.2" <<<"$said" || fail "the app does not see a visitor's address: $said"
ok "the home network reaches apps"

# Control: it is these rules that refuse.
nft flush chain inet erf output
for target in $me:9117 $me:80 $me:22 10.66.0.2:80; do connects checka $target || fail "control: checka does not reach $target without the rules"; done
for target in 127.0.0.1:9117 127.0.0.1:80; do connects checkb $target || fail "control: checkb does not reach $target without the rules"; done
systemctl reload erf-egress
! connects checka $me:9117 || fail "a reload does not bring the rules back"

# A set that can't become what it is now: the rules replace all there is.
d checkn exec checkn-web-1 wget -T 8 -qO /dev/null http://example.com/ || fail "control: a listed site is not reachable"
nft delete table inet erf; nft add table inet erf; nft 'add set inet erf home { type inet_service; }'; nft 'add element inet erf home { 80, 443 }'
systemctl reload erf-egress || fail "rules of an older version keep the new ones out"
! connects checka $me:9117 && connects checkn 10.66.0.2:80 || fail "not the right rules after replacing older ones"
d checkn exec checkn-web-1 wget -T 8 -qO /dev/null http://example.com/ || fail "a listed site is not reachable after replacing older rules"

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
media=/data/apps/checklink/media
[ "$(stat -c %u $media)" = $(($(sed -n 's/^erf-checklink:\(.*\):.*/\1/p' /etc/subuid) + 999)) ] || fail "the app's directory belongs to $(stat -c %u $media)"
rm -rf /var/lib/check-victim; mkdir /var/lib/check-victim
runuser -u erf-checklink -- sh -c "mv $media $media.old && ln -s /var/lib/check-victim $media"
[ -L $media ] || fail "the trick was not set up"
systemctl restart erf-app-checklink.service 2>/dev/null || true
[ "$(stat -c %U /var/lib/check-victim)" = root ] || fail "an app got a directory of the box: it belongs to $(stat -c %U /var/lib/check-victim) now"
rm $media
change checklink '"enabled":false'
# It keeps its generated secrets; nobody else can read them.
token() { d checka exec checka-web-1 printenv TOKEN; }
before=$(token); [[ $before =~ ^[0-9a-f]{64}$ ]] || fail "the app's secret is \"$before\""
systemctl restart erf-app-checka.target; systemctl start erf-app-checka.service
[ "$(token)" = "$before" ] || fail "the app's secret changed"
[ "$(stat -c %U:%a /var/lib/erf/secrets/apps/checka.env)" = root:600 ] || fail "others can read the app's secrets"
[ "$(d checka exec checka-web-1 printenv APP_URL)" = "http://$(hostname).local:9991" ] || fail "the app does not know its address"
# Whatever a secret is called: none of it means anything to what runs as root.
file=/var/lib/erf/secrets/apps/checka.env; cp -p $file /tmp/env; echo ': > /data/apps/checka/ran.$$' > /data/apps/checka/evil; echo BASH_ENV=/data/apps/checka/evil >> $file
systemctl restart erf-app-checka.target; systemctl start erf-app-checka.service
# By owner: in its own namespace the app is 0 as well.
[ -n "$(find /data/apps/checka -name 'ran.*' -user erf-checka)" ] || fail "control: nothing ran it"
[ -z "$(find /data/apps/checka -name 'ran.*' -user root)" ] || fail "an app's secret runs code as root"
cp -p /tmp/env $file; rm /tmp/env /data/apps/checka/{ran.*,evil}; systemctl restart erf-app-checka.target; systemctl start erf-app-checka.service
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
open() { opened=$(nft list set inet erf $(names checkn)); [[ $opened == *expires* ]]; }
open || fail "the resolver did not open the firewall: $opened"
systemctl reload erf-egress
open || fail "a reload forgets open names: $opened"
log() { journalctl --namespace=erf-names -u erf-names-checkn -o cat --no-pager; }
for name in example.com example.org; do grep -q "query\[A\] $name" < <(log) || fail "$name is not in the log"; done
! journalctl -b -o cat --no-pager | grep -q "query\[A\]" || fail "names are in the box's own log as well, which keeps them longer"
[ "$(systemd-analyze cat-config systemd/journald@erf-names.conf | grep -c '^MaxRetentionSec=30day')" = 1 ] || fail "the log of names has no end"
dig=$(nix build --no-link --print-out-paths nixpkgs#dnsutils)/bin/dig
as() { setpriv --reuid $(id -u erf-checkn) --regid $(id -g erf-checkn) --clear-groups "$@"; }
for by in +notcp +tcp; do as $dig $by +short example.com @1.1.1.1 | grep -q . || fail "no answer to a look-up ($by)"; done
[ "$(systemctl show -p NRestarts --value 'erf-names-*' | sort -u | tr -d '\n')" = 0 ] || fail "a resolver crashed: $(systemctl show -p Id,NRestarts 'erf-names-*')"
ok "names: the listed ones, and a log of all"

# A site that goes from the list closes at once, whatever the app still knows.
choose '.apps.checkn.egress = { internet: { mode: "listed", names: ["example.com", "example.org"] } }'
get http://example.org/ || fail "a site that was added is not reachable"
address=$(d checkn exec checkn-web-1 nslookup example.org 2>/dev/null | sed -n 's/^Address: \([0-9.]*\)$/\1/p' | tail -n 1)
at() { d checkn exec checkn-web-1 nc -w 3 $address 80 </dev/null >/dev/null 2>&1; }
at || fail "$address of a listed site is not reachable"
choose 'del(.apps.checkn.egress)'
! at || fail "$address stays open after its site went from the list"
get http://example.com/ || fail "the site that stayed is not reachable"

# What people choose wins from the catalog, part by part.
choose '.apps.checkn.egress = { internet: { mode: "none" } }'
systemctl start erf-app-checkn.service
! get http://example.com/ || fail "an app reaches what people took away"
grep -q 'ip daddr { 10.66.0.2 }\|ip daddr 10.66.0.2' < <(nft list chain inet erf app_checkn) || fail "choosing one part changed another"
jq '.apps.checkn.ingress = { from: "public", name: "checkn.example.com" }' /etc/nixos/state.json > /tmp/state.json; cp /tmp/state.json /etc/nixos/state.json
[ "$(nix eval --json /etc/nixos#nixosConfigurations.box.config.erf.apps.checkn.publicName 2>/dev/null)" = null ] || fail "open to everyone on a box without an address"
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
systemctl restart erf-app-checka.target; systemctl start erf-app-checka.service
size=$(df --output=size -BM /data | tail -n 1 | tr -dc 0-9); limit=$(btrfs qgroup show -r --mbytes /data | awk -v id=1/$u '$1 == id { print int($4) }')
[ $limit -gt $((size * 85 / 100)) ] && [ $limit -lt $((size * 95 / 100)) ] || fail "the limit is $limit MiB of $size"
rm -f /data/apps/checka/{data,more}/big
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
ask() { ask_update check "$(sed -n 's/.*erf.url = "\(.*\)".*/\1/p' /etc/nixos/flake.nix)" "$(nix hash path $src)"; }
update() {
  settled; ask; while [ -e /var/lib/erf/update ]; do sleep 0.2; done
  settled; id=$(basename "$(ls -t /var/lib/erf/apply/update-*.json | head -n 1)" .json); await $id $1
}
# Then it waits half a minute before it tries again.
undoFailed() { grep -q '"undoing"' /var/lib/erf/inflight.json && [ "$(systemctl show -p SubState --value erf-apply)" = auto-restart ]; } 2>/dev/null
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

cp $yml $yml.older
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

# One that is refused is off and says why. The box, and its other apps, get the update.
sed 's/restart: unless-stopped/&\n    pid: host/' $yml.older > $yml
update applied
! answers 9991 && answers 9992 || fail "not just the refused app is off"
[ "$(status refused-checka reason)" = "checka can't be installed: its part \"hog\" wants to see all programs on the box (pid: host); its part \"web\" wants to see all programs on the box (pid: host). To run it without: leaveOut = [\"pid\"] in its app.toml" ] || fail "reason: $(status refused-checka reason)"
systemctl start user@$(id -u erf-checka) 2>/dev/null && fail "its Docker runs"
request again '{"app":"checka","running":true}'; await again failed
cp $yml.older $yml; update applied; systemctl start erf-apply
for _ in $(seq 60); do ! answers 9991 || break; sleep 1; done
good=$(system); lock=$(git rev-parse HEAD:flake.lock); same
[ ! -e /var/lib/erf/apply/refused-checka.json ] || fail "still says that it is refused"
ok "a version that wants too much: only that app is off, until a next version"

# However long it may take to start: once Docker says that it is not healthy, it is over.
sed 's|"wget", .*\]|"false"]|' /tmp/yml > $yml
alter 'startTimeout = 600'
start=$(date +%s); update reverted; reason "checka: the app keeps crashing"
same
unhealthy=$(grep -m 1 "is unhealthy" < <(journalctl -u erf-app-checka --since "@$start" -o short-unix --no-pager) | cut -d. -f1)
seconds=$(($(status $id time) - unhealthy))
echo "a version that never gets healthy: undone, and the old one healthy again, after $seconds s"
[ $seconds -le 25 ] || fail "undoing it takes too long"
ok "a version that never gets healthy: undone at once"

# Rules that do not load: systemd goes on with the old ones and calls that active.
cp /tmp/yml $yml; cp $src/apps/checka/app.toml /tmp/app.toml
alter 'egress.internet.mode = "open"'
mkdir -p /run/systemd/system/erf-egress.service.d
printf '[Service]\nExecReload=\nExecReload=/run/current-system/sw/bin/false\n' > /run/systemd/system/erf-egress.service.d/x.conf; systemctl daemon-reload
ask
until undoFailed; do sleep 0.5; done
rm -r /run/systemd/system/erf-egress.service.d; systemctl daemon-reload
settled; id=$(basename "$(ls -t /var/lib/erf/apply/update-*.json | head -n 1)" .json); await $id reverted
reason "the rules for what apps can reach do not load"
same; cp /tmp/app.toml $src/apps/checka/app.toml
ok "rules that don't load: undone"

# Undoing that can't load the old rules at first: done is only when it did, or the app keeps what the new version gave it.
isOpen() { nft list chain inet erf app_checka | grep -qE '^\s*jump internet'; }
sed 's|"wget", .*\]|"false"]|' /tmp/yml > $yml
alter 'egress.internet.mode = "open"'
ask
until isOpen; do sleep 0.1; done
mkdir -p /run/systemd/system/erf-egress.service.d
printf '[Service]\nExecReload=\nExecReload=/run/current-system/sw/bin/false\n' > /run/systemd/system/erf-egress.service.d/x.conf; systemctl daemon-reload
until undoFailed; do sleep 0.5; done
isOpen || fail "control: the old rules loaded, so this proves nothing"
rm -r /run/systemd/system/erf-egress.service.d; systemctl daemon-reload
settled; id=$(basename "$(ls -t /var/lib/erf/apply/update-*.json | head -n 1)" .json); await $id reverted
same; ! isOpen || fail "undone, but the rules are still those of the new version"
cp /tmp/app.toml $src/apps/checka/app.toml
ok "an undo is only done with the old rules"

cp /tmp/yml $yml; update applied
grep -q "^1.37" <<<"$(version)" || fail "version $(version) at the end"
ok "updates"
EOF

if wants cuts; then
  box <<'EOF'
install checkcut
findmnt -no OPTIONS /data | grep -qw notreelog || fail "/data is mounted without notreelog"
containerd=$(readlink /proc/$(pgrep -u erf-checkcut -x containerd)/exe) config=/run/user/$(id -u erf-checkcut)/docker/containerd/containerd.toml
[[ $($containerd --config $config config dump) == *"sync_fs = true"* ]] || fail "containerd does not write out a layer"
# Every file in the image, to compare with after a power cut.
d checkcut exec checkcut-web-1 find /app /usr /bin /lib -xdev -type f -exec md5sum {} + | sort -k 2 > /var/lib/check-cut.md5
EOF
  # A power cut must not undo less than what came after it. Docker saves that a container is gone, not that its folder is.
  { box <<'EOF' || true; } | cut_power_on_cue
mkdir -p /data/check-order/old; echo 0 > /data/check-order/saved; sync
d checkcut rm -f checkcut-web-1 >/dev/null
mkdir /data/check-order/new; touch /data/check-order/new/file; rmdir /data/check-order/old
echo 1 > /data/check-order/saved; sync -d /data/check-order/saved
echo cue; sleep 60
EOF
  box <<'EOF'
cd /data/check-order
[ "$(cat saved)" = 1 ] || fail "control: what was saved is lost"
[ -e new/file ] && [ ! -e old ] || fail "a power cut undid what came before something that was saved"
rm -r /data/check-order
for _ in $(seq 60); do ! answers 9994 || break; sleep 1; done
answers 9994 || fail "a container that was removed just before a power cut keeps the app down"
ok "a power cut just after something was removed"
EOF
  # And in the middle: marked as dead, its folder still there. Docker stands still then, as this takes a moment only.
  { box <<'EOF' || true; } | cut_power_on_cue
config=/data/realms/checkcut/docker/containers/$(d checkcut inspect -f '{{.Id}}' checkcut-web-1)/config.v2.json
docker=$(pgrep -u erf-checkcut -x dockerd)
d checkcut rm -f checkcut-web-1 >/dev/null 2>&1 &
until grep -q '"Dead":true' $config; do [ -e $config ]; done
kill -STOP $docker
[ -e $config ]; sync; touch /var/lib/check-dead; sync -f /var/lib/check-dead
echo cue; sleep 60
EOF
  box <<'EOF'
rm /var/lib/check-dead || fail "control: the removal was over before the cut"
for _ in $(seq 60); do ! answers 9994 || break; sleep 1; done
answers 9994 || fail "a removal that a power cut interrupted keeps the app down"
ok "a power cut in the middle of a removal"
EOF
  # Docker saves its networks and ports in many steps while it starts and starts an app. Killed after each of them (two
  # writes a step), what it saved is what a power cut leaves; `boot` is how erf-dockerd knows that there was one. The delay
  # is to be in time.
  box <<'EOF'
strace=$(nix build --no-link --print-out-paths nixpkgs#strace.out)/bin/strace
home=/data/realms/checkn log=/tmp/check-saved
engine() { runuser -u erf-checkn -- env XDG_RUNTIME_DIR=/run/user/$(id -u erf-checkn) systemctl --user "$@" erf-engine; }
saved() { grep -c "fdatasync(.*= 0" $log || true; }
for step in $(seq 2 2 100); do
  engine stop; : > $log; engine start --no-block
  until docker=$(pgrep -u erf-checkn -x dockerd); do :; done
  kill -STOP $docker
  $strace -f -p $docker -e trace=fdatasync -e inject=fdatasync:delay_exit=100000 -o $log 2>/dev/null &
  until grep -q TracerPid:.[1-9] /proc/$docker/status; do sleep 0.02; done
  kill -CONT $docker
  for _ in $(seq 600); do [ $(saved) -lt $step ] && ! answers 9993 || break; sleep 0.01; done
  last=$(saved); kill -KILL $docker; echo cut > $home/boot; wait
  for _ in $(seq 50); do ! engine is-active -q || break; sleep 0.2; done
  systemctl restart erf-app-checkn || true
  for _ in $(seq 10); do ! answers 9993 || break; sleep 0.5; done
  answers 9993 || fail "cut off after $step writes of starting, the app stays down"
  [ $last -ge $step ] || break
done
[ $step -gt 20 ] && [ $step -lt 100 ] || fail "control: $step writes"
ok "cut off anywhere in $step writes of starting"
EOF
  # A database that repairs itself. Made anew at each try, it would begin again each time.
  { box <<'EOF' || true; } | cut_power_on_cue
install checkslow
touch /data/apps/checkslow/data/slow; sync -f /data/apps/checkslow
echo cue; sleep 60
EOF
  box <<'EOF'
# Not just whether it answers: it also does for a moment before the next try stops it.
for _ in $(seq 240); do ! systemctl is-active -q erf-app-checkslow || break; sleep 1; done
systemctl is-active -q erf-app-checkslow && answers 9997 || fail "an app that starts slowly after a power cut stays down"
[ "$(systemctl show -p NRestarts --value erf-app-checkslow)" -gt 0 ] || fail "control: it was there at the first try"
rm /data/apps/checkslow/data/slow
ok "a power cut, and an app that needs longer than it gets"
EOF
  short=("during 0.6" "after 1")
  moments "during 0.2" "during 0.6" "during 1.5" "after 0" "after 1" "after 4" "after 15"
  for moment in "${moments[@]}"; do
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
d checkcut exec checkcut-web-1 find /app /usr /bin /lib -xdev -type f -exec md5sum {} + > /tmp/files || fail "control: looking into the container stopped with $?"
sort -k 2 /tmp/files | diff /var/lib/check-cut.md5 - > /tmp/damage || { wc -l /tmp/files; head -n 20 /tmp/damage; fail "a power cut damaged the image"; }
[ "$(btrfs device stats /data | awk '{ n += $2 } END { print n }')" = 0 ] || fail "btrfs found errors"
echo "ok: power cut ($moment), running $(($(date +%s) - start)) s after login"
EOF
  done
fi
echo PASS
