#!/usr/bin/env bash
# Wi-Fi in the test box with the kernel's simulated radios: the box's, a home router's (hostapd and dnsmasq) and a phone's,
# those two in network namespaces. Networks come from `erf wifi add --box` on this Mac, the dashboard's code and the box's own setup
# network. Not covered: real cards, their firmware, distance. Takes the box off the network for a few minutes.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/checks/target.sh"
work=$(mktemp -d)
fail() { echo "FAIL: $1"; exit 1; }

[ -n "${SKIP_SWITCH:-}" ] || "$repo/checks/01-skeleton.sh" | tail -n 1

lib='
set -euo pipefail
fail() { echo "FAIL: $1"; journalctl -u wpa_supplicant -n 15 --no-pager -o cat; exit 1; }
tool() { for path in $(nix build --no-link --print-out-paths "nixpkgs#$1" 2>/dev/null); do [ ! -d $path/bin ] || { echo $path; return; }; done; }
router() { ip netns exec erf-router "$@"; }
# access_point <name> <password> <key management> <management frame protection>
access_point() {
  { ! [ -e /run/erf-hostapd.pid ] || kill $(cat /run/erf-hostapd.pid); } 2>/dev/null || true; sleep 1
  printf "%s\n" interface=wlan1 bridge=lan driver=nl80211 hw_mode=g channel=6 "ssid=$1" wpa=2 rsn_pairwise=CCMP "wpa_passphrase=$2" "wpa_key_mgmt=$3" ieee80211w=$4 sae_require_mfp=1 > /run/erf-hostapd.conf
  router $(tool hostapd)/bin/hostapd -B -P /run/erf-hostapd.pid /run/erf-hostapd.conf > /tmp/check-14-hostapd || fail "no access point: $(cat /tmp/check-14-hostapd)"
  # Until the box has noticed that the one before is gone.
  sleep 5
}
# joined <name>: within two minutes, with an address from that router
joined() {
  for _ in $(seq 120); do
    ! wpa_cli -p /run/wpa_supplicant/control -i wlan0 status | grep -qx "ssid=$1" || address=$(ip -4 -br addr show dev wlan0 | grep -o "10\.99\.77\.[0-9]*" || true)
    [ -z "${address:-}" ] || break; sleep 1
  done
  [ -n "${address:-}" ] || fail "the box does not join $1: $(wpa_cli -p /run/wpa_supplicant/control -i wlan0 status) $(ip -br addr show dev wlan0)"
  router curl -sf --connect-timeout 2 --retry 30 --retry-delay 1 --retry-all-errors -o /dev/null http://$address/api/session || fail "the dashboard does not answer over Wi-Fi"
}
'
box() { on_box bash -c "$lib$(cat)"; }
cleanup() {
  [ -z "${way:-}" ] || kill "$way" 2>/dev/null || true
  rm -rf "$work"
  box <<'EOF'
[ ! -e /run/erf-hostapd.pid ] || kill $(cat /run/erf-hostapd.pid) 2>/dev/null || true
for space in erf-router erf-phone; do
  ip netns pids $space 2>/dev/null | xargs -r kill || true
  ip netns del $space 2>/dev/null || true
done
rm -rf /run/systemd/system/erf-wifi.service.d; systemctl daemon-reload
ip link del erfcable 2>/dev/null || true
systemctl stop erf-check-14 wpa_supplicant erf-wifi 2>/dev/null || true
for _ in $(seq 10); do ! modprobe -r mac80211_hwsim 2>/dev/null || break; sleep 1; done
rm -rf /etc/wpa_supplicant/imperative.conf /tmp/check-14* /run/erf-hostapd* /var/lib/dhcpcd/wlan*.lease* /var/lib/dhcpcd/erfcable.lease*
systemctl restart wpa_supplicant erf-wifi
EOF
}
trap cleanup EXIT
cleanup
# How the CLI gets to it: with an address only.
case $target in
  lab:*) if [ "$lab_host" = localhost ]; then address=127.0.0.1:$target_port; else "${lab_ssh[@]}" -N -L "2299:127.0.0.1:$target_port" "$lab_host" & way=$!; address=127.0.0.1:2299; fi ;;
  lima:*) address=$target_host:${target_ssh[1]} ;;
  *) address=$target_host ;;
