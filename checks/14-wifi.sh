#!/usr/bin/env bash
# Wi-Fi in the test box with the kernel's simulated radios: the box's, a home router's (hostapd and dnsmasq) and a phone's,
# those two in network namespaces. A phone connects the box while it has no cable; then the network gets a new password, which
# someone types on this computer, with a cable to the same router next to it. Needs a box that checks/01 has been on. Not
# covered: real cards, their firmware, distance. Takes the box off the network for a minute or two.
set -euo pipefail
repo=$(cd "$(dirname "$0")/.." && pwd)
. "$repo/checks/target.sh"
# A connection from when the box loses its cable would otherwise hang for two minutes.
target_ssh+=(-o ConnectTimeout=3 -o ServerAliveInterval=1 -o ServerAliveCountMax=3)
work=$(mktemp -d)
fail() { echo "FAIL: $1"; exit 1; }

lib='
set -euo pipefail
PATH=$PATH:$(cat /run/erf-check-14-path 2>/dev/null || true)
fail() { echo "FAIL: $1"; journalctl -u wpa_supplicant -u erf-wifi -n 30 --no-pager -o cat; exit 1; }
router() { ip netns exec erf-router "$@"; }
# access_point <password> <key management> <management frame protection>
access_point() {
  { ! [ -e /run/erf-hostapd.pid ] || kill $(cat /run/erf-hostapd.pid); } 2>/dev/null || true; sleep 1
  printf "%s\n" interface=wlan1 bridge=lan driver=nl80211 hw_mode=g channel=6 "ssid=Our home" wpa=2 rsn_pairwise=CCMP "wpa_passphrase=$1" "wpa_key_mgmt=$2" ieee80211w=$3 sae_require_mfp=1 > /run/erf-hostapd.conf
  router hostapd -B -P /run/erf-hostapd.pid /run/erf-hostapd.conf > /tmp/check-14-hostapd || fail "no access point: $(cat /tmp/check-14-hostapd)"
}
status() { wpa_cli -p /run/wpa_supplicant/control -i wlan0 status; }
# joined: within two minutes, with an address from that router
joined() {
  local address=
  for _ in $(seq 240); do
    ! status | grep -qx "ssid=Our home" || address=$(ip -4 -br addr show dev wlan0 | grep -o "10\.99\.77\.[0-9]*" || true)
    [ -z "$address" ] || break; sleep 0.5
  done
  [ -n "$address" ] || fail "the box does not join Our home: $(status) $(ip -br addr show dev wlan0)"
  router curl -sf --connect-timeout 2 --retry 30 --retry-delay 1 --retry-all-errors -o /dev/null http://$address/api/session || fail "the dashboard does not answer over Wi-Fi"
}
'
box() { on_box bash -c "PS4='+T \$EPOCHREALTIME '; set -x; $lib$(cat)"; }
cleanup() {
  [ -z "${way:-}" ] || kill "$way" 2>/dev/null || true
  rm -rf "$work"
  # As on GitHub, where the machine is gone after it.
  [ -z "${KEEP:-}" ] || return 0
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
rm -rf /etc/wpa_supplicant/imperative.conf /tmp/check-14* /run/erf-hostapd* /run/erf-check-14* /var/lib/dhcpcd/wlan*.lease* /var/lib/dhcpcd/erfcable.lease*
systemctl restart wpa_supplicant erf-wifi
EOF
}
trap cleanup EXIT
cleanup

