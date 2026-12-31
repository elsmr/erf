// Versions with another kernel, for which the box restarts by itself; and an update that has to wait for a restore. Such a
// version that breaks an app: starts-data.test.ts. Needs a box that checks/01 just was on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { cutPowerDuring, moments, onBox, onBoxSoon, until } from "../box.ts";
import { SERVE } from "../notes.ts";
import { ask, goTo, makeVersion } from "../versions.ts";
import { APPLIED, begin, ended, goes, hands, isApplied, lineOf, NOT_STARTED, OTHER_KERNEL, resumed, system, undone, watchKernel } from "./begin.ts";

setDefaultTimeout(400_000);
const { runs } = await begin("one");
await makeVersion("two", "older", SERVE);
await makeVersion("kernel", "older", SERVE, { nix: OTHER_KERNEL });
// Its app takes a while: time to get into the box before erf-apply goes on after the restart.
await makeVersion("slow", "older", `sleep 30; ${SERVE}`, { nix: OTHER_KERNEL, also: "sed -i 's|interval: 2s|interval: 2s, start_period: 60s|' $dir/apps/notes/compose.yml; grep -q start_period $dir/apps/notes/compose.yml" });
const kernel = await watchKernel();

test("the same kernel: no restart", async () => {
  for (const version of ["two", "one"]) {
    expect(await goes(version)).toMatchObject(APPLIED);
    await runs(version);
  }
  expect(await kernel()).toEqual({ kernel: "old", starts: 0 });
});

test("an update waits for a restore, an app change does not", async () => {
  // As `erf-backup restore` does, which ends with an app change.
  await onBox(`systemd-run -q --unit=check-restore --collect flock /run/erf-restore.lock $(command -v sleep) infinity
    until_true eval "! flock -n /run/erf-restore.lock true"
    ${ask("two")}`);
  await hands("restored", { app: "notes", running: true });
  await isApplied("restored");
  await Bun.sleep(6000);
  await onBox('[ -e /var/lib/erf/update ] || fail "the update did not wait"');
  await runs("one");
  await onBox("systemctl stop check-restore");
  expect(await ended()).toMatchObject(APPLIED);
  await runs("two");
  expect(await goes("one")).toMatchObject(APPLIED);
  await runs("one");
});

test("another kernel: restarted into it, and then made the change that was waiting", async () => {
  await onBox("systemctl stop erf-apply.path");
  await hands("waiting", { app: "backup:waiting", place: { disk: "none" } });
  // Of a dashboard that was broken into, to keep the box from restarting.
  await hands("odd", { app: "notes", update: { toString: 1, valueOf: 1 } });
  await hands("x".repeat(245), { app: "notes", update: "9.9-1" });
  await onBox(`${ask("kernel")}; systemctl start erf-apply.path`);
  expect(await ended()).toMatchObject(APPLIED);
  await isApplied("waiting");
  await onBox("settled");
  expect(await onBox("jq -r .backup.places.waiting.disk /etc/nixos/state.json")).toBe("none");
  await runs("kernel");
  expect(await kernel()).toEqual({ kernel: "new", starts: 1 });
});

test("and back", async () => {
  expect(await goes("one")).toMatchObject(APPLIED);
  await runs("one");
  expect(await kernel()).toEqual({ kernel: "old", starts: 1 });
});

test("someone chooses the old system in the start menu during the restart: undone", async () => {
  // The newest line of it: an older one leaves the menu with the update.
  const line = (await lineOf(await system())).replace(/\+.*/, "");
  await onBox(`${goTo("kernel")}; until_true test -e /var/lib/erf/inflight.json; bootctl set-oneshot ${line}.conf`);
  expect(await ended()).toMatchObject(undone(NOT_STARTED));
  await runs("one");
  expect(await kernel()).toEqual({ kernel: "old", starts: 1 });
});

const bootId = () => onBoxSoon("cat /proc/sys/kernel/random/boot_id");
const inJob = (condition: string) => `until_true eval "jq -e '${condition}' /var/lib/erf/inflight.json > /dev/null 2>&1"`;

const cuts = {
  "before the restart": async () => {
    // Or the power goes out too late. A mask: /etc goes before what `systemctl mask --runtime` makes.
    await onBox(`mkdir -p /run/systemd/system.control; ln -s /dev/null /run/systemd/system.control/reboot.target; systemctl daemon-reload; ${goTo("slow")}`);
    await cutPowerDuring(`${inJob(`.restarting.boot == \\"$(cat /proc/sys/kernel/random/boot_id)\\"`)}; echo cue; sleep 60`);
  },
  "right after the restart": async () => {
    await startsIntoSlow();
    // It takes less than a second.
    await cutPowerDuring(`${inJob(".restarting and .attempt == 1")}
      systemctl kill -s STOP erf-apply; jq -e .restarting /var/lib/erf/inflight.json > /dev/null || fail "it was over before the power cut"
      echo cue; sleep 60`);
  },
  "once all is done": async () => {
    await startsIntoSlow();
    await cutPowerDuring("settled; echo cue; sleep 60");
  },
};
async function startsIntoSlow() {
  const before = await bootId();
  await onBox(goTo("slow"));
  await until("the box restarts", async () => (await bootId()) !== before);
}

const AFTER_START = "right after the restart";
for (const moment of moments<keyof typeof cuts>(["before the restart", AFTER_START, "once all is done"], [AFTER_START])) {
  test(`the power goes off ${moment}: the new version runs, on its kernel`, async () => {
    await cuts[moment]();
    expect(await ended()).toMatchObject(APPLIED);
    if (moment === AFTER_START) expect(await resumed(), "control: it interrupted the update").toBe(1);
    await runs("slow");
    expect((await kernel()).kernel).toBe("new");
    expect(await goes("one")).toMatchObject(APPLIED);
  });
}
