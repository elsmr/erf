// What an app gets: no files of the box or of others, only so much memory and disk, and of the network nothing but what it was
// granted, by address or by name, also on the box's own network, and nothing at all without the rules. And who opens it: from
// home, from away and over IPv6. What someone takes away ends at once. Needs a box that checks/01 has been on. The ways in over
// https: checks/103-https.sh.
import { expect, setDefaultTimeout, test } from "bun:test";
import type { NetworkChange } from "@erf/contract/request.ts";
import { onBox, putFile, until } from "../box.ts";
import { claims } from "../person.ts";

setDefaultTimeout(240_000);
const PORTS = { closed: 9991, bare: 9992, guest: 9993, neighbour: 9998, homely: 9996, roamer: 9997 };
const TELEMETRY = 9994;
type App = keyof typeof PORTS;

// Two devices at home, and a home network that uses addresses of the internet. The television is also who visits.
const [TV, PRINTER, ODD] = ["10.66.0.2", "10.66.0.3", "203.0.113.2"];
const STATIC = "$(nix build --no-link --print-out-paths nixpkgs#pkgsStatic.busybox)/bin/busybox";
const BUSYBOX = await onBox("image busybox");

async function put(app: App, service: string, settings: string) {
  const dir = `/etc/nixos/apps/${app}`;
  await putFile(`${dir}/app.toml`, `manifestVersion = 2\nversion = "1.0-1"\nuid = ${40_000 + PORTS[app]}\nname = "${app}"\nports.web.port = ${PORTS[app]}\nstartTimeout = 60\n${settings}`);
  await putFile(`${dir}/compose.yml`, `name: ${app}\nservices:\n  web:\n    image: ${BUSYBOX}\n    restart: unless-stopped\n    stop_grace_period: 1s\n${service}`);
}
const onBoxNetwork = (app: App) => `    user: "0:0"
    network_mode: host
    command: ["httpd", "-f", "-p", "${PORTS[app]}", "-h", "/etc"]`;
await Promise.all([
  // Only for other apps, and may talk to nobody. Its other part eats all memory there is when told to, and is back afterwards.
  put("closed", `    command: ["sh", "-c", "mkdir -p /www; echo A > /www/index.html; truncate -s 50M /www/big; exec httpd -f -p 9991 -h /www"]
    ports: ["9991:9991"]
    volumes: ["./data:/data"]
    environment: { TOKEN: "\${TOKEN}" }
  hog:
    image: ${BUSYBOX}
    user: "1000:1000"
    init: true
    restart: unless-stopped
    stop_grace_period: 1s
    volumes: ["./media:/media"]
    command: ["sh", "-c", "until [ -e /tmp/go ]; do sleep 0.2; done; rm /tmp/go; exec tail /dev/zero"]`, `ingress.from = "apps"
limits.memory = "300M"
secrets.TOKEN = "\${hex:32}"`),
  // On the box's network: one that may talk to nobody either, and one that may to one app.
  put("bare", onBoxNetwork("bare"), "hostNetwork = { }"),
  put("neighbour", onBoxNetwork("neighbour"), "hostNetwork = { }\negress.apps.closed = { }"),
  // One site, one device at home and one app. It has a port that differs, next to its page.
  put("guest", `    command: ["sh", "-c", "httpd -p ${TELEMETRY} -h /etc; exec httpd -f -vv -p 9993 -h /etc"]
    ports: ["9993:9993", "${TELEMETRY}:${TELEMETRY}"]`, `ports.telemetry = { port = ${TELEMETRY}, name = "What apps send" }
ingress.ports.telemetry = "apps"
[egress]
internet = { mode = "listed", names = ["example.com"] }
lan = { mode = "listed", devices = [{ id = "${TV}" }] }
apps.closed = { }`),
  // Only their rules are tried, so they are not installed.
  put("homely", "", 'egress = { internet.mode = "open", lan.mode = "all", apps.guest = { } }'),
  put("roamer", "", 'egress.internet.mode = "open"'),
]);