box <<'EOF'
[ -z "$(systemctl --failed --plain --no-legend)" ] || fail "failed units without a Wi-Fi card: $(systemctl --failed --plain --no-legend)"
echo "ok: a box without a Wi-Fi card"
NIX_CONFIG="experimental-features = nix-command flakes" nix build --no-link --print-out-paths nixpkgs#{hostapd,iw,dnsmasq,dnsutils,jq.bin,busybox} 2>/dev/null | sed 's|$|/bin|' | paste -sd: > /run/erf-check-14-path
PATH=$PATH:$(cat /run/erf-check-14-path)
systemctl stop wpa_supplicant erf-wifi
# On no network for 10 seconds instead of 3 minutes before it opens its own, and half a minute to join one.
mkdir -p /run/systemd/system/erf-wifi.service.d
printf '[Service]\nExecStart=\n%s\n' "$(systemctl cat erf-wifi | sed -n 's/^\(ExecStart=.*\) 180 300 90$/\1 10 90 30/p')" > /run/systemd/system/erf-wifi.service.d/check.conf
grep -q ' 10 90 30$' /run/systemd/system/erf-wifi.service.d/check.conf || fail "cannot shorten the waiting"
systemctl daemon-reload
rm -f /var/lib/erf/setup-code
# Only where the networks are. To look at all that these cards can do takes 9 seconds, and for the page the box waits 5.
echo "freq_list=2437" > /etc/wpa_supplicant/imperative.conf
modprobe mac80211_hwsim radios=3
for _ in $(seq 50); do [ ! -e /sys/class/net/wlan2 ] || break; sleep 0.2; done
for one in "router 1" "phone 2"; do
  read -r space card <<< "$one"
  ip netns add erf-$space; iw phy "$(cat /sys/class/net/wlan$card/phy80211/name)" set netns name erf-$space
done
# The router's own network: Wi-Fi and, later, a cable to the box.
ip -n erf-router link set lo up; ip -n erf-router link add lan type bridge; ip -n erf-router link set lan up
ip -n erf-router addr add 10.99.77.1/24 dev lan
router dnsmasq --conf-file=/dev/null --user=root --no-resolv --no-hosts --domain=internal --interface=lan --bind-interfaces \
  --dhcp-range=10.99.77.10,10.99.77.50,1h --dhcp-option=3 --dhcp-option=6 --dhcp-leasefile=/tmp/check-14-leases --pid-file=/tmp/check-14-dnsmasq.pid
# A quote and a backslash: neither may end or escape anything.
access_point 'it"s a \secret 14' WPA-PSK 0
systemctl start wpa_supplicant erf-wifi
cat > /run/erf-check-14-ask <<'ASK'
#!/run/current-system/sw/bin/bash
/run/current-system/sw/bin/curl -s -m 20 --unix-socket /run/erf-wifi/socket ${2:+-d "$2"} "http://box/$1"
ASK
chmod 755 /run/erf-check-14-ask

# No network at all: a phone connects the box. The cable goes out as well, so this runs by itself in the box.
cat > /run/erf-check-14.sh <<PHONE
$(declare -f fail router status joined)
set -euo pipefail
export PATH=$PATH
PS4='+T \$EPOCHREALTIME '; set -x
PHONE
cat >> /run/erf-check-14.sh <<'PHONE'
cable=$(ip route show default | awk '{ print $5; exit }')
trap 'code=$?; ip link set "$cable" up; echo "exit $code"' EXIT
phone() { ip netns exec erf-phone "$@"; }
phone_says() { wpa_cli -p /run/erf-phone -i wlan2 "$1"; }
# asks <password>: the phone, to be on the box's network
asks() {
  printf 'ctrl_interface=/run/erf-phone\nnetwork={\nssid="erf-setup"\npsk="%s"\nscan_freq=2437\n}\n' "$1" > /run/erf-phone.conf
  phone wpa_supplicant -B -i wlan2 -c /run/erf-phone.conf -P /run/erf-phone.pid >/dev/null
}
is_on() { phone_says status | grep -qx wpa_state=COMPLETED; }
# joins <password>: with an address from it
joins() {
  asks "$1"; for _ in $(seq 60); do ! is_on || break; sleep 0.5; done
  is_on || return 1
  phone busybox udhcpc -i wlan2 -n -q -s /run/erf-dhcp.sh >/dev/null 2>&1
}
leaves() { kill "$(cat /run/erf-phone.pid)"; sleep 1; phone ip addr flush dev wlan2; }
printf '#!/run/current-system/sw/bin/bash\n[ "$1" != bound ] || { /run/current-system/sw/bin/ip addr add $ip/24 dev $interface; echo "$dns" > /run/erf-phone.dns; }\n' > /run/erf-dhcp.sh; chmod +x /run/erf-dhcp.sh
opened() { for _ in $(seq 180); do [ ! -s /run/erf-wifi/open ] || return 0; sleep 0.5; done; fail "$1"; }
visit() { phone curl -s -m 10 "$@"; }
dashboard() { setpriv --reuid erf --regid erf --init-groups "$@"; }

