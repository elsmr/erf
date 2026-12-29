// What an app gets of the box: no files, programs or disks of others, passwords that nobody else can read, and only so much
// memory, processes and disk. Needs a new box that checks/01 has been on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { onBox } from "../box.ts";
import { claims } from "../person.ts";
import { answers, type App, BUSYBOX, dockerOf, put, putBare, putClosed, startOf, switches } from "./begin.ts";

setDefaultTimeout(240_000);
await putClosed();
await putBare();
await put("link", `  web:
    image: ${BUSYBOX}
    user: "1000:1000"
    restart: unless-stopped
    command: ["httpd", "-f", "-p", "9995", "-h", "/etc"]
    ports: ["9995:9995"]
    volumes: ["./media:/media"]`);
await switches();
const ann = await claims("Ann");
for (const app of ["closed", "bare", "link"]) await ann.installs(app);

/** As whoever has the app's Docker, who can do more than the app: privileged, all processes, all of the disk. */
const mighty = (app: App, command: string, options = "") => onBox(`d ${app} run --rm --privileged --pid=host -v /:/h ${options} ${BUSYBOX} ${command} 2>&1 || true`);
const restarts = (app: App) => onBox(`systemctl restart erf-app-${app}.target; systemctl start erf-app-${app}.service`);

test("an app can't get at the files of the box or of another app", async () => {
  const bare = await onBox("id -u erf-bare");
  for (const what of ["ls /h/data/apps/bare", "ls /h/data/realms/bare", `ls /h/run/user/${bare}`, "ls /h/var/lib/erf/secrets", "cat /h/etc/shadow", "ls /h/root", "touch /h/etc/nixos/x", "touch /h/data/apps/x"])
    expect(await mighty("closed", what), what).toContain("Permission denied");
  expect(await mighty("bare", "ls /h/data/apps/closed"), "the other way").toContain("Permission denied");
});

test("nor stop another app, use the disk itself or change the firewall", async () => {
  const victim = await dockerOf("bare");
  expect(victim).toMatch(/^\d+$/);
  expect(await mighty("closed", `kill -9 ${victim}`)).toContain("not permitted");
  const disk = await onBox("findmnt -no SOURCE /");
  expect(await mighty("closed", `mount -t ext4 /h${disk} /tmp`)).toMatch(/denied|not permitted/i);
  expect(await mighty("closed", `head -c 1 /h${disk}`)).toContain("Permission denied");
  expect(await mighty("bare", "$(readlink -f $(command -v nft)) flush ruleset", "--network=host -v /nix/store:/nix/store")).toContain("not permitted");
});

test("an app on the box's network has no rights left", async () => {
  expect((await onBox("in_app bare grep -E 'CapEff|CapBnd|NoNewPrivs' /proc/self/status")).replace(/[\t ]/g, "").split("\n")).toEqual(["CapEff:0000000000000000", "CapBnd:0000000000000000", "NoNewPrivs:1"]);
});

test("a link in its data does not get an app someone else's directory", async () => {
  const [media, victim] = ["/data/apps/link/media", "/var/lib/check-victim"];
  expect(Number(await onBox(`stat -c %u ${media}`)), "who its directory belongs to").toBe(Number(await onBox("sed -n 's/^erf-link:\\(.*\\):.*/\\1/p' /etc/subuid")) + 999);
  await onBox(`mkdir ${victim}; runuser -u erf-link -- sh -c "mv ${media} ${media}.old && ln -s ${victim} ${media}"
    [ -L ${media} ] || fail "control: there is no link"
    systemctl restart erf-app-link.service 2> /dev/null || true`);
  expect(await onBox(`stat -c %U ${victim}`)).toBe("root");
  await onBox(`rm ${media}`);
  await ann.does("apps/link/remove");
  expect((await ann.app("link")).failure).toBeNull();
});

const token = () => onBox("in_app closed printenv TOKEN");
const SECRETS = "/var/lib/erf/secrets/apps/closed.env";

test("an app keeps the password that the box made, and nobody else can read it", async () => {
  const before = await token();
  expect(before).toMatch(/^[0-9a-f]{64}$/);
  await restarts("closed");
  expect(await token()).toBe(before);
  expect(await onBox(`stat -c %U:%a ${SECRETS}`)).toBe("root:600");
  expect(await onBox("in_app closed printenv APP_URL")).toBe(await onBox('echo "http://$(hostname).local:9991"'));
});