// network.nix goes by the name of the card for who comes from away, through a VPN.
await onBox(`switch
  for one in "lan checklan 10.66.0" "away erf-remote 100.64.9"; do
    read -r name card net <<< "$one"
    ip netns add check-$name; ip link add $card type veth peer name eth0 netns check-$name
    ip link set $card up; ip -n check-$name link set eth0 up; ip -n check-$name link set lo up
    ip addr add $net.1/24 dev $card; ip -n check-$name addr add $net.2/24 dev eth0; ip -n check-$name route add 198.18.0.0/15 via $net.1
    # Or curl goes on for seconds with what it got before its connection ended.
    ip netns exec check-$name sysctl -qw net.ipv4.tcp_rmem="4096 65536 65536"
  done
  ip addr add 203.0.113.1/24 dev checklan; ip addr add fd66::1/64 dev checklan nodad
  for address in ${PRINTER} ${ODD}; do ip -n check-lan addr add $address/24 dev eth0; done
  ip -n check-lan addr add fd66::2/64 dev eth0 nodad
  ip netns exec check-lan ${STATIC} httpd -p 80 -h /etc; ip netns exec check-lan ${STATIC} httpd -p "[::]:81" -h /etc
  systemctl reload erf-egress`);

const [me, router, linkLocal, name] = (await onBox(`ip -4 route get 1.1.1.1 | grep -o "src [0-9.]*" | cut -d" " -f2
  ip route show default | awk '{ print $3; exit }'
  ip -6 -br addr show dev checklan scope link | grep -om1 "fe80[^/ ]*" | head -n 1
  echo "$(hostname).local"`)).split("\n") as [string, string, string, string];
const works = async (command: string) => (await onBox(`if { ${command}; } > /dev/null 2>&1; then echo yes; else echo no; fi`)) === "yes";
const linesOf = (text: string) => text.split("\n").filter(Boolean);
const each = (places: string[]) => places.map((place) => `"${place}"`).join(" ");
/** Which of these places, "<host> <port>", the app gets a connection to, whatever the protocol. */
const reaches = async (app: App, places: string[], options = "") =>
  linesOf(await onBox(`for to in ${each(places)}; do ! d ${app} exec ${options} ${app}-web-1 nc -w 3 $to < /dev/null > /dev/null 2>&1 || echo "$to"; done`));
const finds = (app: App, host: string, server = "") => works(`in_app ${app} nslookup ${host} ${server}`);
const gets = (app: App, url: string) => works(`in_app ${app} wget -T 8 -qO /dev/null ${url}`);
/** For a program of the box that runs as the app. */
const AS = `as() { setpriv --reuid $(id -u erf-$1) --regid $(id -g erf-$1) --clear-groups bash -c "$2" 2> /dev/null; }`;
/** The same as `reaches`. */
const opens = async (app: App, places: string[]) =>
  linesOf(await onBox(`${AS}; for to in ${each(places)}; do ! as ${app} "timeout 3 bash -c '</dev/tcp/\${to/ //}'" || echo "$to"; done`));
const shoutsTo = (app: App, group: string) => works(`${AS}; as ${app} "echo x > /dev/udp/${group}"`);
/** Its set of opened addresses in use. */
const NAMES = 'names=$(nft list chain inet erf app_guest | grep -o "names_guest_[0-9a-f]*")';
const reloads = () => onBox("systemctl reload erf-egress");
const startsOf = (...apps: App[]) => Promise.all(apps.map((app) => onBox(`d ${app} inspect -f '{{.State.StartedAt}}' ${app}-web-1`)));

const HOSTS = { lan: "10.66.0.1", away: "100.64.9.1" };
/** Which of these ports someone at home or away gets an answer from. By `host`: at another address of the box. */
const visits = async (from: keyof typeof HOSTS, ports: number[], host = HOSTS[from]) =>
  linesOf(await onBox(`for port in ${ports.join(" ")}; do ! ip netns exec check-${from} curl -s -m 4 -o /dev/null "http://${host}:$port/" || echo $port; done`)).map(Number);

