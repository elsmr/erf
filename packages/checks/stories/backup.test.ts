// Someone makes backups, loses something and gets it back, first on the same box and then on one that has lost all its data; and
// the power goes off while she does.
// Needs a box that checks/01 has been on. More kinds of places, and what can go wrong with them: packages/checks/backups.
import { expect, setDefaultTimeout, test } from "bun:test";
import { cutPowerDuring, onBox, until } from "../box.ts";
import { note, SERVE, writeNote } from "../notes.ts";
import { claims } from "../person.ts";
import { choosesPlace } from "./place.ts";

setDefaultTimeout(240_000);
const SECRETS = "/var/lib/erf/secrets";
const passwords = () => onBox(`cat ${SECRETS}/apps/notes.env`);
const paper = { code: "" };

await onBox(`write_app /etc/nixos/apps/notes 9991 $(image busybox) "${SERVE}" 'secrets.TOKEN = "\${hex:32}"'; switch`);
const ann = await claims("Ann");
const notes = async () => (await ann.seesBackups()).apps.notes!;
const hasUnseenCode = async () => (await ann.seesBox()).notices!.some(({ kind }) => kind === "backup-code-unseen");
const isNote = (text: string) => until(`the note is "${text}"`, async () => (await note()) === text);

test("Ann has an app with a note in it", async () => {
  await ann.installs("notes");
  await writeNote("buy milk");
});

test("Ann chooses where backups go", () => choosesPlace(ann));

test("Ann makes a backup, and writes down the recovery code", async () => {
  await onBox("settled");
  await until("the first backup is over", async () => !(await ann.seesBackups()).running);
  await ann.does("backups");
  const { apps, config } = await until("there is a backup", async () => {
    const all = await ann.seesBackups();
    return !all.running && all.apps.notes!.backups.length > 0 && all;
  });
  expect([apps.notes!.warning, config.warning]).toEqual([null, null]);
  expect(await hasUnseenCode()).toBe(true);
  await ann.confirms();
  paper.code = (await ann.does("backup-code/show")).code;
  expect(paper.code).toBe(await onBox(`cat ${SECRETS}/recovery-code`));
  expect(await hasUnseenCode()).toBe(false);
});

test("Ann spoils the note by mistake, and gets it back on the page", async () => {
  const { place, id } = (await notes()).backups[0]!;
  const before = await passwords();
  await onBox(`echo TOKEN=later > ${SECRETS}/apps/notes.env`);
  await writeNote("oops");
  expect(await note()).toBe("oops");
  const wish = { place, backup: id };
  expect((await ann.ask("backups/apps/notes/restore", wish, { proof: false })).status, "without her password").toBe(403);
  await ann.confirms();
  expect((await ann.ask("backups/apps/notes/restore", { place, backup: "00000000" })).status, "what is not there").toBe(409);
  await ann.does("backups/apps/notes/restore", wish);
  const { restore, backups } = await until("it is restored", async () => {
    const now = await notes();
    return ["done", "failed"].includes(now.restore!.state) && now;
  });
  expect(restore).toMatchObject({ state: "done", backup: backups[0]!.time });
  await isNote("buy milk");
  expect(await passwords(), "the passwords of the backup").toBe(before);
});

test("Ann puts back what was there, and thinks better of it", async () => {
  await ann.does("backups/apps/notes/put-back");
  const { restore } = await until("it is put back", async () => {
    const now = await notes();
    return now.restore!.backup === null && !["fetching", "placing"].includes(now.restore!.state) && now;
  });
  expect(restore!.state).toBe("done");
  expect(restore!.keptUntil).toBeGreaterThan(Date.now() / 1000);
  await isNote("oops");
  expect(await passwords(), "the passwords that belong with it").toBe("TOKEN=later");
  const { lines } = await ann.sees("history");
  const who = lines.filter(({ what }: { what: string }) => what === "put-back" || what === "restore").map(({ by }: { by: { name: string } }) => by.name);
  expect(who).toEqual(["Ann", "Ann"]);
  await onBox("erf-backup restore notes");
  await isNote("buy milk");
});

test("Ann loses all that the box had, and gets it back", async () => {
  const before = await passwords();
  expect(before).toMatch(/^TOKEN=[0-9a-f]{64}$/);
  await onBox(`systemctl stop erf-app-notes.target "user@$(id -u erf-notes)"
    rm -rf /data/apps/notes /data/.backup /var/cache/erf-backup ${SECRETS}/apps/notes.env
    [ ! -e /data/apps/notes ] || fail "control: the data is still there"
    erf-backup restore notes`);
  await isNote("buy milk");
  expect(await passwords(), "the password that its data has").toBe(before);
});

test("Ann opens the backups with only her paper, without erf", async () => {
  const found = await onBox(`AWS_ACCESS_KEY_ID=key AWS_SECRET_ACCESS_KEY=secret RESTIC_PASSWORD=${paper.code} \
    $(nix build --no-link --print-out-paths nixpkgs#restic^out)/bin/restic -r s3:http://127.0.0.1:9024/box dump latest --tag app=notes /data/data/note`);
  expect(found).toBe("buy milk");
});

test("the power goes off between the two renames of a restore: Ann has what was there before", async () => {
  const moving = "/var/lib/erf/backup/moving.json";
  await cutPowerDuring(`cd /data; mkdir -p .backup/restore/notes .backup/replaced
    echo '{"app":"notes","moves":[["/data/apps/notes","/data/.backup/replaced/notes-1"],["/data/.backup/restore/notes/next","/data/apps/notes"]]}' > ${moving}
    systemctl stop erf-app-notes.target "user@$(id -u erf-notes)"
    btrfs subvolume create .backup/restore/notes/next; mv apps/notes .backup/replaced/notes-1; sync
    echo cue; sleep 60`);
  await until("the app works", async () => (await ann.seesBox()).apps.notes!.healthy);
  expect(await note()).toBe("buy milk");
  expect(await onBox(`[ -e ${moving} ] && echo yes || echo no`), "still to be undone").toBe("no");
});