ip link set "$cable" down
( set +x; for _ in $(seq 300); do echo "SCAN $EPOCHREALTIME $(wpa_cli -p /run/wpa_supplicant/control -i wlan0 status | grep wpa_state) $(wpa_cli -p /run/wpa_supplicant/control -i wlan0 scan_results | grep -c Our)"; sleep 0.5; done ) &
opened "the box does not open its own network"
code=$(sed -n 2p /run/erf-wifi/open)
[ "$(stat -c %U:%a /var/lib/erf/setup-code)" = root:600 ] || fail "others can read the code"
for _ in $(seq 10); do ! grep -q "$code" /dev/vcs1 || break; sleep 0.5; done
grep -q "$code" /dev/vcs1 || fail "the screen does not show the code"
[[ "$(erf wifi)" == *"erf-setup is open"*"knows no networks"* ]] || fail "erf wifi says: $(erf wifi)"
asks "WRONG-CODE1"
turned_away() { journalctl -u wpa_supplicant --since=-60s --no-pager -o cat | grep -q POSSIBLE-PSK-MISMATCH; }
for _ in $(seq 40); do ! turned_away || break; ! is_on || fail "joins with a wrong code"; sleep 0.5; done
turned_away && ! is_on || fail "the box does not turn a wrong code away: $(phone_says status)"
leaves
joins "$code" || fail "the phone cannot join: $(phone_says status)"
[ "$(cat /run/erf-phone.dns)" = 10.42.0.1 ] || fail "the phone does not ask the box for names"
[ "$(visit -o /dev/null -w '%{http_code} %{redirect_url}' --resolve captive.apple.com:80:10.42.0.1 http://captive.apple.com/hotspot-detect.html)" = "302 http://10.42.0.1/" ] || fail "a phone would not notice the page"
grep -qF 'value="Our home"' <<<"$(visit http://10.42.0.1/)" || fail "the page does not list the network: $(visit http://10.42.0.1/)"
tries=(); for port in 22 5700 8080; do (! phone timeout 3 bash -c "</dev/tcp/10.42.0.1/$port" 2>/dev/null) & tries+=($!); done
for one in "${tries[@]}"; do wait $one || fail "a guest reaches another port than the page's"; done
! grep -qF hostName <<<"$(visit -f http://10.42.0.1/api/session)" || fail "a guest reaches the dashboard"
echo "ok: a phone gets the page, and nothing else"

