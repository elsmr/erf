// The recovery code is replaced at the command line, and places for backups fail in all kinds of ways, which the box says. Needs
// a new box that checks/01 has been on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { onBox } from "../box.ts";
import { backsUp, beginWithBackups, CODE, FINE, PLACES, restic, savesSettings, troubles, VAULT } from "./begin.ts";

setDefaultTimeout(300_000);
const ann = await beginWithBackups();
const now = async () => troubles(await ann.seesBackups());

test("another recovery code, at the command line", async () => {
  // In files: what onBox is told ends up in the journal.
  await onBox(`cp ${CODE} /root/code-old; erf-backup replace-code > /root/sheet
    grep -qF "$(cat ${CODE})" /root/sheet || fail "the new code is not on the sheet"
    ! cmp -s ${CODE} /root/code-old || fail "the same code"`);
  for (const place of PLACES) {
    await restic(place, "cat config");
    await expect(restic(place, "cat config", "/root/code-old"), place).rejects.toThrow("wrong password");
  }
  expect(await onBox(`journalctl -b --no-pager | grep -cF "$(cat ${CODE})" || true`)).toBe("0");
  await backsUp();
  expect((await now()).places).toEqual(FINE.places);
});

test("a server that is away: the other places have the backup", async () => {
  await onBox("impatient; systemctl stop check-s3");
  await backsUp();
  expect(await now()).toMatchObject({ places: { s3: "unreachable", offsite: null }, apps: { jackett: null } });
});

test("a disk that is unplugged: no backup goes to the box itself", async () => {
  await onBox(`losetup -D; systemctl stop 'mnt-backup\\x2dusb.mount' 2> /dev/null || true; udevadm settle`);
  await savesSettings();
  expect((await now()).places.usb).toBe("unplugged");
  expect(await onBox("ls -d /mnt/backup-usb/$(hostname) 2> /dev/null || true")).toBe("");
  await onBox("systemctl start check-s3; systemctl restart check-usb; udevadm settle; patient");
});

test("backups that are too old", async () => {
  await savesSettings();
  await backsUp();
  await onBox("erf-backup status");
  await onBox(`cd /var/lib/erf/backup; jq '(.. | .time? // empty) -= 260000' data.json > /tmp/data.json; cp /tmp/data.json data.json`);
  expect((await now()).apps.jackett).toBe("old");
  await expect(onBox("erf-backup status")).rejects.toThrow();
  await backsUp();
  expect((await now()).apps.jackett).toBeNull();
});

test("a place whose backups are gone", async () => {
  await onBox(`mv ${VAULT}/backups ${VAULT}/gone`);
  await savesSettings();
  expect((await now()).places.offsite).toBe("gone");
  await onBox(`mv ${VAULT}/gone ${VAULT}/backups`);
  await savesSettings();
  expect((await now()).places.offsite).toBeNull();
});
