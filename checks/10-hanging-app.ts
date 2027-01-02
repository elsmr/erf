// bun checks/10-hanging-app.ts   Apps that hang or are slow, as `GET /api/apps` tells it: the list comes quickly, and an app
// is down when it is, not before. The dashboard's server with its paths moved, no box. Needs `pnpm install`.
import assert from "node:assert/strict";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BoxInfo } from "@erf/contract/request.ts";

const dir = fs.mkdtempSync(join(tmpdir(), "erf-10-"));
for (const name of ["etc", "run/erf/requests", "lib/apply", "site"]) fs.mkdirSync(join(dir, name), { recursive: true });
const source = join(import.meta.dir, "../packages");
/** Shorter than on a box, by the same share: an app's time to answer, how long that counts, and how often it is asked. */
const LIMITS = [
  ["common/lib.ts", "timeout = 5000", "timeout = 2000"],
  ["server/api.ts", "const RECENT = 10_000;", "const RECENT = 4_000;"],
  ["server/api.ts", "last.taken > 2000 ", "last.taken > 800 "],
] as const;
for (const [name, limit] of LIMITS) assert(fs.readFileSync(join(source, name), "utf8").includes(limit), `${name} has no "${limit}"`);
const shorter = (text: string) => LIMITS.reduce((now, [, from, to]) => now.replace(from, to), text);
const isSource = (name: string) => /^(contract|common|server)\/[^/]*\.(ts|json)$|^tsconfig\.json$/.test(name);
for (const name of fs.readdirSync(source, { recursive: true, encoding: "utf8" }).filter(isSource)) {
  const text = fs.readFileSync(join(source, name), "utf8");
  fs.mkdirSync(join(dir, "packages", name, ".."), { recursive: true });
  fs.writeFileSync(join(dir, "packages", name), shorter(text).replaceAll('"/etc/erf/', `"${dir}/etc/`).replaceAll('"/run/', `"${dir}/run/`).replaceAll('"/var/lib/erf/', `"${dir}/lib/`));
}
fs.symlinkSync(join(source, "server/node_modules"), join(dir, "packages/server/node_modules"));

type Mode = "works" | "slow" | "hangs" | "broken";
const modes: Record<string, Mode> = { a: "works", b: "hangs" };
const servers = Object.keys(modes).map((id) =>
  Bun.serve({
    port: 0,
    idleTimeout: 60,
    fetch: async () => {
      const mode = modes[id];
      if (mode === "slow") await Bun.sleep(1000);
      if (mode === "hangs") await Bun.sleep(60_000);
      return new Response("", { status: mode === "broken" ? 500 : 200 });
    },
  }),
);
const network = { ingress: { from: "lan" }, egress: { internet: { mode: "none", names: [] }, lan: { mode: "none", devices: [] }, apps: [] } };
const apps = Object.keys(modes).map((id, i) => [id, { name: id, port: servers[i]!.port, path: "/", enabled: true, running: true, target: "", slice: "", uid: 1, network, standard: network }]);
fs.writeFileSync(join(dir, "etc/apps.json"), JSON.stringify({ version: 1, hostName: "box", names: ["box"], apps: Object.fromEntries(apps) }));

const box = Bun.spawn(["bun", "--no-install", join(dir, "packages/server/api.ts"), "0", join(dir, "site")], {
  env: { PATH: process.env.PATH, STATE_DIRECTORY: dir, CACHE_DIRECTORY: dir, RUNTIME_DIRECTORY: dir },
  stdout: "ignore",
  stderr: "inherit",
});
process.on("exit", () => {
  box.kill();
  fs.rmSync(dir, { recursive: true });
});
for (const end = Date.now() + 60_000; !fs.existsSync(join(dir, "admin.sock")); await Bun.sleep(50)) assert(Date.now() < end, "the server does not start");

const times: number[] = [];
async function ask() {
  const start = performance.now();
  const info = (await (await fetch("http://localhost/api/apps", { unix: join(dir, "admin.sock") })).json()) as BoxInfo;
  times.push(performance.now() - start);
  const down = info.notices.flatMap((one) => (one.kind === "app-down" ? [one.app] : []));
  return { a: info.apps.a!.healthy, b: info.apps.b!.healthy, down };
}
/** What it says about an app in the next seconds, each answer once, and after how many ms the last one came. */
async function story(app: "a" | "b", seconds: number) {
  const start = performance.now();
  const said: { is: boolean | null; at: number }[] = [];
  while (performance.now() - start < seconds * 1000) {
    const is = (await ask())[app];
    if (said.at(-1)?.is !== is) said.push({ is, at: performance.now() - start });
    await Bun.sleep(200);
  }
  return { said: said.map(({ is }) => is), at: said.at(-1)!.at };
}
/** As erf-apply does when it is done with an app. */
const applied = (app: string) => {
  const status = { id: `change-${app}`, app, patch: { enabled: true, running: true }, state: "applied", time: Math.floor(Date.now() / 1000) };
  fs.writeFileSync(join(dir, "lib/apply/.tmp"), JSON.stringify(status));
  fs.renameSync(join(dir, "lib/apply/.tmp"), join(dir, `lib/apply/${status.id}.json`));
};
const isQuick = (when: string) => {
  const slowest = Math.round(Math.max(...times.splice(0)));
  // One that waits for the app takes seconds.
  assert(slowest < 1500, `${when}: the list took ${slowest} ms`);
};

const first = await ask();
isQuick("an app hangs from the start");
assert.deepEqual([first.a, first.b, first.down], [true, null, []], "not known yet");
assert.deepEqual((await story("b", 3.5)).said, [null, false]);
assert.deepEqual((await ask()).down, ["b"]);
isQuick("an app keeps hanging");

modes.a = "slow";
assert.deepEqual((await story("a", 4)).said, [true], "slow is not down");
modes.a = "hangs";
const hung = await story("a", 5);
assert.deepEqual(hung.said, [true, false]);
assert(hung.at > 1200 && hung.at < 4000, `down after ${hung.at} ms`);
isQuick("an app begins to hang");

modes.a = "broken";
await Bun.sleep(1000);
assert.equal((await ask()).a, false, "that is an answer");
modes.a = "slow";
applied("a");
assert(!(await story("a", 3)).said.includes(false), "erf-apply just found that it works");
assert.deepEqual([(await ask()).a, (await ask()).b], [true, false], "a change to one says nothing about another");
// The list only comes before 300 ms when all apps have answered.
Object.assign(modes, { a: "broken", b: "works" });
// Many times, as the question can come in the same millisecond as the change.
for (let i = 0; i < 50; i++) {
  applied("a");
  const { a } = await ask();
  if (times.at(-1)! < 300) assert.equal(a, false, "down at once");
}
isQuick("changes");
console.log("ok");
process.exit();
