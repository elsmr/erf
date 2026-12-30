// Who gets to the ports of an app: only other apps, devices at home, or also those away. Every way in is tried from outside the
// box, also with what is open already. The ways over https and the tunnel: checks/103-https.sh. Needs a new box that checks/01 has
// been on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { onBox, putFile, until } from "../box.ts";
import { claims } from "../person.ts";
import { asks, ends } from "../apps/begin.ts";
import { BUSYBOX } from "./begin.ts";

setDefaultTimeout(300_000);
const [MODEL, PAGE, TELEMETRY, VOICE, DOOR] = [9974, 9975, 9976, 9977, 9978];
const app = async (id: string, uid: number, ports: string[], command: string, settings: string) => {
  const dir = `/var/lib/erf-src/apps/${id}`;
  await putFile(`${dir}/app.toml`, `manifestVersion = 2\nversion = "1.0-1"\nuid = ${uid}\nname = "${id}"\nstartTimeout = 60\n${settings}`);
  await putFile(`${dir}/compose.yml`, `name: ${id}
services:
  web:
    image: ${BUSYBOX}
    init: true
    restart: unless-stopped
    stop_grace_period: 1s
    ports: [${ports.map((port) => `"${port}"`).join(", ")}]
    command: ["sh", "-c", "mkdir /tmp/www; cd /tmp/www; echo ${id} > name; dd if=/dev/zero of=big bs=1M count=50 2> /dev/null; ${command}"]`);
};
await app("model", 40974, [`${MODEL}:${MODEL}`], `exec httpd -f -p ${MODEL} -h .`, `ports.api = { port = ${MODEL}, type = "api", name = "For programs" }\ningress.from = "apps"`);
await app("stack", 40975, [`${PAGE}:${PAGE}`, `${TELEMETRY}:${TELEMETRY}`, `${VOICE}:${VOICE}/udp`],
  `httpd -p ${PAGE} -h .; httpd -p ${TELEMETRY} -h .; while :; do nc -u -l -p ${VOICE} -w 1; done >> /tmp/www/heard`,
  `ports.web.port = ${PAGE}\nports.telemetry = { port = ${TELEMETRY}, name = "What apps send" }\nports.voice = { port = ${VOICE}, protocol = "udp", name = "Voice" }\n[ingress.ports]\ntelemetry = "apps"\nvoice = "apps"`);
await app("door", 40978, [`${DOOR}:${DOOR}`], `exec httpd -f -p ${DOOR} -h .`, `ports.web.port = ${DOOR}\nsignIn.door = true`);
await app("asker", 40979, ["9979:9979"], "exec httpd -f -p 9979 -h .", "ports.web.port = 9979\negress.apps = { model = {}, stack = {} }");
await onBox("settled; nix flake update erf --flake /etc/nixos 2> /dev/null; switch");
const ann = await claims("Ann");
for (const id of ["model", "stack", "door", "asker"]) await ann.installs(id);

// A device at home, and one that comes through a VPN: network.nix goes by the name of the card. Docker has the ports of apps only
// on IPv4, so something else listens on the same port over IPv6.
await onBox(`for one in "home checkhome 10.66.9" "away erf-remote 100.64.9"; do
    read -r name card net <<< "$one"
    ip netns add check-$name; ip link add $card type veth peer name eth0 netns check-$name
    ip addr add $net.1/24 dev $card; ip link set $card up; ip -n check-$name addr add $net.2/24 dev eth0; ip -n check-$name link set eth0 up
    ip -n check-$name route add 198.18.0.0/15 via $net.1
    # Or curl goes on for seconds with what it got before its connection ended.
    ip netns exec check-$name sysctl -qw net.ipv4.tcp_rmem="4096 65536 65536"
  done
  ip addr add fd66:9::1/64 dev checkhome nodad; ip -n check-home addr add fd66:9::2/64 dev eth0 nodad
  systemd-run -q --unit=check-six $(nix build --no-link --print-out-paths nixpkgs#bun)/bin/bun -e 'for (const port of [${MODEL}, ${PAGE}]) Bun.serve({ hostname: "::", ipv6Only: true, port, fetch: () => new Response("six") })'
  systemctl reload erf-egress`);

