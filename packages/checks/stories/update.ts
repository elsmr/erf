// What both stories of an update begin with, and look at.
import { expect } from "bun:test";
import { onBox, until } from "../box.ts";
import { note, SERVE, writeNote } from "../notes.ts";
import { claims } from "../person.ts";
import { type Image, makeVersion, update } from "../versions.ts";

/** Ann, on version 0.1.0, with a note. */
export async function begin() {
  await makeVersion("0.1.0", "busybox", SERVE);
  await update("0.1.0");
  const ann = await claims("Ann");
  await ann.installs("notes");
  await writeNote("buy milk");

  /** Whether the box runs that version, with the app of it, and what Ann had in there. */
  async function runs(version: string, image: Image) {
    expect(await onBox("cat /etc/check-version")).toBe(version);
    await until("Notes answers", async () => {
      const { notes } = (await ann.seesBox()).apps;
      return notes!.running && notes!.healthy;
    });
    await onBox("until_true curl -s -m 5 -o /dev/null localhost:9991");
    expect(await onBox(`d notes inspect -f "{{.Config.Image}}" notes-web-1`), "the image of that version").toBe(await onBox(`image ${image}`));
    expect(await note()).toBe("buy milk");
  }
  await runs("0.1.0", "busybox");
  return { ann, runs, last: async () => (await ann.seesBox()).updates!.last };
}
