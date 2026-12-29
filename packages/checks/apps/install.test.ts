// An app from its install to its removal: it comes back after a restart, starts without internet, stays off when it was stopped,
// and leaves its data behind. And what the dashboard may ask of the box. Needs a box that checks/01 just was on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { onBox, restart, until } from "../box.ts";
import { claims } from "../person.ts";
import { agrees, answers, asDashboard, asks, ends, head, JACKETT, unitsOf } from "./begin.ts";

setDefaultTimeout(300_000);
const ann = await claims("Ann");
const stateOf = (unit: string) => onBox(`systemctl is-active ${unit} || true`);
const TARGET = "erf-app-jackett.target";
const ENGINE = "user@39117";

async function runs() {
  await onBox(`until_true curl -sf -o /dev/null localhost:${JACKETT}`);
  // It answers before Docker finds it healthy.
  await until("its units are active", async () => (await stateOf(`${TARGET} erf-app-jackett.service`)) === "active\nactive", 60);
  await onBox("ls /data/apps/jackett/config/Jackett/ServerConfig.json");
  expect((await ann.seesBox()).apps.jackett).toMatchObject({ enabled: true, running: true });
  expect(await onBox(`cat /proc/$(d jackett inspect -f '{{.State.Pid}}' jackett-jackett-1)/cgroup`), "where its limits count").toContain("/user-39117.slice/");
}

test("Ann installs an app", async () => {
  await ann.installs("jackett");
  await answers(JACKETT);
  expect(await onBox("git -C /etc/nixos log -1 --format=%s")).toBe("jackett: enabled=true, running=true (by erf)");
  await runs();
  await agrees();
});

test("Ann restarts the box, and the app is back", async () => {
  await restart();
  await runs();
});

test("Ann stops it, and it stays off when the box restarts", async () => {
  await ann.does("apps/jackett/stop");
  expect((await ann.app("jackett")).running).toBe(false);
  expect(await stateOf(TARGET)).toBe("inactive");
  await until("its Docker stops too", async () => (await stateOf(ENGINE)) === "inactive", 30);
  await agrees();
  await restart();
  await onBox("systemctl is-system-running --wait > /dev/null || true");
  expect(await stateOf(TARGET)).toBe("inactive");
  await agrees();
});

test("Ann starts it without internet: a stopped app keeps its image", async () => {
  const hasInternet = () => onBox("curl -sf -m 5 -o /dev/null https://cache.nixos.org/nix-cache-info && echo yes || echo no");
  const RULE = "OUTPUT -o $(ip route show default | awk '{print $5; exit}') -m conntrack --ctstate NEW -j DROP";
  await until("control: it has internet", async () => (await hasInternet()) === "yes");
  await onBox(`iptables -I ${RULE}`);
  expect(await hasInternet()).toBe("no");
  await ann.does("apps/jackett/start");
  await runs();
  await onBox(`iptables -D ${RULE}`);
  await agrees();
});

test("the dashboard may restart an app, and do nothing else to the box", async () => {
  const start = () => onBox("systemctl show -P InvocationID erf-app-jackett.service");
  const before = await start();
  await asDashboard(`systemctl --no-ask-password try-restart ${TARGET}`);
  expect(await start()).not.toBe(before);
  for (const command of [`restart ${TARGET}`, `stop ${TARGET}`, "try-restart erf-dashboard.service", "start erf-apply.service"]) {
    await expect(asDashboard(`systemctl --no-ask-password ${command}`), command).rejects.toThrow(/authentication required|access denied/i);
  }
  await expect(asDashboard("touch /etc/nixos/state.json")).rejects.toThrow("Permission denied");
});

test("what makes no sense is refused, and changes nothing", async () => {
  const before = await head();
  const wrong = {
    unknown: '{"app":"nope","enabled":true}',
    more: '{"app":"jackett","enabled":true,"image":"x"}',
    text: '{"app":"jackett","enabled":"yes"}',
    half: '{"app":',
  };
  for (const [id, request] of Object.entries(wrong)) await onBox(asks(id, request));
  await onBox("runuser -u erf -- ln -s /etc/shadow /run/erf/requests/link.json");
  for (const id of [...Object.keys(wrong), "link"]) expect((await ends(id)).state, id).toBe("rejected");
  expect(await head()).toBe(before);
  await until("nothing is left of them", async () => (await onBox("ls -A /run/erf/requests")) === "", 10);
});

test("many of those in a row don't stop the box from listening", async () => {
  // More starts than systemd's default limit allows in 10 s, which would stop the path unit for good.
  const states = await onBox(`cd /var/lib/erf/apply; start=$SECONDS
    for n in $(seq 10); do ${asks("quick$n", "{}")}; until [ -e quick$n.json ]; do sleep 0.05; done; jq -r .state quick$n.json; done
    [ $((SECONDS - start)) -lt 15 ] || fail "control: too slow for that limit"`);
  expect(states.split("\n")).toEqual(Array(10).fill("rejected"));
  await onBox(asks("after", '{"app":"jackett","running":true}'));
  expect((await ends("after")).state).toBe("applied");
  await agrees();
});

test("an app whose id has a dash can't be built: the dashboard could not restart it", async () => {
  const said = await onBox(`nix eval --impure --expr '((builtins.getFlake "/etc/nixos").nixosConfigurations.box.extendModules {
    modules = [ { erf.apps.foo-bar = { name = "x"; description = "x"; ports.web.port = 1; uid = 40001; }; } ];
  }).config.system.build.toplevel.drvPath' 2>&1 || true`);
  expect(said).toContain("erf: app id 'foo-bar'");
});

test("Ann removes it: only its data stays", async () => {
  expect(await unitsOf("jackett"), "control").toContain(TARGET);
  await onBox("ls -d /data/realms/jackett");
  await ann.does("apps/jackett/remove");
  expect(await ann.app("jackett")).toMatchObject({ enabled: false, failure: null });
  await agrees();
  expect(await unitsOf("jackett")).toBe("");
  expect(await stateOf(ENGINE)).toBe("inactive");
  expect(await onBox("ls /data/realms"), "its image").not.toContain("jackett");
  await onBox("ls -d /data/apps/jackett/config");
});