const ann = await claims("Ann");
/** In one go, or the box makes a change for each. */
async function changes(asked: Record<string, NetworkChange>) {
  await onBox("settled; systemctl stop erf-apply.path");
  for (const [path, body] of Object.entries(asked)) await ann.does(path, body);
  await onBox("systemctl start erf-apply.path; settled");
  const { apps } = await ann.seesBox();
  for (const app of ["closed", "bare", "guest", "neighbour"]) expect(apps[app]!.failure, app).toBeNull();
}
await changes({ "apps/closed/install": {}, "apps/bare/install": {}, "apps/guest/install": {}, "apps/neighbour/install": {} });
/** What it is called at for other apps. */
const [CLOSED, BARE, GUEST] = (await onBox("jq -r '.apps | .closed, .bare, .guest | .address' /etc/erf/apps.json")).split("\n") as [string, string, string];

test("an app reaches neither the box, other apps, the home network nor the internet", async () => {
  const places = [
    ...[`${me} 9993`, "127.0.0.1 9993", `${me} 80`, "127.0.0.1 80", `${me} 22`, "127.0.0.1 22", "127.0.0.1 5999", "10.66.0.1 80"],
    ...[`${TV} 80`, `${ODD} 80`, `${router} 53`, "1.1.1.1 80", "10.0.2.2 80", "::1 80", "fd66::1 80", "fd66::2 81"],
  ];
  for (const app of ["closed", "bare"] as const) {
    expect(await reaches(app, places), app).toEqual([]);
    for (const server of ["", "1.1.1.1"]) expect(await finds(app, "example.com", server), `${app} looks up names ${server}`).toBe(false);
  }
  expect(await reaches("closed", [`${name} 80`, "guest 80", `${GUEST} 80`, `${GUEST} 9993`]), "by name, or what that stands for").toEqual([]);
  expect(await finds("closed", "guest")).toBe(false);
  expect(await reaches("bare", ["127.0.0.1 9993"], "--user 1000:1000"), "another user in the realm").toEqual([]);
});

test("it does reach itself", async () => {
  expect(await onBox("d closed exec closed-hog-1 wget -T 3 -qO- http://web:9991/"), "between its parts").toBe("A");
  expect(await reaches("closed", [`${me} 9991`]), "by the box's address").toEqual([`${me} 9991`]);
});

/** As whoever has the app's Docker, who can do more than the app: privileged, all processes, all of the disk. */
const mighty = async (app: App, commands: string[]) =>
  (await onBox(`d ${app} run --rm --privileged --pid=host -v /:/h ${BUSYBOX} sh -c '${commands.join("; ")}' 2>&1 || true`)).split("\n");
const dockerOf = (app: App) => onBox(`pgrep -u erf-${app} -x dockerd | head -n 1`);

test("nor does it get at the files of the box or of another app", async () => {
  const guest = await onBox("id -u erf-guest");
  const commands = ["ls /h/data/apps/guest", "ls /h/data/realms/guest", `ls /h/run/user/${guest}`, "ls /h/var/lib/erf/secrets", "cat /h/etc/shadow", "ls /h/root", "touch /h/etc/nixos/x", "touch /h/data/apps/x"];
  expect(await mighty("closed", commands)).toEqual(commands.map(() => expect.stringContaining("Permission denied")));
  expect(await mighty("guest", ["ls /h/data/apps/closed"]), "the other way").toEqual([expect.stringContaining("Permission denied")]);
  expect(await mighty("guest", ["ls /h/data/realms/guest"]), "control: its own").toContain("docker");
});

test("nor stop another app, or use the disk itself", async () => {
  const [victim, disk] = [await dockerOf("guest"), await onBox("findmnt -no SOURCE /")];
  expect(victim).toMatch(/^\d+$/);
  expect(await mighty("closed", [`kill -9 ${victim}`, `mount -t ext4 /h${disk} /tmp`, `head -c 1 /h${disk}`])).toEqual([
    expect.stringContaining("not permitted"), expect.stringMatching(/denied|not permitted/i), expect.stringContaining("Permission denied"),
  ]);
});

test("a link in its data does not get it someone else's directory", async () => {
  const [media, victim] = ["/data/apps/closed/media", "/var/lib/check-victim"];
  expect(Number(await onBox(`stat -c %u ${media}`)), "who its directory belongs to").toBe(Number(await onBox("sed -n 's/^erf-closed:\\(.*\\):.*/\\1/p' /etc/subuid")) + 999);
  await onBox(`mkdir ${victim}; runuser -u erf-closed -- sh -c "mv ${media} ${media}.old && ln -s ${victim} ${media}"
    [ -L ${media} ] || fail "control: there is no link"
    ! systemctl restart erf-app-closed.service 2> /dev/null || fail "control: nothing came across the link"`);
  expect(await onBox(`stat -c %U ${victim}`)).toBe("root");
  await onBox(`rm ${media}; mv ${media}.old ${media}; systemctl restart erf-app-closed.service`);
});