grep -qF "Somewhere needs its password" <<<"$(visit --data-urlencode "name=" --data-urlencode "other=Somewhere" http://10.42.0.1/)" || fail "takes a typed name without a password for an open network"
curl -s -m 5 -o /dev/null http://10.42.0.1:8099/ || fail "the page is not where the next line looks"
! setpriv --reuid 35700 --regid 35700 --clear-groups curl -s -m 5 -o /dev/null http://10.42.0.1:8099/ || fail "an app can choose the box's Wi-Fi"
[ "$(stat -c %a /run/erf-wifi/open)" = 600 ] || fail "everyone on the box can read the code"
[ "$(dashboard /run/erf-check-14-ask add '{"name":"x","password":"long enough"}' | jq -r .code)" = wifi-setup-open ] || fail "the dashboard gets past someone with a phone"
curl -sf --unix-socket /run/erf-wifi/root http://box/info > /dev/null || fail "root cannot use its own socket"
! dashboard curl -s --unix-socket /run/erf-wifi/root http://box/info > /dev/null || fail "the dashboard can use the socket for root"
grep -qF "erf is connecting" <<<"$(visit --data-urlencode "name=Our home" --data-urlencode "password=not this one" http://10.42.0.1/)" || fail "the page does not take a network"
leaves
for _ in $(seq 20); do [ -s /run/erf-wifi/open ] || break; sleep 0.5; done
[ ! -s /run/erf-wifi/open ] || fail "its network stays open"
opened "its network does not come back after a wrong password"
joins "$code" || fail "the phone cannot join again"
grep -qF "did not let erf in" <<<"$(visit http://10.42.0.1/)" || fail "the page does not say what went wrong"
visit --data-urlencode "name=Our home" --data-urlencode 'password=it"s a \secret 14' http://10.42.0.1/ >/dev/null
leaves
joined
[ ! -e /run/erf-wifi/open ] || fail "its network is still open"
! grep -q "not this one" /etc/wpa_supplicant/imperative.conf || fail "keeps a password that was replaced"
! iptables -S INPUT | grep -q wlan0 || fail "its firewall rules are left"
[[ "$(erf wifi)" == $'Cable: not connected\nWi-Fi: on Our home\n'* ]] || fail "erf wifi says: $(erf wifi)"
! said=$(erf wifi remove "Our home" 2>&1) || fail "forgets the only way to the box just like that"
[[ "$said" == *"--yes"* ]] || fail "erf wifi remove does not say how: $said"
echo "ok: a phone connects the box, after a wrong password too"
PHONE
systemd-run -q --collect --unit=erf-check-14 --expand-environment=no --property=RuntimeMaxSec=900 /run/current-system/sw/bin/bash -c '$BASH /run/erf-check-14.sh > /run/erf-check-14.log 2>&1'
EOF
for _ in $(seq 300); do
  sleep 2
  result=$(on_box bash -c 'cat /run/erf-check-14.log; systemctl is-active -q erf-check-14 || echo "exit without a result"' 2>/dev/null || true)
  ! grep -q "^exit " <<<"$result" || break
done
echo "$result" | grep -v "^exit"
grep -qx "exit 0" <<<"$result" || fail "a phone could not connect the box"

box <<'EOF'
journalctl -u dhcpcd -u wpa_supplicant -u erf-wifi --since=-100s -o short-precise --no-pager | sed 's/^/PRINTJ /'; ip route
[ "$(stat -c %U:%a /etc/wpa_supplicant)" = wpa_supplicant:700 ] || fail "others can look at the passwords: $(stat -c %U:%a /etc/wpa_supplicant)"
! setpriv --reuid erf --regid erf --init-groups cat /etc/wpa_supplicant/imperative.conf 2>/dev/null || fail "the dashboard's user can read the passwords"
! grep -rqsF 'secret 14' /run/current-system/etc /etc/static $(readlink -f /run/current-system) /etc/nixos || fail "the password is in the system's configuration"
metric() { ip route show "$@" | grep -o "metric [0-9]*" | head -n 1 | cut -d' ' -f2; }
# The cable is back.
for _ in $(seq 60); do cable=$(metric default || true) wifi=$(metric dev wlan0 || true); [ -z "$cable" ] || [ -z "$wifi" ] || break; sleep 0.5; done
[ "$wifi" -gt "$cable" ] || fail "Wi-Fi ($wifi) goes before the cable ($cable)"
[ "$(router dig +short @10.99.77.1 erf.internal)" = "$(ip -4 -br addr show dev wlan0 | grep -o '10\.99\.77\.[0-9]*')" ] || fail "the router does not know the box's name"
# Only the home network, like over a cable: the rules are per address, not per card.
ip -n erf-router addr add 100.64.9.1/24 dev lan; ip addr add 100.64.9.2/24 dev wlan0
! router curl -s -m 3 -o /dev/null http://100.64.9.2/ || fail "a public address gets in over Wi-Fi"
ip addr del 100.64.9.2/24 dev wlan0
echo "ok: password only for wpa_supplicant, cable first, name known to the router"

