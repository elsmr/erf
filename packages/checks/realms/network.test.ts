// What each app reaches: nothing but what it was granted, by address or by name, over IPv6 as well, and nothing at all without the
// rules. Needs a new box that checks/01 has been on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { onBox, restart, until } from "../box.ts";
import { claims } from "../person.ts";
import { answers, type App, BUSYBOX, isUp, put, putBare, putClosed, putGuest, putNeighbour, startOf, switches, works } from "./begin.ts";

setDefaultTimeout(240_000);
await putClosed();
await putBare();
await putNeighbour();
await putGuest();
// Only its rules are tried, so it is not installed.
await put("homely", `  web: { image: "${BUSYBOX}" }`, 'egress = { internet.mode = "open", lan.mode = "all", apps.jackett = { } }');
await switches();
const ann = await claims("Ann");
for (const app of ["closed", "bare", "neighbour", "guest", "jackett"]) await ann.installs(app);

// Two devices at home, and a home network that uses addresses of the internet.
const [TV, PRINTER, ODD] = ["10.66.0.2", "10.66.0.3", "203.0.113.2"];
const STATIC = "$(nix build --no-link --print-out-paths nixpkgs#pkgsStatic.busybox)/bin/busybox";
await onBox(`ip netns add check-lan; ip link add checklan type veth peer name eth0 netns check-lan
  ip link set checklan up; ip -n check-lan link set eth0 up; ip -n check-lan link set lo up
  ip addr add 10.66.0.1/24 dev checklan; ip addr add 203.0.113.1/24 dev checklan; ip addr add fd66::1/64 dev checklan nodad
  for address in ${TV} ${PRINTER} ${ODD}; do ip -n check-lan addr add $address/24 dev eth0; done
  ip -n check-lan addr add fd66::2/64 dev eth0 nodad
  ip netns exec check-lan ${STATIC} httpd -p 80 -h /etc; ip netns exec check-lan ${STATIC} httpd -p "[::]:81" -h /etc
  systemctl reload erf-egress`);

const [me, router, linkLocal] = (await onBox(`ip -4 route get 1.1.1.1 | grep -o "src [0-9.]*" | cut -d" " -f2
  ip route show default | awk '{ print $3; exit }'
  ip -6 -br addr show dev checklan scope link | grep -om1 "fe80[^/ ]*" | head -n 1`)).split("\n") as [string, string, string];
const linesOf = (text: string) => text.split("\n").filter(Boolean);
const each = (places: string[]) => places.map((place) => `"${place}"`).join(" ");
/** Which of these places, "<host> <port>", the app gets a connection to, whatever the protocol. */
const reaches = async (app: App, places: string[], options = "") =>
  linesOf(await onBox(`for to in ${each(places)}; do ! d ${app} exec ${options} ${app}-web-1 nc -w 3 $to < /dev/null > /dev/null 2>&1 || echo "$to"; done`));
const finds = (app: App, host: string, server = "") => works(`in_app ${app} nslookup ${host} ${server}`);
/** "yes", or what its program says. */
const gets = (app: App, url: string) =>
  onBox(`{ ${app === "jackett" ? `d jackett exec jackett-jackett-1 curl -sS -m 10 -o /dev/null ${url}` : `in_app ${app} wget -T 8 -qO /dev/null ${url}`}; } 2>&1 && echo yes || true`);
/** For a program of the box that runs as the app. */
const AS = `as() { setpriv --reuid $(id -u erf-$1) --regid $(id -g erf-$1) --clear-groups bash -c "$2" 2> /dev/null; }`;
/** The same as `reaches`. */
const opens = async (app: App, places: string[]) =>
  linesOf(await onBox(`${AS}; for to in ${each(places)}; do ! as ${app} "timeout 3 bash -c '</dev/tcp/\${to/ //}'" || echo "$to"; done`));
