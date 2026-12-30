// DNS for the home: names of apps without the internet, for nobody but the home, and the box goes on when it is broken or when the
// router asks the box in turn. Needs a new box that checks/01 has been on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { onBox, until } from "../box.ts";
import { claims } from "../person.ts";
import { putClosed, switches, works } from "./begin.ts";

setDefaultTimeout(240_000);
const [BOX, BOX_6, ROUTER, DOMAIN] = ["10.66.9.1", "fd66:9::1", "10.66.9.254", "lab.brabo.test"];
await putClosed();
await switches();
const ann = await claims("Ann");
await ann.installs("closed");

// A device at home, one elsewhere, and one that comes through a VPN: network.nix goes by the name of the card. And a router, that
// the box finds first.
const DIG = await onBox("echo $(nix build --no-link --print-out-paths nixpkgs#dig.dnsutils)/bin/dig");
const TCPDUMP = await onBox("echo $(nix build --no-link --print-out-paths nixpkgs#tcpdump.out)/bin/tcpdump");
const DNSMASQ = await onBox("echo $(nix build --no-link --print-out-paths nixpkgs#dnsmasq)/bin/dnsmasq");
await onBox(`for one in "home checkhome 10.66.9 fd66:9:" "outside checkout 203.0.113 2001:db8:5:" "away erf-remote 10.213.77 fd77:"; do
    read -r name card net net6 <<< "$one"
    ip netns add check-$name; ip link add $card type veth peer name eth0 netns check-$name
    ip addr add $net.1/24 dev $card; ip addr add $net6:1/64 dev $card nodad; ip link set $card up
    ip -n check-$name addr add $net.2/24 dev eth0; ip -n check-$name addr add $net6:2/64 dev eth0 nodad; ip -n check-$name link set eth0 up
  done
  for name in outside away; do ip -n check-$name route add 10.66.9.0/24 dev eth0; done
  ip netns add check-router; ip link add checkrouter type veth peer name eth0 netns check-router
  ip link add checkbridge type bridge; ip addr del ${BOX}/24 dev checkhome; ip addr del ${BOX_6}/64 dev checkhome
  ip link set checkhome master checkbridge; ip link set checkrouter master checkbridge up; ip link set checkbridge up
  ip addr add ${BOX}/24 dev checkbridge; ip addr add ${BOX_6}/64 dev checkbridge nodad; ip addr add fd66:9::77/64 dev checkbridge nodad
  ip -n check-router addr add ${ROUTER}/24 dev eth0; ip -n check-router link set eth0 up; ip -n check-router link set lo up`);

type From = "home" | "outside" | "away";
/** What it says, or why there is nothing: NXDOMAIN, "timed out", "refused". */
const asks = (from: From, name: string, server = BOX, options = "") =>
  onBox(`answer=$(ip netns exec check-${from} ${DIG} +tries=1 +time=4 ${options} @${server} ${name} 2>&1 || true)
    awk '$4 ~ /^(A|AAAA)$/ && !/^;/ { print $5; found = 1; exit } END { exit !found }' <<< "$answer" || grep -oE "NXDOMAIN|SERVFAIL|NOERROR|timed out|refused|unreachable" <<< "$answer" | head -n 1`);
const isAddress = (answer: string) => /^\d+\.\d+\.\d+\.\d+$/.test(answer);
const now = () => ann.sees("home-dns");
const isDone = () => until("it is no longer busy", async () => (await now()).busy === null);
const look = async () => JSON.parse(await onBox("cat /run/erf/home-dns.json")) as { asks: string[]; devices: number; problem: string | null };
/** As DHCP does it. */
const routerSays = (...servers: string[]) => onBox(`printf 'nameserver %s\\n' ${servers.join(" ")} | resolvconf -a enp0s5.dhcp`);
const boxFinds = (name: string) => works(`timeout 20 getent ahostsv4 ${name}`);

test("it is off until someone turns it on", async () => {
  expect(await asks("home", "erf.internal")).toBe("timed out");
  expect(await now()).toMatchObject({ isOn: false, busy: null });
  await ann.does("home-dns/on");
  await isDone();
  expect(await now()).toMatchObject({ isOn: true, failure: null });
});

