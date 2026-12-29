// The start menu: how often the box tries a version that has not started well yet, that power cuts can't use up what has, and
// the way back to the system from before the last update. Not on a Lima box. Needs a box that checks/01 just was on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { goesAway, onBox, restart, until } from "../box.ts";
import { SERVE } from "../notes.ts";
import { makeVersion } from "../versions.ts";
import { answers, APPLIED, begin, changesSettings, CRASHES, goes, isJudged, lineOf, OTHER_KERNEL, system, undone, versionNow, watchKernel } from "./begin.ts";

setDefaultTimeout(400_000);
const { ann, runs } = await begin("one");
await makeVersion("two", "older", SERVE);
await makeVersion("noapp", "older", SERVE, { health: "false" });
await makeVersion("kernel", "older", SERVE, { nix: OTHER_KERNEL });
const kernel = await watchKernel();

const ENTRIES = "/boot/loader/entries";
/** What the box can go back to: the menu has that once, and /boot no kernels that no line needs. */
async function isWayBack(system: string) {
  const [line, ...others] = (await onBox(`grep -l "^title .*\\[before-update\\]" ${ENTRIES}/*.conf`)).split("\n");
  expect(others).toEqual([]);
  expect(await onBox(`grep -o "init=[^ ]*" ${line}`)).toBe(`init=${system}/init`);
  expect(line, "power cuts can't use it up").not.toContain("+");
  expect(await onBox("cd /boot; ls -d EFI/nixos/*.efi")).toBe(await onBox(`sed -nE 's#^(linux|initrd) /##p' ${ENTRIES}/*.conf | sort -u`));
}
const isUncounted = async () => expect(await lineOf(await system())).not.toContain("+");
const isCounted = async () => expect(await lineOf(await system())).toEndWith("+3");

test("a version that started well keeps its line without a count, also when NixOS writes that again", async () => {
  // Only one that has started loses its count.
  await restart();
  await isJudged();
  await runs("one");
  await isUncounted();
  const old = await system();
  // As a line looks to NixOS once `nix store optimise` changed the date of its system.
  await onBox(`for line in $(grep -l "init=${old}/" ${ENTRIES}/*.conf); do printf '\\n# check\\n' >> $line; done; grep -q "^# check" ${ENTRIES}/*.conf`);
  expect(await goes("two")).toMatchObject(APPLIED);
  await runs("two");
  await isCounted();
  expect(await onBox(`grep -l "^# check" ${ENTRIES}/*.conf || true`), "NixOS did write them again").toBe("");
  expect(await onBox(`grep -l "init=${old}/" ${ENTRIES}/*.conf`)).not.toContain("+");
});

test("an app change before the first start of a version: that start still counts", async () => {
  await changesSettings(1);
  await isCounted();
});

test("after a good start nothing counts any more, also after an app change and an update that is undone", async () => {
  await restart();
  await isJudged();
  await isUncounted();
  await changesSettings(1);
  await isUncounted();
  expect(await goes("noapp")).toMatchObject(undone(CRASHES));
  await isUncounted();
});

test("three power cuts during the start: the box still runs the same", async () => {
  const before = await system();
  await onBox("sync");
  // Each before the start can count as good.
  await goesAway(`for _ in 1 2 3; do
    case $target in lab:*) lab systemctl kill -s KILL "erf-test-$target_name"; sleep 7 ;; *) cut_power ;; esac
  done; wait_for_box`);
  expect(await system()).toBe(before);
});

const from = { system: "" };

test("after an update, one that is undone and more changes than the menu keeps, it has the system from before", async () => {
  await isJudged();
  await runs("two");
  await kernel();
  from.system = await system();
  expect(await goes("kernel")).toMatchObject(APPLIED);
  await runs("kernel");
  expect(await kernel()).toEqual({ kernel: "new", starts: 1 });
  expect(await goes("noapp")).toMatchObject(undone(CRASHES));
  await runs("kernel");
  // One more than the menu has of the others: see dev/test-vm.nix.
  await changesSettings(4);
  await isWayBack(from.system);
});

test("someone chooses that, and it starts", async () => {
  await onBox(`bootctl set-oneshot "$(basename "$(grep -l "init=${from.system}/" ${ENTRIES}/*.conf)")"`);
  await restart();
  expect(await system()).toBe(from.system);
  expect(await versionNow()).toBe("two");
  expect(await kernel()).toEqual({ kernel: "old", starts: 1 });
  await answers("notes");
  await until("the dashboard answers", ann.seesBox);
});

test("from there, an update that is undone goes back to it", async () => {
  // As the clean-up does after a month.
  await onBox("nix-env -p /nix/var/nix/profiles/system --delete-generations old");
  expect(await goes("noapp")).toMatchObject(undone(CRASHES));
  expect(await system()).toBe(from.system);
});

test("after other updates it has the system from before the last one, and no longer the first", async () => {
  expect(await goes("one")).toMatchObject(APPLIED);
  await runs("one");
  const before = await system();
  await restart();
  await isJudged();
  expect(await goes("two")).toMatchObject(APPLIED);
  await runs("two");
  await changesSettings(1);
  await isWayBack(before);
});
