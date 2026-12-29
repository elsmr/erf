// Changes that don't work are undone, and only those: apps that crash or don't answer, one that breaks the dashboard, and an undo
// that fails itself. Needs a box that checks/01 just was on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { onBox, putFile, until } from "../box.ts";
import { claims } from "../person.ts";
import { agrees, answers, asks, CATALOG, ends, IN_SWITCH, statusOf, systemNow, unitsOf } from "./begin.ts";

setDefaultTimeout(400_000);
const GOOD = 9991;
await putFile("/etc/nixos/check-breaker.nix", `{ config, lib, ... }: {
  systemd.services.erf-dashboard = lib.mkIf config.erf.apps.breaker.enable { serviceConfig.ExecStart = lib.mkForce "/run/current-system/sw/bin/false"; };
}`);
// Without a health check only the box can tell that they don't work.
await onBox(`box=$(image busybox); cd ${CATALOG}
  write_app good ${GOOD} $box "exec httpd -f -p ${GOOD} -h /etc"
  write_app crash 9993 $box "exit 1"; write_app breaker 9994 $box "sleep infinity"; write_app deaf 9995 $box "sleep infinity"
  sed -i /healthcheck/d {crash,breaker,deaf}/compose.yml; sed -i "s/startTimeout = 60/startTimeout = 30/" {crash,breaker,deaf}/app.toml
  cd /etc/nixos; sed -i 's|imports = \\[|& ./check-breaker.nix|' host.nix
  jq '.apps.crash = { enabled: true }' state.json > /tmp/state.json; cp /tmp/state.json state.json
  nix flake update erf --flake .; git add -A; git -c user.name=erf -c user.email=erf@localhost commit -qm "box: apps that don't work"
  # One of them doesn't start, so this fails.
  nixos-rebuild switch --flake .#box > /tmp/switch.log 2>&1 || tail -n 1 /tmp/switch.log`);
const ann = await claims("Ann");
const failureOf = async (app: string) => (await ann.app(app, 300)).failure;
const undone = (reason: string) => ({ reverted: true, reason });

test("an app that is broken already is in nobody's way", async () => {
  await until("control: it crashes", async () => Number(await onBox("d crash inspect -f '{{.RestartCount}}' crash-web-1")) > 0);
  await ann.installs("good");
  await answers(GOOD, "hostname");
  await agrees();
  expect(await unitsOf("good"), "control").toContain("erf-app-good.target");
  await ann.does("apps/good/remove");
  expect(await failureOf("good")).toBeNull();
  await agrees();
  expect(await unitsOf("good")).toBe("");
  await onBox('ls -d /data/apps/good/data; [ ! -e /data/realms/good ] || fail "its image is still there"');
  await ann.installs("good");
  await agrees();
});

test("Ann removes the broken one, and another at the same time", async () => {
  for (const app of ["crash", "good"]) await ann.does(`apps/${app}/remove`);
  for (const app of ["crash", "good"]) expect(await failureOf(app), app).toBeNull();
  await agrees();
});

test("three at once, of which two don't work: only those are undone", async () => {
  await onBox("impatient; systemctl stop erf-apply.path");
  for (const app of ["crash", "deaf", "good"]) await ann.does(`apps/${app}/install`);
  await onBox("systemctl start erf-apply.path");
  expect(await failureOf("crash")).toMatchObject(undone("the app keeps crashing"));
  expect(await failureOf("deaf")).toMatchObject(undone("the app started but doesn't respond"));
  expect(await failureOf("good")).toBeNull();
  const install = (app: string) => `${app}: enabled=true, running=true (by erf)`;
  expect((await onBox("git -C /etc/nixos log -n 5 --format=%s")).split("\n")).toEqual([
    `Revert "${install("deaf")}"`,
    `Revert "${install("crash")}"`,
    install("good"),
    install("deaf"),
    install("crash"),
  ]);
  expect(JSON.parse(await onBox("jq .apps.crash /etc/nixos/state.json"))).toEqual({ enabled: false });
  await answers(GOOD, "hostname");
  await agrees();
});

test("one that breaks the dashboard: the box goes back to the system from before", async () => {
  const before = await systemNow();
  await ann.does("apps/breaker/install");
  expect(await failureOf("breaker")).toMatchObject(undone("the dashboard stopped answering"));
  expect(await systemNow()).toBe(before);
  await onBox("curl -sf -o /dev/null --retry 5 --retry-all-errors --unix-socket /run/erf-dashboard/admin.sock localhost/api/apps");
  await agrees();
});

test("the same while a deploy is being tried out: back to what boots, not to the trial", async () => {
  const isTrial = () => onBox("[ -e /etc/check-trial ] && echo yes || echo no");
  await onBox(`trial=$(nix build --impure --no-link --print-out-paths --expr '((builtins.getFlake "git+file:///etc/nixos").nixosConfigurations.box.extendModules {
      modules = [ { environment.etc.check-trial.text = "x"; } ];
    }).config.system.build.toplevel')
    $trial/bin/switch-to-configuration test 2> /dev/null`);
  expect(await isTrial(), "control").toBe("yes");
  await ann.does("apps/breaker/install");
  expect(await failureOf("breaker")).toMatchObject(undone("the dashboard stopped answering"));
  expect(await isTrial()).toBe("no");
  await agrees();
});

test("an undo that fails is said to have failed, and tried again until it works", async () => {
  const before = await systemNow();
  // Between the switch and the one that undoes it.
  await onBox(`${asks("stuck", '{"app":"breaker","enabled":true}')}; ${IN_SWITCH}
    while systemctl is-active -q erf-switch; do sleep 0.2; done
    systemd-run -q --collect --unit=check-lock $(command -v flock) /run/nixos/switch-to-configuration.lock $(command -v sleep) infinity`);
  expect(await ends("stuck")).toMatchObject({ state: "failed", reason: expect.stringContaining("switch the box off and on again") });
  // The change broke the dashboard itself, so this asks a second one, from the system before.
  await onBox(`patient; read -r bun flag api _ site < <(sed -n "s/^ExecStart=//p" ${before}/etc/systemd/system/erf-dashboard.service)
    systemd-run -q --collect --unit=check-dashboard --uid=erf -p RuntimeDirectory=erf-check -p StateDirectory=erf/check -p CacheDirectory=erf-check $bun $flag $api 8099 $site`);
  const isStuck = () => onBox("curl -s --retry 5 --retry-all-errors --unix-socket /run/erf-check/admin.sock localhost/api/apps | jq .stuck");
  expect(await isStuck()).toBe("true");
  await onBox("ls /var/lib/erf/inflight.json; systemctl stop check-lock");
  await until("it is undone after all", async () => (await statusOf("stuck")).state === "reverted", 300);
  expect(await systemNow()).toBe(before);
  expect(await isStuck()).toBe("false");
  await onBox("systemctl stop check-dashboard; rm -r /var/lib/erf/check");
  await agrees();
});
