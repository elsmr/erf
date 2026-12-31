// An app that answers the home in the place of the box: a real AdGuard Home, as someone's own app. Who gets to see and do what, what
// people notice when it stops, and an app that tries to take its place. Needs a new box that checks/01 has been on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { onBox, putFile, until } from "../box.ts";
import { claims } from "../person.ts";
import { BUSYBOX, put, putBare, switches, works } from "./begin.ts";
import { asks, BOX, BOX_6, DIG, isAddress, routerAsksBox, ROUTER } from "./home.ts";

setDefaultTimeout(300_000);
const PORT = 5335;
await putBare();
await put("guest", `  web:
    image: ${BUSYBOX}
    restart: unless-stopped
    command: ["httpd", "-f", "-p", "9993", "-h", "/etc"]
    stop_grace_period: 1s
    ports: ["9993:9993"]`, "egress.apps.adguard = { }");
await putFile("/etc/nixos/apps/adguard/app.toml", `manifestVersion = 2
version = "1.0.3-1"
uid = 50110
name = "AdGuard Home"
ports.web.port = 3000
ports.dns = { port = ${PORT}, type = "dns" }
egress.internet = { mode = "listed", names = ["adguardteam.github.io"] }`);
await putFile("/etc/nixos/apps/adguard/compose.yml", `name: adguard
services:
  adguard:
    image: docker.io/adguard/adguardhome:v1.0.3@sha256:3b4649c9b1488ba0f4aca57c9a054bf70af1d712d34accd061c7d6fb7e450eb5
    restart: unless-stopped
    ports: ["3000:3000", "${PORT}:53/tcp", "${PORT}:53/udp"]
    volumes: ["./conf:/opt/adguardhome/conf", "./work:/opt/adguardhome/work"]`);
await switches();
const ann = await claims("Ann");
for (const app of ["bare", "guest", "adguard"]) await ann.installs(app);
const adguard = (path: string, body?: unknown) => onBox(`curl -sS -m 60 -u ann:correct-horse localhost:3000/control/${path} ${body ? `-H 'Content-Type: application/json' -d '${JSON.stringify(body)}'` : ""}`);
await adguard("install/configure", { web: { ip: "0.0.0.0", port: 3000 }, dns: { ip: "0.0.0.0", port: 53 }, username: "ann", password: "correct-horse" });
await adguard("dns_config", { upstream_dns: ["10.0.2.3"], bootstrap_dns: ["10.0.2.3"], ratelimit: 0 });
await adguard("filtering/set_rules", { rules: ["||example.org^", "||example.net^$client=10.66.9.3"] });

const now = () => ann.sees("home-dns");
const isDone = () => until("it is no longer busy", async () => (await now()).busy === null);
const BLOCKED = "0.0.0.0";
const blocks = () => until("the app answers", async () => (await asks("home", "example.org")) === BLOCKED, 60);
const picks = async (app: string | null) => {
  await ann.confirms();
  await ann.does("home-dns/app", { app });
  await isDone();
  expect(await now()).toMatchObject({ isOn: true, app, failure: null });
};
/** What a device misses that asks 5 times a second, each time once. Seconds from the first to the last miss. */
const misses = async (during: string, seconds: number) => {
  const lines = (await onBox(`ip netns exec check-home bash -c 'end=$((SECONDS + ${seconds})); while [ $SECONDS -lt $end ]; do
      ${DIG} +tries=1 +time=1 @${BOX} erf.internal | grep -q NOERROR && echo "$EPOCHREALTIME yes" || echo "$EPOCHREALTIME no"; sleep 0.2; done' > /tmp/asked & asking=$!
    sleep 2; { ${during}; } > /dev/null 2>&1; wait $asking; cat /tmp/asked`)).split("\n").map((line) => line.split(" ") as [string, string]);
  expect(lines.length, "control").toBeGreaterThan(seconds);
  const missed = lines.filter(([, isRight]) => isRight === "no").map(([time]) => Number(time));
  return missed.length === 0 ? 0 : missed.at(-1)! - missed[0]! + 1;
};

test("until someone picks it, nobody gets to it", async () => {
  await ann.does("home-dns/on");
  await isDone();
  expect(await now()).toMatchObject({ app: null, apps: [{ id: "adguard", name: "AdGuard Home" }] });
  expect(isAddress(await asks("home", "example.org"))).toBe(true);
  for (const options of ["", "+tcp"]) expect(await asks("home", "example.org", BOX, `-p ${PORT} ${options}`), options).toMatch(/timed out|refused/);
  expect((await ann.ask("home-dns/app", { app: "adguard" }, { proof: false })).status, "without the password").toBe(403);
  expect((await ann.ask("home-dns/app", { app: "guest" })).status, "one that can't").toBeGreaterThanOrEqual(400);
});

test("then it answers the home, sees which device asks, and gives complete answers", async () => {
  await picks("adguard");
  await blocks();
  expect(await asks("home", "example.org", BOX, "+tcp")).toBe(BLOCKED);
  expect(isAddress(await asks("home", "example.net", BOX, "-b 10.66.9.2"))).toBe(true);
  expect(await asks("home", "example.net", BOX, "-b 10.66.9.3"), "a rule for one device").toBe(BLOCKED);
  expect(await asks("home", "erf.internal")).toMatch(/^10\./);
  expect(await asks("home", "example.com AAAA")).toContain(":");
  expect(await asks("home", "example.com", BOX_6), "over IPv6 nobody, rather than one that blocks nothing").toBe("refused");
  const seen = JSON.parse(await adguard("querylog?limit=200")).data.map((one: { client: string }) => one.client);
  expect(seen).toContain("10.66.9.2");
  expect(seen).toContain("10.66.9.3");
  await adguard("filtering/refresh", { whitelist: false });
  await until("it has its list, from the one website that it may reach", async () => JSON.parse(await adguard("filtering/status")).filters[0].rules_count > 1000, 60);
});

