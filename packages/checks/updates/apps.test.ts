// Apps have versions of their own: what is published after the box's erf shows up and installs, only from the list that GitHub's
// workflow for apps signed, and an app that people have stays as it is. How a box goes back or comes back with them:
// apps-back.test.ts. Needs a box that checks/01 just was on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { onBox } from "../box.ts";
import { SERVE } from "../notes.ts";
import { MADE, makeVersion } from "../versions.ts";
import { APPLIED, asGithub, begin, changesSettings, goes, system } from "./begin.ts";
import { app, listed, looks, makeRepo, publisher, SIGNER, versionsInGit } from "./published.ts";

setDefaultTimeout(400_000);
const { github, serves, LOOKS_HERE } = await asGithub();
const { ann, runs } = await begin("0.1.0", SERVE, LOOKS_HERE);
await makeVersion("0.2.0", "older", SERVE, LOOKS_HERE);
const publish = publisher(github);

/** As makeVersion writes it. */
const NOTES = `write_app $dir/apps/notes 9991 $(image busybox) "${SERVE}"`;
const first = await makeRepo("a", [NOTES, app("fresh", 9994, "1.0-1"), app("wrong", 9995, "1.0-1"), app("future", 9996, "1.0-1", { more: "since_3 = true" })].join("\n"));
const second = await makeRepo("b", [app("notes", 9991, "2.0-1", { image: "older" }), app("fresh", 9994, "2.0-1", { more: 'description = "Newer"' })].join("\n"));
/** With the uid of Notes, so that nothing with it can be built. */
const bad = await makeRepo("c", app("clash", 9991, "1.0-1"));
const LIST = [
  listed("fresh", "1.0-1", first),
  listed("notes", "1.0-1", first),
  listed("future", "1.0-1", first, { manifestVersion: 9 }),
  // Its files are not what the list says, and those of the next one GitHub doesn't have.
  listed("wrong", "1.0-1", first, { files: { "app.toml": "0".repeat(64) } }),
  listed("lost", "1.0-1", { ...first, commit: "d".repeat(40), narHash: second.narHash.replace(/^sha256-..../, "sha256-AAAA") }),
];

const startOfNotes = () => onBox('d notes inspect -f "{{.State.StartedAt}}" notes-web-1');
const head = () => onBox("git -C /etc/nixos rev-parse HEAD");
const saysOfApps = () => onBox("journalctl -b -u erf-updates -o cat | grep ^apps: || true");
const hasApps = async () => Object.keys((await ann.seesBox()).apps);

test("as long as there is no list nothing changes, and nothing is wrong", async () => {
  await serves();
  const before = await head();
  await looks();
  expect(await head()).toBe(before);
  expect(await saysOfApps()).toBe("");
  expect(await onBox("systemctl --failed --no-legend")).toBe("");
});

test("a list that the workflow for apps didn't sign is refused", async () => {
  const before = await head();
  for (const [what, signer] of Object.entries({
    "of erf's own versions": { WORKFLOW: SIGNER.WORKFLOW.replace("apps.yml", "release.yml"), ENVIRONMENT: "release" },
    "of another environment": { ...SIGNER, ENVIRONMENT: "release" },
    "of another repository": { ...SIGNER, REPO_NAME: "other/erf" },
    "of another branch": { ...SIGNER, WORKFLOW: SIGNER.WORKFLOW.replace("master", "other") },
  })) {
    await publish(9, LIST, signer);
    await looks();
    expect(await head(), what).toBe(before);
    expect(await onBox("ls /var/lib/erf/{seen-serial-apps,apps-found.json} 2> /dev/null || true"), what).toBe("");
  }
});

test("a new app shows up, without the ones that can't be had, and nothing restarts", async () => {
  await publish(5, LIST);
  const [start, lines] = [await startOfNotes(), (await ann.sees("history")).lines.length];
  await looks();
  expect(await versionsInGit()).toEqual({ fresh: "1.0-1", notes: "1.0-1" });
  const apps = await hasApps();
  expect(apps).toContain("fresh");
  for (const id of ["wrong", "future", "lost"]) expect(apps, id).not.toContain(id);
  expect(await startOfNotes()).toBe(start);
  await runs("0.1.0");
  const { notices, updates } = await ann.seesBox();
  expect(notices!.filter(({ kind }) => kind.startsWith("update") || kind === "undo-stuck")).toEqual([]);
  expect(updates!.last).toMatchObject({ version: "0.1.0", failure: null });
  expect((await ann.sees("history")).lines).toHaveLength(lines);
  expect((await ann.sees("apps/fresh")).version).toBe("1.0-1");
});

