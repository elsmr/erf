// The data of apps comes back from a backup, as it was and with the passwords that belong with it, at the command line; and
// what a killed backup leaves behind. Needs a new box that checks/01 has been on.
import { expect, setDefaultTimeout, test } from "bun:test";
import type { AppBackup } from "@erf/contract/backups.ts";
import { onBox } from "../box.ts";
import { answers, backsUp, beginWithBackups, CODE, COUNTER, FINE, JACKETT, rows, SECRETS, sql, tokenOfCounter, troubles, VAULT } from "./begin.ts";

setDefaultTimeout(300_000);
const ann = await beginWithBackups();
const troubleOf = async (app: string) => troubles(await ann.seesBackups()).apps[app];
const REPLACED = "$(ls -d /data/.backup/replaced/jackett-* | tail -n 1)";

test("an app gets its data back, and what it had is kept", async () => {
  const owner = () => onBox(`stat -c '%u:%g %a' ${JACKETT}/check.db`);
  const before = await owner();
  await sql("insert into t values (2)");
  // As an update leaves them.
  const copies = "/data/.backup/before-update/update-1";
  await onBox(`echo x > ${JACKETT}/new; mkdir -p ${copies}; echo '{"commit":"","copies":[]}' > ${copies}.json
    for app in jackett counter; do btrfs subvolume snapshot -r /data/apps/$app ${copies}/$app > /dev/null; done`);
  await expect(onBox("erf backup restore jackett")).rejects.toThrow("add --yes");
  await onBox("erf backup restore jackett --yes");
  await answers("jackett");
  expect(await onBox(`ls ${copies}`), "undoing the update would put its data next to other passwords").toBe("counter");
  await onBox(`rm ${copies}.json; btrfs subvolume delete ${copies}/counter > /dev/null; rmdir ${copies}`);
  expect(await rows()).toBe("1");
  expect(await owner()).toBe(before);
  await onBox(`[ ! -e ${JACKETT}/new ] || fail "it has what is not in the backup"
    [ -e ${REPLACED}/config/new ] || fail "what it had is gone"`);
});

test("what it had before the restore comes back too, and that can be undone again", async () => {
  await onBox("erf backup put-back jackett");
  await answers("jackett");
  expect(await rows()).toBe("1,2");
  await onBox("erf backup put-back jackett");
  await answers("jackett");
  expect(await rows()).toBe("1");
});

test("an older backup, by its time and place", async () => {
  const { backups } = JSON.parse(await onBox("erf backup list jackett --json")) as AppBackup;
  const time = await onBox(`date -d @${backups.findLast(({ place }) => place === "s3")!.time} "+%Y-%m-%d %H:%M"`);
  expect(await onBox("erf backup list jackett")).toContain(time);
  await onBox(`erf backup restore jackett --at "${time}" --from s3 --yes`);
  await answers("jackett");
  expect(await rows()).toBe("1");
  await expect(onBox("erf backup restore jackett --at 2020-01-31 --yes")).rejects.toThrow("no such backup");
});

test("an app that is switched off is not backed up any more, until it is switched on", async () => {
  await onBox("erf backup off counter --yes");
  expect(await troubleOf("counter")).toBe("off");
  await onBox("erf backup on counter");
  expect(await troubleOf("counter")).toBeNull();
});

test("the recovery code is only shown to who asks for it", async () => {
  await onBox(`code=$(cat ${CODE}); erf backup code | grep -qF "$code" || fail "it is not on the sheet"
    ! { erf backup; erf backup --json; erf backup places; erf backup list jackett; } 2>&1 | grep -F "$code" || fail "it is shown to who did not ask"`);
});

test("data that an app can't work with is put back", async () => {
  await onBox(`cp -a ${JACKETT} /tmp/good; systemctl stop erf-app-jackett.target user@39117
    rm -r ${JACKETT}; echo "not a directory" > ${JACKETT}; systemctl start erf-backup; rm ${JACKETT}; cp -a /tmp/good ${JACKETT}; rm -r /tmp/good
    systemctl stop erf-app-jackett.target; systemctl reset-failed erf-app-jackett; systemctl start erf-app-jackett.target`);
  await answers("jackett");
  await expect(onBox("ERF_PATIENCE=0.33 erf-backup restore jackett")).rejects.toThrow("does not work with that data");
  await answers("jackett");
  expect(await rows()).toBe("1");
  await backsUp();
});