const shoutsTo = (app: App, group: string) => works(`${AS}; as ${app} "echo x > /dev/udp/${group}"`);
/** Its set of opened addresses in use. */
const NAMES = 'names=$(nft list chain inet erf app_guest | grep -o "names_guest_[0-9a-f]*")';
/** What people choose, in state.json; null leaves it to the catalog. */
const chooses = (egress: unknown) => onBox(`settled
  jq '${egress ? `.apps.guest.egress = ${JSON.stringify(egress)}` : "del(.apps.guest.egress)"}' /etc/nixos/state.json > /tmp/state.json; cp /tmp/state.json /etc/nixos/state.json; switch`);
const reloads = () => onBox("systemctl reload erf-egress");

test("an app reaches neither the box, other apps, the home network nor the internet", async () => {
  const places = [
    ...[`${me} 9117`, "127.0.0.1 9117", `${me} 80`, "127.0.0.1 80", `${me} 22`, "127.0.0.1 22", "127.0.0.1 5999", "10.66.0.1 80"],
    ...[`${TV} 80`, `${ODD} 80`, `${router} 53`, "1.1.1.1 80", "10.0.2.2 80", "::1 80", "fd66::1 80", "fd66::2 81"],
  ];
  for (const app of ["closed", "bare"] as const) {
    expect(await reaches(app, places), app).toEqual([]);
    for (const server of ["", "1.1.1.1"]) expect(await finds(app, "example.com", server), `${app} looks up names ${server}`).toBe(false);
  }
  expect(await reaches("bare", ["127.0.0.1 9117"], "--user 1000:1000"), "another user in the realm").toEqual([]);
});

test("it does reach itself", async () => {
  expect(await onBox("d closed exec closed-hog-1 wget -T 3 -qO- http://web:9991/"), "between its parts").toBe("A");
  expect(await reaches("closed", [`${me} 9991`]), "by the box's address").toEqual([`${me} 9991`]);
});

/** An app on the box's network opens that port of 127.0.0.1, over TCP and UDP. */
const listens = (port: number) =>
  onBox(`d bare exec -d bare-web-1 httpd -f -p 127.0.0.1:${port} -h /etc; d bare exec -d bare-web-1 nc -u -l -p ${port} -s 127.0.0.1 -e cat; sleep 1`);
const echoes = (port: number) => works(`[ "$(d bare exec bare-web-1 sh -c "echo hi | timeout 3 nc -u -w 1 127.0.0.1 ${port}")" = hi ]`);
test("on the box's network it reaches any port of 127.0.0.1 that it opened itself, and no one else's", async () => {
  const [own, others] = ["127.0.0.1 38295", ["127.0.0.1 38296", "::1 38296", `${me} 38296`, "127.0.0.1 9991"]];
  await listens(38295);
  await onBox(`${AS}; box=${STATIC}; $box httpd -p 127.0.0.1:38296 -h /etc; $box httpd -p "[::1]:38296" -h /etc; $box httpd -p ${me}:38296 -h /etc
    systemd-run -q --unit=check-own -p StandardOutput=truncate:/tmp/got-own $box nc -u -l -p 38296 -s 127.0.0.1
    setpriv --reuid $(id -u erf-homely) --regid $(id -g erf-homely) --clear-groups $box httpd -p 127.0.0.1:38297 -h /etc; sleep 1`);
  expect(await reaches("bare", [own, ...others, "127.0.0.1 38297", "127.0.0.1 38298"])).toEqual([own]);
  expect(await reaches("bare", [own, "127.0.0.1 38296"], "--user 1000:1000"), "another user in the realm").toEqual([own]);
  expect(await echoes(38295), "UDP").toBe(true);
  await onBox('d bare exec bare-web-1 sh -c "echo x | timeout 3 nc -u -w 1 127.0.0.1 38296" || true');
  expect(await onBox("stat -c %s /tmp/got-own"), "UDP to the box").toBe("0");
  expect(await opens("homely", [own]), "another app on the box's network").toEqual([]);
  await onBox("echo x > /dev/udp/127.0.0.1/38296; sleep 1");
  expect(await onBox("stat -c %s /tmp/got-own"), "control").toBe("2");
  for (const place of [...others, "127.0.0.1 38297"]) expect(await works(`timeout 3 bash -c '</dev/tcp/${place.replace(" ", "/")}'`), `control: ${place}`).toBe(true);
});

