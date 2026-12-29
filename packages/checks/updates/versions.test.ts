// The box is told to go to a version: it takes good ones, refuses a file that isn't right, and undoes a version that breaks the
// dashboard or an app. An app that didn't work before, or that someone stopped, holds nothing back. Needs a box that checks/01
// just was on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { onBox, putFile, until } from "../box.ts";
import { SERVE } from "../notes.ts";
import { ask, goTo, hashOf, MADE, makeVersion, urlOf } from "../versions.ts";
import { answers, APPLIED, begin, CRASHES, ended, goes, hands, hasImage, isApplied, statusOf, system, undone, versionNow } from "./begin.ts";

setDefaultTimeout(400_000);
/** With a file in its data, it answers for a moment and then crashes. */
const SERVES = `[ ! -e /data/crash ] || { httpd -p 9991 -h /etc; sleep 5; exit 1; }; ${SERVE}`;
const { ann, runs } = await begin("one", SERVES);
await makeVersion("two", "older", SERVES);
await makeVersion("still", "busybox", SERVES);
await makeVersion("nodashboard", "older", SERVES, { nix: 'systemd.services.erf-dashboard.serviceConfig.ExecStart = lib.mkForce "/run/current-system/sw/bin/false";' });
await makeVersion("noapp", "older", SERVES, { health: "false" });

const DASHBOARD_GONE = "the dashboard stopped answering";
const now = () => onBox('git -C /etc/nixos rev-parse HEAD; readlink /nix/var/nix/profiles/system; d notes inspect -f "{{.State.StartedAt}}" notes-web-1');
const atFirst = await now();
const hashOfOne = await hashOf("one");

/** `asks`: for the shell. */
async function refuses(asks: string, state: "failed" | "rejected", reason: string) {
  await onBox(`settled; ${asks}`);
  expect(await ended()).toMatchObject({ state, reason });
  await runs("one");
  expect(await now(), "nothing changed").toBe(atFirst);
}

test("a file with another hash is refused", () =>
  refuses(`ask_update two ${urlOf("two")} ${hashOfOne}`, "failed", "version two is not the one that was published"));

test("a file that isn't there", async () => {
  await onBox(`mv ${MADE}/two.tar.gz ${MADE}/away`);
  await refuses(ask("two"), "failed", "couldn't download version two");
  await onBox(`mv ${MADE}/away ${MADE}/two.tar.gz`);
});

test("4 MB that unpack to 4 GB: refused, and not left on the disk", async () => {
  await onBox(`mkdir /tmp/erf-huge; truncate -s 4G /tmp/erf-huge/zeros; tar -czf ${MADE}/huge.tar.gz -C /tmp erf-huge; rm -r /tmp/erf-huge`);
  const used = async () => Number(await onBox("df --output=used -m / | tail -n 1"));
  const before = await used();
  await refuses(`ask_update huge ${urlOf("huge")} ${hashOfOne}`, "failed", "version huge is far larger than it should be");
  expect((await used()) - before).toBeLessThan(100);
});

test("a file that never ends", async () => {
  // One byte a second. Without the limit of 10 minutes, which is too long for here.
  const limit = "/run/systemd/system/erf-download.service.d";
  await putFile("/tmp/endless.ts", "Bun.serve({ port: 5998, idleTimeout: 0, fetch: () => new Response(new ReadableStream({ async pull(to) { to.enqueue(new Uint8Array([31])); await Bun.sleep(1000); } })) })");
  await onBox(`systemd-run -q --collect --unit=check-endless "$(nix build --no-link --print-out-paths nixpkgs#bun)/bin/bun" /tmp/endless.ts
    mkdir -p ${limit}; printf '[Service]\\nRuntimeMaxSec=20\\n' > ${limit}/check.conf
    until_true bash -c '</dev/tcp/localhost/5998' 2> /dev/null`);
  await refuses(`ask_update endless http://localhost:5998/endless.tar.gz ${hashOfOne}`, "failed", "downloading version endless took too long");
  await onBox(`systemctl stop check-endless; rm -r ${limit}`);
});

test("a version without a hash, or whatever is newest", async () => {
  const reason = "this doesn't say which version to install";
  await refuses(`ask_update two ${urlOf("two")} ""`, "rejected", reason);
  await refuses("touch /var/lib/erf/update", "rejected", reason);
});

test("a good version", async () => {
  expect(await goes("two")).toMatchObject({ ...APPLIED, version: "two" });
  await runs("two");
  expect(await onBox("git -C /etc/nixos log -1 --format=%s")).toBe("box: erf two");
  expect(await onBox("git -C /etc/nixos show --format= --name-only"), "what is in the commit").toBe("flake.lock");
});

test("another, before an app change that was already waiting", async () => {
  await onBox("systemctl stop erf-apply.path");
  await hands("waiting", { app: "notes", running: true });
  await onBox(`${ask("one")}; systemctl start erf-apply.path`);
  await isApplied("waiting");
  const update = await ended();
  expect(update).toMatchObject(APPLIED);
  await runs("one");
  expect(update.time).toBeLessThan((await statusOf("waiting")).time);
});

