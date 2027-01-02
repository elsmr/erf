// Someone's first day with a box, in a browser: the first visit, sign in, install an app and use it, stop it and start it without
// internet, restart the box; it is all still there. The box has the time of her home, and does nothing for the dashboard that this
// may not ask. Needs a box that checks/01 has been on, and leaves it with an owner and two apps.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import type { Page } from "playwright-core";
import { agrees, asDashboard, asks, ends, head, unitsOf } from "../apps/begin.ts";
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
  write_app /etc/nixos/apps/tea 9989 $(image busybox) "exec httpd -f -p 9989"
  sed -i 's|"./data:/data"|&, "/etc/localtime:/etc/localtime:ro"|' /etc/nixos/apps/clock/compose.yml; switch`);
const browser = await openBrowser({ 80: await boxPort(1), 8080: await boxPort(4) });
// Not in afterAll: bun doesn't run that after a failure with --bail.
const step = (what: string, happens: () => Promise<void>) =>
  test(what, () =>
    happens().catch(async (error: unknown) => {
      if (process.env.TRACES) await keepTrace(browser, process.env.TRACES);
      throw error;
    }),
  );
afterAll(() => browser.close());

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
const stateOf = (unit: string) => onBox(`systemctl is-active ${unit} || true`);
const TEA = "erf-app-tea.target";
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

step("Ann is the first one there", async () => {
  const [code] = /[0-9A-Z]{4,5}-[0-9A-Z]{4,5}/.exec(await onBox("journalctl -u erf-dashboard -o cat | grep 'Code for the first visit' | tail -n 1"))!;
  await until("the dashboard answers", () => answers(ann, HOME));
  await field(ann, "Code").fill(code);
  await field(ann, "Username").fill("Ann");
  await field(ann, "Password").fill(PASSWORD);
  await button(ann, "Start").click();
  await inside(ann);
});

step("Ann has a box with the time of her home", async () => {
  await until("the box took it from her browser", async () => (await clock.box()) === "CET" || (await clock.box()) === "CEST");
  expect(await clock.nightly()).toMatch(/ 0[45]:\d\d:\d\d CES?T$/);
  expect(await clock.status()).toBe("Times are in Europe/Stockholm.");
  expect(await onBox("erf history")).toContain("took the time zone of Ann’s browser: Europe/Stockholm");
  // At the same time, so that it is one change.
  await onBox("erf apps install clock --yes & erf apps install tea --yes; wait $!");
  expect(await clock.app()).toBe("Europe/Stockholm");
});

step("Ann signs out, and in again", async () => {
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

step("Ann installs an app", async () => {
  await button(ann, "Add apps").click();
  await ann.getByRole("combobox").fill("freshrss");
  await ann.keyboard.press("Enter");
  await button(ann, "Install").click();
  await ann.getByRole("link", { name: "Open FreshRSS" }).waitFor({ timeout: 120_000 });
  expect(await onBox("git -C /etc/nixos log -1 --format=%s")).toBe("freshrss: enabled=true, running=true, signIn=true (by erf)");
  expect(await onBox(`cat /proc/$(d freshrss inspect -f '{{.State.Pid}}' freshrss-freshrss-1)/cgroup`), "where its limits count").toContain("/user-38080.slice/");
});

step("Ann uses it", async () => {
  await ann.getByRole("link", { name: "Open FreshRSS" }).click();
  await seesNews(ann);
  await readsNews();
});

step("Ann stops it", async () => {
  await ann.goto(HOME);
  await seesDetails(ann);
  await button(ann, "Running").click();
  await ann.getByRole("menuitem", { name: "Stop" }).click();
  await button(ann, "Stopped").waitFor();
  expect(await answers(await open(), NEWS)).toBe(false);
  await until("its Docker stops too", async () => (await stateOf("user@38080")) === "inactive", 30);
});

step("Ann starts it again without internet, with what was in it: a stopped app keeps its image", async () => {
  const hasInternet = () => onBox("curl -sf -m 5 -o /dev/null https://cache.nixos.org/nix-cache-info && echo yes || echo no");
  // Not what an app asks the box when someone signs in: egress.nix sends that to 127.0.0.1, but here it still has the network card.
  const RULE = "OUTPUT -o $(ip route show default | awk '{print $5; exit}') ! -d 127.0.0.0/8 -m conntrack --ctstate NEW -j DROP";
  await until("control: it has internet", async () => (await hasInternet()) === "yes");
  await onBox(`iptables -I ${RULE}`);
  expect(await hasInternet()).toBe("no");
  await button(ann, "Stopped").click();
  await ann.getByRole("menuitem", { name: "Start" }).click();
  await ann.getByRole("link", { name: "Open FreshRSS" }).waitFor();
  await readsNews();
  await onBox(`iptables -D ${RULE}`);
});

step("Ann calls the box something else", async () => {
  await ann.goto(`${HOME}/#/settings/look`);
  await field(ann, "Name").fill(BOX);
  await ann.keyboard.press("Enter");
  await ann.getByRole("status").getByText("Saved").waitFor();
});