esac
mkdir -p "$work/fleet/boxes/erf"

box <<'EOF'
[ -z "$(systemctl --failed --plain --no-legend)" ] || fail "failed units without a Wi-Fi card: $(systemctl --failed --plain --no-legend)"
echo "ok: a box without a Wi-Fi card"
systemctl stop wpa_supplicant erf-wifi
modprobe mac80211_hwsim radios=3
for _ in $(seq 20); do [ ! -e /sys/class/net/wlan2 ] || break; sleep 0.5; done
ip netns add erf-phone
$(tool iw)/bin/iw phy "$(cat /sys/class/net/wlan2/phy80211/name)" set netns name erf-phone
ip netns add erf-router
$(tool iw)/bin/iw phy "$(cat /sys/class/net/wlan1/phy80211/name)" set netns name erf-router
# The router's own network: Wi-Fi and, later, a cable to the box.
ip -n erf-router link set lo up; ip -n erf-router link add lan type bridge; ip -n erf-router link set lan up
ip -n erf-router addr add 10.99.77.1/24 dev lan
router $(tool dnsmasq)/bin/dnsmasq --conf-file=/dev/null --user=root --no-resolv --no-hosts --domain=internal --interface=lan --bind-interfaces \
  --dhcp-range=10.99.77.10,10.99.77.50,1h --dhcp-option=3 --dhcp-option=6 --dhcp-leasefile=/tmp/check-14-leases --pid-file=/tmp/check-14-dnsmasq.pid
systemctl start wpa_supplicant erf-wifi
EOF

touch "$work/fleet/boxes/erf/host.nix"
echo "erf.local,erf.internal $(box <<<'cut -d" " -f1,2 /etc/ssh/ssh_host_ed25519_key.pub')" > "$work/fleet/known_hosts"
# The box's own erf, from here.
its_own=(env "ERF_FLEET=$work/fleet" "$repo/packages/cli/erf.ts" --box erf --target "$address")
adds=("${its_own[@]}" wifi add)
# types <name> <password> [redirection]: at a terminal; what that shows is in $shown.
types() {
  # Only the one of Linux takes a command like this.
  script --version > /dev/null 2>&1 || { "${adds[@]}" "$1" <<<"$2"; return; }
  shown=$({ sleep 10; echo "$2"; sleep 5; } | SHELL=$BASH script -qec "$(quoted "${adds[@]}" "$1")${3:-}" /dev/null) || fail "cannot type a network here: $shown"
  [[ $shown == *"Password of $1"* && $shown != *"$2"* ]] || fail "does not ask for the password here, or shows it: $shown"
}
# A QR code is as whole on a terminal here as on one of the box. checks/212 has the rest of it.
if script --version > /dev/null 2>&1; then
  for command in "remote on wireguard" "remote change --home-address 198.51.1.2" "people add Ann"; do "${its_own[@]}" $command > "$work/said" 2>&1 || fail "erf erf $command: $(cat "$work/said")"; done
  SHELL=$BASH script -qec "$(quoted "${its_own[@]}" remote add tv --person Ann)" /dev/null < /dev/null > "$work/drawn" || fail "no QR code here: $(cat -v "$work/drawn")"
  [ "$(grep -c $'\e\\[97;40m.*\e\\[0m' "$work/drawn")" -gt 20 ] && ! grep -q $'^\\[97;40m' "$work/drawn" || fail "the QR code on a terminal here: $(cat -v "$work/drawn" | head -n 6)"
  for command in "remote off --yes" "people remove Ann --yes"; do "${its_own[@]}" $command > "$work/said" 2>&1 || fail "erf erf $command: $(cat "$work/said")"; done
  echo "ok: a QR code from here"
fi
# A quote and a backslash: neither may end or escape anything.
password='it"s a \secret 14'