test("a part that eats all memory dies alone, while the box and the other apps answer", async () => {
  const before = [await dockerOf("closed"), ...(await startsOf("closed"))];
  const took = (await onBox(`until [ "$(d closed inspect -f '{{.State.Status}}' closed-hog-1)" = running ]; do sleep 0.2; done
    restarts() { d closed inspect -f '{{.RestartCount}}' closed-hog-1; }
    before=$(restarts); start=$SECONDS; d closed exec closed-hog-1 touch /tmp/go
    until [ "$(restarts)" -gt $before ]; do
      [ $((SECONDS - start)) -lt 60 ] || fail "the hog neither dies nor stops: $(tr '\\n' ' ' < $(slice closed)/memory.events)"
      curl -sf -m 10 -o /dev/null -w '%{time_total}\\n' --unix-socket /run/erf-dashboard/admin.sock localhost/api/apps
      curl -s -m 5 -o /dev/null localhost:9992 || fail "a neighbour does not answer"
      sleep 0.1
    done`)).split("\n").map(Number);
  console.log(`the dashboard answered ${took.length} times, the slowest in ${Math.max(...took)} s`);
  expect(Math.min(...took), "control: it answered").toBeGreaterThan(0);
  expect(Math.max(...took)).toBeLessThan(1);
  expect([await dockerOf("closed"), ...(await startsOf("closed"))], "its Docker, and its other part").toEqual(before);
  expect(await onBox("cat $(slice closed)/pids.max"), "how many processes it may have").toBe("4096");
});

const DATA = "/data/apps/closed";
test("an app gets no more than its share of the disk, and the dashboard's count is right", async () => {
  const used = async () => Number(await onBox(`sync -f /data; systemctl start erf-disk-usage; awk -F, -v id=$(id -u erf-closed) '$1 == id { print int($2 / 1048576) }' /run/erf/disk.csv`));
  const limit = (await used()) + 100;
  // Also from a place that did not exist when the limit was set.
  await onBox(`btrfs qgroup limit ${limit}M 1/$(id -u erf-closed) /data
    runuser -u erf-closed -- $(command -v btrfs) subvolume create ${DATA}/more > /dev/null`);
  for (const dir of ["data", "more"]) expect(await onBox(`runuser -u erf-closed -- dd if=/dev/zero of=${DATA}/${dir}/big bs=1M count=300 2>&1 || true`), dir).toMatch(/quota exceeded/i);
  const now = await used();
  expect(now).toBeGreaterThan(limit - 10);
  expect(now).toBeLessThanOrEqual(limit);
  await onBox("curl -s -m 5 -o /dev/null localhost:9991 || fail 'it does not answer with a full disk'");
  await onBox(`rm -f ${DATA}/{data,more}/big; btrfs subvolume delete ${DATA}/more > /dev/null`);
});

test("it starts again with the same password, whose name means nothing to what runs as root, and with its share of the disk", async () => {
  const secrets = "/var/lib/erf/secrets/apps/closed.env";
  const token = () => onBox("in_app closed printenv TOKEN");
  const before = await token();
  expect(before).toMatch(/^[0-9a-f]{64}$/);
  expect(await onBox(`stat -c %U:%a ${secrets}`), "who can read it").toBe("root:600");
  await onBox(`echo ': > ${DATA}/ran.$$' > ${DATA}/evil; echo BASH_ENV=${DATA}/evil >> ${secrets}
    systemctl restart erf-app-closed.target; systemctl start erf-app-closed.service`);
  expect(await token()).toBe(before);
  // By owner: in its own namespace the app is 0 as well.
  const ranAs = (await onBox(`find ${DATA} -name 'ran.*' -printf '%u\\n' | sort -u`)).split("\n");
  expect(ranAs, "control: something ran it").toContain("erf-closed");
  expect(ranAs).not.toContain("root");
  const size = Number(await onBox("df --output=size -BM /data | tail -n 1 | tr -dc 0-9"));
  const share = Number(await onBox(`btrfs qgroup show -r --mbytes /data | awk -v id=1/$(id -u erf-closed) '$1 == id { print int($4) }'`)) / size;
  expect(share, "its limit again").toBeGreaterThan(0.85);
  expect(share).toBeLessThan(0.95);
});