# A cable to the same router: the box must not take itself for another one with its name. It is looked at some steps later, as
# that takes a while.
ip link add erfcable address 02:00:00:00:00:14 type veth peer name cable netns erf-router
ip -n erf-router link set cable master lan; ip -n erf-router link set cable up; ip link set erfcable up
for _ in $(seq 80); do ! ip -4 -br addr show dev erfcable | grep -q "10\.99\.77\." || break; sleep 0.5; done
ip -4 -br addr show dev erfcable | grep -q "10\.99\.77\." || fail "no address over the cable"
date +%s > /run/erf-check-14-since
wifi=$(metric 10.99.77.0/24 dev wlan0) cable=$(metric 10.99.77.0/24 dev erfcable)
[ "$wifi" -gt "$cable" ] || fail "Wi-Fi goes before the cable on one network"

# What the dashboard does: as its user, confined like it.
mapfile -t confined < <(systemctl show erf-dashboard -p ProtectSystem -p ReadWritePaths -p NoNewPrivileges -p PrivateDevices -p PrivateTmp -p RestrictNamespaces | sed 's/^/--property=/')
dashboard() { systemd-run -q --collect --pipe --wait --uid=erf --gid=erf "${confined[@]}" /run/erf-check-14-ask "$@"; }
wrong() { jq -r '.error // "none"'; }
! setpriv --reuid erf --regid erf --init-groups wpa_cli -p /run/wpa_supplicant/control -s /tmp -i wlan0 status >/dev/null 2>&1 || fail "the dashboard's user gets at wpa_supplicant itself"
! setpriv --reuid 35700 --regid 35700 --clear-groups /run/erf-check-14-ask info >/dev/null 2>&1 || fail "an app's user can change the Wi-Fi"
api() { curl -s --unix-socket /run/erf-dashboard/admin.sock "$@"; }
[ "$(api localhost/api/wifi | jq -r .connected)" = "Our home" ] || fail "the API does not pass it on: $(api localhost/api/wifi)"
[ "$(api -o /dev/null -w '%{http_code}' -d '{"name":"nope"}' localhost/api/wifi/forget)" = 404 ] || fail "the API does not pass on a refusal"
[ "$(api -d '{"name":"nope"}' localhost/api/wifi/forget | jq -r .code)" = wifi-unknown ] || fail "the API does not say why it refuses"
[ "$(curl -s -o /dev/null -w '%{http_code}' localhost/api/wifi)" = 401 ] || fail "anyone can see the Wi-Fi without signing in"
info=$(dashboard info)
[ "$(jq -c '[.cable, .connected, (.networks[] | select(.name == "Our home") | .known, .secured, .refused, .signal > 0)]' <<<"$info")" = '[true,"Our home",true,true,false,true]' ] || fail "wrong picture: $info"
[ "$(dashboard forget '{"name":"nope"}' | wrong)" = "the box does not know that network" ] || fail "forgets what it does not know"
[[ "$(dashboard add '{"name":"x","password":"short"}' | wrong)" == *"8 to 63"* ]] || fail "takes an impossible password"
[ "$(dashboard add '{"name":"Our home","password":null}' | wrong)" = "that network needs its password" ] || fail "would connect to anyone's open network with this name"
[ "$(dashboard add '{"name":"x","password":hunter2secret}' | wrong)" = "not JSON" ] || fail "takes what is not JSON"
[ -z "$(journalctl -u erf-wifi --no-pager | grep hunter2secret || true)" ] || fail "a password is in the journal"
# A wrong password for the network it is on: nothing breaks, and another mistake on top does not push out the one that works.
status | grep ^id= > /run/erf-check-14-held
for password in "not this one" "nor is this"; do [ "$(dashboard add "{\"name\":\"Our home\",\"password\":\"$password\"}" | wrong)" = none ] || fail "cannot give a network a new password"; done
echo "ok: the dashboard's part"

# On the box itself, without the dashboard.
systemctl stop erf-dashboard
[[ "$(erf wifi)" == $'Cable: connected\nWi-Fi: on Our home\nNetworks it knows:\n  Our home'* ]] || fail "erf wifi says: $(erf wifi)"
[ "$(erf wifi --json | jq -c '[.cable, .connected, (.networks[] | select(.known) | .name)]')" = '[true,"Our home","Our home"]' ] || fail "erf wifi --json says: $(erf wifi --json)"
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
echo "ok: erf wifi on the box"
EOF

# The router gets another password, and then only takes WPA3. Before that someone types it here, at a terminal. How the CLI gets
# to the box: with an address only.
case $target in
  lab:*) if [ "$lab_host" = localhost ]; then address=127.0.0.1:$target_port; else "${lab_ssh[@]}" -N -L "2299:127.0.0.1:$target_port" "$lab_host" & way=$!; address=127.0.0.1:2299; fi ;;
  lima:*) address=$target_host:${target_ssh[1]} ;;
  *) address=$target_host ;;