test("on the box's network it reaches an app that it may use by its name, and nothing else of the box", async () => {
  expect(await onBox("in_app neighbour wget -T 5 -qO- http://closed:9991/")).toBe("A");
  expect(await reaches("neighbour", ["127.0.0.1 9117", `${me} 9117`, "127.0.0.1 80", "1.1.1.1 80"])).toEqual([]);
  expect(await gets("bare", "http://closed:9991/"), "one that may not").not.toBe("yes");
});

test("a port that was its own is not when the box has it, nor does a connection outlive a grant", async () => {
  await onBox(`d bare exec bare-web-1 pkill -f 127.0.0.1:38295; ${STATIC} httpd -p 127.0.0.1:38295 -h /etc`);
  expect(await reaches("bare", ["127.0.0.1 38295"])).toEqual([]);
  await onBox(`nft insert rule inet erf app_bare ip daddr 127.0.0.1 tcp dport 9991 accept
    d bare exec -d bare-web-1 sh -c "while :; do printf x; sleep 0.1; done | nc 127.0.0.1 9991"`);
  const isOpen = () => works('in_app bare pgrep -f "^nc 127.0.0.1 9991"');
  await Bun.sleep(2000);
  expect(await isOpen(), "control").toBe(true);
  await reloads();
  await Bun.sleep(2000);
  expect(await isOpen()).toBe(false);
});

test("nor does it get out by asking for 127.0.0.1 over the network card", async () => {
  const sends = () => onBox(`${AS}; card=$(ip route show default | grep -o "dev [^ ]*" | cut -d" " -f2 | head -n 1)
    nft "table inet check; delete table inet check; table inet check { chain out { type filter hook postrouting priority 300; oifname != lo ip daddr 127.0.0.1 counter; }; }"
    as bare "curl -s -m 2 -o /dev/null --interface if!$card http://127.0.0.1:38296/" || true
    nft list table inet check | grep -o "packets [0-9]*"; nft delete table inet check`);
  expect(await sends()).toBe("packets 0");
  await onBox("nft insert rule inet erf app_bare ip daddr 127.0.0.1 accept");
  expect(await sends(), "control").not.toBe("packets 0");
  await reloads();
});

test("one that was granted a device and an app reaches those, and no others", async () => {
  expect(await reaches("guest", [`${me} 9991`, `${me} 9117`, `${TV} 80`, `${PRINTER} 80`])).toEqual([`${me} 9991`, `${TV} 80`]);
});

test("one with all of the internet does not reach the box, nor a home network with unusual addresses", async () => {
  expect(await gets("jackett", "http://example.org/")).toBe("yes");
  expect(await gets("jackett", `http://${ODD}/`)).not.toBe("yes");
  expect(await gets("jackett", `http://${me}/`)).not.toBe("yes");
});

test("one with all of the home network does not reach the box itself, which is on it", async () => {
  const may = [`${TV} 80`, "fd66::2 81", `${me} 9117`];
  expect(await opens("homely", may)).toEqual(may);
  const hosts = [me, "127.0.0.1", "10.66.0.1", "203.0.113.1", "::1", "fd66::1", `${linkLocal}%checklan`];
  expect(linkLocal).toStartWith("fe80");
  expect(await opens("homely", hosts.flatMap((host) => [80, 22, 9991, 5999].map((port) => `${host} ${port}`)))).toEqual([]);
});

test("nor do others get to shout at home", async () => {
  expect(await shoutsTo("homely", "239.255.255.250/1900"), "control").toBe(true);
  expect(await shoutsTo("bare", "239.255.255.250/1900")).toBe(false);
  const element = 'inet erf $names "{ 239.255.255.250 }"';
  await onBox(`${NAMES}; nft add element ${element}`);
  expect(await shoutsTo("guest", "239.255.255.250/1900"), "a site with such an address").toBe(false);
  await onBox(`${NAMES}; nft delete element ${element}`);
});

