// DNS for the home: names of apps without the internet, for nobody but the home, and the box goes on when it is broken or when the
// router asks the box in turn. After a change to home-dns.nix or home-dns.ts. It asks the real DNS servers of the internet, as
// that is what it is for. Needs a new box that checks/01 has been on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { onBox, until } from "../box.ts";
import { SERVE } from "../notes.ts";
import { claims } from "../person.ts";
import { asks, BOX, BOX_6, DIG, DNSMASQ, isAddress, routerAsksBox, ROUTER, tool } from "../realms/home.ts";

setDefaultTimeout(240_000);
const DOMAIN = "lab.brabo.test";
const TCPDUMP = await tool("tcpdump.out", "tcpdump");
await onBox(`write_app /etc/nixos/apps/notes 9991 $(image busybox) "${SERVE}"
  jq '.address = "${DOMAIN}"' /etc/nixos/state.json > /tmp/state.json; cp /tmp/state.json /etc/nixos/state.json; switch`);
const ann = await claims("Ann");

const now = () => ann.sees("home-dns");
const look = async () => JSON.parse(await onBox("cat /run/erf/home-dns.json")) as { asks: string[]; devices: number; problem: string | null };
/** As DHCP does it. */
const routerSays = (...servers: string[]) => onBox(`printf 'nameserver %s\\n' ${servers.join(" ")} | resolvconf -a enp0s5.dhcp`);
/** Its routes go with the address, and dhcpcd may put that back. */
const PUBLIC_ROUTES = "for to in 8.8.8.8 9.9.9.9; do ip route replace $to via 10.0.2.2; done";
const moves = (from: string, to: string) => onBox(`ip addr del ${from}/24 dev enp0s5 || true; ip addr replace ${to}/24 dev enp0s5; ip route replace default via 10.0.2.2 dev enp0s5 src ${to} metric 1002; ${PUBLIC_ROUTES}`);
const works = async (command: string) => (await onBox(`if { ${command}; } > /dev/null 2>&1; then echo yes; else echo no; fi`)) === "yes";
const boxFinds = (name: string) => works(`timeout 20 getent ahostsv4 ${name}`);

test("it is off until someone turns it on", async () => {
  expect(await asks("home", "erf.internal")).toBe("timed out");
  expect(await now()).toMatchObject({ isOn: false, busy: null });
  // In one go, or the box makes a change for each.
  await onBox("settled; systemctl stop erf-apply.path");
  await ann.does("apps/notes/install");
  const said = await onBox(`{ until_true eval '[ $(ls /run/erf/requests | wc -l) = 2 ]'; systemctl start erf-apply.path; } & erf dns on --json; wait`);
  expect((await ann.app("notes")).failure).toBeNull();
  expect(JSON.parse(said)).toMatchObject({ isOn: true, busy: null, failure: null });
  expect((await ann.ask("home-dns/on", {})).status, "twice").toBe(409);
});

test("devices at home find the box and its apps, over UDP and TCP, IPv4 and IPv6", async () => {
  await onBox(`settled; ip route add default via ${ROUTER} dev checkbridge src ${BOX} metric 1; ${PUBLIC_ROUTES}`);
  await until("it knows where the box is", async () => (await asks("home", `notes.${DOMAIN}`)) === BOX, 30);
  for (const server of [BOX, BOX_6, "fd66:9::77"]) {
    await Promise.all(["", "+tcp"].flatMap((options) => ["erf.internal", DOMAIN, `notes.${DOMAIN}`].map(async (name) => expect(await asks("home", name, server, options), `${name} at ${server} ${options}`).toBe(BOX))));
  }
  expect(await asks("home", `notes.${DOMAIN} AAAA`), "it exists, or some programs give up").toBe("NOERROR");
  expect(isAddress(await asks("home", "example.com"))).toBe(true);
  expect(await until("someone was counted", async () => (await look()).devices, 30)).toBe(1);
});

test("nobody else gets an answer, and over UDP not even a refusal", async () => {
  const servers = { outside: ["203.0.113.1", BOX, "2001:db8:5::1"], away: ["10.213.77.1", BOX, "fd77::1"] };
  for (const from of ["outside", "away"] as const) {
    await Promise.all(servers[from].flatMap((server) => [53, 54].map(async (port) =>
      expect(await asks(from, "erf.internal", server, `-p ${port} +tcp`), `${from}: ${server} ${port}, TCP`).toMatch(/refused|unreachable|timed out/))));
  }
  const dump = await onBox(`ip netns exec check-outside ${TCPDUMP} -l -nni eth0 udp > /tmp/dump 2> /tmp/dump.err & dump=$!
    until_true grep -q "listening on" /tmp/dump.err
    for to in ${servers.outside.join(" ")}; do for port in 53 54; do ip netns exec check-outside ${DIG} +tries=1 +time=2 +notcp -p $port @$to example.com ANY > /dev/null & asked+=($!); done; done
    wait "\${asked[@]}" || true; kill $dump; wait $dump || true; cat /tmp/dump`);
  expect(dump.match(/\.5[34]: /g)?.length, "control: what it asked").toBe(6);
  expect(dump).not.toMatch(/\.5[34] > /);
});

