// bun checks/238-steady.ts ["#/usage" ...]   Whether pages keep everything in its place while they load. Opens them on the made-up box
// that takes its time (mock=slow), and lists what the browser says that moved: what Lighthouse adds up as CLS, but also below the
// fold. Needs `pnpm install` and Chrome; without Chrome, CHANNEL=chromium.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBrowser } from "@erf/checks/browser.ts";
import { handle, waitOf } from "@erf/dashboard/mock/api.ts";

const packages = join(import.meta.dirname, "../packages");
process.env.PLAYWRIGHT ??= join(packages, "checks/node_modules");

const SIZES = { wide: 1280, phone: 390 };
/** All of a page is in sight, so all of it counts. */
const HEIGHT = 2600;
const settings = (id: string, parts: string[]) => parts.map((part) => `#/apps/${id}/settings/${part}`);
/** Side by side, so that it doesn't take long. */
const WALKS = [
  ["#/", "#/usage", "#/usage/disk/other-apps", "#/usage/graph/memory/day", "#/usage/graph/received/week", "#/apps/immich", "#/apps/immich/log", "#/apps/immich/access", "#/apps/immich/settings", ...settings("immich", ["network", "folders", "backup"])],
  // One with an account, one with only a password, one that is stopped, and one that is not installed.
  ["#/apps/jellyfin", "#/apps/jackett", "#/apps/skoop", "#/apps/navidrome", "#/apps/immich/space", "#/apps/immich/space/disk/other-apps", ...settings("immich", ["icon", "about", "internet", "lan", "folders/library"]), ...settings("skoop", ["variables", "folders", "folders/media%2FArjan%20films"]), "#/settings/drives", "#/settings/drives/6FFF-B652", "#/settings/folders", "#/settings/folders/f1l2m3s4", "#/settings/folders/add", ...settings("paperless", ["inputs"]), ...settings("homeassistant", ["devices"])],
];

const dir = mkdtempSync(join(tmpdir(), "erf-238-"));
process.on("exit", () => rmSync(dir, { recursive: true }));
// As the box serves it, not the many files of `pnpm dev`.
execFileSync("node_modules/.bin/vite", ["build", "--outDir", dir, "--emptyOutDir", "--logLevel", "warn"], { cwd: join(packages, "dashboard"), stdio: "inherit" });

/** By walk: what was asked since it is on this page, and whether that is answered. */
const asked = new Map<string, Map<string, boolean>>();
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  idleTimeout: 0,
  async fetch({ method, url, headers }) {
    const { pathname, search } = new URL(url);
    const [path, referer] = [pathname + search, headers.get("referer") ?? ""];
    const answers = asked.get(referer);
    if (answers && !answers.has(path)) answers.set(path, false);
    await Bun.sleep(waitOf(path, referer));
    if (answers) answers.set(path, true);
    const answer = handle(method, path, referer);
    if (answer) return answer;
    const file = Bun.file(join(dir, pathname === "/" ? "index.html" : pathname));
    return (await file.exists()) ? new Response(file) : new Response(null, { status: 404 });
  },
});

/** Until everything had its answer, and nothing more is asked because of that. */
async function loaded(walk: string) {
  for (let quiet = 0; quiet < 6; await Bun.sleep(100)) quiet = [...asked.get(walk)!.values()].every(Boolean) ? quiet + 1 : 0;
}

type Shift = { value: number; moved: string[] };
const watch = () => {
  const shifts: Shift[] = ((window as any).shifts = []);
  const nameOf = (node: Node | null) => `${node?.nodeName.toLowerCase()} “${node?.textContent?.trim().slice(0, 40)}”`;
  new PerformanceObserver((list) => {
    for (const { value, sources } of list.getEntries() as any[]) {
      shifts.push({ value, moved: sources.map(({ node, previousRect: a, currentRect: b }: any) => `${nameOf(node)} from ${Math.round(a.x)},${Math.round(a.y)} to ${Math.round(b.x)},${Math.round(b.y)}`) });
    }
  }).observe({ type: "layout-shift", buffered: true });
};
type Page = Awaited<ReturnType<Awaited<ReturnType<typeof openBrowser>>["newPage"]>>;
const shiftsOf = (tab: Page): Promise<Shift[]> => tab.evaluate(() => (window as any).shifts.splice(0));

const browser = await openBrowser({});
let isSteady = true;
const say = (what: string, shifts: Shift[]) => {
  isSteady &&= shifts.length === 0;
  console.log([`${shifts.reduce((sum, { value }) => sum + value, 0).toFixed(4)} ${what}`, ...shifts.flatMap(({ moved }) => moved)].join("\n         "));
};

/** The first page is opened at once, the others from Home, where nothing of them is known yet. */
async function walk(pages: string[], size: keyof typeof SIZES, index: number) {
  const [first = "", ...others] = pages;
  const url = `http://127.0.0.1:${server.port}/?mock=slow.${size}${index}`;
  const tab = await (await browser.newContext({ viewport: { width: SIZES[size], height: HEIGHT } })).newPage();
  await tab.addInitScript(watch);
  asked.set(url, new Map());
  await tab.goto(url + first);
  await loaded(url);
  say(`${size} ${first}, opened first`, await shiftsOf(tab));
  for (const [i, page] of others.entries()) {
    await tab.evaluate(() => void (location.hash = "#/"));
    await loaded(url);
    const atHome = await shiftsOf(tab);
    if (atHome.length > 0) say(`${size} ${pages[i]}, back to Home`, atHome);
    asked.set(url, new Map());
    await tab.evaluate((hash) => void (location.hash = hash), page);
    await loaded(url);
    say(`${size} ${page}`, await shiftsOf(tab));
  }
}

/** The address changes a moment before the browser says so; on a busy machine, something new for the page can come in between. */
async function slowBrowser(from: string) {
  const url = `http://127.0.0.1:${server.port}/?mock=fine.late`;
  const tab = await (await browser.newContext({ viewport: { width: SIZES.phone, height: HEIGHT } })).newPage();
  await tab.addInitScript(watch);
  // Longer than the second in which the made-up box always has new numbers.
  await tab.addInitScript(() =>
    window.addEventListener("hashchange", (event) => {
      if (!event.isTrusted) return;
      event.stopImmediatePropagation();
      setTimeout(() => window.dispatchEvent(new HashChangeEvent("hashchange")), 1500);
    }),
  );
  asked.set(url, new Map());
  await tab.goto(url + from);
  await loaded(url);
  await shiftsOf(tab);
  await tab.evaluate(() => void (location.hash = "#/"));
  await tab.waitForSelector("[data-app]");
  await loaded(url);
  say(`phone ${from}, back to Home in a slow browser`, await shiftsOf(tab));
}
const wanted = process.argv.slice(2);
/** All tabs are open at once, as a page mostly waits for its answers. */
const PAGES_PER_TAB = 6;
const inTabs = ([first = "", ...others]: string[]) =>
  Array.from({ length: Math.ceil(others.length / PAGES_PER_TAB) }, (_, i) => [first, ...others.slice(i * PAGES_PER_TAB, (i + 1) * PAGES_PER_TAB)]);
const walks = (wanted.length > 0 ? [["#/", ...wanted]] : WALKS).flatMap(inTabs);
await Promise.all((["wide", "phone"] as const).flatMap((size) => walks.map((pages, index) => walk(pages, size, index))));
await slowBrowser("#/apps/immich/space");
await browser.close();
if (!isSteady) throw new Error("what is listed above moved while a page loaded");
console.log("PASS");
process.exit();