"${adds[@]}" "Our home" <<<"$password"
box <<EOF
access_point "Our home" '$password' WPA-PSK 0
joined "Our home"
echo "ok: joins WPA2 as \$address"
EOF
box <<'EOF'
[ "$(stat -c %U:%a /etc/wpa_supplicant)" = wpa_supplicant:700 ] || fail "others can look at the passwords: $(stat -c %U:%a /etc/wpa_supplicant)"
! setpriv --reuid erf --regid erf --init-groups cat /etc/wpa_supplicant/imperative.conf 2>/dev/null || fail "the dashboard's user can read the passwords"
! grep -rqsF 'secret 14' /run/current-system/etc /etc/static $(readlink -f /run/current-system) /etc/nixos || fail "the password is in the system's configuration"
cable=$(ip route show default | head -n 1 | grep -o "metric [0-9]*" | cut -d' ' -f2)
wifi=$(ip route show dev wlan0 | grep -o "metric [0-9]*" | head -n 1 | cut -d' ' -f2)
[ "$wifi" -gt "$cable" ] || fail "Wi-Fi ($wifi) goes before the cable ($cable)"
[ "$(router $(tool dnsutils)/bin/dig +short @10.99.77.1 erf.internal)" = "$(ip -4 -br addr show dev wlan0 | grep -o '10\.99\.77\.[0-9]*')" ] || fail "the router does not know the box's name"
echo "ok: password only for wpa_supplicant, cable first, name known to the router"
# Only the home network, like over a cable: the rules are per address, not per card.
ip -n erf-router addr add 100.64.9.1/24 dev lan; ip addr add 100.64.9.2/24 dev wlan0
! router curl -s -m 3 -o /dev/null http://100.64.9.2/ || fail "a public address gets in over Wi-Fi"
ip addr del 100.64.9.2/24 dev wlan0

# A cable to the same router: the box must not take itself for another one with its name.
ip link add erfcable address 02:00:00:00:00:14 type veth peer name cable netns erf-router
ip -n erf-router link set cable master lan; ip -n erf-router link set cable up; ip link set erfcable up
for _ in $(seq 40); do ! ip -4 -br addr show dev erfcable | grep -q "10\.99\.77\." || break; sleep 1; done
ip -4 -br addr show dev erfcable | grep -q "10\.99\.77\." || fail "no address over the cable"
sleep 15
[ "$(busctl call org.freedesktop.Avahi / org.freedesktop.Avahi.Server GetHostName)" = 's "erf"' ] || fail "with cable and Wi-Fi the box calls itself $(busctl call org.freedesktop.Avahi / org.freedesktop.Avahi.Server GetHostName)"
wifi=$(ip route show 10.99.77.0/24 dev wlan0 | grep -o "metric [0-9]*" | cut -d' ' -f2) cable=$(ip route show 10.99.77.0/24 dev erfcable | grep -o "metric [0-9]*" | cut -d' ' -f2)
[ "$wifi" -gt "$cable" ] || fail "Wi-Fi goes before the cable on one network"
ip link del erfcable; sleep 3
address=; joined "Our home"
echo "ok: cable and Wi-Fi on one network"
EOF

# A new router: the network is added while the old one still works, then the old one goes away.
types "Näch=ste" "another password" " > $work/said"
[ -z "${shown:-}" ] || [[ "$(cat "$work/said")" == "erf knows Näch=ste now"* && $shown != *"knows Näch"* ]] || fail "what the box says is not apart: $(cat "$work/said") and $shown"
box <<EOF
access_point "Näch=ste" "another password" SAE 2
address=; for _ in \$(seq 60); do ! wpa_cli -p /run/wpa_supplicant/control -i wlan0 status | grep -q key_mgmt=SAE || break; sleep 1; done
wpa_cli -p /run/wpa_supplicant/control -i wlan0 status | grep -q key_mgmt=SAE || fail "does not join a WPA3 network"
[ "\$(curl -s --unix-socket /run/erf-wifi/socket http://box/info | \$(tool jq.bin)/bin/jq -r .connected)" = "Näch=ste" ] || fail "does not know where it is: \$(curl -s --unix-socket /run/erf-wifi/socket http://box/info)"
echo "ok: moves to a new network, WPA3"
access_point "Our home" '$password' "WPA-PSK SAE" 1
joined "Our home"
echo "ok: goes back to one it knows"
EOF
# The same network with a new password: it replaces the old one once it has worked.
types "Our home" "changed password"
box <<'EOF'
access_point "Our home" "changed password" WPA-PSK 0
joined "Our home"
for _ in $(seq 20); do [ "$(grep -c '^network=' /etc/wpa_supplicant/imperative.conf)" != 4 ] || break; sleep 1; done
[ "$(grep -c '^network=' /etc/wpa_supplicant/imperative.conf)" = 4 ] || fail "the old password is still there"
echo "ok: new password"

