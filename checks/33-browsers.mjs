// Signing in to an app with the box in one browser (chromium, webkit or firefox). The app is on another site than the box,
// so that the browser's rules for cookies count. 33-oauth.sh starts the server and this; SERVER is that server's directory.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";

const playwright = createRequire(join(process.env.PLAYWRIGHT, "/"))("playwright-core");
const BOX = "http://localhost:8033";
const APP = "http://127.0.0.1:9033";
const PASSWORD = "correct horse battery";
const VERIFIER = "v".repeat(64);

const run = (command, ...args) => execFileSync(command, args).toString();
const expect = (isTrue, what) => {
  if (!isTrue) throw new Error(what);
};
const sha = (text) => createHash("sha256").update(text).digest("base64url");
run("sqlite3", `${process.env.SERVER}/state/people.sqlite`, `insert into oauthClient (id, clientId, clientSecret, name, redirectUris, tokenEndpointAuthMethod, applicationType, grantTypes, responseTypes, requirePKCE, skipConsent, createdAt)
  values ('photos', 'photos', '${sha("secret")}', 'Photos', '["${APP}/callback"]', 'client_secret_post', 'web', '["authorization_code"]', '["code"]', 1, 1, '2026-01-01T00:00:00Z')`);

const app = http.createServer(async (request, response) => {
  const url = new URL(request.url, APP);
  if (url.pathname === "/callback") {
    const client = url.searchParams.get("state");
    const form = { grant_type: "authorization_code", code: url.searchParams.get("code"), redirect_uri: `${APP}/callback`, code_verifier: VERIFIER, client_id: client, ...(client === "photos" && { client_secret: "secret" }) };
    const token = await fetch(`${BOX}/auth/oauth2/token`, { method: "POST", body: new URLSearchParams(form) }).then((answer) => answer.json());
    if (!token.access_token) return response.setHeader("content-type", "text/html").end(`<h1>Nothing: ${url.searchParams.get("error")}</h1>`);
    const person = await fetch(`${BOX}/auth/oauth2/userinfo`, { headers: { authorization: `Bearer ${token.access_token}` } }).then((answer) => answer.json());
    response.setHeader("content-type", "text/html").end(`<h1>Photos of ${person.name}</h1>`);
  } else if (url.pathname === "/") {
    const asked = { response_type: "code", client_id: "photos", redirect_uri: `${APP}/callback`, scope: "openid profile", state: url.searchParams.get("client_id") ?? "photos", code_challenge: sha(VERIFIER), code_challenge_method: "S256" };
    response.writeHead(302, { location: `${BOX}/auth/oauth2/authorize?${new URLSearchParams({ ...asked, ...Object.fromEntries(url.searchParams) })}` }).end();
  } else response.writeHead(404).end();
});
await new Promise((resolve) => app.listen(9033, "127.0.0.1", resolve));

/** The names a box has at home: at localhost, browsers send more about where something comes from. */
const HOST = `${JSON.parse(readFileSync(`${process.env.SERVER}/etc/apps.json`)).hostName}.local`;
const proxy = http.createServer((request, response) => {
  const { port, pathname, search } = new URL(request.url);
  const passed = http.request({ host: "127.0.0.1", port, path: pathname + search, method: request.method, headers: request.headers }, (answer) => {
    response.writeHead(answer.statusCode, answer.rawHeaders);
    answer.pipe(response);
  });
  request.pipe(passed.on("error", () => response.destroy()));
});
await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));

async function checkSignOut(browser) {
  const page = await (await browser.newContext({ proxy: { server: `http://127.0.0.1:${proxy.address().port}` } })).newPage();
  const box = `http://${HOST}:8033`;
  await page.goto(box);
  await page.getByLabel("Username", { exact: true }).fill("Ann");
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByRole("button", { name: "Menu of Ann" }).waitFor();
  await page.goto(`http://${HOST}:9033/none`);
  await page.evaluate(async (url) => {
    const asked = { mode: "no-cors", credentials: "include", headers: { accept: "text/html" } };
    await fetch(url, asked);
    await fetch(`${url}/confirm`, { ...asked, method: "POST", body: new URLSearchParams({ action: "confirm" }) });
  }, `${box}/auth/oauth2/end-session`);
  const state = () => page.evaluate(() => fetch("/api/session").then((answer) => answer.json()).then((body) => body.state));
  await page.goto(box);
  expect((await state()) === "signed-in", "an app on a port signs people out of the box");
  await page.goto(`${box}/auth/oauth2/end-session`);
  await Promise.all([page.waitForResponse(/confirm/), page.getByRole("button", { name: "Confirm logout" }).click()]);
  await page.goto(box);
  expect((await state()) === "signed-out", "confirming doesn't sign out");
}

