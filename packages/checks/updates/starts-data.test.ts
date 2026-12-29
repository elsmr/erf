// Versions whose app changes its data, and that go wrong only when the box restarts: the version from before has the data from
// before, and never sees that of the new one. Not on a Lima box, see starts.test.ts. Needs a box that checks/01 just was on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { onBox, until } from "../box.ts";
import {
  answers, APPLIED, ASIDE, beginWithTwo, CANT_START, COPIES, CRASHES, ended, goes, goesBackTo, hasImage, isChanged, isJudged, isKeptAside, lineOf, makeChanging, NOT_STARTED,
  OTHER_KERNEL, system, undone, versionNow, watchKernel,
} from "./begin.ts";

setDefaultTimeout(600_000);
const { writesAnew, isBackWithData } = await beginWithTwo();
const kernel = await watchKernel();
await makeChanging("badkernel", "older", {
  // After the restart its own erf-apply waits for the app; see impatient in target.sh.
  nix: `${OTHER_KERNEL} systemd.services.erf-apply.environment.ERF_PATIENCE = "0.33";`,
  health: `uname -r | grep -qx ${await onBox("uname -r")}`,
});
await makeChanging("nokernel", "older", { nix: `${OTHER_KERNEL} ${CANT_START}` });
// With the same image: another one the update would have removed, so that the old version can't run before it is back.
await makeChanging("later", "busybox", { nix: CANT_START });
await makeChanging("latest", "busybox", { nix: CANT_START });

test("an app that doesn't work with the new kernel: undone, with a second restart", async () => {
  await writesAnew();
  await goes("badkernel");
  await isBackWithData(CRASHES);
  await isKeptAside();
  expect(await kernel()).toEqual({ kernel: "old", starts: 2 });
});

test("one that can't start with its kernel, for which the box restarts right away: it goes back by itself", async () => {
  await writesAnew();
  await goes("nokernel");
  await isJudged();
  await onBox("systemctl start erf-apply");
  await isBackWithData(NOT_STARTED);
  await isKeptAside();
  expect(await lineOf(await system()), "power cuts can't use it up").not.toContain("+");
});

test("one that worked until the box started again: goes back, and the old app never saw the data of the new one", async () => {
  const before = await system();
  await writesAnew();
  const { id, state } = await goes("later");
  expect(state).toBe("applied");
  await isChanged();
  await onBox('in_app notes sh -c "echo since > /data/since"; sync');
  await goesBackTo(before);
  const { dataFrom, time } = await isBackWithData(NOT_STARTED);
  await isKeptAside();
  expect(await onBox(`cat ${ASIDE}/data/since`), "what was written after the update").toBe("since");
  expect(await onBox(`tail -n 1 ${ASIDE}/data/starts`), "the last one that ran on it").toBe("later");
  expect(dataFrom!.notes).toBeLessThan(time);
  expect(await onBox(`ls -d ${COPIES}/${id}.json /run/erf-held 2> /dev/null || true`), "copies, or apps that still wait").toBe("");
});

test("back over two updates, without the copy from before the first: the data stays as it is", async () => {
  const before = await system();
  await writesAnew();
  const first = await goes("later");
  expect(first).toMatchObject(APPLIED);
  const second = await goes("latest");
  expect(second).toMatchObject(APPLIED);
  await until("the last version ran on it", async () => (await onBox("cat /data/apps/notes/data/starts")).split("\n").includes("latest"));
  await onBox(`[ -e ${COPIES}/${second.id}/notes ] || fail "no copy from before the second update"
    btrfs subvolume delete ${COPIES}/${first.id}/notes > /dev/null
    in_app notes sh -c "echo since > /data/since"; sync`);
  await goesBackTo(before);
  const status = await ended();
  expect(status).toMatchObject(undone(NOT_STARTED));
  expect(await versionNow()).toBe("old");
  await until("the image is back", hasImage);
  await answers("notes");
  expect(await onBox("in_app notes cat /data/since")).toBe("since");
  expect(await onBox(`ls -d ${ASIDE} 2> /dev/null || true`)).toBe("");
  expect(status.dataFrom).toBeUndefined();
});
