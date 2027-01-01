// Someone's first day with a box, in a browser: the first visit, sign in, install an app and use it, stop and start it, restart
// the box; it is all still there. The box has the time of her home. Needs a box that checks/01 has been on, and leaves it with an
// owner and two apps.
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
// A night since the last backup that is over in the new time zone would be made up for at once.
await onBox(`touch /var/lib/systemd/timers/stamp-erf-backup.timer; systemctl restart erf-backup.timer
  rm -f /etc/localtime; write_app /etc/nixos/apps/clock 9990 $(image busybox) "exec httpd -f -p 9990"
  sed -i 's|"./data:/data"|&, "/etc/localtime:/etc/localtime:ro"|' /etc/nixos/apps/clock/compose.yml; switch`);
const browser = await openBrowser({ 80: await boxPort(1), 8080: await boxPort(4) });
const done = { steps: 0 };
const step = (what: string, happens: () => Promise<void>) => test(`Ann ${what}`, () => happens().then(() => void done.steps++));
afterAll(async () => {
  if (done.steps < 10 && process.env.TRACES) await keepTrace(browser, process.env.TRACES);
  await browser.close();
});

async function open() {
  const context = await browser.newContext({ timezoneId: "Europe/Stockholm" });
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
const clock = {
  box: () => onBox("date +%Z"),
  app: () => onBox("in_app clock printenv TZ"),
  appStarted: () => onBox("d clock inspect -f '{{.State.StartedAt}}' clock-web-1"),
  nightly: () => onBox("systemctl show -P NextElapseUSecRealtime erf-backup.timer"),
  status: () => onBox("erf status | tail -n 1"),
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

step("has a box with the time of her home", async () => {
  await until("the box took it from her browser", async () => (await clock.box()) === "CET" || (await clock.box()) === "CEST");
  expect(await clock.nightly()).toMatch(/ 0[45]:\d\d:\d\d CES?T$/);
  expect(await clock.status()).toBe("Times are in Europe/Stockholm.");
  expect(await onBox("erf history")).toContain("took the time zone of Ann’s browser: Europe/Stockholm");
  await onBox("erf apps install clock --yes");
  expect(await clock.app()).toBe("Europe/Stockholm");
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

step("moves to another time zone, and no app restarts for it", async () => {
  const started = await clock.appStarted();
  await ann.goto(`${HOME}/#/settings/time-zone`);
  await field(ann, "Time zone").selectOption("Asia/Tokyo");
  await button(ann, "Save").click();
  await ann.getByRole("status").getByText("Saved").waitFor();
  expect(await clock.box()).toBe("JST");
  expect(await clock.nightly()).toMatch(/ 0[45]:\d\d:\d\d JST$/);
  expect([await clock.appStarted(), await clock.app()]).toEqual([started, "Europe/Stockholm"]);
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
  expect([await clock.box(), await clock.status()]).toEqual(["JST", "Times are in Asia/Tokyo."]);
  // Docker starts the container of before first.
  await until("the other app has it too", async () => (await clock.app()) === "Asia/Tokyo");
});