/** An app on the box's network opens that port of 127.0.0.1, over TCP and UDP. */
const listens = (port: number) =>
  onBox(`d bare exec -d bare-web-1 httpd -f -p 127.0.0.1:${port} -h /etc; d bare exec -d bare-web-1 nc -u -l -p ${port} -s 127.0.0.1 -e cat
    are_there() { [ "$(in_app bare netstat -ltun | grep -c "127.0.0.1:${port} ")" = 2 ]; }; until_true are_there`);
const echoes = (port: number) => works(`[ "$(d bare exec bare-web-1 sh -c "echo hi | timeout 3 nc -u -w 1 127.0.0.1 ${port}")" = hi ]`);
test("on the box's network it reaches any port of 127.0.0.1 that it opened itself, and no one else's", async () => {
  const [own, others] = ["127.0.0.1 38295", ["127.0.0.1 38296", "::1 38296", `${me} 38296`, "127.0.0.1 9991"]];
  await listens(38295);
  await onBox(`box=${STATIC}; $box httpd -p 127.0.0.1:38296 -h /etc; $box httpd -p "[::1]:38296" -h /etc; $box httpd -p ${me}:38296 -h /etc
    systemd-run -q --unit=check-own -p StandardOutput=truncate:/tmp/got-own $box nc -u -l -p 38296 -s 127.0.0.1
    setpriv --reuid $(id -u erf-homely) --regid $(id -g erf-homely) --clear-groups $box httpd -p 127.0.0.1:38297 -h /etc
    is_there() { $box netstat -lun | grep -q "127.0.0.1:38296 "; }; until_true is_there`);
  expect(await reaches("bare", [own, ...others, "127.0.0.1 38297", "127.0.0.1 38298"])).toEqual([own]);
  expect(await reaches("bare", [own, "127.0.0.1 38296"], "--user 1000:1000"), "another user in the realm").toEqual([own]);
  expect(await echoes(38295), "UDP").toBe(true);
  await onBox('d bare exec bare-web-1 sh -c "echo x | timeout 3 nc -u -w 1 127.0.0.1 38296" || true');
  expect(await onBox("stat -c %s /tmp/got-own"), "UDP to the box").toBe("0");
  expect(await opens("homely", [own]), "another app on the box's network").toEqual([]);
  await onBox("echo x > /dev/udp/127.0.0.1/38296");
  await until("control: it gets what the box itself sends", async () => (await onBox("stat -c %s /tmp/got-own")) === "2", 5);
  for (const place of [...others, "127.0.0.1 38297"]) expect(await works(`timeout 3 bash -c '</dev/tcp/${place.replace(" ", "/")}'`), `control: ${place}`).toBe(true);
});

test("on the box's network it reaches an app that it may use by its name, and nothing else of the box", async () => {
  expect(await onBox("in_app neighbour wget -T 5 -qO- http://closed:9991/")).toBe("A");
  expect(await reaches("neighbour", ["127.0.0.1 9993", `${me} 9993`, "127.0.0.1 80", "1.1.1.1 80"])).toEqual([]);
  expect(await gets("bare", "http://closed:9991/"), "one that may not").toBe(false);
});

test("a port that was its own is not when the box has it, nor does a connection outlive a grant", async () => {
  await onBox(`d bare exec bare-web-1 pkill -f 127.0.0.1:38295; ${STATIC} httpd -p 127.0.0.1:38295 -h /etc`);
  expect(await reaches("bare", ["127.0.0.1 38295"])).toEqual([]);
  await onBox(`nft insert rule inet erf app_bare ip daddr 127.0.0.1 tcp dport 9991 accept
    d bare exec -d bare-web-1 sh -c "while :; do printf x; sleep 0.1; done | nc 127.0.0.1 9991"`);
  const isOpen = () => works('in_app bare pgrep -f "^nc 127.0.0.1 9991"');
  await Bun.sleep(500);
  expect(await isOpen(), "control").toBe(true);
  await reloads();
  await until("it ended", async () => !(await isOpen()), 5);
});