test("that is all it gets: no other website, no log of the home, and the box and its apps don't ask it", async () => {
  expect(await works("d adguard exec adguard-adguard-1 wget -T 5 -qO /dev/null http://example.com/")).toBe(false);
  expect(await onBox("journalctl --namespace=erf-names -o cat | grep -cE 'query.*(example.(org|net)|erf.internal)' || true")).toBe("0");
  expect(isAddress(await onBox("getent ahostsv4 example.org | awk '{ print $1; exit }'"))).toBe(true);
  for (const from of ["outside", "away"] as const) for (const port of [53, PORT]) expect(await asks(from, "example.com", BOX, `-p ${port}`), `${from} ${port}`).toBe("timed out");
});

test("an app that may use it gets its page, not everyone's names", async () => {
  expect(await works("in_app guest wget -T 5 -qO /dev/null http://adguard/")).toBe(true);
  for (const to of [`adguard ${PORT}`, `${BOX} ${PORT}`]) expect(await works(`in_app guest nc -w 3 ${to} < /dev/null`), to).toBe(false);
});

test("no other app can take its place, nor that of Unbound", async () => {
  // Another user than AdGuard's, on the box's network, with an address that says more than "all of them".
  const takes = (port: number) => onBox(`d bare exec bare-web-1 timeout 2 nc -u -l -s ${BOX} -p ${port} 2>&1 < /dev/null || true`);
  expect(await takes(PORT)).toMatch(/not permitted/i);
  expect(await takes(54)).toMatch(/denied/i);
  expect(await takes(PORT + 1), "control").not.toMatch(/permitted|denied/i);
});

test("the router gets no answers of the app, as those could go in a circle", async () => {
  await onBox(`ip route add default via ${ROUTER} dev checkbridge src ${BOX} metric 1; for to in 8.8.8.8 9.9.9.9; do ip route add $to via 10.0.2.2; done`);
  await routerAsksBox();
  await until("the box knows its router", async () => isAddress(await asks("router", "example.org")), 30);
  expect(await asks("home", "example.org"), "control").toBe(BLOCKED);
  await onBox(`systemctl stop check-router; ip route del default via ${ROUTER}`);
});

test("when it crashes or hangs, the box answers within seconds, and nobody misses anything when it is back", async () => {
  for (const [stop, start] of [["kill -s KILL", "start"], ["pause", "unpause"]]) {
    const away = await misses(`d adguard ${stop} adguard-adguard-1`, 15);
    console.log(`${stop}: ${away.toFixed(1)} s`);
    expect(away, stop).toBeLessThan(9);
    expect(isAddress(await asks("home", "example.org"))).toBe(true);
    expect(await misses(`d adguard ${start} adguard-adguard-1`, 40), start).toBe(0);
    await blocks();
  }
});

test("the box also answers when the app only says that it can't", async () => {
  await adguard("dns_config", { upstream_dns: ["https://192.0.2.1/dns-query"] });
  await until("the box answers", async () => isAddress(await asks("home", "example.org")), 60);
  await adguard("dns_config", { upstream_dns: ["10.0.2.3"] });
  await blocks();
});

test("nor when the one who watches it hangs", async () => {
  await onBox("systemctl kill -s STOP erf-home-dns-watch");
  await Bun.sleep(6000);
  expect(isAddress(await asks("home", "example.org"))).toBe(true);
  await onBox("systemctl restart erf-home-dns-watch");
  await blocks();
});

test("someone who stops it hears that nothing is blocked", async () => {
  const away = await misses("systemctl stop erf-app-adguard.target", 25);
  expect(away).toBeLessThan(9);
  await until("there is a notice", async () => (await ann.seesBox()).notices?.some((notice) => notice.kind === "home-dns" && notice.problem === "away"), 180);
  expect(await now()).toMatchObject({ app: "adguard", isAway: true });
  const busy = await onBox("used() { systemctl show -p CPUUsageNSec --value erf-home-dns-watch; }; before=$(used); sleep 10; echo $((($(used) - before) / 1000000))");
  expect(Number(busy), "ms of a processor in 10 seconds, for watching what may stay off for weeks").toBeLessThan(1500);
  await ann.does("apps/adguard/start");
  await blocks();
});

test("removed, it is no longer picked, also not once it is back", async () => {
  await ann.does("apps/adguard/remove");
  await ann.app("adguard");
  expect(isAddress(await asks("home", "example.org"))).toBe(true);
  expect(await onBox("jq -c '.homeDns | has(\"app\")' /etc/nixos/state.json")).toBe("false");
  await ann.installs("adguard");
  expect(await now()).toMatchObject({ isOn: true, app: null });
  await Bun.sleep(25_000);
  expect(isAddress(await asks("home", "example.org"))).toBe(true);
});

test("off, nothing leads to it any more", async () => {
  await picks("adguard");
  await blocks();
  await ann.confirms();
  await ann.does("home-dns/off");
  await isDone();
  expect(await asks("home", "example.org")).toBe("timed out");
  for (const options of ["", "+tcp"]) expect(await asks("home", "example.org", BOX, `-p ${PORT} ${options}`), options).toMatch(/timed out|refused/);
  expect(await works("d adguard exec adguard-adguard-1 nslookup example.com 127.0.0.1"), "its own resolver is as before").toBe(false);
});
