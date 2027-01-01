// A USB drive as the place for backups. Needs a box that checks/01 has been on. 3 minutes.
import { expect, setDefaultTimeout, test } from "bun:test";
import { onBox, until } from "../box.ts";
import { claims } from "../person.ts";
import { type Format, makesDrive, plugsIn, pullsOut } from "../usb.ts";

setDefaultTimeout(300_000);
const ann = await claims("Ann");

test("Ann plugs in a drive that she used on her laptop: the box offers the part with files, and nothing of its own", async () => {
  expect(await ann.sees("backups/disks")).toEqual([]);
  const disk = await makesDrive("Photos", "exfat");
  expect(await onBox("lsblk -rno LABEL,FSTYPE | grep EFI"), "control: it has a part that only starts computers").toBe("EFI vfat");
  expect(await ann.sees("backups/disks")).toMatchObject([{ disk, label: "Photos" }]);
  await pullsOut();
  expect(await ann.sees("backups/disks")).toEqual([]);
});

for (const format of ["exfat", "ntfs", "ext4"] as Format[]) {
  test(`Ann has her backups on a drive with ${format}, also after it was pulled out and came back`, async () => {
    const disk = await makesDrive(format, format);
    await ann.confirms();
    await ann.does("backups/places/usb/save", { place: { kind: "disk", disk } });
    const setup = await until("the place is set up", async () => {
      const { setup } = await ann.seesBackups();
      return setup?.name === "usb" && ["done", "failed"].includes(setup.state) && setup;
    });
    expect(setup).toMatchObject({ state: "done", warning: null });
    const backsUp = async () => {
      await onBox("settled; systemctl start erf-backup");
      const { places, config } = await until("the backup is over", async () => {
        const now = await ann.seesBackups();
        return !now.running && now;
      });
      return { place: places.usb!.warning, config: config.warning };
    };
    expect(await backsUp()).toEqual({ place: null, config: null });
    await onBox("ls /mnt/backup-usb > /dev/null; echo x > /mnt/backup-usb/x; sync -f /mnt/backup-usb; echo y > /mnt/backup-usb/y");
    await pullsOut();
    expect((await backsUp()).place).toMatchObject({ code: "unplugged" });
    await plugsIn(format);
    expect(await backsUp()).toEqual({ place: null, config: null });
    await ann.confirms();
    await ann.does("backups/places/usb/remove", { understood: true });
    await onBox("settled");
    await until("the place is gone", async () => !(await ann.seesBackups()).places.usb);
    await onBox("umount /mnt/backup-usb 2> /dev/null || true");
    await pullsOut();
  });
}
