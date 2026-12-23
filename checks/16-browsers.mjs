// The pages of signing in, in one browser (chromium, webkit or firefox), with an "app" on another port that plants a
// cookie. 16-sign-in.sh starts the server and this; SERVER is that server's directory.
import { execFileSync } from "node:child_process";
import http from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";

const playwright = createRequire(join(process.env.PLAYWRIGHT, "/"))("playwright-core");
const URL = "http://127.0.0.1:8016";
const APP = "http://127.0.0.1:9016";
const PASSWORD = "correct horse battery";

const root = (...args) => execFileSync("bun", [join(process.env.SERVER, "server/erf.ts"), ...args]).toString();
const expect = (isTrue, what) => {
  if (!isTrue) throw new Error(what);
};

let planted;
const app = http.createServer((_, response) => {
  if (planted) response.setHeader("set-cookie", `erf-device=${planted}; Path=/api/session; Max-Age=600`);
  response.setHeader("content-type", "text/html");
  response.end("<h1>app</h1>");
});
await new Promise((resolve) => app.listen(9016, resolve));

async function check(browser) {
  const open = async () => (await browser.newContext()).newPage();
  const me = (page) => page.evaluate(() => fetch("/api/session").then((response) => response.json()).then(({ me }) => me?.name));

  const mum = await open();
  await mum.goto(URL);
  await mum.getByLabel("Your claim code").fill("0000-0000");
  await mum.getByRole("button", { name: "Continue" }).click();
  await mum.getByRole("alert").getByText("That code doesn’t work").waitFor();
  await mum.getByLabel("Your claim code").fill(root("claim-code").match(/[0-9A-Z]{4}-[0-9A-Z]{4}/)[0]);
  await mum.getByRole("button", { name: "Continue" }).click();
  await mum.getByLabel("Name", { exact: true }).fill("Ann");
  await mum.getByLabel("Choose a password").fill(PASSWORD);
  await mum.getByRole("button", { name: "Sign in" }).click();
  await mum.getByPlaceholder("Search apps…").waitFor();
  expect((await mum.evaluate(() => document.cookie)) === "", "scripts can read the cookie");
  await mum.reload();
  await mum.getByPlaceholder("Search apps…").waitFor();
  expect((await mum.getByRole("button", { name: "Install" }).count()) > 0, "an Admin can't install");

  const phone = await open();
  // What a page asks for, for the box to see: the code has to stay in the page until it is used.
  const asked = [];
  phone.on("request", (request) => asked.push(request.url()));
  const link = await mum.evaluate(async (password) => {
    const post = (path, body, proof = "") =>
      fetch(`/api/${path}`, {
        method: "POST",
        headers: { "x-erf": "1", "x-erf-proof": proof, "content-type": "application/json" },
        body: JSON.stringify(body),
      }).then((response) => response.json());
    const { proof } = await post("password/confirm", { password });
    return `/#/invite/${(await post("people/add", { name: "Sam" }, proof)).code}`;
  }, PASSWORD);
  await phone.goto(URL + link);
  await phone.getByLabel("Choose a password").waitFor();
  expect((await phone.getByLabel("Name", { exact: true }).inputValue()) === "Sam", "the page doesn't say whose invite it is");
  await phone.getByLabel("Choose a password").fill(PASSWORD);
  await phone.getByRole("button", { name: "Sign in" }).click();
  await phone.getByPlaceholder("Search apps…").waitFor();
  expect(new globalThis.URL(phone.url()).hash === "", "the invite stays in the address");
  expect(!asked.some((url) => url.includes(link.slice(-9))), "the invite was sent as part of an address");
  expect((await phone.getByRole("button", { name: "Install" }).count()) === 0, "a Member sees Install");
  await phone.getByLabel("Settings").click();
  await phone.getByText(/^Sam · This device · Signed in today$/).waitFor();
  expect((await phone.getByLabel(/^Sign out on /).count()) === 1, "a Member sees more than their own devices");

  await mum.getByLabel("Settings").click();
  await mum.getByText(/^Sam · Last used today · Signed in today$/).waitFor();
  await mum.getByLabel(/^Sign out on /).nth(1).click();
  await mum.getByRole("button", { name: "Sign out", exact: true }).click();
  await phone.getByLabel("Password", { exact: true }).waitFor();

  await phone.getByLabel("Name", { exact: true }).fill("sam");
  await phone.getByLabel("Password", { exact: true }).fill("wrong horse battery");
  await phone.getByRole("button", { name: "Sign in" }).click();
  await phone.getByRole("alert").getByText("don’t belong together").waitFor();
  await phone.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await phone.getByRole("button", { name: "Sign in" }).click();
  await phone.getByPlaceholder("Search apps…").waitFor();

  // Sam's cookie, planted by an app in the browser of whoever signs in after that.
  planted = (await phone.context().cookies(`${URL}/api/session`)).find(({ name }) => name === "erf-device").value;
  const other = await open();
  await other.goto(APP);
  await other.goto(URL);
  expect((await me(other)) === "Sam", "control: the app can't plant a cookie");
  // Only the session has that cookie, so nothing else works: the page has to offer to sign in.
  await other.getByLabel("Password", { exact: true }).waitFor({ timeout: 5000 });
  const status = await other.evaluate(
    (body) => fetch("/api/sign-in", { method: "POST", headers: { "x-erf": "1", "content-type": "application/json" }, body }).then(({ status }) => status),
    JSON.stringify({ name: "Ann", password: PASSWORD, device: "Laptop" }),
  );
  expect(status === 200 && (await me(other)) === "Ann", `signed in as Ann (${status}), but is ${await me(other)}`);

  await phone.getByLabel("Settings").click();
  await phone.getByRole("button", { name: "Sign out", exact: true }).click();
  await phone.getByLabel("Password", { exact: true }).waitFor();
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