test("devices at home find the box and its apps, over UDP and TCP, IPv4 and IPv6", async () => {
  await onBox(`settled; jq '.address = "${DOMAIN}"' /etc/nixos/state.json > /tmp/state.json; cp /tmp/state.json /etc/nixos/state.json; switch
    ip route add default via ${ROUTER} dev checkbridge src ${BOX} metric 1; for to in 8.8.8.8 9.9.9.9; do ip route add $to via 10.0.2.2; done`);
  await until("it knows where the box is", async () => (await asks("home", `closed.${DOMAIN}`)) === BOX, 30);
  for (const server of [BOX, BOX_6, "fd66:9::77"]) for (const options of ["", "+tcp"]) {
    for (const name of ["erf.internal", DOMAIN, `closed.${DOMAIN}`]) expect(await asks("home", name, server, options), `${name} at ${server} ${options}`).toBe(BOX);
  }
  expect(await asks("home", `closed.${DOMAIN} AAAA`), "it exists, or some programs give up").toBe("NOERROR");
  expect(isAddress(await asks("home", "example.com"))).toBe(true);
  expect((await until("someone was counted", async () => { const { devices } = await look(); return devices > 0 && devices; }, 30))).toBe(1);
});

test("nobody else gets an answer, and over UDP not even a refusal", async () => {
  const servers = { outside: ["203.0.113.1", BOX, "2001:db8:5::1"], away: ["10.213.77.1", BOX, "fd77::1"] };
  for (const from of ["outside", "away"] as const) for (const server of servers[from]) for (const port of [53, 54]) {
    expect(await asks(from, "erf.internal", server, `-p ${port} +tcp`), `${from}: ${server} ${port}, TCP`).toMatch(/refused|unreachable|timed out/);
  }
  const dump = await onBox(`ip netns exec check-outside timeout 9 ${TCPDUMP} -l -nni eth0 udp > /tmp/dump 2> /dev/null & sleep 1
    for to in ${servers.outside.join(" ")}; do for port in 53 54; do ip netns exec check-outside ${DIG} +tries=1 +time=1 +notcp -p $port @$to example.com ANY > /dev/null || true; done; done
    wait; cat /tmp/dump`);
  expect(dump.match(/\.5[34]: /g)?.length, "control: what it asked").toBe(6);
  expect(dump).not.toMatch(/\.5[34] > /);
});

test("an app still has its own resolver, which knows no names at home", async () => {
  expect(await works(`in_app closed nslookup erf.internal ${BOX}`)).toBe(false);
  expect(await works("in_app closed nslookup erf.internal 127.0.0.1")).toBe(false);
});

test("the page for setting up Wi-Fi keeps its own answers", async () => {
  await onBox(`ip addr add 10.42.0.1/24 dev checkbridge; ip -n check-home addr add 10.42.0.9/24 dev eth0; iptables -w -I nixos-fw -p udp -d 10.42.0.1 --dport 53 -j nixos-fw-accept
    systemd-run -q --unit=check-wifi ${DNSMASQ} --keep-in-foreground --conf-file=/dev/null --no-resolv --no-hosts --listen-address=10.42.0.1 --bind-interfaces --address=/#/10.42.0.1 --pid-file; sleep 1`);
  expect(await asks("home", "example.com", "10.42.0.1", "-b 10.42.0.9")).toBe("10.42.0.1");
  await onBox("systemctl stop check-wifi; ip addr del 10.42.0.1/24 dev checkbridge; ip -n check-home addr del 10.42.0.9/24 dev eth0");
});

test("without internet it goes on with the names of apps, and those it still knows", async () => {
  await onBox(`nft 'add table inet cut; add chain inet cut out { type filter hook output priority 0; oifname "enp0s5" ct direction original drop; }'`);
  expect(await asks("home", `closed.${DOMAIN}`)).toBe(BOX);
  expect(isAddress(await asks("home", "example.com"))).toBe(true);
  expect(isAddress(await asks("home", "example.org")), "control").toBe(false);
  await onBox("nft delete table inet cut");
  await until("others are back", async () => isAddress(await asks("home", "example.org")), 30);
});