step("Ann moves to another time zone, and no app restarts for it", async () => {
  const started = await clock.appStarted();
  await ann.goto(`${HOME}/#/settings/time-zone`);
  await field(ann, "Time zone").selectOption("Asia/Tokyo");
  await button(ann, "Save").click();
  await ann.getByRole("status").getByText("Saved").waitFor();
  expect(await clock.box()).toBe("JST");
  expect(await clock.nightly()).toMatch(/ 0[45]:\d\d:\d\d JST$/);
  expect([await clock.appStarted(), await clock.app()]).toEqual([started, "Europe/Stockholm"]);
});

step("the dashboard may restart an app, and do nothing else to the box", async () => {
  const start = () => onBox("systemctl show -P InvocationID erf-app-tea.service");
  const before = await start();
  await asDashboard(`systemctl --no-ask-password try-restart ${TEA}`);
  expect(await start()).not.toBe(before);
  const others = [`restart ${TEA}`, `stop ${TEA}`, "try-restart erf-dashboard.service", "start erf-apply.service"];
  await Promise.all(others.map((command) => expect(asDashboard(`systemctl --no-ask-password ${command}`), command).rejects.toThrow(/authentication required|access denied/i)));
  await expect(asDashboard("touch /etc/nixos/state.json")).rejects.toThrow("Permission denied");
});

step("what makes no sense is refused, changes nothing, and doesn't stop the box from listening", async () => {
  const before = await head();
  const wrong = {
    unknown: '{"app":"nope","enabled":true}',
    more: '{"app":"tea","enabled":true,"image":"x"}',
    text: '{"app":"tea","enabled":"yes"}',
    half: '{"app":',
    ...Object.fromEntries(Array.from({ length: 5 }, (_, index) => [`empty${index}`, "{}"])),
  };
  const ended = (id: string) => `until [ -e /var/lib/erf/apply/${id}.json ]; do sleep 0.05; done; jq -r .state /var/lib/erf/apply/${id}.json`;
  // More starts than systemd's default limit allows in 10 s, which would stop the path unit for good.
  const states = await onBox(`start=$SECONDS
    ${Object.entries(wrong).map(([id, request]) => `${asks(id, request)}; ${ended(id)}`).join("\n")}
    runuser -u erf -- ln -s /etc/shadow /run/erf/requests/link.json; ${ended("link")}
    [ $((SECONDS - start)) -lt 15 ] || fail "control: too slow for that limit"`);
  expect(states.split("\n")).toEqual(Array(10).fill("rejected"));
  expect(await head()).toBe(before);
  await until("nothing is left of them", async () => (await onBox("ls -A /run/erf/requests")) === "", 10);
  await onBox(asks("after", '{"app":"tea","running":true}'));
  expect((await ends("after")).state).toBe("applied");
});

step("Ann restarts the box, and all is still there, but for what she stopped", async () => {
  await onBox("erf apps stop tea");
  expect(await stateOf(TEA)).toBe("inactive");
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
  await onBox("systemctl is-system-running --wait > /dev/null || true");
  expect(await stateOf(TEA)).toBe("inactive");
});

step("Ann removes an app: only its data stays", async () => {
  expect(await unitsOf("clock"), "control").toContain("erf-app-clock.target");
  await onBox("ls -d /data/realms/clock");
  await onBox("erf apps remove clock --yes");
  expect(await unitsOf("clock")).toBe("");
  expect(await stateOf("user@49990")).toBe("inactive");
  expect(await onBox("ls /data/realms"), "its image").not.toContain("clock");
  await onBox("ls -d /data/apps/clock/data");
  await agrees();
});
