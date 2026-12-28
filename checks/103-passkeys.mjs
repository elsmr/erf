// Passkeys, in Chrome with an authenticator that it plays itself. 103-https.sh starts this, with the box's port 443 at PORT and
// the hash of its certificate's key as KEY.
// Leaves Ann with one that is called Another.
import { createRequire } from "node:module";
import { join } from "node:path";

const { chromium } = createRequire(join(process.env.PLAYWRIGHT, "/"))("playwright-core");
const { PORT, KEY, PICTURES } = process.env;
const PASSWORD = "correct horse battery";
const HOME = "https://lab.brabo.test";
/** An app: another site of the same domain, that can ask for the same passkeys. */
const APP = "https://echo.lab.brabo.test";

const expect = (isTrue, what) => {
  if (!isTrue) throw new Error(what);
};
const browser = await chromium.launch({
  channel: "chrome",
  args: [`--host-resolver-rules=MAP *.brabo.test:443 127.0.0.1:${PORT}`, `--ignore-certificate-errors-spki-list=${KEY}`],
});
const page = await (await browser.newContext()).newPage();
page.setDefaultTimeout(20_000);
const devtools = await page.context().newCDPSession(page);
await devtools.send("WebAuthn.enable");
const { authenticatorId } = await devtools.send("WebAuthn.addVirtualAuthenticator", {
  options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
});
/** Whether someone puts a finger on it when the browser asks. */
const touches = (enabled) => devtools.send("WebAuthn.setAutomaticPresenceSimulation", { authenticatorId, enabled });

const button = (name) => page.getByRole("button", { name, exact: true });
const field = (name) => page.getByLabel(name, { exact: true });
const inside = () => button("Menu of Ann").waitFor();
const picture = (name) => PICTURES && page.screenshot({ path: `${PICTURES}/${name}.png` });
const signsOut = async () => {
  await button("Menu of Ann").click();
  await page.getByRole("menuitem", { name: "Sign out" }).click();
  await button("Sign in").waitFor();
};
const opens = async (path) => {
  await page.goto(`${HOME}/#/${path}`);
  await page.reload();
};
const passwordIs = async (typed) => {
  await field("Your password").fill(typed);
  await button("Continue").click();
};
const post = (path, body) =>
  page.evaluate(
    async ([path, body]) => {
      const answer = await fetch(`/api/${path}`, { method: "POST", headers: { "content-type": "application/json", "x-erf": "1" }, body: JSON.stringify(body) });
      return { status: answer.status, body: await answer.json() };
    },
    [path, body],
  );
/** What the browser says to the box's question, on the page that is open. */
const uses = (options) =>
  page.evaluate(
    async (options) => (await navigator.credentials.get({ publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options) })).toJSON(),
    options,
  );
const signInWith = (response, challenge) => post("passkeys/sign-in", { response, challenge, device: "check" });

const story = {
  "adds a passkey with her password": async () => {
    await page.goto(HOME);
    await page.getByLabel("Username", { exact: true }).fill("Ann");
    await field("Password").fill(PASSWORD);
    expect((await button("Sign in with a passkey").count()) === 0, "a button that nobody can use");
    await button("Sign in").click();
    await inside();
    await opens("settings/account");
    await button("Add a passkey").click();
    await passwordIs(PASSWORD);
    await page.getByText(/^Added /).waitFor();
    await page.getByLabel(/^Rename /).click();
    await field("Name").fill("Phone");
    await button("Save").click();
    await page.getByLabel("Remove Phone").waitFor();
    await picture("account");
    await button("Add a passkey").click();
    await page.getByText("This device already has one.").waitFor();
  },
  "signs in with it, also when the password has to wait": async () => {
    await touches(false);
    await signsOut();
    for (const _ of Array(6)) await post("sign-in", { name: "Ann", password: "wrong horse battery", device: "x" });
    expect((await post("sign-in", { name: "Ann", password: PASSWORD, device: "x" })).status === 429, "the password does not have to wait");
    await button("Sign in with a passkey").waitFor();
    await picture("sign-in");
    await touches(true);
    await button("Sign in with a passkey").click();
    await inside();
  },
  "shows that it is her with it, but not to add another": async () => {
    await opens("settings/account");
    await field("Username").fill("Anna");
    await button("Change username").click();
    await button("Use a passkey").waitFor();
    await picture("ask");
    await button("Use a passkey").click();
    await page.getByText("From now on you sign in as Anna.").waitFor();
    await field("Username").fill("Ann");
    await button("Change username").click();
    await page.getByText("From now on you sign in as Ann.").waitFor();
    await button("Add a passkey").click();
    await field("Your password").waitFor();
    expect((await button("Use a passkey").count()) === 0, "a passkey is enough to add another");
    await button("Cancel").click();
  },
  "is signed in by the browser's suggestion": async () => {
    const signedIn = page.waitForResponse((answer) => answer.url() === `${HOME}/api/passkeys/sign-in` && answer.ok());
    await button("Menu of Ann").click();
    await page.getByRole("menuitem", { name: "Sign out" }).click();
    await signedIn;
    await inside();
  },
  "is safe from another site of the domain, and from an answer that was used": async () => {
    const own = (await post("passkeys/ask", {})).body;
    const right = await uses(own.options);
    expect((await signInWith(right, own.challenge)).status === 200, "the control does not sign in");
    expect((await signInWith(right, own.challenge)).status === 403, "an answer works twice");
    const { options, challenge } = (await post("passkeys/ask", {})).body;
    await page.goto(APP);
    const stolen = await uses(options);
    expect(JSON.parse(atob(stolen.response.clientDataJSON.replaceAll("-", "+").replaceAll("_", "/"))).origin === APP, "that was not the app");
    await page.goto(HOME);
    await inside();
    expect((await signInWith(stolen, challenge)).status === 403, "an app can sign in with her passkey");
  },
  "can't sign in with one that is removed": async () => {
    await opens("settings/account");
    await page.getByLabel("Remove Phone").click();
    await button("Remove").click();
    await page.getByLabel("Remove Phone").waitFor({ state: "detached" });
    const { options, challenge } = (await post("passkeys/ask", {})).body;
    expect((await signInWith(await uses(options), challenge)).status === 403, "it still signs in");
    await opens("settings/history");
    await page.getByText("Ann added a passkey").first().waitFor();
    await page.getByText("Ann removed a passkey: Phone").waitFor();
  },
  "adds another": async () => {
    await opens("settings/account");
    await button("Add a passkey").click();
    await passwordIs(PASSWORD);
    await page.getByLabel(/^Rename /).click();
    await field("Name").fill("Another");
    await button("Save").click();
    await page.getByLabel("Remove Another").waitFor();
  },
};

try {
  for (const [what, happens] of Object.entries(story)) {
    const start = Date.now();
    await happens().catch((error) => {
      throw new Error(`FAIL: Ann ${what}: ${error.message}`);
    });
    console.log(`ok: Ann ${what} (${Math.round((Date.now() - start) / 1000)} s)`);
  }
} catch (error) {
  console.log(`== ${page.url()}\n${await page.locator("body").innerText({ timeout: 5000 }).catch(() => "")}`);
  throw error;
} finally {
  await browser.close();
}