test("whatever a password is called, it means nothing to what runs as root", async () => {
  const data = "/data/apps/closed";
  await onBox(`cp -p ${SECRETS} /root/env; echo ': > ${data}/ran.$$' > ${data}/evil; echo BASH_ENV=${data}/evil >> ${SECRETS}`);
  await restarts("closed");
  // By owner: in its own namespace the app is 0 as well.
  const ranAs = (await onBox(`find ${data} -name 'ran.*' -printf '%u\\n' | sort -u`)).split("\n");
  expect(ranAs, "control: something ran it").toContain("erf-closed");
  expect(ranAs).not.toContain("root");
  await onBox(`cp -p /root/env ${SECRETS}; rm /root/env ${data}/{ran.*,evil}`);
  await restarts("closed");
});

const startOfRealm = () => onBox("systemctl show -P InvocationID user@$(id -u erf-closed)");
const isRunning = `until [ "$(d closed inspect -f '{{.State.Status}}' closed-hog-1)" = running ]; do sleep 0.5; done`;

test("a part that eats all memory dies alone, while the box and the other apps answer", async () => {
  const before = [await dockerOf("closed"), await startOf("closed")];
  for (const _ of Array(3)) {
    const took = (await onBox(`${isRunning}; restarts() { d closed inspect -f '{{.RestartCount}}' closed-hog-1; }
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
  }
  expect([await dockerOf("closed"), await startOf("closed")], "its Docker, and its other part").toEqual(before);
});

test("nor does a fork bomb get further than its app", async () => {
  const before = [await dockerOf("closed"), await startOfRealm()];
  await onBox(`${isRunning}; d closed exec -d closed-hog-1 sh -c 'f() { f | f & }; f; sleep 5; kill -9 -1' || true
    for _ in $(seq 10); do curl -s -m 5 -o /dev/null localhost:9992 || fail "a neighbour does not answer"; sleep 0.5; done`);
  const most = Number(await onBox("cat $(slice closed)/pids.peak"));
  console.log(`${most} processes at most`);
  expect(most, "control: it went off").toBeGreaterThan(1000);
  await onBox("d closed restart -t 1 closed-hog-1 > /dev/null");
  expect(await answers("closed")).toBe(true);
  expect([await dockerOf("closed"), await startOfRealm()]).toEqual(before);
});

test("an app gets no more than its share of the disk, and the dashboard's count is right", async () => {
  const [data, group] = ["/data/apps/closed", "1/$(id -u erf-closed)"];
  const used = async () => Number(await onBox(`sync -f /data; systemctl start erf-disk-usage; awk -F, -v id=$(id -u erf-closed) '$1 == id { print int($2 / 1048576) }' /run/erf/disk.csv`));
  const limit = (await used()) + 100;
  // Also from a place that did not exist when the limit was set.
  await onBox(`btrfs qgroup limit ${limit}M ${group} /data
    runuser -u erf-closed -- $(command -v btrfs) subvolume create ${data}/more > /dev/null`);
  for (const dir of ["data", "more"]) expect(await onBox(`runuser -u erf-closed -- dd if=/dev/zero of=${data}/${dir}/big bs=1M count=300 2>&1 || true`), dir).toMatch(/quota exceeded/i);
  const now = await used();
  expect(now).toBeGreaterThan(limit - 10);
  expect(now).toBeLessThanOrEqual(limit);
  expect(await answers("closed"), "with a full disk").toBe(true);

  await restarts("closed");
  const size = Number(await onBox("df --output=size -BM /data | tail -n 1 | tr -dc 0-9"));
  const share = Number(await onBox(`btrfs qgroup show -r --mbytes /data | awk -v id=${group} '$1 == id { print int($4) }'`)) / size;
  expect(share, "its limit again after a start").toBeGreaterThan(0.85);
  expect(share).toBeLessThan(0.95);
  await onBox(`rm -f ${data}/{data,more}/big; btrfs subvolume delete ${data}/more > /dev/null`);
});

test("how busy an app is, is counted right", async () => {
  await onBox("d closed exec -d closed-web-1 timeout 12 sh -c 'while :; do :; done'");
  /** Both in microseconds. */
  const reading = async () => (await onBox(`awk '/^usage_usec/ { print $2 }' $(slice closed)/cpu.stat; echo \${EPOCHREALTIME/./}`)).split("\n").map(Number) as [number, number];
  const [usage, time] = await reading();
  await Bun.sleep(5000);
  const [usageAfter, timeAfter] = await reading();
  const share = (usageAfter - usage) / (timeAfter - time);
  expect(share, "of a CPU, for a busy loop").toBeGreaterThan(0.8);
  expect(share).toBeLessThan(1.3);
});