test("nor does it get out by asking for 127.0.0.1 over the network card", async () => {
  const sends = () => onBox(`${AS}; card=$(ip route show default | grep -o "dev [^ ]*" | cut -d" " -f2 | head -n 1)
    nft "table inet check; delete table inet check; table inet check { chain out { type filter hook postrouting priority 300; oifname != lo ip daddr 127.0.0.1 counter; }; }"
    as bare "curl -s -m 1 -o /dev/null --interface if!$card http://127.0.0.1:38296/" || true
    nft list table inet check | grep -o "packets [0-9]*"; nft delete table inet check`);
  expect(await sends()).toBe("packets 0");
  await onBox("nft insert rule inet erf app_bare ip daddr 127.0.0.1 accept");
  expect(await sends(), "control").not.toBe("packets 0");
  await reloads();
});

test("an app on the box's network has no rights left, and can't change the rules", async () => {
  expect((await onBox("in_app bare grep -E 'CapEff|CapBnd|NoNewPrivs' /proc/self/status")).replace(/[\t ]/g, "").split("\n")).toEqual(["CapEff:0000000000000000", "CapBnd:0000000000000000", "NoNewPrivs:1"]);
  // As whoever has its Docker, who can do more than the app.
  expect(await onBox(`d bare run --rm --privileged --pid=host --network=host -v /nix/store:/nix/store ${BUSYBOX} $(readlink -f $(command -v nft)) flush ruleset 2>&1 || true`)).toContain("not permitted");
});

test("one that was granted a device, an app and a site reaches those, and no others", async () => {
  const may = [`${me} 9991`, "closed 80", "closed 9991", `${TV} 80`, "example.com 80"];
  expect(await reaches("guest", may)).toEqual(may);
  const not = [`${me} 9992`, "bare 80", `${BARE} 80`, "closed 22", "closed 9992", `${name} 9991`, `${me} 80`, `${me} 22`, `${PRINTER} 80`, "1.1.1.1 80"];
  expect(await reaches("guest", not)).toEqual([]);
});

test("one with all of the internet does not reach the box, nor a home network with unusual addresses", async () => {
  expect(await opens("roamer", ["1.1.1.1 80", `${ODD} 80`, `${me} 80`, `${me} 9993`, `${TV} 80`])).toEqual(["1.1.1.1 80"]);
});

test("one with all of the home network does not reach the box itself, which is on it", async () => {
  const may = [`${TV} 80`, "fd66::2 81", `${me} 9993`];
  expect(await opens("homely", may)).toEqual(may);
  const hosts = [me, "127.0.0.1", "10.66.0.1", "203.0.113.1", "::1", "fd66::1", `${linkLocal}%checklan`];
  expect(linkLocal).toStartWith("fe80");
  expect(await opens("homely", hosts.flatMap((host) => [80, 22, 9991, 5999].map((port) => `${host} ${port}`)))).toEqual([]);
});

test("nor do others get to shout at home", async () => {
  for (const group of ["224.0.0.251/5353", "239.255.255.250/1900"]) {
    expect(await shoutsTo("homely", group), `control: ${group}`).toBe(true);
    expect(await shoutsTo("bare", group), group).toBe(false);
  }
  const element = 'inet erf $names "{ 239.255.255.250 }"';
  await onBox(`${NAMES}; nft add element ${element}`);
  expect(await shoutsTo("guest", "239.255.255.250/1900"), "a site with such an address").toBe(false);
  await onBox(`${NAMES}; nft delete element ${element}`);
});

test("nor can an app use the box's Nix, whose builds run outside of all rules and limits", async () => {
  const may = (user: string) => works(`runuser -u ${user} -- nix store info --store daemon`);
  expect(await may("erf-closed")).toBe(false);
  expect(await may("admin"), "control").toBe(true);
});

