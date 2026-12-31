// The versions of apps when a box goes back to an older erf by itself, and when its settings come back from a backup. Needs a box
// that checks/01 just was on, and not a Lima one.
import { expect, setDefaultTimeout, test } from "bun:test";
import { onBox, restart, until } from "../box.ts";
import { note, SERVE } from "../notes.ts";
import { choosesPlace } from "../stories/place.ts";
import { MADE, makeVersion } from "../versions.ts";
import { APPLIED, asGithub, begin, CANT_START, ended, goes, goesBackTo, isJudged, lineOf, NOT_STARTED, system, undone } from "./begin.ts";
import { app, listed, looks, makeRepo, publisher, versionsInGit } from "./published.ts";

setDefaultTimeout(600_000);
const { github, serves, LOOKS_HERE } = await asGithub();
const { ann, runs } = await begin("0.1.0", SERVE, LOOKS_HERE);
await makeVersion("0.2.0", "older", SERVE, { ...LOOKS_HERE, nix: `${LOOKS_HERE.nix} ${CANT_START}` });
const publish = publisher(github);
const first = await makeRepo("a", [`write_app $dir/apps/notes 9991 $(image busybox) "${SERVE}"`, app("fresh", 9994, "1.0-1")].join("\n"));
const second = await makeRepo("b", [app("spare", 9995, "1.0-1"), app("notes", 9991, "2.0-1", { image: "older", serve: `echo changed > /data/note; ${SERVE}` })].join("\n"));
const LIST = [listed("fresh", "1.0-1", first), listed("notes", "1.0-1", first)];
await publish(1, LIST);
await serves();

test("a box that can't start with an erf goes back to the versions of then, and keeps an app that is new since", async () => {
  await looks();
  await ann.installs("fresh");
  // One that never started well leaves the start menu after three more, see dev/test-vm.nix, and is not the one from before an update.
  await restart();
  await isJudged();
  await serves();
  const [before, lines] = [await system(), await versionsInGit()];
  expect(lines).toEqual({ fresh: "1.0-1", notes: "1.0-1" });
  expect(await goes("0.2.0")).toMatchObject(APPLIED);
  await publish(2, [listed("spare", "1.0-1", second), listed("notes", "2.0-1", second), ...LIST]);
  await looks();
  await ann.does("apps/notes/update", { version: "2.0-1" });
  expect((await ann.app("notes")).failure).toBeNull();
  expect(await note(), "control: it changed its data").toBe("changed");
  await ann.installs("spare");
  expect(await versionsInGit(), "control: git has more than an update").toEqual({ ...lines, spare: "1.0-1", notes: "2.0-1" });
  expect(await lineOf(before), "control: there is a way back, that doesn't count").not.toContain("+");
  // Each system since then has three tries, which would take ten minutes: only the newest keeps them.
  await onBox(`cd /boot/loader/entries; for file in *+3*.conf; do [ $file = ${await lineOf(await system())}.conf ] || mv $file \${file%%+*}+0-3.conf; done; sync`);
  console.log(await onBox(`cd /boot/loader/entries; echo ${before}; grep -H "^options" *.conf | sed -E "s/options.*init=([^ ]*).*/\\1/"`));
  await goesBackTo(before);
  expect(await ended()).toMatchObject(undone(NOT_STARTED));
  expect(await versionsInGit()).toEqual({ ...lines, spare: "1.0-1" });
  await runs("0.1.0");
  for (const port of [9994, 9995]) await onBox(`until_true curl -sf -o /dev/null localhost:${port}/hostname`);
  expect((await ann.app("spare")).enabled).toBe(true);
});

test("a box whose newest system used up its starts, by power cuts, goes on with the app that it updated", async () => {
  await serves();
  await ann.does("apps/notes/update", { version: "2.0-1" });
  expect((await ann.app("notes")).failure).toBeNull();
  const updated = await system();
  const line = await lineOf(updated);
  await onBox(`cd /boot/loader/entries; mv ${line}.conf ${line.replace(/\+.*/, "")}+0-3.conf; sync`);
  await restart();
  expect(await onBox("readlink -f /run/booted-system"), "control: it started an older one").not.toBe(updated);
  expect(await onBox("journalctl -b -o cat | grep -m 1 -o 'unmet condition.*erf-held/notes' || true"), "the older one doesn't touch the data").toContain("notes");
  await until("the box runs the newest again", async () => (await system()) === updated);
  await onBox("until_true curl -s -m 5 -o /dev/null localhost:9991; settled");
  expect(await versionsInGit()).toMatchObject({ notes: "2.0-1" });
  expect(await note()).toBe("changed");
  expect(await onBox('d notes inspect -f "{{.Config.Image}}" notes-web-1')).toBe(await onBox("image older"));
  expect(await lineOf(updated)).not.toContain("+");
});

const CODE = "/var/lib/erf/secrets/recovery-code";
/** As on a new box. The words that it prints, whether it worked or not. */
const restores = () => onBox(`rm -rf /var/lib/erf/backup/known.json /var/lib/erf/deploy-system; erf-backup restore-config < ${CODE} 2>&1 || true`);
const nothingChanged = () => onBox("git -C /etc/nixos rev-parse HEAD; cat /var/lib/erf/backup/waiting.json 2> /dev/null || true; ls /var/lib/erf/deploy-system 2> /dev/null || true; readlink -f /run/current-system");

test("settings come back with the versions of then, once GitHub can be reached", async () => {
  await choosesPlace(ann);
  // A version that this box never had, as if another box made the backup.
  const then = await makeRepo("c", app("fresh", 9994, "3.0-1"));
  await onBox(`settled; systemctl stop erf-backup-config.path; until_true eval "! systemctl is-active -q erf-backup-config"; cd /etc/nixos
    jq '.fresh = { version: "3.0-1", commit: "${then.commit}", narHash: "${then.narHash}" }' apps.lock > /tmp/lock; cp /tmp/lock apps.lock
    git -c user.name=erf -c user.email=erf@localhost commit -qam "box: a check"; systemctl start erf-backup-config; git reset -q --hard HEAD~
    ! systemctl is-active -q check-github || systemctl stop check-github; mv ${MADE}/${then.commit}.tar.gz ${MADE}/away`);
  await onBox(`until_true flock -n /run/erf-backup.lock true; erf-backup restore-config < ${CODE} 2>&1`);
  expect(await onBox("jq -r .fresh.version /var/lib/erf/deploy/apps.lock"), "a box that made it itself still has the data of now").toBe("1.0-1");

  await onBox("rm -f /var/lib/erf/deploy-system");
  const before = await nothingChanged();
  expect(await restores()).toContain("can't reach GitHub to get your apps, so nothing was changed");
  expect(await nothingChanged()).toBe(before);

  await serves();
  expect(await restores(), "GitHub doesn't have it any more").toMatch(/^not installed.*: fresh$/m);
  const versions = () => onBox(`jq -c '.apps | [.fresh, .notes, .spare] | map([.version, .enabled])' /var/lib/erf/deploy-system/etc/erf/apps.json`);
  expect(await versions()).toBe('[[null,null],["2.0-1",true],["1.0-1",true]]');

  await onBox(`mv ${MADE}/away ${MADE}/${then.commit}.tar.gz`);
  expect(await restores()).not.toContain("not installed");
  expect(await versions()).toBe('[["3.0-1",true],["2.0-1",true],["1.0-1",true]]');
});