type From = "home" | "away";
const gets = (from: From, port: number, host = from === "home" ? "10.66.9.1" : "100.64.9.1") => onBox(`ip netns exec check-${from} curl -s -m 4 'http://${host}:${port}/name' || echo no`);
/** By its address for other apps, sent to the box by who has no business there. */
const byInside = (from: From, uid: number, port: number) => gets(from, port, `198.18.${Math.floor((uid - 31_000) / 256)}.${(uid - 31_000) % 256}`);
const six = (port: number) => gets("home", port, "[fd66:9::1]");
const app_gets = (from: string, url: string) => onBox(`in_app ${from} wget -T 4 -qO- ${url} 2> /dev/null || echo no`);
const heard = async (word: string) => {
  await onBox(`for _ in 1 2 3; do echo ${word} | ip netns exec check-home $(nix build --no-link --print-out-paths nixpkgs#pkgsStatic.busybox)/bin/busybox nc -u -w 1 10.66.9.1 ${VOICE} || true; sleep 1; done`);
  return (await onBox(`in_app stack cat /tmp/www/heard`)).includes(word);
};
const opens = async (id: string, ingress: unknown) => {
  await ann.does(`apps/${id}/network`, { ingress });
  await until("it is done", async () => !(await ann.sees(`apps/${id}`)).network.isChanging);
  expect((await ann.app(id)).failure).toBeNull();
};
const seen = async (id: string) => (await ann.seesBox()).apps[id]!;
const startOf = (id: string) => onBox(`d ${id} inspect -f '{{.State.StartedAt}}' ${id}-web-1`);

test("one that came only for other apps is closed from home and from away, whatever way someone tries", async () => {
  expect([await gets("home", MODEL), await gets("away", MODEL), await byInside("home", 40974, MODEL), await byInside("away", 40974, MODEL), await six(MODEL)]).toEqual(["no", "no", "no", "no", "no"]);
  expect(await onBox(`curl -s 127.0.0.1:${MODEL}/name; curl -s "[::1]:${MODEL}/name"`), "control: it is there").toBe("model\nsix");
  expect(await six(PAGE), "control: IPv6 works for what is open at home").toBe("six");
});

test("an app that may use it does, and no other", async () => {
  expect(await app_gets("asker", `http://model:${MODEL}/name`)).toBe("model");
  expect([await app_gets("stack", `http://model:${MODEL}/name`), await app_gets("stack", `http://10.66.9.1:${MODEL}/name`)]).toEqual(["no", "no"]);
});

test("the dashboard says so, and the box still sees that it works", async () => {
  const { exposure, ports, healthy } = await seen("model");
  expect({ exposure, ports, healthy }).toEqual({ exposure: "apps", ports: undefined, healthy: true });
  expect((await ann.sees("apps/model")).network.forApps).toEqual([`http://model:${MODEL}`]);
});

test("a port that differs is closed, next to a page that opens at home", async () => {
  expect([await gets("home", PAGE), await gets("home", TELEMETRY), await gets("away", PAGE), await gets("away", TELEMETRY)]).toEqual(["stack", "no", "no", "no"]);
  expect([await app_gets("asker", "http://stack/name"), await app_gets("asker", `http://stack:${TELEMETRY}/name`)]).toEqual(["stack", "stack"]);
  expect(await heard("closed")).toBe(false);
});

test("Ann opens it at home, then also away, and closing it ends what is open", async () => {
  const start = await startOf("model");
  await opens("model", { from: "lan" });
  expect([await gets("home", MODEL), await gets("away", MODEL), await six(MODEL)]).toEqual(["model", "no", "six"]);
  expect((await seen("model")).ports).toEqual([{ name: "For programs", port: MODEL, type: "api" }]);
  await opens("model", { from: "private" });
  expect(await gets("away", MODEL)).toBe("model");
  await onBox(`for one in "home 10.66.9.1" "away 100.64.9.1"; do read -r name host <<< "$one"
    systemd-run -q --unit=check-slow-$name $(command -v ip) netns exec check-$name $(command -v curl) -s --limit-rate 100k -o /tmp/slow-$name http://$host:${MODEL}/big
  done; sleep 3`);
  /** What the box sends to each in 3 seconds. Not what curl writes: that can be from before. */
  const sent = async () => {
    const [home, away, homeLater, awayLater] = (await onBox("cd /sys/class/net; for _ in 1 2; do cat {checkhome,erf-remote}/statistics/tx_bytes; sleep 3; done")).split("\n").map(Number);
    return [homeLater! - home!, awayLater! - away!];
  };
  expect((await sent()).map((bytes) => bytes > 100_000), "control: both are getting it").toEqual([true, true]);
  await opens("model", { from: "apps" });
  expect((await sent()).map((bytes) => bytes < 10_000), "nothing more goes to them").toEqual([true, true]);
  expect(await onBox("systemctl is-active check-slow-home check-slow-away || true")).not.toMatch(/^active$/m);
  expect([await gets("home", MODEL), await gets("away", MODEL), await six(MODEL)]).toEqual(["no", "no", "no"]);
  expect(await startOf("model"), "control: a restart ends connections too").toBe(start);
});