# What the dashboard does: as its user, confined like it.
PATH=$PATH:$(tool jq.bin)/bin
cat > /run/erf-check-14-ask <<'ASK'
#!/run/current-system/sw/bin/bash
/run/current-system/sw/bin/curl -s -m 20 --unix-socket /run/erf-wifi/socket ${2:+-d "$2"} "http://box/$1"
ASK
chmod 755 /run/erf-check-14-ask
mapfile -t confined < <(systemctl show erf-dashboard -p ProtectSystem -p ReadWritePaths -p NoNewPrivileges -p PrivateDevices -p PrivateTmp -p RestrictNamespaces | sed 's/^/--property=/')
dashboard() { systemd-run -q --collect --pipe --wait --uid=erf --gid=erf "${confined[@]}" /run/erf-check-14-ask "$@"; }
wrong() { jq -r '.error // "none"'; }
code() { jq -r '.code // "none"'; }
! setpriv --reuid erf --regid erf --init-groups wpa_cli -p /run/wpa_supplicant/control -s /tmp -i wlan0 status >/dev/null 2>&1 || fail "the dashboard's user gets at wpa_supplicant itself"
! setpriv --reuid 35700 --regid 35700 --clear-groups /run/erf-check-14-ask info >/dev/null 2>&1 || fail "an app's user can change the Wi-Fi"
api() { curl -s --unix-socket /run/erf-dashboard/admin.sock "$@"; }
[ "$(api localhost/api/wifi | jq -r .connected)" = "Our home" ] || fail "the API does not pass it on: $(api localhost/api/wifi)"
[ "$(api -o /dev/null -w '%{http_code}' -d '{"name":"nope"}' localhost/api/wifi/forget)" = 404 ] || fail "the API does not pass on a refusal"
[ "$(api -d '{"name":"nope"}' localhost/api/wifi/forget | code)" = wifi-unknown ] || fail "the API does not say why it refuses"
[ "$(curl -s -o /dev/null -w '%{http_code}' localhost/api/wifi)" = 401 ] || fail "anyone can see the Wi-Fi without signing in"
info=$(dashboard info)
[ "$(jq -c '[.cable, .connected, (.networks[] | select(.name == "Our home") | .known, .secured, .refused, .signal > 0)]' <<<"$info")" = '[true,"Our home",true,true,false,true]' ] || fail "wrong picture: $info"
for _ in $(seq 20); do info=$(dashboard info); [ "$(jq -c '.networks[] | select(.name == "Näch=ste") | [.known, .signal]' <<<"$info")" != '[true,null]' ] || break; sleep 5; done
[ "$(jq -c '.networks[] | select(.name == "Näch=ste") | [.known, .signal]' <<<"$info")" = '[true,null]' ] || fail "wrong picture of a network out of reach: $info"
[ "$(dashboard forget '{"name":"Näch=ste"}' | wrong)" = none ] || fail "cannot forget a network"
[ "$(dashboard forget '{"name":"nope"}' | wrong)" = "the box does not know that network" ] || fail "forgets what it does not know"
[[ "$(dashboard add '{"name":"x","password":"short"}' | wrong)" == *"8 to 63"* ]] || fail "takes an impossible password"
[ "$(dashboard add '{"name":"Our home","password":null}' | wrong)" = "that network needs its password" ] || fail "would connect to anyone's open network with this name"
[ "$(dashboard add '{"name":"x","password":hunter2secret}' | wrong)" = "not JSON" ] || fail "takes what is not JSON"
[ -z "$(journalctl -u erf-wifi --no-pager | grep hunter2secret || true)" ] || fail "a password is in the journal"
systemctl restart wpa_supplicant; address=; joined "Our home"
[ "$(dashboard info | jq -r .connected)" = "Our home" ] || fail "the dashboard loses the Wi-Fi when wpa_supplicant restarts"
# A wrong password for the network it is on: nothing breaks, now or after the router was off, and the old one stays.
held=$(wpa_cli -p /run/wpa_supplicant/control -i wlan0 status | grep ^id=)
[ "$(dashboard add '{"name":"Our home","password":"not this one"}' | wrong)" = none ] || fail "cannot give a network a new password"
# Another mistake on top does not push out the one that works.
[ "$(dashboard add '{"name":"Our home","password":"nor is this"}' | wrong)" = none ] || fail "cannot correct a new password"
sleep 12
[ "$(wpa_cli -p /run/wpa_supplicant/control -i wlan0 status | grep ^id=)" = "$held" ] || fail "a new password throws the box off its network"
access_point "Our home" "changed password" WPA-PSK 0
address=; joined "Our home"
# Now the router has another one, and both are wrong.
access_point "Our home" 'a "third" \password' WPA-PSK 0
for _ in $(seq 60); do [ "$(dashboard info | jq -c '.networks[] | select(.name == "Our home") | .refused')" != true ] || break; sleep 1; done
[ "$(dashboard info | jq -c '.networks[] | select(.name == "Our home") | .refused')" = true ] || fail "does not say that the new password is wrong: $(dashboard info)"
# The right one.
[ "$(dashboard add "$(jq -nc '{ name: "Our home", password: "a \"third\" \\password" }')" | wrong)" = none ] || fail "cannot give a network a new password"
address=; joined "Our home"
for _ in $(seq 20); do [ "$(grep -c '^network=' /etc/wpa_supplicant/imperative.conf)" != 2 ] || break; sleep 1; done
[ "$(grep -c '^network=' /etc/wpa_supplicant/imperative.conf)" = 2 ] || fail "old passwords are left after the new one worked"
echo "ok: the dashboard's part"