test("a version that breaks the dashboard: undone", async () => {
  await onBox("impatient");
  expect(await goes("nodashboard")).toMatchObject(undone(DASHBOARD_GONE));
  await runs("one");
  await onBox("patient");
});

test("a version that breaks a working app: undone, and never called stuck", async () => {
  const saysStuck = await onBox(`${goTo("noapp")}; until_true grep -qs '"undoing"' /var/lib/erf/inflight.json
    while [ -e /var/lib/erf/inflight.json ]; do
      curl -s -m 5 --unix-socket /run/erf-dashboard/admin.sock localhost/api/apps | jq .stuck || true
    done | sort -u`);
  // Nothing would say that the dashboard was never there.
  expect(saysStuck).toBe("false");
  expect(await ended()).toMatchObject(undone(CRASHES));
  await runs("one");
});

const answersNow = async () => (await onBox("curl -s -m 5 -o /dev/null localhost:9991 && echo yes || echo no")) === "yes";

test("the same while the app is busy, and answers only after 20 seconds", async () => {
  await onBox("d notes pause notes-web-1");
  expect(await answersNow(), "control: a paused app").toBe(false);
  const later = Bun.sleep(20_000).then(() => onBox("d notes unpause notes-web-1"));
  expect(await goes("noapp")).toMatchObject(undone(CRASHES));
  await later;
  await runs("one");
});

test("an app that keeps crashing and answers in between doesn't hold back an update", async () => {
  await onBox("touch /data/apps/notes/data/crash; d notes restart notes-web-1");
  // Then Docker waits 50 seconds between two tries.
  await until("it crashed often", async () => Number(await onBox('d notes inspect -f "{{.RestartCount}}" notes-web-1')) >= 9, 350);
  await answers("notes");
  expect(await goes("still")).toMatchObject(APPLIED);
  await onBox("rm /data/apps/notes/data/crash");
  expect(await goes("one")).toMatchObject(APPLIED);
  await runs("one");
});

const signsOfNotes = () => onBox(`! curl -s -m 5 -o /dev/null localhost:9991 || echo answers; grep -s "populated 1" $(slice notes)/cgroup.events || true`);
async function staysStopped(version: string) {
  await Bun.sleep(3000);
  expect(await versionNow()).toBe(version);
  expect(await signsOfNotes()).toBe("");
}

test("an app that Ann stopped stays that way, also when an update is undone", async () => {
  expect(await signsOfNotes(), "control: it runs").toBe("answers\npopulated 1");
  await ann.does("apps/notes/stop");
  await ann.app("notes");
  expect(await goes("two")).toMatchObject(APPLIED);
  await staysStopped("two");
  await onBox("impatient");
  expect(await goes("nodashboard")).toMatchObject(undone(DASHBOARD_GONE));
  await onBox("patient");
  await staysStopped("two");
  await until("the dashboard is back", ann.seesBox);
  await ann.does("apps/notes/start");
  // Docker first starts the container of before the update, until Compose replaces it.
  await until("it is that of the new version", hasImage);
  await runs("two");
});

test("Ann stops an app during an update: it waits for that, and says so", async () => {
  await onBox(`${goTo("one")}; until_true test -e /var/lib/erf/inflight.json`);
  await ann.does("apps/notes/stop");
  expect((await ann.seesBox()).apps.notes!.busy).toEqual({ action: "stop", queued: true });
  expect(await ended()).toMatchObject(APPLIED);
  await staysStopped("one");
  await until("the dashboard is back", ann.seesBox);
  await ann.does("apps/notes/start");
  await until("it is that of the new version", hasImage);
  await runs("one");
});

test("a commit by the admin is not taken for the new version", async () => {
  // As after a power cut during the download, in which the admin also committed something.
  await onBox("systemctl stop erf-apply.path; systemctl stop erf-apply");
  await putFile("/var/lib/erf/.inflight", JSON.stringify({
    attempt: 1,
    commit: await onBox("git -C /etc/nixos rev-parse HEAD"),
    system: await system(),
    requests: [],
    update: { id: `update-${Math.floor(Date.now() / 1000)}`, healthy: ["notes"], version: "two", source: `${urlOf("two")}?narHash=${encodeURIComponent(await hashOf("two"))}` },
  }));
  await onBox(`mv /var/lib/erf/.inflight /var/lib/erf/inflight.json
    git -C /etc/nixos -c user.name=erf -c user.email=erf@localhost commit -q --allow-empty -m "by the admin"
    systemctl start erf-apply.path`);
  expect(await ended()).toMatchObject(APPLIED);
  await runs("two");
});

test("an app that doesn't work at all doesn't hold back an update", async () => {
  await onBox("d notes stop notes-web-1 > /dev/null");
  expect(await goes("one")).toMatchObject(APPLIED);
  // As its timer does: an update only downloads what worked before it.
  await onBox("systemctl start erf-apply");
  await runs("one");
});