test("an app still has its own resolver, which knows no names at home", async () => {
  expect(await Promise.all([BOX, "127.0.0.1"].map((server) => works(`in_app notes nslookup erf.internal ${server}`)))).toEqual([false, false]);
});

test("the page for setting up Wi-Fi keeps its own answers", async () => {
  await onBox(`ip addr add 10.42.0.1/24 dev checkbridge; ip -n check-home addr add 10.42.0.9/24 dev eth0; iptables -w -I nixos-fw -p udp -d 10.42.0.1 --dport 53 -j nixos-fw-accept
    systemd-run -q --unit=check-wifi ${DNSMASQ} --keep-in-foreground --conf-file=/dev/null --no-resolv --no-hosts --listen-address=10.42.0.1 --bind-interfaces --address=/#/10.42.0.1 --pid-file
    until_true eval 'ss -lnuH "src 10.42.0.1:53" | grep -q .'`);
  expect(await asks("home", "example.com", "10.42.0.1", "-b 10.42.0.9")).toBe("10.42.0.1");
  await onBox("systemctl stop check-wifi; ip addr del 10.42.0.1/24 dev checkbridge; ip -n check-home addr del 10.42.0.9/24 dev eth0");
});

test("without internet it goes on with the names of apps, and those it still knows", async () => {
  await onBox(`nft 'add table inet cut; add chain inet cut out { type filter hook output priority 0; oifname "enp0s5" ct direction original drop; }'`);
  expect(await asks("home", `notes.${DOMAIN}`)).toBe(BOX);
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
  expect(servers.slice(-2)).toEqual(["9.9.9.9", "8.8.8.8"]);
  expect(await boxFinds("example.edu")).toBe(true);
  await until("Unbound asks someone else", async () => { const { asks } = await look(); return asks.length > 0 && !asks.includes(BOX); }, 30);
  expect(isAddress(await asks("home", "www.example.com"))).toBe(true);
  // As when the box got another address since: 10.0.2.15 is what someone told the router.
  await moves("10.0.2.15", "10.0.2.16");
  await routerSays("10.0.2.15");
  expect(await onBox("grep -c 'nameserver 10.0.2.15' /etc/resolv.conf || true"), "where it was").toBe("0");
  expect(await boxFinds("www.example.edu")).toBe(true);
  await moves("10.0.2.16", "10.0.2.15");
  await routerSays(BOX, "9.9.9.9");
  expect(await onBox("grep -m1 ^nameserver /etc/resolv.conf"), "what else the router says comes first").toBe("nameserver 9.9.9.9");
});

test("nor does it stop for what is no name, from the router", async () => {
  await onBox("printf 'search lan. a..b .\nnameserver 10.0.2.3\n' | resolvconf -a enp0s5.dhcp; systemctl restart erf-home-dns");
  await until("it answers", async () => (await asks("home", "erf.internal")) === BOX, 20);
  expect(await onBox("grep -c '\"lan.\" static' /run/erf-home-dns/now.conf")).toBe("1");
});

test("a router that asks the box in turn: no circle, neither for its own names", async () => {
  await routerAsksBox();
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
  expect(await asks("home", `notes.${DOMAIN}`)).toBe(BOX);
  await onBox("nft delete table inet cut; systemctl stop check-router");
  await routerSays("10.0.2.3");
  await until("it is over", async () => !(await kindsNow())?.includes("circle"), 60);
});

test("when it is broken for good, other changes go on", async () => {
  await onBox(`ip route del default via ${ROUTER}; mkdir -p /run/systemd/system/erf-home-dns.service.d; printf '[Service]\nExecStart=\nExecStart=/bin/false\n' > /run/systemd/system/erf-home-dns.service.d/broken.conf; systemctl daemon-reload; systemctl kill -s KILL erf-home-dns`);
  await until("nobody answers", async () => !isAddress(await asks("home", "erf.internal")), 20);
  await ann.does("apps/notes/network", { egress: { internet: { mode: "listed", names: ["example.com"] } } });
  expect((await ann.app("notes")).failure).toBeNull();
  expect(await onBox("settled; jq -r '.apps.notes.egress.internet.names[0]' /etc/nixos/state.json")).toBe("example.com");
  await onBox("rm -r /run/systemd/system/erf-home-dns.service.d; systemctl daemon-reload");
  await until("it answers again", async () => isAddress(await asks("home", "erf.internal")), 30);
});

test("off, nothing of it is left", async () => {
  expect((await ann.ask("home-dns/off", {}, { proof: false })).status, "without the password").toBe(403);
  expect(await onBox("erf dns off < /dev/null 2>&1 || echo ended with $?")).toMatch(/--yes[^]*ended with 2$/);
  expect(JSON.parse(await onBox("erf dns off --yes --json"))).toMatchObject({ isOn: false, failure: null });
  expect(await asks("home", "erf.internal")).toBe("timed out");
  expect(await onBox(`{ nft list tables | grep home_dns; ss -lntuH "sport = 54"; ls -d /run/erf-home-dns /run/erf/home-dns.json; iptables -S; ip6tables -S; } 2>/dev/null | grep -E "home.dns|:54 |dport 54 " || echo nothing`)).toBe("nothing");
  expect(await onBox("jq 'has(\"homeDns\")' /etc/nixos/state.json")).toBe("false");
  expect(await boxFinds("example.com")).toBe(true);
});