# On the box itself, without the dashboard.
systemctl stop erf-dashboard
[[ "$(erf wifi)" == $'Cable: connected\nWi-Fi: on Our home\nNetworks it knows:\n  Our home' ]] || fail "erf wifi says: $(erf wifi)"
[ "$(erf wifi --json | jq -c '[.cable, .connected, (.networks[] | select(.known) | .name)]')" = '[true,"Our home","Our home"]' ] || fail "erf wifi --json says: $(erf wifi --json)"
[[ "$(erf wifi 2>&1 > /dev/null)" == *"erf wifi add <name>"* ]] || fail "erf wifi does not say what you can do"
[ "$(. /run/current-system/sw/share/bash-completion/completions/erf; COMP_LINE="erf wifi a" COMP_POINT=10; _erf; echo "${COMPREPLY[*]}")" = add ] || fail "Tab does not complete erf"
[[ "$(erf wifi add --help)" == *'erf wifi add "Our home"'* ]] || fail "erf wifi has no help"
code=0; erf wifi ad Elsewhere > /dev/null 2>&1 || code=$?
[ $code = 2 ] || fail "wrong use of erf wifi ends with $code"
said=$(erf wifi add Elsewhere <<<"some password") || fail "erf wifi add fails"
[ "$said" = $'erf knows Elsewhere now\nand stays on Our home as long as that works' ] || fail "erf wifi add says: $said"
[[ "$(erf wifi)" == *$'\n  Elsewhere'* ]] || fail "erf wifi does not list a new network: $(erf wifi)"
said=$(erf wifi remove Elsewhere --json 2>/dev/null) || fail "erf wifi remove fails"
[ "$(jq -c '[.name, .known, .connected]' <<<"$said")" = '["Elsewhere",false,false]' ] || fail "erf wifi remove --json says: $said"
[[ "$(erf wifi)" != *Elsewhere* ]] || fail "erf wifi remove leaves it"
! said=$(erf wifi remove Elsewhere 2>&1) || fail "forgets what it does not know"
[[ "$said" == "the box does not know that network"* ]] || fail "erf wifi remove says: $said"
! said=$(erf wifi add Elsewhere < /dev/null 2>&1) || fail "takes a network without a password that is not there"
[[ "$said" == "that network needs its password"* ]] || fail "erf wifi add without a password says: $said"
systemctl start erf-dashboard
# What the shell on Alt+F2 says about the keyboard: the key next to Tab is an A then.
grep -q "loadkeys be-latin1" /etc/issue || fail "the shell does not say how to change the keyboard"
loadkeys -q -C /dev/tty2 be-latin1 || fail "no AZERTY"
dumpkeys -C /dev/tty2 | grep -E '^keycode +16 = \+?a ' > /dev/null || fail "AZERTY does nothing: $(dumpkeys -C /dev/tty2 | grep -E '^keycode +16 ')"
loadkeys -q -C /dev/tty2 us
echo "ok: erf wifi on the box"
EOF