test("an app gets the password of its data, and keeps the folder that is not backed up", async () => {
  const before = await tokenOfCounter();
  await onBox(`cd ${COUNTER}/files/big; echo new > y; touch z; chattr +C z; echo nocow > z
    echo TOKEN=other > ${SECRETS}/apps/counter.env; erf-backup restore counter`);
  await answers("counter");
  expect(await tokenOfCounter()).toBe(before);
  expect(await onBox(`cat ${COUNTER}/files/big/{x,y,z}`)).toBe("kept\nnew\nnocow");
  expect(await onBox(`stat -c %U:%a ${SECRETS}/apps/counter.env; ls -A ${SECRETS}/apps | grep -E "new|old" || true`)).toBe("root:600");
});

test("what is restored counts for how much an app may have, and what it replaced doesn't", async () => {
  const counts = (app: string, directory: string) =>
    onBox(`btrfs qgroup show -p /data > /tmp/groups
      grep -qE "^0/$(btrfs inspect-internal rootid ${directory}) .* 1/$(id -u erf-${app})( |$)" /tmp/groups && echo yes || echo no`);
  expect([await counts("counter", COUNTER), await counts("jackett", "/data/apps/jackett"), await counts("jackett", REPLACED)]).toEqual(["yes", "yes", "no"]);
  // More than half of what it may have.
  await onBox(`head -c 60000000 /dev/urandom > ${JACKETT}/half; systemctl start erf-backup; sync -f /data
    btrfs qgroup limit $(($(btrfs qgroup show --raw /data | awk '$1 == "1/39117" { print $2 }') + 30000000)) 1/39117 /data
    erf-backup restore jackett`);
  await answers("jackett");
  expect(await onBox(`stat -c %s ${JACKETT}/half; rm ${JACKETT}/half`)).toBe("60000000");
});

test("an app with a subvolume of its own: the backup says that it is incomplete", async () => {
  await onBox(`btrfs subvolume create ${COUNTER}/own > /dev/null`);
  await backsUp();
  expect(await troubleOf("counter")).toBe("incomplete");
  await onBox(`btrfs subvolume delete ${COUNTER}/own > /dev/null`);
  await backsUp();
  expect(await troubleOf("counter")).toBeNull();
});

test("a backup that is killed while an app stands still: the app goes on", async () => {
  await onBox(`echo 1 > $(slice jackett)/cgroup.freeze
    ! curl -s -m 3 -o /dev/null localhost:9117 || fail "control: jackett was not frozen"
    echo 0 > $(slice jackett)/cgroup.freeze`);
  for (const _ of Array(5)) {
    await onBox(`events=$(slice jackett)/cgroup.events; state() { systemctl show -P ActiveState erf-backup; }
      systemctl start --no-block erf-backup
      until grep -q "frozen 1" $events || [ -e /data/.backup/snapshot/jackett/data ]; do :; done
      systemctl kill -s KILL erf-backup || true
      while [[ $(state) = *activating ]]; do sleep 0.1; done
      systemctl reset-failed erf-backup 2> /dev/null || true
      grep -q "frozen 0" $events || fail "jackett is frozen"
      [ -z "$(ls -A /data/.backup/snapshot)" ] || fail "its snapshot is still there"`);
  }
  await answers("jackett");
});

test("a check that is killed blocks no backup", async () => {
  await onBox(`systemctl start --no-block erf-backup-check
    until_true eval 'ls ${VAULT}/backups/locks | grep -v tmp > /dev/null && [ "$(systemctl show -P ActiveState erf-backup-check)" = activating ]'
    systemctl kill -s KILL erf-backup-check; systemctl reset-failed erf-backup-check erf-backup
    timeout 300 systemctl start erf-backup`);
  expect(troubles(await ann.seesBackups()).places).toEqual(FINE.places);
});
