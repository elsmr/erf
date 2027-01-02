// Someone's box gets a version of erf that works until the box restarts: after three tries it runs the one from before, with the
// data that its apps had then and with what changed in settings since. Not on a Lima box: what makes a box go back is in
// machine.nix, which that doesn't have. Needs a box that checks/01 just was on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { onBox, putFile, until } from "../box.ts";
import { note, SERVE, writeNote } from "../notes.ts";
import { claims } from "../person.ts";
import {
  answers, APPLIED, ASIDE, built, CANT_START, changesSettings, COPIES, diskOfPlace, ended, goes, goesBackTo, isChanged, isKeptAside, lineOf, NOT_STARTED, OTHER_APP, system, undone,
  versionNow,
} from "../updates/begin.ts";
import { makeVersion, startsAt } from "../versions.ts";

setDefaultTimeout(600_000);
// Of her own, without an exact image: the box writes that one down after the switch, so git is ahead of what runs.
await putFile("/etc/nixos/apps/own/app.toml", 'manifestVersion = 1\nversion = "1.0-1"\nuid = 50001\nname = "own"\nports.web.port = 9993');
await putFile("/etc/nixos/apps/own/compose.yml", `services:
  web:
    image: localhost:5999/check/busybox:1
    command: [httpd, -f, -p, "9993", -h, /etc]
    ports: ["9993:9993"]
    volumes: ["./data:/data"]
    stop_grace_period: 1s`);
await makeVersion("0.1.0", "busybox", `echo 0.1.0 >> /data/starts; ${SERVE}`, { also: OTHER_APP });
await startsAt("0.1.0", ["notes", "other", "own"]);
// Notes has the same image in both, so that the one from before could run before its data is back. That of the other app is
// another one, so that the update removes it.
await makeVersion("0.2.0", "busybox", `echo changed > /data/note; echo 0.2.0 >> /data/starts; ${SERVE}`, { nix: CANT_START, also: OTHER_APP.replace("busybox", "older") });
const ann = await claims("Ann");
const imageOfOther = () => onBox('d other inspect -f "{{.Config.Image}}" other-web-1');
const good = { system: "", image: "" };
const bad = { system: "", update: "", disk: "" };

test("Ann has three apps, one of her own", async () => {
  for (const app of ["notes", "other", "own"] as const) await answers(app);
  await writeNote("buy milk");
  await onBox('in_app other sh -c "echo of the other > /data/note"; sync');
  expect(await onBox("git -C /etc/nixos log -1 --format=%s"), "control: git is ahead of what runs").toBe("box: the exact images of own");
  Object.assign(good, { system: await system(), image: await imageOfOther() });
});

test("Ann gets a version that can't start, which works until the box restarts", async () => {
  const status = await goes("0.2.0");
  expect(status).toMatchObject(APPLIED);
  expect(await versionNow()).toBe("0.2.0");
  for (const app of ["notes", "other", "own"] as const) await answers(app);
  await isChanged();
  expect(await imageOfOther(), "control: a newer app").not.toBe(good.image);
  await onBox('in_app notes sh -c "echo since > /data/since"; sync');
  await changesSettings(1);
  Object.assign(bad, { system: await system(), update: status.id, disk: await diskOfPlace() });
  expect(await lineOf(bad.system)).toEndWith("+3");
});

test("after three tries the box runs the one from before, and says why", async () => {
  await goesBackTo(good.system);
  const { dataFrom, time, ...status } = await ended();
  expect(status).toMatchObject(undone(NOT_STARTED));
  expect(dataFrom!.notes).toBeLessThan(time);
  expect(await lineOf(bad.system)).toEndWith("+0-3");
  expect(await versionNow()).toBe("0.1.0");
  expect(await onBox("git -C /etc/nixos log -1 --format=%s%b")).toBe(`Revert "box: erf 0.2.0"${NOT_STARTED}`);
  const { last } = (await until("the dashboard answers", ann.seesBox)).updates!;
  expect(last).toMatchObject({ version: "0.2.0", failure: { reverted: true } });
});

test("with what changed in settings since, and nothing that isn't in git", async () => {
  expect(await diskOfPlace()).toBe(bad.disk);
  expect(await onBox("git -C /etc/nixos diff --name-only HEAD"), "changes that are not in git").toBe("");
  const now = await system();
  expect(now, "what runs").toBe(await built());
  expect(await onBox("readlink -f /nix/var/nix/profiles/system"), "what starts next time").toBe(now);
  expect(await lineOf(now), "power cuts can't use it up").not.toContain("+");
});

test("her apps have the data from before, and never saw that of the new version", async () => {
  await until("the image is back, which the update removed", async () => (await imageOfOther()) === good.image);
  for (const app of ["notes", "other", "own"] as const) await answers(app);
  expect(await note()).toBe("buy milk");
  expect(await onBox("in_app other cat /data/note")).toBe("of the other");
  await isKeptAside();
  expect(await onBox(`cat ${ASIDE}/data/since`), "what was written after the update").toBe("since");
  expect(await onBox(`tail -n 1 ${ASIDE}/data/starts`), "the last one that ran on it").toBe("0.2.0");
  expect(await onBox(`ls -d ${COPIES}/${bad.update}* /run/erf-held 2> /dev/null || true`), "copies, or apps that still wait").toBe("");
});
