// Where backups go in the stories: somewhere else, as far as the box knows.
import { expect } from "bun:test";
import { onBox, until } from "../box.ts";
import type { Person } from "../person.ts";

export async function choosesPlace(someone: Person) {
  await onBox("serves_place");
  await someone.confirms();
  await someone.does("backups/places/away/save", { place: { kind: "s3", endpoint: "http://127.0.0.1:9024", bucket: "box" }, secret: "key:secret" });
  const setup = await until("the place is set up", async () => {
    const { setup } = await someone.seesBackups();
    return setup && ["done", "failed"].includes(setup.state) && setup;
  });
  expect(setup).toMatchObject({ state: "done", warning: null });
}
