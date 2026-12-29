// Someone has an app that she does not trust. It reaches no other app, not the box and not her home; another app reaches what it
// was allowed to, and no longer once she takes that away. Needs a box that checks/01 has been on. All the ways to try, also
// over IPv6 and on the box's own network: packages/checks/realms.
import { expect, setDefaultTimeout, test } from "bun:test";
import { onBox, until } from "../box.ts";
import { claims } from "../person.ts";

setDefaultTimeout(240_000);
type App = "nosy" | "photos" | "guest";

/** Her television and her printer, and a port of the television that takes what it gets. */
const TV = "10.66.0.2";
const PRINTER = "10.66.0.3";
const BUSYBOX = "$(nix build --no-link --print-out-paths nixpkgs#pkgsStatic.busybox)/bin/busybox";
await onBox(`serve() { echo "exec httpd -f -p $1 -h /etc"; }
  write_app /etc/nixos/apps/nosy 9981 $(image busybox) "$(serve 9981)"
  write_app /etc/nixos/apps/photos 9982 $(image busybox) "$(serve 9982)"
  write_app /etc/nixos/apps/guest 9983 $(image busybox) "$(serve 9983)" '
[egress]
internet = { mode = "listed", names = ["example.com"] }
lan = { mode = "listed", devices = [{ id = "${TV}" }] }
apps.photos = { }'
  switch
  ip netns add check-lan; ip link add checklan type veth peer name eth0 netns check-lan
  ip link set checklan up; ip -n check-lan link set eth0 up; ip addr add 10.66.0.1/24 dev checklan
  for address in ${TV} ${PRINTER}; do ip -n check-lan addr add $address/24 dev eth0; done
  ip netns exec check-lan ${BUSYBOX} httpd -p 80 -h /etc; systemctl reload erf-egress`);

const [me, name] = (await onBox('ip -4 route get 1.1.1.1 | grep -o "src [0-9.]*" | cut -d" " -f2; echo "$(hostname).local"')).split("\n");
const at = (app: App) => onBox(`jq -r .apps.${app}.address /etc/erf/apps.json`);
/** Which of these places, "<host> <port>", the app gets a connection to. */
const reaches = async (app: App, places: string[]) =>
  (await onBox(`for to in ${places.map((place) => `"${place}"`).join(" ")}; do ! in_app ${app} nc -w 3 $to < /dev/null > /dev/null 2>&1 || echo "$to"; done`)).split("\n").filter(Boolean);
const finds = (app: App, host: string) => onBox(`in_app ${app} nslookup ${host} > /dev/null 2>&1 && echo yes || echo no`);
const allows = (app: App, egress: unknown) =>
  onBox(`jq '.apps.${app}.egress = ${JSON.stringify(egress)}' /etc/nixos/state.json > /tmp/state.json; cp /tmp/state.json /etc/nixos/state.json; switch`);
const startOf = (app: App) => onBox(`d ${app} inspect -f '{{.State.StartedAt}}' ${app}-web-1`);

test("Ann installs three apps", async () => {
  const ann = await claims("Ann");
  for (const app of ["photos", "guest", "nosy"]) await ann.does(`apps/${app}/install`);
  for (const app of ["photos", "guest", "nosy"]) {
    expect((await ann.app(app)).failure).toBeNull();
    await until(`${app} is healthy`, async () => (await ann.seesBox()).apps[app]!.healthy);
  }
  await onBox('in_app photos sh -c "echo beach > /data/photo"');
});

test("Ann has an app that reaches no other app, not the box, not her home and not the internet", async () => {
  const photos = await at("photos");
  const places = [`${me} 9982`, `${me} 80`, `${me} 22`, "10.66.0.1 80", `${TV} 80`, "1.1.1.1 80", `${name} 80`, "photos 80", `${photos} 80`, `${photos} 9982`];
  expect(await reaches("nosy", places)).toEqual([]);
  expect([await finds("nosy", "example.com"), await finds("nosy", "photos")]).toEqual(["no", "no"]);
  // Even as whoever controls its Docker, which is more than the app itself gets.
  const mighty = (what: string) => onBox(`d nosy run --rm --privileged --pid=host -v /:/h $(image busybox) ${what} 2>&1 || true`);
  for (const path of ["/h/data/apps/photos", "/h/data/realms/photos", "/h/var/lib/erf/secrets", "/h/root"]) expect(await mighty(`ls ${path}`), path).toContain("Permission denied");
  expect(await mighty("touch /h/etc/nixos/x")).toContain("Permission denied");
  expect(await mighty("kill -9 $(pgrep -u erf-photos -x dockerd | head -n 1)")).toContain("not permitted");
});

test("Ann has one that reaches what it may, and no more", async () => {
  const may = [`${me} 9982`, "photos 80", "photos 9982", `${TV} 80`, "example.com 80"];
  expect(await reaches("guest", may)).toEqual(may);
  const not = [`${me} 9981`, "nosy 80", `${await at("nosy")} 80`, "photos 22", "photos 9983", `${name} 9982`, `${me} 80`, `${me} 22`, `${PRINTER} 80`, "1.1.1.1 80"];
  expect(await reaches("guest", not)).toEqual([]);
  await onBox("ip netns exec check-lan curl -s -m 5 -o /dev/null http://10.66.0.1:9982/");
});

test("Ann takes that away, which ends at once what was open", async () => {
  await onBox(`box=${BUSYBOX}; systemd-run -q --unit=check-tv -p StandardOutput=truncate:/tmp/got $(command -v ip) netns exec check-lan $box nc -l -p 82
    listens() { ip netns exec check-lan $box netstat -ltn | grep -q ":82 "; }; until_true listens
    d guest exec -d guest-web-1 sh -c "while :; do printf x; sleep 0.1; done | nc ${TV} 82"`);
  const size = async () => Number(await onBox("stat -c %s /tmp/got"));
  await until("a connection is open", async () => (await size()) > 0);
  const start = await startOf("guest");
  await allows("guest", { lan: { mode: "none" }, apps: [] });
  const before = await size();
  await Bun.sleep(1000);
  expect(await size(), "what was open goes on").toBe(before);
  await onBox("systemctl stop check-tv");
  expect(await reaches("guest", [`${TV} 80`, `${me} 9982`, "photos 80", `${await at("photos")} 80`, "example.com 80"])).toEqual(["example.com 80"]);
  expect(await startOf("guest"), "control: a restart ends connections too").toBe(start);
});

test("Ann gives one without internet another app, and takes it away, while it runs", async () => {
  const start = await startOf("nosy");
  await allows("nosy", { apps: ["photos"] });
  await until("nosy reaches photos", async () => (await reaches("nosy", ["photos 80"])).length > 0);
  expect(await reaches("nosy", ["guest 80", `${me} 80`])).toEqual([]);
  expect(await finds("nosy", "example.com")).toBe("no");
  await allows("nosy", { apps: [] });
  expect(await reaches("nosy", ["photos 80", `${await at("photos")} 80`])).toEqual([]);
  expect(await startOf("nosy")).toBe(start);
});

test("Ann is safe because of the rules: without them it reaches all of that", async () => {
  const photos = await at("photos");
  await onBox("nft flush chain inet erf output");
  const all = [`${me} 9982`, `${photos} 80`, `${me} 80`, `${TV} 80`];
  expect(await reaches("nosy", all)).toEqual(all);
  await onBox("systemctl reload erf-egress");
  expect(await reaches("nosy", [`${me} 9982`, `${photos} 80`])).toEqual([]);
});
