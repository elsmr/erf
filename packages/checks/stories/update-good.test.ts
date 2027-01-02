// Someone's box gets new versions of erf: a good one, and one with only another dashboard. Needs a box that checks/01 has been
// on. How it finds them on GitHub: packages/checks/updates/list.test.ts.
import { expect, setDefaultTimeout, test } from "bun:test";
import { dashboard, onBox } from "../box.ts";
import { SERVE } from "../notes.ts";
import { makeVersion, update } from "../versions.ts";
import { begin } from "./update.ts";

setDefaultTimeout(240_000);
const { runs, last } = await begin();
await makeVersion("0.2.0", "older", SERVE);
// Only the text of compose.ts, not what it makes. A release has api.ts built.
await makeVersion("0.2.1", "older", SERVE, { changed: ["packages/server/api.ts", "packages/server/built/api.js", "packages/box/compose.ts"] });

const startOfDashboard = () => onBox("systemctl show -P InvocationID erf-dashboard");
const startsOfApp = () => onBox('d notes inspect -f "{{.State.StartedAt}}" notes-web-1; systemctl show -P InvocationID user@$(id -u erf-notes)');

/** For how long the dashboard doesn't answer during that, in milliseconds. */
async function awayDuring(happens: Promise<unknown>) {
  const url = `${await dashboard()}/api/session`;
  const state = { isOver: false };
  void happens.finally(() => (state.isOver = true));
  const times: number[] = [];
  while (!state.isOver) {
    const start = performance.now();
    const isThere = await fetch(url, { signal: AbortSignal.timeout(1000) }).then(({ ok }) => ok, () => false);
    await Bun.sleep(100);
    if (!isThere) times.push(performance.now() - start);
  }
  await happens;
  return times.reduce((sum, time) => sum + time, 0);
}

test("Ann gets a new version, with a new version of the app", async () => {
  await update("0.2.0");
  await runs("0.2.0", "older");
  expect(await last()).toMatchObject({ version: "0.2.0", failure: null });
});

test("Ann gets another dashboard, and the app runs on", async () => {
  const [app, page] = [await startsOfApp(), await startOfDashboard()];
  const away = await awayDuring(update("0.2.1"));
  console.log(`the dashboard was away for ${Math.round(away)} ms`);
  await runs("0.2.1", "older");
  expect(await startOfDashboard(), "control: another dashboard").not.toBe(page);
  expect(await startsOfApp()).toBe(app);
  expect(away).toBeLessThan(5000);
});
