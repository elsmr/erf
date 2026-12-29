// The power goes off during a backup and during a restore. Needs a new box that checks/01 has been on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { cutPowerDuring, moments, onBox } from "../box.ts";
import { answers, backsUp, beginWithBackups, COUNTER, FINE, JACKETT, restic, rows, S3, savesSettings, SECRETS, tokenOfCounter, troubles, VAULT } from "./begin.ts";

setDefaultTimeout(300_000);
const ann = await beginWithBackups();
const MOVING = "/var/lib/erf/backup/moving.json";
const isMoving = () => onBox(`[ -e ${MOVING} ] && echo yes || echo no`);

test("during a backup: the next one works, and no backup is damaged", async () => {
  await cutPowerDuring(`head -c 600000000 /dev/urandom > ${JACKETT}/huge; sync
    systemctl start --no-block erf-backup
    for _ in $(seq 600); do [ ! -e /data/.backup/snapshot/jackett/data/config/huge ] || break; sleep 0.1; done
    sleep 3; [ "$(systemctl show -P ActiveState erf-backup)" = activating ] || fail "the backup was too quick to interrupt"
    # The servers are on this box here, but elsewhere in the world they would keep their power, and what they said they have.
    # The backup stands still meanwhile, or it renames files that are being looked at.
    systemctl kill -s STOP erf-backup; sleep 1
    find ${VAULT}/backups ${S3} -type f -mmin -5 -exec sync {} +
    echo cue; sleep 60`);
  await answers("jackett");
  await backsUp();
  await onBox(`rm ${JACKETT}/huge`);
  const { apps } = await ann.seesBackups();
  expect(apps.jackett!.warning).toBeNull();
  expect(apps.jackett!.backups[0]!.size).toBeGreaterThan(600_000_000);
  await onBox("systemctl start erf-backup-check");
  const now = await ann.seesBackups();
  expect(troubles(now).places).toEqual(FINE.places);
  for (const [name, { checked }] of Object.entries(now.places)) expect(checked, name).not.toBeNull();
  await restic("s3", "check --read-data --quiet");
  await backsUp();
});

test("between the two renames of a restore: undone", async () => {
  await cutPowerDuring(`cd /data; mkdir -p .backup/restore/jackett .backup/replaced
    echo '{"app":"jackett","moves":[["/data/apps/jackett","/data/.backup/replaced/jackett-1"],["/data/.backup/restore/jackett/next","/data/apps/jackett"]]}' > ${MOVING}
    systemctl stop erf-app-jackett.target user@39117
    btrfs subvolume create .backup/restore/jackett/next; mv apps/jackett .backup/replaced/jackett-1; sync
    echo cue; sleep 60`);
  await answers("jackett");
  expect(await isMoving()).toBe("no");
  expect(await rows()).toBe("1");
});

const put = (token: string) => onBox(`echo ${token} > ${COUNTER}/files/token; echo TOKEN=${token} > ${SECRETS}/apps/counter.env`);

test("a backup has other data than the app, with another password", async () => {
  await answers("counter");
  await put("made-by-the-backup");
  await onBox("systemctl restart erf-app-counter");
  await answers("counter");
  await backsUp();
});

for (const moment of moments([0, 0.05, 0.2, 1], [0, 0.2])) {
  test(`${moment} s after a restore began to move data: whichever it became, the app has the password of it`, async () => {
    // The settings are backed up after a start: a server elsewhere would not lose what it just got, so it has to be in the sync.
    await savesSettings();
    await put("later");
    await cutPowerDuring(`sync; { erf-backup restore counter > /tmp/out 2>&1; } &
      until [ -e ${MOVING} ]; do :; done
      sleep ${moment}; echo cue; sleep 30`);
    await answers("counter");
    expect(await isMoving()).toBe("no");
    const token = await tokenOfCounter();
    expect(["made-by-the-backup", "later"]).toContain(token);
    expect(await onBox(`cat ${COUNTER}/files/token`)).toBe(token);
    console.log(`after ${moment} s: ${token}`);
  });
}

test("the other app has nothing of that", async () => {
  await answers("jackett");
  expect(await rows()).toBe("1");
});
