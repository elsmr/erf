// Someone's first day with a box, in a browser: the first visit, sign in, install an app and use it, stop and start it, restart
// the box; it is all still there. Needs a box that checks/01 has been on, and leaves it with an owner and an app.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import type { Page } from "playwright-core";
import { boxPort, onBox, restart, until } from "../box.ts";
import { button, field, keepTrace, openBrowser } from "../browser.ts";

setDefaultTimeout(180_000);
const PASSWORD = "correct horse battery";
const HOME = "http://erf.local";
const NEWS = "http://erf.local:8080";
const BOX = "Ann's box 🏡";

// dev/lab-vm.sh forwards these to the dashboard and to FreshRSS.
const browser = await openBrowser({ 80: await boxPort(1), 8080: await boxPort(4) });
const done = { steps: 0 };
const step = (what: string, happens: () => Promise<void>) => test(`Ann ${what}`, () => happens().then(() => void done.steps++));
afterAll(async () => {
  if (done.steps < 8 && process.env.TRACES) await keepTrace(browser, process.env.TRACES);
  await browser.close();
});

async function open() {
  const context = await browser.newContext();
  await context.tracing.start({ screenshots: true, snapshots: true });
  const page = await context.newPage();
  page.setDefaultTimeout(30_000);
  return page;
}
const ann = await open();
const inside = (page: Page) => button(page, "Menu of Ann").waitFor();
const answers = (page: Page, url: string) => page.goto(url, { timeout: 5000 }).then((response) => response!.ok(), () => false);
const seesDetails = async (page: Page) => {
  await button(page, "Menu of FreshRSS").click();
  await page.getByRole("menuitem", { name: "Details" }).click();
};
const seesNews = (page: Page) => page.getByRole("link", { name: "Subscription management" }).first().waitFor();
/** On a computer that was never there, so that only the account can let her in. */
async function readsNews() {
  const page = await open();
  await page.goto(NEWS);
  await field(page, "Username").fill("ann");
  await field(page, "Password").fill(PASSWORD);
  await button(page, "Sign in").click();
  await seesNews(page);
}

step("is the first one there", async () => {
  const [code] = /[0-9A-Z]{4,5}-[0-9A-Z]{4,5}/.exec(await onBox("journalctl -u erf-dashboard -o cat | grep 'Code for the first visit' | tail -n 1"))!;
  await until("the dashboard answers", () => answers(ann, HOME));
  await field(ann, "Code").fill(code);
  await field(ann, "Username").fill("Ann");
  await field(ann, "Password").fill(PASSWORD);
  await button(ann, "Start").click();
  await inside(ann);
});

step("signs out, and in again", async () => {
  await button(ann, "Menu of Ann").click();
  await ann.getByRole("menuitem", { name: "Sign out" }).click();
  await field(ann, "Username").fill("ann");
  await field(ann, "Password").fill("wrong horse battery");
  await button(ann, "Sign in").click();
  await ann.getByRole("alert").getByText("The username or the password is wrong.").waitFor();
  await field(ann, "Password").fill(PASSWORD);
  await button(ann, "Sign in").click();
  await inside(ann);
});

step("installs an app", async () => {
  await button(ann, "Add apps").click();
  await ann.getByRole("combobox").fill("freshrss");
  await ann.keyboard.press("Enter");
  await button(ann, "Install").click();
  await ann.getByRole("link", { name: "Open FreshRSS" }).waitFor({ timeout: 120_000 });
});

step("uses it", async () => {
  await ann.getByRole("link", { name: "Open FreshRSS" }).click();
  await seesNews(ann);
  await readsNews();
});

step("stops it", async () => {
  await ann.goto(HOME);
  await seesDetails(ann);
  await button(ann, "Running").click();
  await ann.getByRole("menuitem", { name: "Stop" }).click();
  await button(ann, "Stopped").waitFor();
  expect(await answers(await open(), NEWS)).toBe(false);
});

step("starts it again, with what was in it", async () => {
  await button(ann, "Stopped").click();
  await ann.getByRole("menuitem", { name: "Start" }).click();
  await ann.getByRole("link", { name: "Open FreshRSS" }).waitFor();
  await readsNews();
});

step("calls the box something else", async () => {
  await ann.goto(`${HOME}/#/settings/look`);
  await field(ann, "Name").fill(BOX);
  await ann.keyboard.press("Enter");
  await ann.getByRole("status").getByText("Saved").waitFor();
});

step("restarts the box, and all is still there", async () => {
  await restart();
  await until("the dashboard answers", () => answers(ann, HOME));
  await inside(ann);
  expect(await ann.title()).toBe(BOX);
  const stranger = await open();
  await stranger.goto(HOME);
  await stranger.getByRole("heading", { name: `Sign in to ${BOX}` }).waitFor();
  expect(await (await stranger.request.get(`http://127.0.0.1:${await boxPort(1)}/api/session`)).json()).toMatchObject({ hostName: "erf", name: BOX });
  await seesDetails(ann);
  await ann.getByRole("link", { name: "Open FreshRSS" }).waitFor();
  await readsNews();
});