test("Ann installs it", async () => {
  await ann.installs("fresh");
  await onBox("until_true curl -sf -o /dev/null localhost:9994/hostname");
});

test("looking again changes nothing, and an older list is refused", async () => {
  const before = await head();
  await looks();
  expect(await head()).toBe(before);
  await publish(4, [listed("late", "1.0-1", { ...first, files: { late: first.files.fresh! } }), ...LIST]);
  await looks();
  expect(await head()).toBe(before);
  expect(await saysOfApps()).toContain("is an old one: 4, seen 5");
  expect(await onBox("cat /var/lib/erf/seen-serial-apps")).toBe("5");
});

test("an app that people have stays as it is, and one that nobody has gets the newest that was not withdrawn", async () => {
  const spare = await makeRepo("e", [app("spare", 9995, "1.0-1"), app("fresh", 9994, "3.0-1")].join("\n"));
  const later = await makeRepo("f", app("spare", 9995, "2.0-1"));
  await publish(6, [
    listed("spare", "2.0-1", later, { withdrawn: true }),
    listed("spare", "1.0-1", spare),
    listed("fresh", "2.0-1", second),
    listed("notes", "2.0-1", second),
    ...LIST,
  ]);
  const start = await startOfNotes();
  await looks();
  expect(await versionsInGit()).toEqual({ fresh: "1.0-1", notes: "1.0-1", spare: "1.0-1" });
  await publish(7, [listed("spare", "2.0-1", later), listed("spare", "1.0-1", spare), listed("notes", "2.0-1", second), ...LIST]);
  await looks();
  expect(await versionsInGit()).toEqual({ fresh: "1.0-1", notes: "1.0-1", spare: "2.0-1" });
  expect(await startOfNotes()).toBe(start);
});

test("with a version that can't be built all of it goes back, and the box can still change", async () => {
  const [lines, now] = [await versionsInGit(), await system()];
  await publish(8, [listed("clash", "1.0-1", bad), ...LIST]);
  await looks();
  expect(await onBox("git -C /etc/nixos log -2 --format=%s")).toContain('Revert "box: versions of apps"');
  expect(await versionsInGit()).toEqual(lines);
  expect(await system()).toBe(now);
  expect((await ann.seesBox()).stuck).toBe(false);
  await changesSettings(1);
});

test("an update of erf leaves the version of an app as it is", async () => {
  const start = await startOfNotes();
  expect(await goes("0.2.0")).toMatchObject(APPLIED);
  await runs("0.2.0");
  expect(await startOfNotes(), "erf has another one, with another image").toBe(start);
  expect(await onBox("d notes inspect -f '{{.Config.Image}}' notes-web-1")).toBe(await onBox("image busybox"));
});

test("without internet and after a clean-up the box still starts, stops, changes and is built", async () => {
  const DROP = "OUTPUT -o $(ip route show default | awk '{print $5; exit}') -m conntrack --ctstate NEW -j DROP";
  await onBox(`settled; systemctl stop check-github; iptables -I ${DROP}
    nix-collect-garbage > /dev/null 2>&1; rm -rf /root/.cache/nix ${MADE}/*.tar.gz`);
  expect(await onBox("curl -s -m 5 -o /dev/null https://cache.nixos.org && echo yes || echo no"), "control").toBe("no");
  await changesSettings(1);
  await ann.does("apps/fresh/stop");
  expect((await ann.app("fresh")).running).toBe(false);
  await ann.does("apps/fresh/start");
  await onBox("until_true curl -sf -o /dev/null localhost:9994/hostname");
  await ann.does("apps/fresh/remove");
  expect(await ann.app("fresh")).toMatchObject({ enabled: false, failure: null });
  await onBox(`iptables -D ${DROP}`);
  await runs("0.2.0");
});
