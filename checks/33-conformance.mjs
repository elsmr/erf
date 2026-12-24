// Goes through the plans of the conformance suite, and is the person in front of the browser. 33-conformance.sh starts the
// suite and this.
import * as fs from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const { chromium } = createRequire(join(process.env.PLAYWRIGHT, "/"))("playwright-core");
const SUITE = "https://localhost.emobix.co.uk:8443";
const BOX = "https://box.test:9443";
const OUT = process.env.OUT;
const STATIC = { server_metadata: "discovery", client_registration: "static_client" };
const PLANS = {
  "oidcc-config-certification-test-plan": undefined,
  "oidcc-basic-certification-test-plan": STATIC,
  "oidcc-rp-initiated-logout-certification-test-plan": { client_registration: "static_client", response_type: "code" },
  "oidcc-backchannel-rp-initiated-logout-certification-test-plan": { client_registration: "static_client", response_type: "code" },
};
const client = (id) => ({ client_id: id, client_secret: "the secret of the suite, a long one" });
const CONFIG = {
  alias: "erf",
  description: "erf",
  server: { discoveryUrl: `${BOX}/auth/.well-known/openid-configuration` },
  client: client("one"),
  client2: client("two"),
  client_secret_post: client("post"),
};

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
async function api(method, path, query = {}, body) {
  const url = `${SUITE}/api/${path}?${new URLSearchParams(Object.entries(query).filter(([, value]) => value !== undefined))}`;
  const answer = await fetch(url, { method, body, headers: body === undefined ? {} : { "content-type": body.startsWith("data:") ? "text/plain" : "application/json" } });
  if (!answer.ok) throw new Error(`${method} ${path}: ${answer.status} ${(await answer.text()).slice(0, 300)}`);
  const text = await answer.text();
  return text ? JSON.parse(text) : undefined;
}

/** Signs in and confirms, as asked, until the browser is back at the suite or stays where it is. Returns the last form it saw. */
async function visit(page, url) {
  await page.goto(url, { waitUntil: "load" }).catch(() => {});
  let form;
  for (let quiet = 0; quiet < 6; ) {
    await sleep(500);
    if (page.url().startsWith(SUITE)) {
      await page.waitForLoadState("networkidle").catch(() => {});
      return form;
    }
    const password = page.getByLabel("Password", { exact: true });
    // Whether to sign out, or to connect the app.
    const confirm = page.getByRole("button", { name: /^(Confirm logout|Connect)$/ });
    if (await password.isVisible().catch(() => false)) {
      form = await page.screenshot({ type: "png" });
      await page.getByLabel("Your name", { exact: true }).fill("Ann Smith");
      await password.fill("correct horse battery");
      await page.getByRole("button", { name: "Sign in" }).click();
      quiet = 0;
      await sleep(1000);
    } else if (await confirm.isVisible().catch(() => false)) {
      await confirm.click();
      quiet = 0;
    } else quiet++;
  }
  return form;
}

async function runTest(browser, plan, { testModule, variant }) {
  const { id } = await api("POST", "runner", { test: testModule, plan, variant: variant && JSON.stringify(variant) });
  const page = await (await browser.newContext({ ignoreHTTPSErrors: true })).newPage();
  let form;
  const end = Date.now() + 120_000;
  let info = await api("GET", `info/${id}`);
  while (!["FINISHED", "INTERRUPTED"].includes(info.status) && Date.now() < end) {
    if (info.status === "CONFIGURED") await api("POST", `runner/${id}`);
    const { urls = [] } = info.status === "WAITING" ? ((await api("GET", `runner/browser/${id}`).catch(() => ({}))) ?? {}) : {};
    const next = urls[0];
    if (next) {
      await api("POST", `runner/browser/${id}/visit`, { url: next });
      form = await visit(page, next);
    } else if (info.status === "WAITING") {
      // It wants to see what the person saw.
      const wanted = (await api("GET", `log/${id}`)).filter((entry) => entry.upload && !entry.img);
      for (const { upload } of wanted) {
        const image = (page.url().startsWith(SUITE) && form) || (await page.screenshot({ type: "png" }));
        fs.writeFileSync(join(OUT, `${testModule}-${upload}.png`), image);
        await api("POST", `log/${id}/images/${upload}`, {}, `data:image/png;base64,${image.toString("base64")}`);
      }
    }
    await sleep(700);
    info = await api("GET", `info/${id}`);
  }
  const log = await api("GET", `log/${id}`);
  fs.writeFileSync(join(OUT, `${testModule}.json`), JSON.stringify(log, null, 1));
  await page.context().close();
  const result = info.status === "FINISHED" ? info.result : `${info.status} ${info.result ?? ""}`;
  const notes = log.filter((entry) => ["FAILURE", "WARNING"].includes(entry.result)).map((entry) => `${entry.result} ${entry.src}: ${entry.msg}${entry.requirements ? ` [${entry.requirements.join(", ")}]` : ""}`);
  return { test: testModule, result, notes };
}

const browser = await chromium.launch({ args: ["--host-resolver-rules=MAP box.test 127.0.0.1, MAP localhost.emobix.co.uk 127.0.0.1"] });
const all = [];
for (const [planName, variant] of Object.entries(PLANS)) {
  if (process.argv[2] && !planName.includes(process.argv[2])) continue;
  const config = planName.includes("backchannel") ? { ...CONFIG, client: client("told") } : CONFIG;
  const plan = await api("POST", "plan", { planName, variant: variant && JSON.stringify(variant) }, JSON.stringify(config));
  console.log(`\n${planName}: ${plan.modules.length} tests`);
  for (const module of plan.modules) {
    const done = await runTest(browser, plan.id, module).catch((error) => ({ test: module.testModule, result: "BROKEN", notes: [error.message] }));
    all.push({ plan: planName, ...done });
    console.log(`${done.result.padEnd(9)} ${done.test}${done.notes.map((note) => `\n            ${note.slice(0, 260)}`).join("")}`);
  }
}
await browser.close();
fs.writeFileSync(join(OUT, "results.json"), JSON.stringify(all, null, 1));
const count = Object.entries(Object.groupBy(all, ({ result }) => result)).map(([result, some]) => `${some.length} ${result}`).join(", ");
console.log(`\n${count}\nLogs and pictures: ${OUT}`);
// REVIEW: passed, but someone has to look at the picture. SKIPPED: about something the box says it doesn't have.
if (all.some(({ result }) => !["PASSED", "WARNING", "REVIEW", "SKIPPED"].includes(result))) process.exitCode = 1;