/** Of mDNS, without what comes after its head: a question, the one of who wants a name, and an answer. */
const [QUERY, PROBE, RESPONSE] = ["\\0\\0\\0\\0\\0\\1\\0\\0\\0\\0\\0\\0", "\\0\\0\\0\\0\\0\\1\\0\\0\\0\\1\\0\\0", "\\0\\0\\204\\0\\0\\0\\0\\1\\0\\0\\0\\0"];
const NAMES_AT_HOME = {
  ...Object.fromEntries(Object.entries({ "": "224.0.0.251", " over IPv6": "ff02::fb%checklan" }).flatMap(([over, all]) =>
    Object.entries({ query: QUERY, probe: PROBE, response: RESPONSE }).map(([what, message]) => [`${what}${over}`, `printf '${message}' > /dev/udp/${all}/5353`]))),
  "query to one device": `printf '${QUERY}' > /dev/udp/${TV}/5353`,
  "response to one device": `printf '${RESPONSE}' > /dev/udp/${TV}/5353`,
  "response to who asked from another port": `printf '${RESPONSE}' | ${STATIC} nc -u -w 1 -p 5353 ${TV} 40000`,
  LLMNR: `printf '${RESPONSE}' > /dev/udp/224.0.0.252/5355`,
  NetBIOS: `printf '${RESPONSE}' > /dev/udp/${TV}/137`,
};
/** What gets out of the one with all of the home network. */
async function saysAtHome(mdns: unknown) {
  await onBox(`settled; jq '.apps.homely = ${JSON.stringify({ mdns })}' /etc/nixos/state.json > /tmp/state.json; cp /tmp/state.json /etc/nixos/state.json; switch`);
  const all = await Promise.all(Object.entries(NAMES_AT_HOME).map(async ([what, command]) => ((await works(`${AS}; as homely "set -o pipefail; ${command}"`)) ? [what] : [])));
  return all.flat();
}
test("one with all of the home network looks for devices, or announces itself, only when it may", async () => {
  const queries = ["query", "query over IPv6", "query to one device"];
  for (const none of [undefined, { query: "yes", respond: 1 }]) expect(await saysAtHome(none), JSON.stringify(none)).toEqual([]);
  expect(await saysAtHome({ query: true })).toEqual(queries);
  expect(await saysAtHome({ respond: true })).toEqual(Object.keys(NAMES_AT_HOME).filter((what) => what !== "LLMNR" && what !== "NetBIOS"));
  expect(await shoutsTo("homely", "239.255.255.250/1900"), "control: the rest of the home network").toBe(true);
});

test("nor can an app use the box's Nix, whose builds run outside of all rules and limits", async () => {
  const may = (user: string) => works(`runuser -u ${user} -- nix store info --store daemon`);
  expect(await may("erf-closed")).toBe(false);
  expect(await may("admin"), "control").toBe(true);
});

const strangerGets = () => works(`setpriv --reuid 45000 --regid 45000 --clear-groups curl -s -m 3 -o /dev/null http://${TV}/`);
test("an app that the rules don't know does not reach the home network", async () => {
  expect(await strangerGets()).toBe(false);
});

test("what people take away ends at once, also in the middle of it: TCP, UDP, and to another app", async () => {
  await onBox(`box=${STATIC}
    for one in "tcp 82" "udp 83"; do
      read -r kind port <<< "$one"
      systemd-run -q --unit=check-$kind -p StandardOutput=truncate:/tmp/got-$kind $(command -v ip) netns exec check-lan $box nc $([ $kind = tcp ] || echo -u) -l -p $port
    done
    listen() { [ "$(ip netns exec check-lan $box netstat -ltun | grep -cE ":8[23] ")" = 2 ]; }; until_true listen
    talks() { d guest exec -d guest-web-1 sh -c "while :; do printf x; sleep 0.1; done | nc $*"; }
    talks ${TV} 82; talks -u ${TV} 83; talks ${me} 9991`);
  /** What came in over TCP and UDP, and whether it still talks to the other app. */
  const got = async () => {
    const [tcp, udp] = (await onBox("stat -c %s /tmp/got-tcp /tmp/got-udp")).split("\n").map(Number) as [number, number];
    return { tcp, udp, app: await works(`in_app guest pgrep -f "^nc ${me} 9991"`) };
  };
  await until("all three are open", async () => {
    const { tcp, udp, app } = await got();
    return tcp > 0 && udp > 0 && app;
  }, 20);
  const start = await startOf("guest");
  await chooses({ lan: { mode: "none" }, apps: [] });
  expect(await startOf("guest"), "control: a restart ends connections too").toBe(start);
  const before = await got();
  expect(before.app).toBe(false);
  await Bun.sleep(2000);
  expect(await got()).toEqual(before);
  await onBox("systemctl stop check-tcp check-udp");
  await chooses(null);
});