# No network at all: a phone connects the box. The cable goes out as well, so this runs by itself in the box.
box <<'EOF'
mkdir -p /run/systemd/system/erf-wifi.service.d
printf '[Service]\nExecStart=\n%s\n' "$(systemctl cat erf-wifi | sed -n 's/^\(ExecStart=.*\) 180 300$/\1 30 90/p')" > /run/systemd/system/erf-wifi.service.d/check.conf
grep -q ' 30 90$' /run/systemd/system/erf-wifi.service.d/check.conf || fail "cannot shorten the waiting"
systemctl daemon-reload
rm -f /var/lib/erf/setup-code /etc/wpa_supplicant/imperative.conf
systemctl restart wpa_supplicant erf-wifi
cat > /run/erf-check-14.sh <<PHONE
$(declare -f fail tool router joined)
set -euo pipefail
export PATH=/run/current-system/sw/bin:$(tool jq.bin)/bin NIX_CONFIG=
busybox=$(tool busybox)/bin/busybox
PHONE
cat >> /run/erf-check-14.sh <<'PHONE'
cable=$(ip route show default | awk '{ print $5; exit }')
trap 'code=$?; ip link set "$cable" up; echo "exit $code"' EXIT
phone() { ip netns exec erf-phone "$@"; }
# joins <password>: the phone, to the box's network, with an address from it
joins() {
  printf 'ctrl_interface=/run/erf-phone\nnetwork={\nssid="erf-setup"\npsk="%s"\n}\n' "$1" > /run/erf-phone.conf
  phone wpa_supplicant -B -i wlan2 -c /run/erf-phone.conf -P /run/erf-phone.pid >/dev/null
  for _ in $(seq 20); do ! wpa_cli -p /run/erf-phone -i wlan2 status | grep -qx wpa_state=COMPLETED || break; sleep 1; done
  wpa_cli -p /run/erf-phone -i wlan2 status | grep -qx wpa_state=COMPLETED || return 1
  phone $busybox udhcpc -i wlan2 -n -q -s /run/erf-dhcp.sh >/dev/null 2>&1
}
leaves() { kill "$(cat /run/erf-phone.pid)"; sleep 1; phone ip addr flush dev wlan2; }
printf '#!/run/current-system/sw/bin/bash\n[ "$1" != bound ] || { /run/current-system/sw/bin/ip addr add $ip/24 dev $interface; echo "$dns" > /run/erf-phone.dns; }\n' > /run/erf-dhcp.sh; chmod +x /run/erf-dhcp.sh
opened() { for _ in $(seq 180); do [ ! -s /run/erf-wifi/open ] || return 0; sleep 1; done; fail "$1"; }
visit() { phone curl -s -m 10 "$@"; }

ip link set "$cable" down
opened "the box does not open its own network"
code=$(sed -n 2p /run/erf-wifi/open)
[ "$(stat -c %U:%a /var/lib/erf/setup-code)" = root:600 ] || fail "others can read the code"
for _ in $(seq 5); do grep -q "$code" /dev/vcs1 && break; sleep 1; done
grep -q "$code" /dev/vcs1 || fail "the screen does not show the code"
! joins "WRONG-CODE1" || fail "joins with a wrong code"
leaves
joins "$code" || fail "the phone cannot join: $(wpa_cli -p /run/erf-phone -i wlan2 status)"
[ "$(cat /run/erf-phone.dns)" = 10.42.0.1 ] || fail "the phone does not ask the box for names"
[ "$(visit -o /dev/null -w '%{http_code} %{redirect_url}' --resolve captive.apple.com:80:10.42.0.1 http://captive.apple.com/hotspot-detect.html)" = "302 http://10.42.0.1/" ] || fail "a phone would not notice the page"
grep -qF 'value="Our home"' <<<"$(visit http://10.42.0.1/)" || fail "the page does not list the network: $(visit http://10.42.0.1/)"
for port in 22 5700 8080; do ! phone timeout 3 bash -c "</dev/tcp/10.42.0.1/$port" 2>/dev/null || fail "a guest reaches :$port"; done
! grep -qF hostName <<<"$(visit -f http://10.42.0.1/api/session)" || fail "a guest reaches the dashboard"
echo "ok: a phone gets the page, and nothing else"

