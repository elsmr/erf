#!/usr/bin/env bash
# Someone has an app that she does not trust. It reaches no other app, not the box and not her home; another app reaches
# what it was allowed to, and no longer once she takes that away. Needs a box that checks/01 has been on. All the ways to
# try, also over IPv6 and on the box's own network: checks/32.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/checks/target.sh"

lib="$realm_lib$story_lib"'
me=$(ip -4 route get 1.1.1.1 | grep -o "src [0-9.]*" | cut -d" " -f2) name=$(hostname).local
at() { jq -r .apps.$1.address /etc/erf/apps.json; }
allows() { jq ".apps.$1.egress = $2" /etc/nixos/state.json > /tmp/state.json; cp /tmp/state.json /etc/nixos/state.json; switch; }
# get <app> <host> <port>
get() { in_app $1 nc -w 3 $2 $3 </dev/null >/dev/null 2>&1; }
reaches() { get "$@" || fail "$1 does not reach $2:$3"; }
blocked() { ! get "$@" || fail "$1 reaches $2:$3"; }
'
box() { on_box bash -c "$lib$(cat)"; }

box <<'EOF'
serve() { echo "exec httpd -f -p $1 -h /etc"; }
write_app /etc/nixos/apps/nosy 9981 $(image busybox) "$(serve 9981)"
write_app /etc/nixos/apps/photos 9982 $(image busybox) "$(serve 9982)"
write_app /etc/nixos/apps/guest 9983 $(image busybox) "$(serve 9983)" '
[egress]
internet = { mode = "listed", names = ["example.com"] }
lan = { mode = "listed", devices = [{ id = "10.66.0.2" }] }
apps.photos = { }'
switch

# Her television and her printer.
ip netns add check-lan; ip link add checklan type veth peer name eth0 netns check-lan
ip link set checklan up; ip -n check-lan link set eth0 up; ip addr add 10.66.0.1/24 dev checklan
for n in 2 3; do ip -n check-lan addr add 10.66.0.$n/24 dev eth0; done
bb=$(nix build --no-link --print-out-paths nixpkgs#pkgsStatic.busybox)/bin/busybox
ip netns exec check-lan $bb httpd -p 80 -h /etc; systemctl reload erf-egress

claims
for app in photos guest; do does apps/$app/install "{}"; done; acts nosy install; for app in photos guest; do until_true sees apps ".apps.$app | .busy == null and .failure == null and .healthy"; done
in_app photos sh -c "echo beach > /data/photo"
did "installs three apps"

for to in "$me 9982" "$me 80" "$me 22" "10.66.0.1 80" "10.66.0.2 80" "1.1.1.1 80" "$name 80" "photos 80" "$(at photos) 80" "$(at photos) 9982"; do blocked nosy $to; done
for host in example.com photos; do ! in_app nosy nslookup $host >/dev/null 2>&1 || fail "nosy looks up $host"; done
# Even as whoever controls its Docker, which is more than the app itself gets.
mighty() { d nosy run --rm --privileged --pid=host -v /:/h $(image busybox) "$@" 2>&1; }
for path in /h/data/apps/photos /h/data/realms/photos /h/var/lib/erf/secrets /h/root; do
  grep -q "Permission denied" <<<"$(mighty ls $path || true)" || fail "nosy reads $path"
done
grep -q "Permission denied" <<<"$(mighty touch /h/etc/nixos/x || true)" || fail "nosy writes to the settings"
grep -q "not permitted" <<<"$(mighty kill -9 $(pgrep -u erf-photos -x dockerd | head -n 1) || true)" || fail "nosy stops photos"
did "has an app that reaches no other app, not the box, not her home and not the internet"

for to in "$me 9982" "photos 80" "photos 9982" "10.66.0.2 80" "example.com 80"; do reaches guest $to; done
for to in "$me 9981" "nosy 80" "$(at nosy) 80" "photos 22" "photos 9983" "$name 9982" "$me 80" "$me 22" "10.66.0.3 80" "1.1.1.1 80"; do blocked guest $to; done
ip netns exec check-lan curl -s -m 5 -o /dev/null http://10.66.0.1:9982/ || fail "her home does not reach photos"
did "has one that reaches what it may, and no more"

ip netns exec check-lan $bb nc -l -p 82 > /tmp/got 2>/dev/null & device=$!
d guest exec -d guest-web-1 sh -c "while :; do printf x; sleep 0.1; done | nc 10.66.0.2 82"
sleep 1; [ -s /tmp/got ] || fail "control: no open connection"
started=$(d guest inspect -f '{{.State.StartedAt}}' guest-web-1)
allows guest '{ lan: { mode: "none" }, apps: [] }'
size=$(stat -c %s /tmp/got); sleep 1; [ $(stat -c %s /tmp/got) = $size ] || fail "an open connection goes on"
kill $device 2>/dev/null || true
blocked guest 10.66.0.2 80; blocked guest $me 9982; blocked guest photos 80; blocked guest $(at photos) 80; reaches guest example.com 80
[ "$(d guest inspect -f '{{.State.StartedAt}}' guest-web-1)" = "$started" ] || fail "control: guest was restarted, which ends connections too"
did "takes that away, which ends at once what was open"

started=$(d nosy inspect -f '{{.State.StartedAt}}' nosy-web-1)
allows nosy '{ apps: ["photos"] }'
until_true get nosy photos 80; blocked nosy guest 80; blocked nosy $me 80; ! in_app nosy nslookup example.com >/dev/null 2>&1 || fail "nosy looks up names on the internet"
allows nosy '{ apps: [] }'
blocked nosy photos 80; blocked nosy $(at photos) 80
[ "$(d nosy inspect -f '{{.State.StartedAt}}' nosy-web-1)" = "$started" ] || fail "nosy was restarted"
did "gives one without internet another app, and takes it away, while it runs"

nft flush chain inet erf output
for to in "$me 9982" "$(at photos) 80" "$me 80" "10.66.0.2 80"; do get nosy $to || fail "control: nosy does not reach $to without the rules either"; done
systemctl reload erf-egress; blocked nosy $me 9982; blocked nosy $(at photos) 80
did "is safe because of the rules: without them it reaches all of that"
EOF
echo PASS
