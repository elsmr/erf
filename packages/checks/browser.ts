// The Chrome of the machine that the VM runs on, as on GitHub. PLAYWRIGHT is a node_modules that has playwright-core;
// CHANNEL=chromium takes the browser that Playwright brings, for a machine without Chrome.
import { createRequire } from "node:module";
import { join } from "node:path";
import type { Browser, Page } from "playwright-core";

/** `ports`: of the box, by which it is at http://erf.local, the name people type: so the box sees what it sees at home. */
export async function openBrowser(ports: Record<number, number>): Promise<Browser> {
  const { chromium } = createRequire(join(process.env.PLAYWRIGHT!, "/"))("playwright-core") as typeof import("playwright-core");
  const rules = Object.entries(ports).map(([there, here]) => `MAP erf.local:${there} 127.0.0.1:${here}`);
  return chromium.launch({ channel: process.env.CHANNEL ?? "chrome", args: [`--host-resolver-rules=${rules.join(", ")}`] });
}

export const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
export const field = (page: Page, name: string) => page.getByLabel(name, { exact: true });

/** What the pages looked like at each step, and what they say now. */
export async function keepTrace(browser: Browser, directory: string) {
  for (const [index, context] of browser.contexts().entries()) {
    for (const page of context.pages()) console.log(`== ${page.url()}\n${await page.locator("body").innerText({ timeout: 5000 }).catch(() => "")}`);
    await context.tracing.stop({ path: join(directory, `trace-${index}.zip`) });
  }
}