grep -qF "Somewhere needs its password" <<<"$(visit --data-urlencode "name=" --data-urlencode "other=Somewhere" http://10.42.0.1/)" || fail "takes a typed name without a password for an open network"
curl -s -m 5 -o /dev/null http://10.42.0.1:8099/ || fail "the page is not where the next line looks"
! setpriv --reuid 35700 --regid 35700 --clear-groups curl -s -m 5 -o /dev/null http://10.42.0.1:8099/ || fail "an app can choose the box's Wi-Fi"
[ "$(stat -c %a /run/erf-wifi/open)" = 600 ] || fail "everyone on the box can read the code"
grep -qF "erf is connecting" <<<"$(visit --data-urlencode "name=Our home" --data-urlencode "password=not this one" http://10.42.0.1/)" || fail "the page does not take a network"
leaves; sleep 5
[ ! -s /run/erf-wifi/open ] || fail "its network stays open"
for _ in $(seq 100); do [ ! -s /run/erf-wifi/open ] || break; sleep 1; done
opened "its network does not come back after a wrong password"
joins "$code" || fail "the phone cannot join again"
grep -qF "did not let erf in" <<<"$(visit http://10.42.0.1/)" || fail "the page does not say what went wrong"
visit --data-urlencode "name=Our home" --data-urlencode 'password=a "third" \password' http://10.42.0.1/ >/dev/null
leaves
joined "Our home"
[ ! -e /run/erf-wifi/open ] || fail "its network is still open"
! grep -q "not this one" /etc/wpa_supplicant/imperative.conf || fail "keeps a password that was replaced"
! iptables -S INPUT | grep -q wlan0 || fail "its firewall rules are left"
echo "ok: a phone connects the box, after a wrong password too"

# The router is off, as after a power cut, and someone types the right password: the box must not forget it.
sleep 10; kill "$(cat /run/erf-hostapd.pid)"
opened "no network of its own when the router is off"
# The service starts again, as with an update, and the network breaks down: it comes back both times.
systemctl restart erf-wifi
opened "its network does not come back after a restart"
! grep -qP '^\tdisabled=1' /etc/wpa_supplicant/imperative.conf || fail "a restart switched the home network off for good: $(grep -v psk= /etc/wpa_supplicant/imperative.conf)"
systemctl restart wpa_supplicant
for _ in $(seq 60); do [ -s /run/erf-wifi/open ] || break; sleep 1; done
[ ! -s /run/erf-wifi/open ] || fail "offers a network that is not there"
opened "its network does not come back after it broke down"
joins "$code" || fail "the phone cannot join after that"
visit --data-urlencode "name=" --data-urlencode "other=Our home" --data-urlencode 'password=a "third" \password' http://10.42.0.1/ >/dev/null
leaves; sleep 5
for _ in $(seq 150); do [ ! -s /run/erf-wifi/open ] || break; sleep 1; done
joins "$code" || fail "the phone cannot join to see what happened"
grep -qF "cannot reach it yet" <<<"$(visit http://10.42.0.1/)" || fail "blames the password when the router is off"
grep -q "^network=" /etc/wpa_supplicant/imperative.conf || fail "forgot the network because its router was off"
echo "ok: remembers a network whose router is off; its own network survives restarts"

# It finds the router again by itself, between offering its own network, also with a phone still on that.
router $(ls -d /nix/store/*-hostapd-*/bin/hostapd | head -n 1) -B -P /run/erf-hostapd.pid /run/erf-hostapd.conf >/dev/null
# It looks for it only after closing its own network, so not at once.
address=; for _ in 1 2 3; do ! (joined "Our home") > /dev/null 2>&1 || break; done
joined "Our home"
echo "ok: goes back to a router that was off"
leaves

