#!/usr/bin/env node
// Someone's first day with a box, in a browser: the first visit, sign in, install an app and use it, stop and start it,
// restart the box; it is all still there. Needs a box that checks/01 has been on, and leaves it with an owner and an app.
// The browser is the Chrome of the machine that the VM runs on, as on GitHub; PLAYWRIGHT is a node_modules that has
// playwright-core.
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";

const { chromium } = createRequire(join(process.env.PLAYWRIGHT, "/"))("playwright-core");
const PASSWORD = "correct horse battery";
const HOME = "http://erf.local";
const NEWS = "http://erf.local:8080";

// With what the other checks use to get to a box.
const bash = (script) =>
  execFileSync("bash", ["-euo", "pipefail", "-c", `. checks/target.sh; ${script}`], { cwd: join(import.meta.dirname, "..") }).toString();
const expect = (isTrue, what) => {
  if (!isTrue) throw new Error(what);
};
const until = async (what, isTrue) => {
  for (const end = Date.now() + 60_000; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 500))) if (await isTrue()) return;
  throw new Error(what);
};

const port = Number(bash('echo "$target_port"'));
// dev/lab-vm.sh forwards these to the dashboard and to FreshRSS.
const browser = await chromium.launch({
  channel: "chrome",
  // The name people type, so that the box sees what it sees at home.
  args: [`--host-resolver-rules=MAP erf.local:80 127.0.0.1:${port + 1}, MAP erf.local:8080 127.0.0.1:${port + 4}`],
});
const open = async () => {
  const page = await (await browser.newContext()).newPage();
  page.setDefaultTimeout(30_000);
  return page;
};
const button = (page, name) => page.getByRole("button", { name, exact: true });
const field = (page, name) => page.getByLabel(name, { exact: true });
const inside = (page) => button(page, "Menu of Ann").waitFor();
const answers = (page, url) => page.goto(url, { timeout: 5000 }).then((response) => response.ok(), () => false);

const ann = await open();
// On a computer that was never there, so that only the account can let her in.
const readsNews = async () => {
  const page = await open();
  await page.goto(NEWS);
  await field(page, "Username").fill("ann");
  await field(page, "Password").fill(PASSWORD);
  await button(page, "Login").click();
  await page.getByRole("link", { name: "Subscription management" }).first().waitFor();
};

const story = {
  "is the first one there": async () => {
    const code = bash("on_box journalctl -u erf-dashboard -o cat | grep 'Code for the first visit' | tail -n 1").match(/[0-9A-Z]{4,5}-[0-9A-Z]{4,5}/)[0];
    await until("the dashboard does not answer", () => answers(ann, HOME));
    await field(ann, "Code").fill(code);
    await ann.getByLabel("Username", { exact: true }).fill("Ann");
    await field(ann, "Password").fill(PASSWORD);
    await button(ann, "Start").click();
    await inside(ann);
  },
  "signs out, and in again": async () => {
    await button(ann, "Menu of Ann").click();
    await ann.getByRole("menuitem", { name: "Sign out" }).click();
    await field(ann, "Username").fill("ann");
    await field(ann, "Password").fill("wrong horse battery");
    await button(ann, "Sign in").click();
    await ann.getByRole("alert").getByText("The username or the password is wrong.").waitFor();
    await field(ann, "Password").fill(PASSWORD);
    await button(ann, "Sign in").click();
    await inside(ann);
  },
  "installs an app": async () => {
    await button(ann, "Add apps").click();
    await ann.getByRole("combobox").fill("freshrss");
    await ann.keyboard.press("Enter");
    await button(ann, "Install").click();
    await ann.getByRole("link", { name: "Open", exact: true }).waitFor({ timeout: 120_000 });
  },
  "uses it": async () => {
    await ann.getByRole("link", { name: "Open", exact: true }).click();
    await button(ann, "Submit").click();
    await ann.getByRole("link", { name: "Go to the next step" }).click();
    await button(ann, "Submit").click();
    await field(ann, "Username of the default user").fill("ann");
    await ann.getByLabel(/^Password/).fill(PASSWORD);
    await button(ann, "Submit").click();
    await ann.getByRole("link", { name: "Complete installation" }).click();
    await readsNews();
  },
  "stops it": async () => {
    await ann.goto(HOME);
    await ann.getByRole("link", { name: "Manage FreshRSS" }).click();
    await button(ann, "Stop").click();
    await button(ann, "Start").and(ann.locator(":enabled")).waitFor();
    expect(!(await answers(await open(), NEWS)), "it still answers");
  },
  "starts it again, with what was in it": async () => {
    await button(ann, "Start").click();
    await ann.getByRole("link", { name: "Open", exact: true }).waitFor();
    await readsNews();
  },
  "restarts the box, and all is still there": async () => {
    bash("reboot_box");
    await until("the dashboard does not answer", () => answers(ann, HOME));
    await inside(ann);
    await ann.getByRole("link", { name: "Manage FreshRSS" }).click();
    await ann.getByRole("link", { name: "Open", exact: true }).waitFor();
    await readsNews();
  },
};

const day = Date.now();
try {
  for (const [what, happens] of Object.entries(story)) {
    const start = Date.now();
    await happens().catch((error) => {
      throw new Error(`Ann ${what}: ${error.message}`);
    });
    console.log(`ok: Ann ${what} (${Math.round((Date.now() - start) / 1000)} s)`);
  }
  console.log(`PASS in ${Math.round((Date.now() - day) / 1000)} s`);
} catch (error) {
  console.log(`FAIL: ${error.message}`);
  for (const page of browser.contexts().flatMap((context) => context.pages())) console.log(`== ${page.url()}\n${await page.locator("body").innerText({ timeout: 5000 }).catch(() => "")}`);
  process.exitCode = 1;
} finally {
  await browser.close();
}