test("an app reaches the listed sites, whatever server it asks", async () => {
  expect(await gets("guest", "http://example.com/")).toBe(true);
  expect(await gets("guest", "http://www.example.com/"), "a name below it").toBe(true);
  expect(await gets("guest", "http://example.org/")).toBe(false);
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

test("only Docker gets out during a download", async () => {
  // compose.ts keeps its group from apps; see checks/08d.
  const getsOut = (user: string) => works(`d bare run --rm --network host --cap-drop ALL --user ${user} ${BUSYBOX} nc -w 3 1.1.1.1 80 < /dev/null`);
  const group = Number(await onBox("sed -n 's/^erf-bare:\\(.*\\):.*/\\1/p' /etc/subgid")) + 65_534;
  expect(await getsOut("1000:65535"), "without a download").toBe(false);
  await onBox(`nft add element inet erf downloading "{ ${group} timeout 1m }"`);
  expect(await getsOut("1000:65535"), "control: during one").toBe(true);
  expect(await getsOut("1000:1000"), "another group").toBe(false);
  await onBox(`nft delete element inet erf downloading "{ ${group} }"`);
});

const strangerGets = () => works(`setpriv --reuid 45000 --regid 45000 --clear-groups curl -s -m 3 -o /dev/null http://${TV}/`);
test("it is these rules that refuse, also an app that they don't know", async () => {
  expect(await strangerGets()).toBe(false);
  await onBox("nft flush chain inet erf output");
  const [closed, bare] = [[`${me} 9993`, `${GUEST} 80`, `${me} 80`, `${me} 22`, `${TV} 80`, `${ODD} 80`], ["127.0.0.1 9993", "127.0.0.1 80", "127.0.0.1 5999"]];
  expect(await reaches("closed", closed)).toEqual(closed);
  expect(await reaches("bare", bare)).toEqual(bare);
  expect(await strangerGets()).toBe(true);
  await reloads();
  expect(await reaches("closed", [`${me} 9993`, `${GUEST} 80`]), "after a reload").toEqual([]);
});

test("someone at home opens an app that is for home, and nobody one that is only for other apps, whatever way they try", async () => {
  // Docker has the ports of apps only on IPv4, so something else listens there over IPv6. Only now: no app starts then.
  await onBox(`for port in 9991 9993; do ${STATIC} httpd -p "[fd66::1]:$port" -h /etc; done`);
  const all = [9991, 9993, TELEMETRY];
  expect(await onBox("curl -s 127.0.0.1:9991/"), "control: it is there").toBe("A");
  expect([await visits("lan", all), await visits("away", all)], "a port that differs is closed, next to the page").toEqual([[9993], []]);
  expect(await visits("lan", [9991, 9993], "[fd66::1]"), "over IPv6").toEqual([9993]);
  for (const from of ["lan", "away"] as const) expect(await visits(from, [9991], CLOSED), `by its address for other apps, from ${from}`).toEqual([]);
  await until("the app sees a visitor's address", async () =>
    (await onBox("journalctl --namespace=erf-apps -q -o cat -n 20 --no-pager CONTAINER_NAME=guest-web-1")).includes(TV), 20);
});

const sites = (...names: string[]) => ({ mode: "listed" as const, names });
const taken: { address?: string } = {};
test("Ann takes away what an app may, which ends what is open: TCP, UDP and to another app; and lets another one do more", async () => {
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
  const starts = await startsOf("guest", "closed");
  await changes({
    "apps/guest/network": { egress: { internet: sites("example.com", "example.org"), lan: { mode: "none", devices: [] }, apps: [] }, ingress: { from: "lan", ports: { telemetry: "lan" } } },
    "apps/closed/network": { ingress: { from: "private" }, egress: { apps: ["guest"] } },
  });
  const before = await got();
  expect(before.app).toBe(false);
  await Bun.sleep(1000);
  expect(await got()).toEqual(before);
  expect(await reaches("guest", [`${TV} 80`, `${me} 9991`, "closed 80", `${CLOSED} 80`, "example.com 80"])).toEqual(["example.com 80"]);
  expect(await startsOf("guest", "closed"), "control: a restart ends connections too").toEqual(starts);
  await onBox("systemctl stop check-tcp check-udp");

  expect([await visits("lan", [9991, 9993, TELEMETRY]), await visits("away", [9991, 9993, TELEMETRY])]).toEqual([[9991, 9993, TELEMETRY], [9991]]);
  expect(await visits("lan", [9991], "[fd66::1]"), "over IPv6").toEqual([9991]);
  await until("the one that had nothing reaches the app that it got", async () => (await reaches("closed", ["guest 80"])).length > 0);
  expect(await reaches("closed", ["bare 80", `${me} 80`])).toEqual([]);
  expect(await finds("closed", "example.com")).toBe(false);
  expect(await gets("guest", "http://example.org/"), "a site that is new in the list").toBe(true);
  taken.address = [...(await onBox("in_app guest nslookup example.org 2> /dev/null")).matchAll(/^Address: ([\d.]+)$/gm)].at(-1)![1]!;
  expect(await reaches("guest", [`${taken.address} 80`])).toEqual([`${taken.address} 80`]);
});

test("Ann closes it, which ends what someone at home and someone away are getting; and a site that goes from the list closes", async () => {
  await onBox(`for one in "lan ${HOSTS.lan}" "away ${HOSTS.away}"; do read -r name host <<< "$one"
    systemd-run -q --unit=check-slow-$name $(command -v ip) netns exec check-$name $(command -v curl) -s --limit-rate 100k -o /tmp/slow-$name http://$host:9991/big
  done; sleep 1`);
  /** What the box sends to each in 2 seconds. Not what curl writes: that can be from before. */
  const sent = async () => {
    const [home, away, homeLater, awayLater] = (await onBox("cd /sys/class/net; sent() { cat {checklan,erf-remote}/statistics/tx_bytes; }; sent; sleep 2; sent")).split("\n").map(Number);
    return [homeLater! - home!, awayLater! - away!];
  };
  expect((await sent()).map((bytes) => bytes > 60_000), "control: both are getting it").toEqual([true, true]);
  const starts = await startsOf("guest", "closed");
  // What is null is as the catalog has it.
  await changes({
    "apps/guest/network": { egress: { internet: sites("example.com"), lan: null, apps: null }, ingress: { from: "private", ports: { telemetry: "apps" } } },
    "apps/closed/network": { ingress: { from: "apps" }, egress: { apps: [] } },
  });
  expect((await sent()).map((bytes) => bytes < 10_000), "nothing more goes to them").toEqual([true, true]);
  expect(await onBox("systemctl is-active check-slow-lan check-slow-away || true")).not.toMatch(/^active$/m);
  expect([await visits("lan", [9991, 9993, TELEMETRY]), await visits("away", [9991, 9993, TELEMETRY])]).toEqual([[9993], [9993]]);
  expect(await visits("lan", [9991], "[fd66::1]"), "over IPv6").toEqual([]);

  expect(await reaches("guest", [`${taken.address} 80`]), "whatever the app still knows").toEqual([]);
  expect(await gets("guest", "http://example.com/"), "the site that stayed").toBe(true);
  expect(await reaches("guest", [`${TV} 80`, `${me} 9991`]), "the catalog's choice again").toEqual([`${TV} 80`, `${me} 9991`]);
  expect(await reaches("closed", ["guest 80", `${GUEST} 80`])).toEqual([]);
  expect(await startsOf("guest", "closed"), "control: a restart ends connections too").toEqual(starts);
});

test("without the rules no app starts, and with them again it still reaches its own ports", async () => {
  const dir = "/run/systemd/system/erf-egress.service.d";
  const answers = () => works("curl -s -m 5 -o /dev/null localhost:9992");
  await onBox(`systemctl stop erf-apply.timer erf-apply.path; while systemctl is-active -q erf-apply; do sleep 0.2; done
    mkdir -p ${dir}; printf '[Service]\\nExecStart=\\nExecStart=/run/current-system/sw/bin/false\\n' > ${dir}/x.conf
    systemctl daemon-reload; systemctl stop erf-egress`);
  expect(await works("systemctl start erf-app-bare")).toBe(false);
  expect(await answers()).toBe(false);
  await onBox(`rm -r ${dir}; systemctl daemon-reload; systemctl reset-failed
    systemctl start erf-egress erf-app-bare.target; systemctl start erf-app-bare`);
  expect(await answers(), "with them again").toBe(true);
  await listens(38300);
  expect(await reaches("bare", ["127.0.0.1 38300", "127.0.0.1 80"])).toEqual(["127.0.0.1 38300"]);
});