esac
mkdir -p "$work/fleet/boxes/erf"; touch "$work/fleet/boxes/erf/host.nix"
echo "erf.local,erf.internal $(box <<<'cut -d" " -f1,2 /etc/ssh/ssh_host_ed25519_key.pub')" > "$work/fleet/known_hosts"
adds=(env "ERF_FLEET=$work/fleet" "$repo/packages/cli/erf.ts" --box erf --target "$address" wifi add "Our home")
# Only the one of Linux takes a command like this.
if script --version > /dev/null 2>&1; then
  : > "$work/shown"
  { for _ in $(seq 150); do ! grep -q "Password of" "$work/shown" || break; sleep 0.2; done; echo "changed password"; sleep 1; } |
    SHELL=$BASH script -qefc "$(quoted "${adds[@]}") > $work/said" "$work/shown" > /dev/null || fail "cannot type a network here: $(cat "$work/said" "$work/shown")"
  grep -q "Password of Our home" "$work/shown" && ! grep -q "changed password" "$work/shown" || fail "does not ask for the password here, or shows it: $(cat "$work/shown")"
  ! grep -q "knows Our home" "$work/shown" || fail "what the box says is not apart: $(cat "$work/shown")"
else
  "${adds[@]}" <<<"changed password" > "$work/said"
fi
[[ "$(cat "$work/said")" == "erf knows Our home now"* ]] || fail "erf wifi add says: $(cat "$work/said")"
box <<'EOF'
[ "$(status | grep ^id=)" = "$(cat /run/erf-check-14-held)" ] || fail "a new password throws the box off its network"
access_point "changed password" SAE 2
for _ in $(seq 240); do ! status | grep -q key_mgmt=SAE || break; sleep 0.5; done
status | grep -q key_mgmt=SAE || fail "does not join with the new password, over WPA3"
saved() { grep -c '^network=' /etc/wpa_supplicant/imperative.conf; }
for _ in $(seq 40); do [ "$(saved)" != 2 ] || break; sleep 0.5; done
[ "$(saved)" = 2 ] || fail "old passwords are left after the new one worked"
echo "ok: new password, WPA3"

left=$(($(cat /run/erf-check-14-since) + 15 - $(date +%s))); [ $left -le 0 ] || sleep $left
called=$(busctl call org.freedesktop.Avahi / org.freedesktop.Avahi.Server GetHostName)
[ "$called" = 's "erf"' ] || fail "with cable and Wi-Fi the box calls itself $called"
ip link del erfcable
joined
echo "ok: cable and Wi-Fi on one network"
EOF
echo PASS
