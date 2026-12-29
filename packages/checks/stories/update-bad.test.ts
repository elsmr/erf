// Someone's box gets a version of erf whose app breaks after it changed its data, and one during which the power goes off. Needs
// a box that checks/01 has been on. More that can go wrong: packages/checks/updates.
import { expect, setDefaultTimeout, test } from "bun:test";
import { cutPowerDuring, onBox } from "../box.ts";
import { SERVE } from "../notes.ts";
import { goTo, makeVersion, update } from "../versions.ts";
import { begin } from "./update.ts";

setDefaultTimeout(240_000);
const { runs, last } = await begin();
await makeVersion("0.3.0", "older", "echo scrambled > /data/note; exit 1");
await makeVersion("0.4.0", "older", SERVE);

test("Ann gets one that breaks the app: undone, and the note is as it was", async () => {
  await update("0.3.0");
  await runs("0.1.0", "busybox");
  expect(await last()).toMatchObject({ version: "0.3.0", failure: { reverted: true, dataFrom: { notes: expect.any(Number) } } });
  expect(await onBox("cat /data/.backup/replaced/notes-*/data/note"), "control: it did change her note").toBe("scrambled");
});

test("Ann has the power go off during the next one, and it is finished", async () => {
  await cutPowerDuring(`${goTo("0.4.0")}
    until systemctl is-active -q erf-switch; do sleep 0.05; done
    sleep 2; echo cue; sleep 60`);
  await onBox(`settled
    grep -q "resuming an interrupted apply" <(journalctl -b -u erf-apply -o cat) || fail "control: the power cut did not interrupt the update"`);
  await runs("0.4.0", "older");
});