test("someone at home opens the apps, which see their address", async () => {
  await onBox("for port in 9117 9991 9992; do ip netns exec check-lan curl -s -m 5 -o /dev/null http://10.66.0.1:$port/; done");
  await until("it sees a visitor's address", async () =>
    (await onBox("journalctl --namespace=erf-apps -q -o cat -n 20 --no-pager CONTAINER_NAME=closed-web-1")).includes(TV), 20);
});

test("it is these rules that refuse", async () => {
  await onBox("nft flush chain inet erf output");
  const [closed, bare] = [[`${me} 9117`, `${me} 80`, `${me} 22`, `${TV} 80`, `${ODD} 80`], ["127.0.0.1 9117", "127.0.0.1 80", "127.0.0.1 5999"]];
  expect(await reaches("closed", closed)).toEqual(closed);
  expect(await reaches("bare", bare)).toEqual(bare);
  expect(await reaches("bare", ["127.0.0.1 9117"], "--user 1000:1000")).toHaveLength(1);
  expect(await strangerGets()).toBe(true);
  await reloads();
  expect(await reaches("closed", [`${me} 9117`]), "after a reload").toEqual([]);
});

test("rules of an older version, with a set that can't become what it is now, make way for the new ones", async () => {
  expect(await gets("guest", "http://example.com/"), "control").toBe("yes");
  await onBox("nft delete table inet erf; nft add table inet erf; nft 'add set inet erf home { type inet_service; }'; nft 'add element inet erf home { 80, 443 }'");
  await reloads();
  expect(await reaches("closed", [`${me} 9117`])).toEqual([]);
  expect(await reaches("guest", [`${TV} 80`])).toEqual([`${TV} 80`]);
  expect(await gets("guest", "http://example.com/"), "a listed site").toBe("yes");
  await listens(38299);
  expect(await reaches("bare", ["127.0.0.1 38299", "127.0.0.1 9991"]), "its own port").toEqual(["127.0.0.1 38299"]);
});

test("an app reaches the listed sites, whatever server it asks", async () => {
  expect(await gets("guest", "http://example.com/")).toBe("yes");
  expect(await gets("guest", "http://www.example.com/"), "a name below it").toBe("yes");
  expect(await gets("guest", "http://example.org/")).not.toBe("yes");
  expect(await finds("guest", "example.org", "1.1.1.1"), "with another server").toBe(false);
  expect(await reaches("guest", ["1.1.1.1 80"]), "an address without a name").toEqual([]);
  const opened = () => onBox(`${NAMES}; nft list set inet erf $names`);
  expect(await opened()).toContain("expires");
  await reloads();
  expect(await opened(), "after a reload").toContain("expires");
  const dig = "$(nix build --no-link --print-out-paths nixpkgs#dnsutils)/bin/dig";
  for (const by of ["+notcp", "+tcp"]) expect(await onBox(`${AS}; as guest "${dig} ${by} +short example.com @1.1.1.1"`), by).not.toBe("");
  expect(await onBox("systemctl show -p NRestarts --value 'erf-names-*' | sort -u | tr -d '\\n'"), "a resolver crashed").toBe("0");
});

test("the names it asked for are in a log of their own, for 30 days", async () => {
  const names = await onBox("journalctl --namespace=erf-names -u erf-names-guest -o cat --no-pager");
  for (const name of ["example.com", "example.org"]) expect(names).toContain(`query[A] ${name}`);
  // The box's own log has no such end. In two parts, or the line of sudo would have it too.
  await onBox('logger "control: query""[A]"; journalctl --sync');
  expect(await onBox("journalctl -b -o cat --no-pager | grep 'query\\[A\\]'")).toBe("control: query[A]");
  expect(await onBox("systemd-analyze cat-config systemd/journald@erf-names.conf | grep -c '^MaxRetentionSec=30day'")).toBe("1");
});

