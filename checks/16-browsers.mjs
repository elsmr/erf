// The pages of signing in, in one browser (chromium, webkit or firefox), with an "app" on another port that plants a
// cookie. 16-sign-in.sh starts the server, at URL, and this; SERVER is that server's directory.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";

const playwright = createRequire(join(process.env.PLAYWRIGHT, "/"))("playwright-core");
const { URL } = process.env;
const PASSWORD = "correct horse battery";

const root = (...args) => execFileSync("bun", [join(process.env.SERVER, "packages/box/erf.ts"), ...args]).toString();
const expect = (isTrue, what) => {
  if (!isTrue) throw new Error(what);
};

let planted;
const app = http.createServer((_, response) => {
  if (planted) response.setHeader("set-cookie", `erf-device=${planted}; Path=/api/session; Max-Age=600`);
  response.setHeader("content-type", "text/html");
  response.end("<h1>app</h1>");
});
await new Promise((resolve) => app.listen(0, resolve));
// The same host as URL: cookies don't tell ports apart.
const APP = `http://127.0.0.1:${app.address().port}`;

async function check(browser) {
  const open = async () => (await browser.newContext()).newPage();
  const inside = (page, name) => page.getByRole("button", { name: `Menu of ${name}` }).waitFor();
  const field = (page, name) => page.getByLabel(name, { exact: true });
  const press = (page, name, options) => page.getByRole("button", { name, exact: true }).click(options);
  const openSettings = async (page, name) => {
    await press(page, `Menu of ${name}`);
    await page.getByRole("menuitem", { name: "Settings" }).click();
  };

  const mum = await open();
  await mum.goto(URL);
  await field(mum, "Code").fill("0000-0000");
  await mum.getByLabel("Username", { exact: true }).fill("Ann");
  await field(mum, "Password").fill(PASSWORD);
  await press(mum, "Start");
  await mum.getByRole("alert").getByText("That code doesn’t work").waitFor();
  await field(mum, "Code").fill(root("claim-code").match(/[0-9A-Z]{5}-[0-9A-Z]{5}/)[0]);
  await press(mum, "Start");
  await inside(mum, "Ann");
  expect((await mum.evaluate(() => document.cookie)) === "", "scripts can read the cookie");
  await mum.reload();
  await inside(mum, "Ann");
  expect((await mum.getByRole("button", { name: "Add apps" }).count()) > 0, "an Admin can't install");

  // The apps on Home in another order, with the keyboard and the mouse, and the page of one.
  {
    const file = join(process.env.SERVER, "etc/apps.json");
    const before = readFileSync(file, "utf8");
    const box = JSON.parse(before);
    const ids = Object.keys(box.apps).slice(0, 3);
    for (const id of ids) box.apps[id].enabled = true;
    writeFileSync(file, JSON.stringify(box));
    const tiles = mum.locator("[data-app]");
    const isOrder = async (order, how) => {
      const seen = await tiles.evaluateAll((all) => all.map((tile) => tile.dataset.app));
      expect(seen.join() === order.map((i) => ids[i]).join(), `${how}: ${seen}`);
    };
    const saved = () => mum.waitForResponse((response) => response.url().endsWith("/api/me/app-order") && response.ok());
    await tiles.nth(2).waitFor();
    await tiles.first().locator("a").first().focus();
    await mum.keyboard.press("Space");
    await mum.keyboard.press("ArrowRight");
    await Promise.all([saved(), mum.keyboard.press("Space")]);
    await mum.reload();
    await tiles.nth(2).waitFor();
    await isOrder([1, 0, 2], "with the keyboard");
    const [from, to] = [await tiles.nth(2).boundingBox(), await tiles.first().boundingBox()];
    await mum.mouse.move(from.x + 60, from.y + 50);
    await mum.mouse.down();
    await mum.mouse.move(to.x + 60, to.y + 50, { steps: 10 });
    await mum.getByRole("status").getByText("Place 1 of 3").waitFor();
    await Promise.all([saved(), mum.mouse.up()]);
    await isOrder([2, 1, 0], "with the mouse");
    expect(mum.url().startsWith(URL), "letting go opened an app");
    // Held without moving it, or from its menu: its page.
    await mum.mouse.move(to.x + 60, to.y + 50);
    await mum.mouse.down();
    await mum.getByText("Details", { exact: true }).waitFor();
    await mum.mouse.up();
    await mum.waitForURL((url) => url.hash === `#/apps/${ids[2]}`);
    await mum.goBack();
    await tiles.first().click({ button: "right" });
    await mum.getByRole("menuitem", { name: "Details" }).click();
    await mum.waitForURL((url) => url.hash === `#/apps/${ids[2]}`);
    await mum.goBack();
    await tiles.first().waitFor();
    writeFileSync(file, before);
  }

  await openSettings(mum, "Ann");
  await mum.getByRole("link", { name: /^People/ }).first().click();
  await mum.getByRole("link", { name: "Add a person" }).click();
  await field(mum, "Username").fill("Sam");
  await press(mum, "Add");
  // After a reload the page has nothing that says she typed her password; the cookie alone is not enough.
  await field(mum, "Your password").fill("wrong horse battery");
  await press(mum, "Continue");
  await mum.getByRole("alertdialog").getByText("That is not the password you have now.").waitFor();
  await field(mum, "Your password").fill(PASSWORD);
  await press(mum, "Continue");
  const link = await field(mum, "Invite link").inputValue();
  expect(/^http:\/\/[a-z0-9-]+\.local\/#\/invite\/[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(link), `not a link: ${link}`);
  await mum.getByRole("link", { name: "Done" }).click();
  await mum.getByRole("link", { name: /^Sam Member\. Invited/ }).waitFor();

  // Withdrawn, then a new one; the password was typed a moment ago.
  await mum.getByRole("link", { name: /^Sam Member/ }).click();
  await press(mum, "Withdraw the link");
  await mum.getByText("They have no password yet, and no link that works.").waitFor();
  const early = await open();
  await early.goto(`${URL}/${new globalThis.URL(link).hash}`);
  await early.getByRole("heading", { name: "This link doesn’t work anymore" }).waitFor();
  await press(mum, "Make a new invite link");
  const invite = new globalThis.URL(await field(mum, "Invite link").inputValue()).hash;

  const phone = await open();
  // What a page asks for, for the box to see: the code has to stay in the page until it is used.
  const asked = [];
  phone.on("request", (request) => asked.push(request.url()));
  await phone.goto(`${URL}/${invite}`);
  await phone.getByRole("heading", { name: "Choose a password, Sam" }).waitFor();
  await field(phone, "New password").fill(PASSWORD);
  await press(phone, "Save and sign in");
  await inside(phone, "Sam");
  expect(!phone.url().includes("invite"), "the invite stays in the address");
  expect(!asked.some((url) => url.includes(invite.slice(-9))), "the invite was sent as part of an address");
  expect((await phone.getByRole("button", { name: "Add apps" }).count()) === 0, "a Member sees Add apps");
  await openSettings(phone, "Sam");
  await phone.getByRole("link", { name: "My account" }).waitFor();
  const settings = await phone.getByRole("navigation", { name: "Settings" }).getByRole("link").allInnerTexts();
  expect(settings.join() === "My account,My signed-in devices,Light or dark,About", `a Member's settings: ${settings}`);
  await phone.getByRole("link", { name: "My signed-in devices" }).click();
  await phone.getByText("This device. Signed in today.").waitFor();
  expect((await phone.getByLabel(/^Sign out /).count()) === 1, "a Member sees more than their own devices");
  const late = await open();
  await late.goto(`${URL}/${invite}`);
  await late.getByRole("heading", { name: "This link doesn’t work anymore" }).waitFor();

  await mum.getByRole("link", { name: /^Signed-in devices/ }).click();
  await mum.getByText("Sam. Last used today. Signed in today.").waitFor();
  await mum.getByLabel(/^Sign out /).nth(1).click();
  await press(mum, "Sign out");
  await phone.getByRole("heading", { name: /^Sign in to / }).waitFor();

  await field(phone, "Username").fill("sam");
  await field(phone, "Password").fill("wrong horse battery");
  await press(phone, "Sign in");
  await phone.getByRole("alert").getByText("The username or the password is wrong.").waitFor();
  await field(phone, "Password").fill(PASSWORD);
  await press(phone, "Sign in");
  await inside(phone, "Sam");

  // Sam's cookie, planted by an app in the browser of whoever signs in after that.
  planted = (await phone.context().cookies(`${URL}/api/session`)).find(({ name }) => name === "erf-device").value;
  const other = await open();
  await other.goto(APP);
  await other.goto(URL);
  const me = () => other.evaluate(() => fetch("/api/session").then((response) => response.json()).then(({ me }) => me?.name));
  expect((await me()) === "Sam", "control: the app can't plant a cookie");
  await field(other, "Username").fill("Ann");
  await field(other, "Password").fill(PASSWORD);
  // Longer than the page waits before it asks the box again, which must not clear what was typed.
  await other.waitForTimeout(6000);
  await press(other, "Sign in");
  await inside(other, "Ann");
  expect((await me()) === "Ann", `signed in as Ann, but is ${await me()}`);

  // One's own password, which signs out the other devices.
  await openSettings(other, "Ann");
  await other.getByRole("link", { name: "My account" }).click();
  await field(other, "Password you have now").fill("wrong horse battery");
  await field(other, "New password").fill(`${PASSWORD} two`);
  await press(other, "Change password");
  await other.getByRole("alert").getByText("That is not the password you have now.").waitFor();
  await field(other, "Password you have now").fill(PASSWORD);
  await press(other, "Change password");
  await other.getByText("Changed. You are signed out on your other devices.").waitFor();
  await mum.getByRole("heading", { name: /^Sign in to / }).waitFor();

  // One's own name, which a cookie alone can't change, and signing in with it.
  await phone.reload();
  await openSettings(phone, "Sam");
  await phone.getByRole("link", { name: "My account" }).click();
  const ownName = phone.getByLabel("Username", { exact: true });
  await ownName.fill("ann");
  await press(phone, "Change username");
  await field(phone, "Your password").fill(PASSWORD);
  await press(phone, "Continue");
  await phone.getByRole("alert").getByText("Someone already has that username.").waitFor();
  await ownName.fill("Samuel");
  await press(phone, "Change username");
  await phone.getByText("From now on you sign in as Samuel.").waitFor();
  await press(phone, "Menu of Samuel");
  await phone.getByRole("menuitem", { name: "Sign out" }).click();
  await field(phone, "Username").fill("Samuel");
  await field(phone, "Password").fill(PASSWORD);
  await press(phone, "Sign in");
  await inside(phone, "Samuel");
  await press(phone, "Menu of Samuel");
  await phone.getByRole("menuitem", { name: "Sign out" }).click();
  await phone.getByRole("heading", { name: /^Sign in to / }).waitFor();

  // A picture for an app. This one doesn't say how large it is.
  const file = join(process.env.SERVER, "etc/apps.json");
  const box = JSON.parse(readFileSync(file, "utf8"));
  box.apps.jackett.enabled = true;
  writeFileSync(file, JSON.stringify(box));
  await other.goto(`${URL}/#/apps/jackett/settings/icon`);
  const icon = other.locator("main img").last();
  const isShown = (address) => icon.and(other.locator(`[src^="${address}"]`)).waitFor();
  const choose = (name, text) => other.locator("input[type=file]").setInputFiles({ name, mimeType: "image/svg+xml", buffer: Buffer.from(text) });
  await isShown("apps/jackett/icon.");
  await choose("no-picture.svg", "no picture");
  await other.getByRole("alert").getByText("This browser can’t open that as a picture.").waitFor();
  await choose("picture.svg", `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 24"><path fill="#00f" d="M4 4h16v16H4z"/></svg>`);
  await other.getByRole("button", { name: "Back to its own" }).waitFor();
  const seen = await icon.evaluate(async (image) => {
    await image.decode();
    const context = Object.assign(document.createElement("canvas"), { width: 512, height: 512 }).getContext("2d");
    context.drawImage(image, 0, 0);
    return [image.naturalWidth, ...[[0, 0], [128, 256], [384, 256]].map(([x, y]) => context.getImageData(x, y, 1, 1).data.join())].join(" ");
  });
  expect(seen === "512 0,0,0,0 0,0,255,255 0,0,0,0", `another picture: ${seen}`);
  await other.getByRole("radio", { name: "Red" }).check();
  await other.reload();
  await other.getByRole("radio", { name: "Red", checked: true }).waitFor();
  await press(other, "Back to its own");
  await isShown("apps/jackett/icon.");

  // One of the ready-made icons, black or white after the colour of its tile.
  await press(other, "Choose an icon…");
  await other.getByRole("combobox", { name: "Search icons" }).fill("home");
  await other.getByRole("option", { name: "house", exact: true, selected: true }).waitFor();
  await other.keyboard.press("Enter");
  await press(other, "Back to its own", { trial: true });
  const isWhite = () => icon.evaluate((image) => getComputedStyle(image).filter === "invert(1)");
  expect(!(await isWhite()), "a white icon on white");
  await other.getByRole("radio", { name: "Blue" }).check();
  await other.reload();
  await other.getByRole("radio", { name: "Blue", checked: true }).waitFor();
  expect(await isWhite(), "a black icon on blue");
  await press(other, "Back to its own");
  await isShown("apps/jackett/icon.");
}

const name = process.argv[2];
const browser = await playwright[name].launch();
try {
  await check(browser);
  console.log(`ok: signing in with ${name}`);
} catch (error) {
  console.log(`FAIL: ${name}: ${error.message}`);
  process.exitCode = 1;
} finally {
  await browser.close();
  app.close();
}