async function check(browser) {
  const code = run("bun", join(process.env.SERVER, "packages/box/erf.ts"), "claim-code").match(/[0-9A-Z]{4,5}-[0-9A-Z]{4,5}/)[0];
  const page = await (await browser.newContext()).newPage();
  await page.goto(BOX);
  await page.getByLabel("Code", { exact: true }).fill(code);
  await page.getByLabel("Username", { exact: true }).fill("Ann");
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  await page.getByRole("button", { name: "Start", exact: true }).click();
  await page.getByRole("button", { name: "Menu of Ann" }).waitFor();
  const photos = page.getByRole("heading", { name: "Photos of Ann" });
  await page.goto(APP);
  await photos.waitFor();

  const signIn = async (other, why) => {
    await other.getByText(why).waitFor();
    await other.getByLabel("Username", { exact: true }).fill("Ann");
    await other.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await other.getByRole("button", { name: "Sign in" }).click();
    await other.getByRole("heading", { name: "Photos of Ann" }).waitFor();
  };
  const stranger = await (await browser.newContext()).newPage();
  await stranger.goto(APP);
  await signIn(stranger, /^An app sent you here/);
  await stranger.goto(BOX);
  await stranger.getByRole("button", { name: "Menu of Ann" }).waitFor();

  await page.goto(`${APP}/?prompt=login`);
  await signIn(page, /wants to be sure it is you/);

  await page.goto(`${APP}/?redirect_uri=http://evil.example/`);
  await page.getByRole("heading", { name: "That app can’t sign you in" }).waitFor();
  expect(new URL(page.url()).origin === BOX, `sent to ${page.url()}`);

  // A new day, on a browser that only uses the app.
  run("sqlite3", `${process.env.SERVER}/state/people.sqlite`, "update session set used = used - 86400");
  await stranger.goto(APP);
  await stranger.getByRole("heading", { name: "Photos of Ann" }).waitFor();

  await checkConnect(stranger);
  await checkSignOut(browser);
}

/** With an app that nobody installed: it registers itself. */
async function checkConnect(page) {
  const registration = { client_name: "Some <b>tool</b>", redirect_uris: [`${APP}/callback`], token_endpoint_auth_method: "none" };
  const tool = await fetch(`${BOX}/auth/oauth2/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(registration) }).then((answer) => answer.json());
  const start = async () => {
    await page.goto(`${APP}/?client_id=${tool.client_id}`);
    await page.getByRole("heading", { name: /^Some <b>tool<\/b> wants to connect to / }).waitFor();
    await page.getByText("Not checked.").waitFor();
  };
  await start();
  await page.getByRole("button", { name: "Don’t connect" }).click();
  await page.getByRole("heading", { name: "Nothing: access_denied" }).waitFor();
  await start();
  await page.getByRole("button", { name: "Connect", exact: true }).click();
  await page.getByRole("heading", { name: "Photos of Ann" }).waitFor();
  await page.goto(`${BOX}/#/settings/connected`);
  await page.getByRole("button", { name: "Disconnect Some <b>tool</b>" }).click();
  await page.getByRole("button", { name: "Disconnect", exact: true }).click();
  await page.getByText("None yet.").waitFor();
}

const name = process.argv[2];
const browser = await playwright[name].launch();
try {
  await check(browser);
  console.log(`ok: signing in to an app with ${name}`);
} catch (error) {
  console.log(`FAIL: ${name}: ${error.message}`);
  process.exitCode = 1;
} finally {
  await browser.close();
  app.close();
  proxy.close();
}