test("one port can be opened and closed, and stays as it is when the app itself changes", async () => {
  await opens("stack", { from: "lan", ports: { telemetry: "lan", voice: "lan" } });
  expect([await gets("home", TELEMETRY), await gets("away", TELEMETRY), await heard("open")]).toEqual(["stack", "no", true]);
  await opens("stack", { from: "lan", ports: { telemetry: "apps", voice: "apps" } });
  await opens("stack", { from: "private" });
  expect([await gets("away", PAGE), await gets("away", TELEMETRY), await gets("home", TELEMETRY), await heard("again")]).toEqual(["stack", "no", "no", false]);
  await opens("stack", { from: "private", ports: { telemetry: "private", voice: "apps" } });
  expect([await gets("away", PAGE), await gets("away", TELEMETRY)]).toEqual(["stack", "stack"]);
  await opens("stack", { from: "lan" });
  expect([await gets("away", PAGE), await gets("away", TELEMETRY), await gets("home", TELEMETRY)], "closed away: all of it").toEqual(["no", "no", "stack"]);
  await opens("stack", { from: "apps" });
  expect([await gets("home", PAGE), await six(PAGE), await gets("away", PAGE)]).toEqual(["no", "no", "no"]);
  expect(await app_gets("asker", "http://stack/name")).toBe("stack");
  await opens("stack", null);
  expect([await gets("home", PAGE), await gets("home", TELEMETRY)]).toEqual(["stack", "no"]);
  const { lines } = await ann.sees("history");
  expect(lines).toContainEqual(expect.objectContaining({ what: "network", app: "stack", ports: [{ name: "What apps send", from: "lan" }, { name: "Voice", from: "lan" }] }));
});

test("a port that opens with the start of its app closes too", async () => {
  expect(await gets("home", DOOR), "control").toBe("door");
  await opens("door", { from: "apps" });
  expect([await gets("home", DOOR), await gets("away", DOOR)]).toEqual(["no", "no"]);
  await onBox("systemctl restart erf-app-door");
  expect([await onBox(`curl -s localhost:${DOOR}/name`), await gets("home", DOOR)], "after a restart of the app").toEqual(["door", "no"]);
  await onBox("systemctl restart firewall");
  expect(await gets("home", DOOR), "after one of the firewall").toBe("no");
});

test("what can't be is refused, also past the dashboard", async () => {
  const refused = async (id: string, ingress: unknown) => {
    const { status, body } = await ann.ask(`apps/${id}/network`, { ingress });
    return [status, body.error];
  };
  expect(await refused("stack", { from: "lan", ports: { web: "apps" } })).toEqual([400, expect.stringContaining("say it in from")]);
  expect(await refused("stack", { from: "lan", ports: { other: "apps" } })).toEqual([400, "the app has no port other"]);
  expect(await refused("stack", { from: "lan", ports: { telemetry: "public" } })).toEqual([400, expect.stringContaining("ingress must be")]);
  expect(await refused("homeassistant", { from: "apps" })).toEqual([400, expect.stringContaining("virtual machine")]);
  await onBox(asks("machine", '{"app":"homeassistant","ingress":{"from":"apps"}}'));
  expect(await ends("machine")).toMatchObject({ state: "failed", reason: expect.stringContaining("virtual machine") });
  await onBox(asks("page", '{"app":"stack","ingress":{"from":"lan","ports":{"web":"apps"}}}'));
  expect(await ends("page")).toMatchObject({ state: "failed", reason: expect.stringContaining("say it in from") });
});

test("what someone wrote in state.json by hand closes, and never stops the box", async () => {
  const read = async (ingress: unknown) =>
    JSON.parse(await onBox(`jq '.apps.stack.ingress = ${JSON.stringify(ingress)}' /etc/nixos/state.json > /tmp/state.json; cp /tmp/state.json /etc/nixos/state.json
      nix eval --json /etc/nixos#nixosConfigurations.box.config --apply 'config: builtins.mapAttrs (_: port: builtins.seq config.system.build.toplevel.drvPath port.from) config.erf.apps.stack.opens' 2> /dev/null
      git -C /etc/nixos checkout -q state.json`));
  expect(await read({ from: "private" }), "as an older version wrote it").toEqual({ web: "private", telemetry: "apps", voice: "apps" });
  expect(await read({ from: "lan", ports: { web: "apps" } })).toEqual({ web: "apps", telemetry: "lan", voice: "lan" });
  expect(await read({ from: "apps", ports: { web: "private", gone: "lan" } })).toEqual({ web: "apps", telemetry: "apps", voice: "apps" });
  expect(await read({ from: "everyone", whole: "yes", more: 1, ports: { telemetry: "public", voice: 3 } })).toEqual({ web: "apps", telemetry: "apps", voice: "apps" });
  for (const odd of ["lan", null, [], { from: "lan", ports: "all" }]) expect(await read(odd), JSON.stringify(odd)).toMatchObject({ telemetry: "apps", voice: "apps" });
});
