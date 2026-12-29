// Versions whose app changes its data: when one is undone, that app has its data of before again, and no other app notices.
// With power cuts: cuts.test.ts. With restarts: starts-data.test.ts. Needs a box that checks/01 just was on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { onBox, until } from "../box.ts";
import { note } from "../notes.ts";
import { goTo } from "../versions.ts";
import { APPLIED, ASIDE, beginWithTwo, COPIES, CRASHES, goes, isChanged, isKeptAside, makeChanging, versionNow } from "./begin.ts";

setDefaultTimeout(400_000);
const { runs, writes, writesAnew, isBackWithData } = await beginWithTwo();
await makeChanging("good", "busybox");
await makeChanging("bad", "older", { health: "false" });
await makeChanging("noengine", "older", { nix: 'systemd.user.services.erf-engine.serviceConfig.ExecStart = lib.mkForce "/run/current-system/sw/bin/false";' });

const NOTES = "/data/apps/notes";
const volumeOf = (path: string) => onBox(`btrfs inspect-internal rootid ${path}`);
/** Whether that subvolume counts for how much Notes may have. */
const counts = async (volume: string) =>
  (await onBox(`btrfs qgroup show -p --raw /data > /tmp/groups; grep -Eq "^0/${volume} .* 1/$(id -u erf-notes)( |$)" /tmp/groups && echo yes || echo no`)) === "yes";
await onBox("in_app notes dd if=/dev/urandom of=/data/big bs=1M count=20 2> /dev/null; sync");
const volumeAtFirst = await volumeOf(NOTES);

test("an app that changes its data and then fails is back with its data, and the other app is not touched", async () => {
  expect(await counts(volumeAtFirst), "control: its data counts for it").toBe(true);
  const startOfOther = () => onBox('d other inspect -f "{{.State.StartedAt}}" other-web-1');
  const before = await startOfOther();
  await writesAnew();
  await onBox(goTo("bad"));
  await isChanged();
  await onBox('in_app other sh -c "echo during > /data/during"');
  const { dataFrom } = await isBackWithData(CRASHES);
  await isKeptAside();
  expect(await onBox("in_app other cat /data/during")).toBe("during");
  expect(await startOfOther()).toBe(before);
  expect(Object.keys(dataFrom!)).toEqual(["notes"]);
});

test("what is kept aside doesn't count for the app, and is gone after a week", async () => {
  const aside = await onBox(`ls -d ${ASIDE}`);
  expect(await volumeOf(aside)).toBe(volumeAtFirst);
  expect(await counts(volumeAtFirst)).toBe(false);
  expect(await counts(await volumeOf(NOTES))).toBe(true);
  await onBox(`mv ${aside} /data/.backup/replaced/notes-$(($(date +%s) - 8 * 86400)); systemctl restart erf-backup-undo`);
  expect(await onBox(`ls -d ${ASIDE} 2> /dev/null || true`)).toBe("");
  expect(await counts(volumeAtFirst), "what the app still has of it").toBe(true);
});

test("an undo that is tried again while the old version runs keeps what was written since", async () => {
  await writesAnew();
  const written = await note();
  // The old version's dashboard doesn't start either, so the undo is tried again while its apps already run.
  const broken = "/run/systemd/system/erf-dashboard.service.d";
  await onBox(`impatient; ${goTo("bad")}
    until_true eval "jq -e .undoing /var/lib/erf/inflight.json > /dev/null 2>&1"
    mkdir -p ${broken}; printf '%s\\n' '[Service]' ExecStart= ExecStart=/run/current-system/sw/bin/false > ${broken}/check.conf
    systemctl daemon-reload; systemctl stop erf-dashboard`);
  await until("the old version is back", async () => (await versionNow()) === "old" && (await note()) === written);
  await onBox('in_app notes sh -c "echo since > /data/since"');
  await until("the undo is stuck", async () => (await onBox("jq .undoing.isStuck /var/lib/erf/inflight.json")) === "true");
  await onBox(`rm -r ${broken}; patient`);
  await isBackWithData(CRASHES);
  await isKeptAside();
  expect(await onBox("in_app notes cat /data/since")).toBe("since");
});

const kept = { good: "", old: "" };

test("one that works, with the same image but another command: a copy stays, only of that app", async () => {
  await writesAnew();
  const written = await note();
  const { id, ...status } = await goes("good");
  expect(status).toMatchObject(APPLIED);
  expect(await note()).toBe("changed");
  expect(await onBox(`cat ${COPIES}/${id}/notes/data/note`)).toBe(written);
  expect(await onBox(`ls ${COPIES}/${id}`)).toBe("notes");
  kept.good = id;
});

test("copies go after a week, also those that a power cut left", async () => {
  const { id, ...status } = await goes("old");
  expect(status).toMatchObject(APPLIED);
  await writes("written again");
  await runs("old");
  kept.old = id;
  expect(await onBox(`ls -d ${COPIES}/{${kept.good},${id}}/notes | wc -l`), "that of the update before stays").toBe("2");
  await onBox(`cd ${COPIES}; older=update-$(($(date +%s) - 8 * 86400)); mv ${kept.good} $older; mv ${kept.good}.json $older.json
    mkdir update-1; btrfs subvolume create update-1/notes > /dev/null
    systemctl start erf-apply`);
  expect((await onBox(`ls ${COPIES}`)).split("\n")).toEqual([id, `${id}.json`]);
  expect(await onBox(`ls ${COPIES}/${id}`)).toBe("notes");
});

test("on a disk that is almost full older copies go, and an update can still be undone", async () => {
  await writesAnew();
  await onBox("fallocate -l $(($(stat -f -c %a*%S /data) - 3 * 1024 ** 3)) /data/check-full; sync");
  await goes("bad");
  await isBackWithData(CRASHES);
  await isKeptAside();
  expect(await onBox(`ls ${COPIES}`)).toBe("");
  await onBox("rm /data/check-full; sync");
});

test("one whose Docker doesn't start, so that the containers can't be removed: undone, with the data", async () => {
  await writesAnew();
  await goes("noengine");
  await isBackWithData("notes: the app needs to be downloaded again; stop it, then start it");
});
