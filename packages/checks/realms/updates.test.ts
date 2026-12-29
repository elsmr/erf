// Versions of erf that change what an app is or may do: a good one, and ones that can't be downloaded, want too much, don't get
// healthy, or whose rules don't load. How the box finds and installs them: packages/checks/updates. Needs a new box that checks/01 has been on.
import type { ApplyStatus } from "@erf/contract/request.ts";
import { expect, setDefaultTimeout, test } from "bun:test";
import { onBox, until } from "../box.ts";
import { claims } from "../person.ts";
import { answers, isUp, putBare, putClosed, startOf, switches, works } from "./begin.ts";

setDefaultTimeout(300_000);
await putClosed();
await putBare();
await switches();
const ann = await claims("Ann");
for (const app of ["closed", "bare"]) await ann.installs(app);
const OLDER = await onBox("image older");
const OPEN = 'egress.internet.mode = "open"';

/** For the shell: the box's own copy of erf as it is now, as a new version. Doesn't wait. */
const ASK = `settled; ask_update check "$(sed -n 's/.*erf.url = "\\(.*\\)".*/\\1/p' /etc/nixos/flake.nix)" "$(nix hash path /var/lib/erf-src)"`;
async function outcome() {
  const { state, reason, time } = JSON.parse(await onBox('settled; cat "$(ls -t /var/lib/erf/apply/update-*.json | head -n 1)"')) as ApplyStatus;
  return { state, reason, time };
}
async function update() {
  await onBox(ASK);
  return outcome();
}
const now = async () => ({
  system: await onBox("readlink -f /run/current-system"),
  lock: await onBox("git -C /etc/nixos rev-parse HEAD:flake.lock"),
  version: /v(\d+\.\d+)/.exec(await onBox("in_app closed busybox"))![1],
  data: await onBox("in_app closed cat /data/x"),
  answers: await answers("closed"),
});
const good: { now?: Awaited<ReturnType<typeof now>> } = {};
const isAsBefore = async () => expect(await now()).toEqual(good.now!);

/** Rules that do not load: systemd goes on with the old ones and calls that active. */
const DROP_IN = "/run/systemd/system/erf-egress.service.d";
const BREAK = `mkdir -p ${DROP_IN}; printf '[Service]\\nExecReload=\\nExecReload=/run/current-system/sw/bin/false\\n' > ${DROP_IN}/x.conf; systemctl daemon-reload`;
const repairs = () => onBox(`rm -r ${DROP_IN}; patient`);
/** Then it waits half a minute before it tries again. */
const undoFails = () => until("undoing it fails", () => works(`grep -q '"undoing"' /var/lib/erf/inflight.json && [ "$(systemctl show -P SubState erf-apply)" = auto-restart ]`), 240);
const IS_OPEN = "nft list chain inet erf app_closed | grep -qE '^\\s*jump internet'";

test("a good one: the app is of the new version, and the images of the old one are gone", async () => {
  await onBox("in_app closed sh -c 'echo precious > /data/x'");
  expect(await now()).toMatchObject({ version: "1.37", data: "precious" });
  await putClosed({ image: OLDER });
  expect(await update()).toMatchObject({ state: "applied" });
  good.now = await now();
  expect(good.now).toMatchObject({ version: "1.36", data: "precious", answers: true });
  expect(await onBox("d closed image ls -q | sort -u | wc -l")).toBe("1");
});

test("one whose app can't be downloaded: undone, and the app never stopped", async () => {
  const start = await startOf("closed");
  await putClosed({ image: `localhost:5999/check/busybox@sha256:${"0".repeat(64)}` });
  expect(await update()).toMatchObject({ state: "reverted", reason: "closed: couldn't download the app" });
  await isAsBefore();
  expect(await startOf("closed")).toBe(start);
});

test("one whose app wants too much: only that app is off and says why, until a next version", async () => {
  await putClosed({ image: OLDER, every: "pid: host" });
  expect(await update()).toMatchObject({ state: "applied" });
  expect([await answers("closed"), await answers("bare")]).toEqual([false, true]);
  const REFUSED = "/var/lib/erf/apply/refused-closed.json";
  const reason = 'closed can\'t be installed: its part "hog" wants to see all programs on the box (pid: host); its part "web" wants to see all programs on the box (pid: host). To run it without: leaveOut = ["pid"] in its app.toml';
  expect(JSON.parse(await onBox(`cat ${REFUSED}`)).reason).toBe(reason);
  expect(await works("systemctl start user@$(id -u erf-closed)"), "its Docker").toBe(false);
  await ann.does("apps/closed/install");
  expect((await ann.app("closed")).failure).toMatchObject({ action: "install", reason });
  await ann.does("apps/closed/start");
  // Not when it is no longer busy: that takes a minute.
  expect((await ann.seesBox()).apps.closed!.failure).toMatchObject({ action: "start", reason });

  await putClosed({ image: OLDER });
  expect(await update()).toMatchObject({ state: "applied" });
  await onBox("systemctl start erf-apply");
  await until("the app is back", () => isUp("closed"), 60);
  good.now = await now();
  expect(good.now).toMatchObject({ version: "1.36", data: "precious" });
  expect(await works(`[ -e ${REFUSED} ]`), "it still says that it is refused").toBe(false);
});

test("one whose app never gets healthy: undone as soon as Docker says so, however long it may take to start", async () => {
  await putClosed({ isHealthy: false, startTimeout: 600 });
  const start = await onBox("date +%s");
  const { time, ...result } = await update();
  expect(result).toEqual({ state: "reverted", reason: "closed: the app keeps crashing" });
  await isAsBefore();
  const unhealthy = Number((await onBox(`journalctl -u erf-app-closed --since "@${start}" -o short-unix --no-pager | grep "is unhealthy"`)).split(" ")[0]);
  console.log(`undone, and the old one healthy again, after ${Math.round(time - unhealthy)} s`);
  expect(time - unhealthy).toBeLessThan(26);
});

test("one whose rules don't load: undone", async () => {
  await putClosed({ settings: OPEN });
  await onBox(`${BREAK}; impatient; ${ASK}`);
  await undoFails();
  await repairs();
  expect(await outcome()).toMatchObject({ state: "reverted", reason: "the rules for what apps can reach do not load" });
  await isAsBefore();
});

test("one that can't be undone at first: done is only when the old rules are back, or the app keeps what it got", async () => {
  await putClosed({ isHealthy: false, settings: OPEN });
  await onBox(`impatient; ${ASK}; until ${IS_OPEN}; do sleep 0.1; done; ${BREAK}`);
  await undoFails();
  expect(await works(IS_OPEN), "control: the old rules did not load").toBe(true);
  await repairs();
  expect(await outcome()).toMatchObject({ state: "reverted" });
  await isAsBefore();
  expect(await works(IS_OPEN)).toBe(false);
});

test("and then a good one again", async () => {
  await putClosed();
  expect(await update()).toMatchObject({ state: "applied" });
  expect(await now()).toMatchObject({ version: "1.37", data: "precious" });
});