test("a site that goes from the list closes at once, whatever the app still knows", async () => {
  await chooses({ internet: { mode: "listed", names: ["example.com", "example.org"] } });
  expect(await gets("guest", "http://example.org/")).toBe("yes");
  const address = [...(await onBox("in_app guest nslookup example.org 2> /dev/null")).matchAll(/^Address: ([\d.]+)$/gm)].at(-1)![1]!;
  expect(await reaches("guest", [`${address} 80`])).toEqual([`${address} 80`]);
  await chooses(null);
  expect(await reaches("guest", [`${address} 80`])).toEqual([]);
  expect(await gets("guest", "http://example.com/"), "the site that stayed").toBe("yes");
});

test("what people choose wins from the catalog, part by part", async () => {
  await chooses({ internet: { mode: "none" } });
  await onBox("systemctl start erf-app-guest");
  expect(await gets("guest", "http://example.com/")).not.toBe("yes");
  expect(await onBox("nft list chain inet erf app_guest"), "another part").toMatch(new RegExp(`ip daddr (\\{ )?${TV.replaceAll(".", "\\.")}\\b`));
  await onBox(`jq '.apps.guest.ingress = { from: "public", name: "guest.example.com" }' /etc/nixos/state.json > /tmp/state.json; cp /tmp/state.json /etc/nixos/state.json`);
  expect(await onBox("nix eval --json /etc/nixos#nixosConfigurations.box.config.erf.apps.guest.publicName 2> /dev/null"), "open to everyone on a box without an address").toBe("null");
  await onBox("git -C /etc/nixos checkout -q state.json");
  await chooses(null);
  await onBox("systemctl start erf-app-guest");
  expect(await gets("guest", "http://example.com/"), "the catalog's choice again").toBe("yes");
});

test("only Docker gets out during a download", async () => {
  // compose.ts keeps its group from apps; see checks/08d.
  const gets = (user: string) => works(`d bare run --rm --network host --cap-drop ALL --user ${user} ${BUSYBOX} nc -w 3 1.1.1.1 80 < /dev/null`);
  const group = Number(await onBox("sed -n 's/^erf-bare:\\(.*\\):.*/\\1/p' /etc/subgid")) + 65_534;
  expect(await gets("1000:65535"), "without a download").toBe(false);
  await onBox(`nft add element inet erf downloading "{ ${group} timeout 1m }"`);
  expect(await gets("1000:65535"), "control: during one").toBe(true);
  expect(await gets("1000:1000"), "another group").toBe(false);
  await onBox(`nft delete element inet erf downloading "{ ${group} }"`);
});

test("without the rules no app starts", async () => {
  const dir = "/run/systemd/system/erf-egress.service.d";
  await onBox(`systemctl stop erf-apply.timer erf-apply.path; while systemctl is-active -q erf-apply; do sleep 1; done
    mkdir -p ${dir}; printf '[Service]\\nExecStart=\\nExecStart=/run/current-system/sw/bin/false\\n' > ${dir}/x.conf
    systemctl daemon-reload; systemctl stop erf-egress; sleep 1`);
  expect(await works("systemctl start erf-app-closed")).toBe(false);
  expect(await answers("closed")).toBe(false);
  await onBox(`rm -r ${dir}; systemctl daemon-reload; systemctl reset-failed
    systemctl start erf-egress erf-apply.timer erf-apply.path erf-app-closed.target; systemctl start erf-app-closed`);
  expect(await answers("closed"), "with them again").toBe(true);
});

test("an app still reaches its own ports after it restarts, and after the box does", async () => {
  const restarts = [() => onBox("systemctl restart user@39992; systemctl start erf-app-bare"), restart];
  for (const again of restarts) {
    await again();
    await until("it runs", () => isUp("bare"));
    await listens(38300);
    expect(await reaches("bare", ["127.0.0.1 38300", "127.0.0.1 80"])).toEqual(["127.0.0.1 38300"]);
  }
});
