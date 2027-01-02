// The power goes off during updates: a good one is finished, a bad one undone, and apps have the data that belongs with their
// version. Around a restart for another kernel: ../parts/kernel.test.ts. Needs a box that checks/01 just was on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { cutPowerDuring, moments, onBox } from "../box.ts";
import { SERVE } from "../notes.ts";
import { goTo, makeVersion } from "../versions.ts";
import { APPLIED, beginWithTwo, CRASHES, ended, isKeptAside, makeChanging, OTHER_APP, resumed, undone } from "./begin.ts";

setDefaultTimeout(400_000);
const { runs, writesAnew, isBackWithData } = await beginWithTwo();
await makeVersion("two", "older", SERVE, { also: OTHER_APP });
await makeVersion("noapp", "older", SERVE, { also: OTHER_APP, health: "false" });
await makeChanging("bad", "older", { health: "false" });

const UNDOING = "[[ $(git -C /etc/nixos log -1 --format=%s) = Revert* ]]";
const isCommitted = (version: string) => `[ "$(git -C /etc/nixos log -1 --format=%s)" = "box: erf ${version}" ]`;
const SWITCHING = "systemctl is-active -q erf-switch";
/** `when`: for the shell, with the version that is on its way. `mayBeOver`: the update can be over before the power is. */
type Moment = { name: string; when: (to: string) => string; seconds?: number; mayBeOver?: true };

const cutDuring = (version: string, { when, seconds = 0 }: Moment) =>
  cutPowerDuring(`${goTo(version)}
    until ${when(version)}; do sleep 0.02; done
    sleep ${seconds}; echo cue; sleep 60`);

const inJob = (what: string) => `jq -e .${what} /var/lib/erf/inflight.json > /dev/null 2>&1`;
const stopped: Moment = { name: "once the app is stopped", when: (to) => `${isCommitted(to)} && ! systemctl is-active -q user@$(id -u erf-notes)` };
const copied: Moment = { name: "once its data is copied", when: () => inJob("copies") };
const undoing: Moment = { name: "once it is being undone", when: () => `${UNDOING} && ${inJob("undoing")}` };
const replaced: Moment = { name: "once its data is put back", when: () => "ls -d /data/.backup/replaced/notes-* > /dev/null 2>&1" };
const isBack: Moment = { name: "once the old version is back", when: () => `${UNDOING} && ${inJob("undoing")} && [ "$(cat /etc/check-version)" = old ]` };

for (const moment of moments(
  [stopped, copied, { name: "3 seconds into the switch", when: () => SWITCHING, seconds: 3 }, undoing, replaced, isBack, { ...isBack, name: "4 seconds after the old version is back", seconds: 4 }],
  [copied, replaced],
)) {
  test(`during a version that changes the data of an app and breaks it, ${moment.name}: undone, with the data`, async () => {
    await writesAnew();
    await cutDuring("bad", moment);
    await isBackWithData(CRASHES);
    if (moment !== stopped) await isKeptAside();
    expect(await resumed(), "control: it interrupted the update").toBe(1);
  });
}

const now = { version: "old" };
const claimed: Moment = { name: "it has begun", when: () => "[ -e /var/lib/erf/inflight.json ]", mayBeOver: true };
const committed: Moment = { name: "it is in git", when: isCommitted };
const inSwitch: Moment = { name: "the box begins to switch to it", when: () => SWITCHING };
const switched: Moment = { name: "the box has switched", when: (to) => `[ "$(cat /etc/check-version)" = ${to} ] && ! ${SWITCHING}`, mayBeOver: true };

async function isUndamaged() {
  await onBox(`git -C /etc/nixos fsck --no-dangling > /dev/null 2>&1 || fail "the repo is damaged"
    nix store verify --no-trust --recursive /run/current-system 2> /dev/null || fail "the running system is damaged"`);
}

for (const moment of moments(
  [claimed, { ...claimed, seconds: 0.3 }, committed, { ...committed, seconds: 3 }, inSwitch, { ...inSwitch, seconds: 2 }, switched],
  [committed],
)) {
  test(`during a good version, ${moment.seconds ?? 0} seconds after ${moment.name}: finished`, async () => {
    const to = now.version === "two" ? "old" : "two";
    await cutDuring(to, moment);
    expect(await ended()).toMatchObject(APPLIED);
    await isUndamaged();
    await runs(to);
    now.version = to;
    if (!moment.mayBeOver) expect(await resumed(), "control: it interrupted the update").toBe(1);
  });
}

for (const seconds of moments([0, 2], [0])) {
  test(`${seconds} seconds after a version that breaks an app began to be undone: undone`, async () => {
    await cutDuring("noapp", { name: "undone", when: () => UNDOING, seconds });
    expect(await ended()).toMatchObject(undone(CRASHES));
    await isUndamaged();
    await runs(now.version);
    expect(await resumed(), "control: it interrupted the update").toBe(1);
  });
}
