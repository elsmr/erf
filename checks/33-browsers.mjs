// Signing in to an app with the box in one browser (chromium, webkit or firefox). The app is on another site than the box,
// so that the browser's rules for cookies count. 33-oauth.sh starts the server and this; SERVER is that server's directory.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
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
    const form = { grant_type: "authorization_code", code: url.searchParams.get("code"), redirect_uri: `${APP}/callback`, code_verifier: VERIFIER, client_id: "photos", client_secret: "secret" };
    const token = await fetch(`${BOX}/auth/oauth2/token`, { method: "POST", body: new URLSearchParams(form) }).then((answer) => answer.json());
    const person = await fetch(`${BOX}/auth/oauth2/userinfo`, { headers: { authorization: `Bearer ${token.access_token}` } }).then((answer) => answer.json());
    response.setHeader("content-type", "text/html").end(`<h1>Photos of ${person.name}</h1>`);
  } else if (url.pathname === "/") {
    const asked = { response_type: "code", client_id: "photos", redirect_uri: `${APP}/callback`, scope: "openid profile", state: "s", code_challenge: sha(VERIFIER), code_challenge_method: "S256" };
    response.writeHead(302, { location: `${BOX}/auth/oauth2/authorize?${new URLSearchParams({ ...asked, ...Object.fromEntries(url.searchParams) })}` }).end();
  } else response.writeHead(404).end();
});
await new Promise((resolve) => app.listen(9033, "127.0.0.1", resolve));

async function check(browser) {
  const code = run("bun", join(process.env.SERVER, "server/erf.ts"), "claim-code").match(/[0-9A-Z]{4}-[0-9A-Z]{4}/)[0];
  const page = await (await browser.newContext()).newPage();
  await page.goto(BOX);
  await page.getByLabel("Your claim code").fill(code);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Ann");
  await page.getByLabel("Choose a password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.getByPlaceholder("Search apps…").waitFor();
  const photos = page.getByRole("heading", { name: "Photos of Ann" });
  await page.goto(APP);
  await photos.waitFor();

  const signIn = async (other) => {
    await other.getByLabel("Name", { exact: true }).fill("Ann");
    await other.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await other.getByRole("button", { name: "Sign in" }).click();
    await other.getByRole("heading", { name: "Photos of Ann" }).waitFor();
  };
  const stranger = await (await browser.newContext()).newPage();
  await stranger.goto(APP);
  await signIn(stranger);
  await stranger.goto(BOX);
  await stranger.getByPlaceholder("Search apps…").waitFor();

  await page.goto(`${APP}/?prompt=login`);
  await signIn(page);

  await page.goto(`${APP}/?redirect_uri=http://evil.example/`);
  await page.getByRole("alert").getByText("not in a way that").waitFor();
  expect(new URL(page.url()).origin === BOX, `sent to ${page.url()}`);

  // A new day, on a browser that only uses the app.
  run("sqlite3", `${process.env.SERVER}/state/people.sqlite`, "update session set used = used - 86400");
  await stranger.goto(APP);
  await stranger.getByRole("heading", { name: "Photos of Ann" }).waitFor();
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
}