test("Unbound comes back when it is killed or hangs, and the box doesn't need it", async () => {
  await onBox("systemctl kill -s KILL erf-home-dns");
  await until("it is back", async () => (await asks("home", "erf.internal")) === BOX, 10);
  await onBox("systemctl kill -s STOP erf-home-dns");
  expect(await boxFinds("example.net")).toBe(true);
  await until("it is back", async () => (await asks("home", "erf.internal")) === BOX, 20);
});

test("a router that hands out the box, also to the box: it asks others", async () => {
  await routerSays(BOX, BOX_6);
  const servers = (await onBox("grep ^nameserver /etc/resolv.conf")).split("\n").map((line) => line.split(" ")[1]);
  expect(servers).not.toContain(BOX);
  expect(servers).not.toContain(BOX_6);
  expect(servers).toContain("8.8.8.8");
  expect(await boxFinds("example.edu")).toBe(true);
  await until("Unbound asks someone else", async () => { const { asks } = await look(); return asks.length > 0 && !asks.includes(BOX); }, 30);
  expect(isAddress(await asks("home", "www.example.com"))).toBe(true);
  await routerSays(BOX, "9.9.9.9");
  expect(await onBox("grep -m1 ^nameserver /etc/resolv.conf"), "what else the router says comes first").toBe("nameserver 9.9.9.9");
});

test("a router that asks the box in turn: no circle, neither for its own names", async () => {
  await onBox(`systemd-run -q --unit=check-router -p NetworkNamespacePath=/run/netns/check-router ${DNSMASQ} --keep-in-foreground --conf-file=/dev/null --no-resolv --no-hosts --listen-address=${ROUTER} --bind-interfaces --server=${BOX} --host-record=printer.lan,10.66.9.40 --log-queries --log-facility=- --pid-file --cache-size=0; sleep 1`);
  await routerSays(ROUTER);
  await until("it asks someone else than the router", async () => { const { asks, problem } = await look(); return !asks.includes(ROUTER) && problem === null; }, 40);
  expect(isAddress(await asks("home", "www.example.org"))).toBe(true);
  expect(isAddress(await asks("home", "www.example.net", ROUTER)), "through the router").toBe(true);
  expect(await asks("home", "printer.lan")).toBe("10.66.9.40");
  const start = Date.now();
  expect(await asks("home", "nothere.lan")).toBe("NXDOMAIN");
  expect(Date.now() - start).toBeLessThan(3000);
  expect(await onBox("journalctl -u check-router -o cat | grep -c 'query\\[A\\] nothere.lan'")).toBe("1");
});

test("when everyone that it can ask asks the box, people hear it", async () => {
  await onBox(`nft 'add table inet cut; add chain inet cut out { type filter hook output priority 0; ip daddr { 8.8.8.8, 9.9.9.9 } drop; }'`);
  const kindsNow = async () => (await ann.seesBox()).notices?.flatMap((notice) => (notice.kind === "home-dns" ? [notice.problem] : []));
  await until("there is a notice", async () => (await kindsNow())?.includes("circle"), 60);
  expect(await kindsNow(), "it was turned on at another address").toContain("moved");
  expect(await asks("home", `closed.${DOMAIN}`)).toBe(BOX);
  await onBox("nft delete table inet cut; systemctl stop check-router");
  await routerSays("10.0.2.3");
  await until("it is over", async () => !(await kindsNow())?.includes("circle"), 60);
});

test("off, nothing of it is left", async () => {
  await onBox("ip route del default via 10.66.9.254");
  await ann.does("home-dns/off");
  await isDone();
  expect(await asks("home", "erf.internal")).toBe("timed out");
  expect(await onBox(`{ nft list tables | grep home_dns; ss -lntuH "sport = 54"; ls -d /run/erf-home-dns /run/erf/home-dns.json; iptables -S; ip6tables -S; } 2>/dev/null | grep -E "home.dns|:54 |dport 54 " || echo nothing`)).toBe("nothing");
  expect(await onBox("jq 'has(\"homeDns\")' /etc/nixos/state.json")).toBe("false");
  expect(await boxFinds("example.com")).toBe(true);
});