# With a keyboard, while its own network is open.
[[ "$(erf wifi)" == $'Cable: not connected\nWi-Fi: on Our home\n'* ]] || fail "erf wifi says: $(erf wifi)"
! said=$(erf wifi remove "Our home" 2>&1) || fail "forgets the only way to the box just like that"
[[ "$said" == *"--yes"* ]] || fail "erf wifi remove does not say how: $said"
erf wifi remove "Our home" --yes > /dev/null || fail "cannot forget the only network"
opened "no network of its own after the last one was forgotten"
[[ "$(erf wifi)" == *"erf-setup is open"*"knows no networks"* ]] || fail "erf wifi says: $(erf wifi)"
dashboard() { setpriv --reuid erf --regid erf --init-groups "$@"; }
[ "$(dashboard /run/erf-check-14-ask add '{"name":"x","password":"long enough"}' | jq -r .code)" = wifi-setup-open ] || fail "the dashboard gets past someone with a phone"
curl -sf --unix-socket /run/erf-wifi/root http://box/info > /dev/null || fail "root cannot use its own socket"
! dashboard curl -s --unix-socket /run/erf-wifi/root http://box/info > /dev/null || fail "the dashboard can use the socket for root"
sleep 5; [ -s /run/erf-wifi/open ] || fail "the dashboard closed the box's own network"
joins "$code" || fail "the phone cannot join before the keyboard"
visit -o /dev/null http://10.42.0.1/ || fail "no page before the keyboard"
! said=$(erf wifi add "Our home" <<<"not this one" 2>&1) || fail "does not notice a wrong password: $said"
[[ "$said" == *"Our home turned erf away: is the password right?"* ]] || fail "erf wifi add says of a wrong password: $said"
[ ! -e /run/erf-wifi/open ] || fail "its own network is open while it tries"
[[ "$(erf wifi)" == *"Our home (turned it away"* ]] || fail "erf wifi does not say that the password is wrong: $(erf wifi)"
opened "its own network does not come back after a wrong password"
# Typed, as at the box.
said=$({ sleep 5; echo 'a "third" \password'; sleep 5; } | script -qec 'erf wifi add "Our home"' /dev/null) || fail "cannot add a network while its own is open: $said"
[[ "$said" == *"erf knows Our home now"*"and is on it"* ]] || fail "erf wifi add says: $said"
[[ "$said" != *third* ]] || fail "shows the password: $said"
address=; joined "Our home"
leaves
! grep -q "not this one" /etc/wpa_supplicant/imperative.conf || fail "keeps a password that was replaced on the box"
echo "ok: a keyboard connects the box while its own network is open"

# A network without a password, which it can only see once its own is closed.
kill "$(cat /run/erf-hostapd.pid)"; sleep 1
printf "%s\n" interface=wlan1 bridge=lan driver=nl80211 hw_mode=g channel=6 ssid=Open > /run/erf-hostapd.conf
opened "no network of its own when the network it knows is gone"
router $(ls -d /nix/store/*-hostapd-*/bin/hostapd | head -n 1) -B -P /run/erf-hostapd.pid /run/erf-hostapd.conf >/dev/null
said=$(erf wifi add Open < /dev/null) || fail "cannot add an open network: $said"
[ "$said" = $'erf knows Open now\nand is on it' ] || fail "erf wifi add says of an open network: $said"
address=; joined Open
echo "ok: an open network"
PHONE
systemd-run -q --collect --unit=erf-check-14 --expand-environment=no --property=RuntimeMaxSec=2700 /run/current-system/sw/bin/bash -c '$BASH /run/erf-check-14.sh > /run/erf-check-14.log 2>&1'
EOF
for _ in $(seq 180); do
  sleep 15
  result=$(on_box bash -c 'cat /run/erf-check-14.log; systemctl is-active -q erf-check-14 || echo "exit without a result"' 2>/dev/null || true)
  ! grep -q "^exit " <<<"$result" || break
done
echo "$result" | grep -v "^exit"
grep -qx "exit 0" <<<"$result" || fail "a phone could not connect the box"
echo PASS
