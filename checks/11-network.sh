#!/usr/bin/env bash
# Who can reach the Lima box, and by which name: the admin over SSH from the Mac, and devices in network namespaces
# cabled to the box with addresses inside and outside the private ranges. Needs ~/.ssh/erf_admin.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)

[ -n "${SKIP_SWITCH:-}" ] || "$repo/checks/01-skeleton.sh" | tail -n 1

box() { limactl shell --workdir / erf -- sudo bash -c "$(cat)"; }
port=$(limactl list --format '{{.SSHLocalPort}}' erf)
as() { ssh -F none -p "$port" -o IdentityAgent=none -o IdentitiesOnly=yes -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR "$@"; }
fail() { echo "FAIL: $1"; exit 1; }

[ "$(as -i ~/.ssh/erf_admin admin@127.0.0.1 sudo id -un)" = root ] || fail "the admin cannot log in and become root"
out=$(as -o PubkeyAuthentication=no -o NumberOfPasswordPrompts=0 admin@127.0.0.1 true 2>&1) && fail "logged in without a key"
grep -qF '(publickey)' <<<"$out" || fail "sshd offers more than keys: $out"
as -i ~/.ssh/erf_admin root@127.0.0.1 true 2>/dev/null && fail "root can log in"
grep -qix 'permitrootlogin no' <<<"$(box <<<'sshd -T')" || fail "sshd allows root"
echo "ok: ssh, by key, as admin only"

box <<'EOF'
set -euo pipefail
fail() { echo "FAIL: $1"; exit 1; }
name=$(hostname)

before=$(sha256sum /etc/ssh/ssh_host_ed25519_key)
systemctl restart sshd-keygen sshd
[ "$(sha256sum /etc/ssh/ssh_host_ed25519_key)" = "$before" ] || fail "sshd replaced its host key"
[ "$(sshd -T | grep -ci '^hostkey ')" = 1 ] || fail "sshd uses host keys besides the pinned one"
echo "ok: host key is kept"

own=$(ip -4 route get 1.1.1.1 | grep -o "src [0-9.]*" | cut -d" " -f2)
resolved=$(getent ahostsv4 $name.local | awk 'NR == 1 { print $1 }')
[ -n "$resolved" ] && ip -br addr | grep -qF " $resolved/" || fail "the box does not resolve $name.local to itself: $resolved"
# With a conflict avahi would call itself <name>-2.
[ "$(busctl call org.freedesktop.Avahi / org.freedesktop.Avahi.Server GetHostName)" = "s \"$name\"" ] || fail "avahi took another name"
console=$(script -qc "agetty --show-issue --issue-file /etc/issue" /dev/null < /dev/null)
[[ $console == *"http://$name.local"* && $console == *"$own"* ]] || fail "the console does not show the dashboard and the address: $console"
echo "ok: $name.local, console"

cleanup() {
  ip netns del erf-peer 2>/dev/null || true
  ip netns del erf-cable 2>/dev/null || true
  ip link del erfpeer 2>/dev/null || true
  ip link del erfcable 2>/dev/null || true
  podman rm -f -t 0 check-11 >/dev/null 2>&1 || true
  systemctl reload firewall
}
trap cleanup EXIT
cleanup

ip netns add erf-peer
ip link add erfpeer type veth peer name eth0 netns erf-peer
ip link set erfpeer up; ip -n erf-peer link set eth0 up
for net in 10.66.0.%/24 100.64.0.%/24 fd66::%/64 2001:db8::%/64; do
  nodad=$([[ $net != *::* ]] || echo nodad)
  ip addr add ${net/\%/1} dev erfpeer $nodad; ip -n erf-peer addr add ${net/\%/2} dev eth0 $nodad
