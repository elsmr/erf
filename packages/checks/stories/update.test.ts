// Someone's box gets new versions of erf: a good one, one with only another dashboard, one whose app breaks after it changed its
// data, and one during which the power goes off. Needs a box that checks/01 just was on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { cutPowerDuring, onBox, until } from "../box.ts";
import { note, SERVE, writeNote } from "../notes.ts";
import { claims } from "../person.ts";
import { goTo, type Image, makeVersion, startsAt, update } from "../versions.ts";

setDefaultTimeout(240_000);
await makeVersion("0.1.0", "busybox", SERVE);
await startsAt("0.1.0", ["notes"]);
await makeVersion("0.2.0", "older", SERVE);
// Only the text of compose.ts, not what it makes. A release has api.ts built.
await makeVersion("0.2.1", "older", SERVE, { changed: ["packages/server/api.ts", "packages/server/built/api.js", "packages/box/compose.ts"] });
await makeVersion("0.3.0", "busybox", "echo scrambled > /data/note; exit 1");
await makeVersion("0.4.0", "busybox", SERVE);
const ann = await claims("Ann");

/** Whether the box runs that version, with the app of it, and what Ann had in there. */
async function runs(version: string, image: Image) {
  expect(await onBox("cat /etc/check-version")).toBe(version);
  await until("Notes answers", async () => {
    const { notes } = (await ann.seesBox()).apps;
    return notes!.running && notes!.healthy;
  });
  await onBox("until_true curl -s -m 5 -o /dev/null localhost:9991");
  expect(await onBox(`d notes inspect -f "{{.Config.Image}}" notes-web-1`), "the image of that version").toBe(await onBox(`image ${image}`));
  expect(await note()).toBe("buy milk");
}
const last = async () => (await ann.seesBox()).updates!.last;
const startOfDashboard = () => onBox("systemctl show -P InvocationID erf-dashboard");
const startsOfApp = () => onBox('d notes inspect -f "{{.State.StartedAt}}" notes-web-1; systemctl show -P InvocationID user@$(id -u erf-notes)');

/** What Ann sees while that happens, and for how many milliseconds each time; null when the dashboard doesn't answer. */
async function seenDuring(happens: Promise<unknown>) {
  const state = { isOver: false };
  const end = () => void (state.isOver = true);
  happens.then(end, end);
  const all: { box: Awaited<ReturnType<typeof ann.seesBox>> | null; time: number }[] = [];
  while (!state.isOver) {
    const start = performance.now();
    const box = await ann.seesBox().catch(() => null);
    await Bun.sleep(100);
    all.push({ box, time: performance.now() - start });
  }
  await happens;
  return all;
}

await onBox("until_true in_app notes true");
await writeNote("buy milk");
await runs("0.1.0", "busybox");

test("Ann gets a new version, with a new version of the app", async () => {
  await update("0.2.0");
  await runs("0.2.0", "older");
  expect(await last()).toMatchObject({ version: "0.2.0", failure: null });
});

test("Ann gets another dashboard, and the app runs on", async () => {
  const [app, page] = [await startsOfApp(), await startOfDashboard()];
  const away = (await seenDuring(update("0.2.1"))).filter(({ box }) => box === null).reduce((sum, { time }) => sum + time, 0);
  console.log(`the dashboard was away for ${Math.round(away)} ms`);
  await runs("0.2.1", "older");
  expect(await startOfDashboard(), "control: another dashboard").not.toBe(page);
  expect(await startsOfApp()).toBe(app);
  expect(away).toBeLessThan(5000);
});

test("Ann gets one that breaks the app: undone, and the note is as it was", async () => {
  const seen = (await seenDuring(update("0.3.0"))).flatMap(({ box }) => box ?? []);
  expect(seen.some(({ updates }) => updates!.installing?.isUndoing), "control: she saw that it was being undone").toBe(true);
  expect(seen.filter(({ stuck }) => stuck), "undoing it works the first time").toEqual([]);
  await runs("0.2.1", "older");
  expect(await last()).toMatchObject({ version: "0.3.0", failure: { reverted: true, dataFrom: { notes: expect.any(Number) } } });
  expect(await onBox("cat /data/.backup/replaced/notes-*/data/note"), "control: it did change her note").toBe("scrambled");
});

test("Ann has the power go off during the next one, and it is finished", async () => {
  // By then the switch is halfway: the files of the new system are there, and its units still have to start.
  await cutPowerDuring(`${goTo("0.4.0")}
    until [ "$(cat /etc/check-version)" = 0.4.0 ]; do sleep 0.05; done
    echo cue; sleep 60`);
  await onBox(`settled
    grep -q "resuming an interrupted apply" <(journalctl -b -u erf-apply -o cat) || fail "control: the power cut did not interrupt the update"`);
  await runs("0.4.0", "busybox");
  await onBox(`git -C /etc/nixos fsck --no-dangling > /dev/null 2>&1 || fail "the repo is damaged"
    nix store verify --no-trust --recursive /run/current-system 2> /dev/null || fail "the running system is damaged"`);
});
