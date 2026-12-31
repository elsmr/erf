// A home for the checks of DNS: a device, one elsewhere, and one that comes through a VPN, as network.nix goes by the name of the
// card. And a router, that the box only takes for its own with a route.
import { onBox } from "../box.ts";

export const [BOX, BOX_6, ROUTER] = ["10.66.9.1", "fd66:9::1", "10.66.9.254"];
export const tool = (from: string, name: string) => onBox(`echo $(nix build --no-link --print-out-paths nixpkgs#${from})/bin/${name}`);
export const DIG = await tool("dig.dnsutils", "dig");
export const DNSMASQ = await tool("dnsmasq", "dnsmasq");

await onBox(`ip link add checkbridge type bridge; ip link set checkbridge up
  ip addr add ${BOX}/24 dev checkbridge; for address in ${BOX_6} fd66:9::77; do ip addr add $address/64 dev checkbridge nodad; done
  for one in "home checkhome 10.66.9.2 fd66:9::2" "router checkrouter ${ROUTER} fd66:9::254" "outside checkout 203.0.113.2 2001:db8:5::2" "away erf-remote 10.213.77.2 fd77::2"; do
    read -r name card address address6 <<< "$one"
    ip netns add check-$name; ip link add $card type veth peer name eth0 netns check-$name; ip link set $card up
    for link in lo eth0; do ip -n check-$name link set $link up; done
    ip -n check-$name addr add $address/24 dev eth0; ip -n check-$name addr add $address6/64 dev eth0 nodad
    case $name in
      home | router) ip link set $card master checkbridge ;;
      *) ip addr add \${address%.2}.1/24 dev $card; ip addr add \${address6%2}1/64 dev $card nodad; ip -n check-$name route add 10.66.9.0/24 dev eth0 ;;
    esac
  done
  ip -n check-home addr add 10.66.9.3/24 dev eth0`);

type From = "home" | "outside" | "away" | "router";
/** What it says, or why there is nothing: NXDOMAIN, "timed out", "refused". */
export const asks = (from: From, name: string, server = BOX, options = "") =>
  onBox(`answer=$(ip netns exec check-${from} ${DIG} +tries=1 +time=4 ${options} @${server} ${name} 2>&1 || true)
    awk '$4 ~ /^(A|AAAA)$/ && !/^;/ { print $5; found = 1; exit } END { exit !found }' <<< "$answer" || grep -oE "NXDOMAIN|SERVFAIL|NOERROR|timed out|refused|unreachable" <<< "$answer" | head -n 1`);
export const isAddress = (answer: string) => /^\d+\.\d+\.\d+\.\d+$/.test(answer) && answer !== "0.0.0.0";

/** What it doesn't know, it asks the box. */
export const routerAsksBox = () =>
  onBox(`systemd-run -q --unit=check-router -p NetworkNamespacePath=/run/netns/check-router ${DNSMASQ} --keep-in-foreground --conf-file=/dev/null --no-resolv --no-hosts --listen-address=${ROUTER} --bind-interfaces --server=${BOX} --local=/test/ --host-record=printer.lan,10.66.9.40 --log-queries --log-facility=- --pid-file --cache-size=0; sleep 1`);