done
# The image is whatever app is on the box; what counts is a port that podman publishes.
image=$(podman images --format '{{.ID}}' | head -n 1)
server=$(nix build --no-link --print-out-paths nixpkgs#busybox)/bin/busybox
podman run -d --name check-11 -p 9999:80 -v /nix/store:/nix/store:ro --user 0 --entrypoint $server $image httpd -f -p 80 -h / >/dev/null
sleep 2
reach() { ip netns exec erf-peer timeout 3 bash -c "</dev/tcp/$1/$2" 2>/dev/null; }

for port in 22 80 5700 9999; do reach 10.66.0.1 $port || fail "a private IPv4 address cannot reach :$port"; done
for port in 22 80; do reach fd66::1 $port || fail "a private IPv6 address cannot reach :$port"; done
reach "$(ip -6 -br addr show dev erfpeer scope link | grep -om1 'fe80[^/ ]*' | head -n 1)%eth0" 80 || fail "a link-local IPv6 address cannot reach :80"
# Skoop announces itself with every address it finds, the bridge's too; clients would try that for the box's name.
tcpdump=$(nix build --no-link --print-out-paths nixpkgs#tcpdump.out)/bin/tcpdump
uplink=$(ip route show default | awk '{ print $5; exit }')
systemctl stop podman-skoop
timeout 60 $tcpdump -i $uplink -nn -v -l udp port 5353 > /tmp/check-11-mdns 2>/dev/null &
systemctl start podman-skoop
for _ in $(seq 50); do ! grep -q "_skoop._tcp.local.*:5700" /tmp/check-11-mdns || break; sleep 1; done
kill %1
grep -q "_skoop._tcp.local.*:5700" /tmp/check-11-mdns || fail "skoop does not announce itself"
! grep -q " $name\.local\. .*A 10\." /tmp/check-11-mdns || fail "an app announces the box's name with the wrong address"
echo "ok: private addresses reach ssh, the dashboard and apps"

start=$(date +%s)
for address in 100.64.0.1 2001:db8::1; do
  for port in 22 80 5700 9999; do ! reach $address $port || fail "a public address reaches :$port on $address"; done
done
[ $(($(date +%s) - start)) -lt 3 ] || fail "public addresses wait for a timeout instead of being refused"
systemctl reload firewall
! reach 100.64.0.1 9999 || fail "a public address reaches a published port after a firewall reload"
# Control: it is this rule that refuses them, not the test's network.
iptables -D INPUT -j erf-lan; iptables -D FORWARD -j erf-lan
for port in 22 80 5700 9999; do reach 100.64.0.1 $port || fail "control: :$port is unreachable without the rule too"; done
systemctl reload firewall
! reach 100.64.0.1 22 || fail "reloading the firewall does not bring the rule back"
echo "ok: other addresses are refused"

# A laptop cabled straight to the box: nobody hands out addresses. One cable only: two would both be 169.254.0.0/16.
ip link del erfpeer
ip netns add erf-cable
# A fixed MAC address, like a real card's: udev would replace a random one while dhcpcd is using it.
ip link add erfcable address 02:00:00:00:00:11 type veth peer name eth0 netns erf-cable
ip link set erfcable up; ip -n erf-cable link set eth0 up
ip -n erf-cable addr add 169.254.7.7/16 dev eth0
ip -n erf-cable route add 224.0.0.0/4 dev eth0
# Not dig: it ignores answers that do not come from the address it asked. The address is the end of the answer.
cat > /tmp/check-11.js <<JS
const socket = require("dgram").createSocket("udp4");
const query = [0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, ...["$name", "local"].flatMap((l) => [l.length, ...Buffer.from(l)]), 0, 0, 1, 0, 1];
socket.on("message", (m) => { console.log(m.subarray(-4).join(".")); process.exit(); });
socket.bind(() => socket.send(Buffer.from(query), 5353, "224.0.0.251"));
setTimeout(() => process.exit(1), 1000);
JS
bun=$(nix build --no-link --print-out-paths nixpkgs#bun)/bin/bun
for _ in $(seq 30); do
  found=$(ip netns exec erf-cable $bun /tmp/check-11.js || true)
  [ -z "$found" ] || break; sleep 1
done
[[ $found == 169.254.* ]] || fail "$name.local does not resolve over a direct cable: $(ip -br addr show dev erfcable)"
ip netns exec erf-cable curl -sf -m 5 -o /dev/null --resolve $name.local:80:$found http://$name.local/ || fail "the dashboard does not answer on $found"
echo "ok: direct cable, $name.local is $found"
EOF

box >/dev/null <<<'nix eval --raw /var/lib/erf-src#nixosConfigurations.example.config.system.build.toplevel.drvPath' || fail "the x86 example does not evaluate"
echo PASS
