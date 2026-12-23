// The pages of pairing in one browser (chromium, webkit or firefox), with an "app" on another port that plants a cookie, as a rogue one would to have
// its own code compared. 16-pairing.sh starts the server and this; SERVER is that server's directory.
import { execFileSync } from "node:child_process";
import http from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";

const playwright = createRequire(join(process.env.PLAYWRIGHT, "/"))("playwright-core");
const URL = "http://127.0.0.1:8016";
const APP = "http://127.0.0.1:9016";
// Another address, as another device has.
const ATTACKER = "http://[::1]:8016";

const root = (...args) => execFileSync("bun", [join(process.env.SERVER, "server/devices.ts"), ...args]).toString();
const expect = (isTrue, what) => {
  if (!isTrue) throw new Error(what);
};
const post = (path, body) =>
  fetch(`${ATTACKER}/api/${path}`, {
    method: "POST",
    headers: { origin: ATTACKER, "x-erf": "1", "content-type": "application/json" },
    body: JSON.stringify(body),
  }).then((response) => response.json());
const codeOn = async (page) => (await page.getByText(/^\d{3} \d{3}$/).first().innerText()).trim();

let planted;
const app = http.createServer((_, response) => {
  if (planted) response.setHeader("set-cookie", `erf-device=${planted}; Path=/api/session; Max-Age=600`);
  response.setHeader("content-type", "text/html");
  response.end("<h1>app</h1>");
});
await new Promise((resolve) => app.listen(9016, resolve));

async function check(browser) {
  root("remove", "--all");
  planted = undefined;
  const open = async () => (await browser.newContext()).newPage();

  const mum = await open();
  await mum.goto(URL);
  await mum.getByLabel("The code you were given").fill(root("code").match(/[0-9A-Z]{4}-[0-9A-Z]{4}/)[0]);
  await mum.getByLabel("Your name").fill("Ann");
  await mum.getByRole("button", { name: "Connect", exact: true }).click();
  await mum.getByLabel("Settings").waitFor();
  expect((await mum.evaluate(() => document.cookie)) === "", "scripts can read the cookie");

  const attacker = await post("join", { name: "iPhone" });
  planted = attacker.secret;
  const phone = await open();
  await phone.goto(APP);
  await phone.goto(URL);
  // Shows a code only once the person asks, and then its own.
  await phone.getByRole("button", { name: "Ask to be let in" }).waitFor();
  await phone.waitForTimeout(2500);
  expect((await phone.getByText(/^\d{3} \d{3}$/).count()) === 0, "a planted cookie shows a code");
  await phone.getByRole("button", { name: "Ask to be let in" }).click();
  await phone.getByText("Now say yes on another device").waitFor();
  const code = await codeOn(phone);
  expect(code.replace(" ", "") !== attacker.code, "the phone shows the attacker's code");
  await phone.reload();
  expect((await codeOn(phone)) === code, "another code after a reload");
  await phone.goto(APP);
  expect((await phone.evaluate(() => sessionStorage.length)) === 0, "an app can read the secret");
  await phone.goto(URL);

  const yes = mum.getByRole("button", { name: "Yes, same code" });
  await yes.waitFor();
  // The attacker asked first. Its code is on no other screen.
  expect((await codeOn(mum)).replace(" ", "") === attacker.code, "not one at a time, in order");
  await mum.getByText("Another device is asking too").waitFor();
  await mum.getByRole("button", { name: "No, keep it out" }).click();
  await mum.getByText(code, { exact: true }).waitFor();
  expect(await yes.isDisabled(), "a tap meant for the one before answers this one");
  await yes.click();
  await mum.getByLabel("Who is this?").getByText("Ann").waitFor({ state: "attached" });
  expect((await mum.getByLabel("Who is this?").locator("option").allInnerTexts()).join() === "Someone new,Ann (admin)", "not who is known");
  await mum.getByLabel("Their name").fill("Sam");
  await mum.getByRole("button", { name: "Let in" }).click();
  await phone.getByPlaceholder("Search apps…").waitFor();
  // A member.
  expect((await mum.getByRole("button", { name: "Install" }).count()) > 0, "an admin can't install");
  expect((await phone.getByRole("button", { name: "Install" }).count()) === 0, "a member sees Install");
  await phone.getByLabel("Settings").click();
  await phone.getByText(/^Sam · This device · Connected today$/).waitFor();
  expect((await phone.getByLabel(/^Remove /).count()) === 1, "a member sees more than its own devices");
  expect((await post("join/status", { secret: attacker.secret })).state === "refused", "the attacker got in");

  await mum.getByLabel("Settings").click();
  await mum.getByText(/^Sam · Last used today · Connected today$/).waitFor();
  await mum.getByLabel(/^Remove /).nth(1).click();
  await mum.getByText("It can’t open this page anymore").waitFor();
  await mum.getByRole("button", { name: "Remove", exact: true }).click();
  await phone.getByRole("button", { name: "Ask to be let in" }).click();
  await mum.getByRole("button", { name: "No, keep it out" }).click();
  await phone.getByText("Nobody let this device in").waitFor();
}

const name = process.argv[2];
const browser = await playwright[name].launch();
try {
  await check(browser);
  console.log(`ok: a planted cookie does nothing in ${name}`);
} catch (error) {
  console.log(`FAIL: ${name}: ${error.message}`);
  process.exitCode = 1;
} finally {
  await browser.close();
  app.close();
}
