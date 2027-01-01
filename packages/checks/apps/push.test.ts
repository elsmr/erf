// Someone runs their own code on the box, with `erf app push` on their own computer: a new app, a change, one that breaks its data
// and crashes, and a restart. Needs a box that checks/01 just was on, on this machine, and Docker here.
import { expect, setDefaultTimeout, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { boxPort, onBox, restart, until } from "../box.ts";
import { agrees } from "./begin.ts";

setDefaultTimeout(600_000);
const ROOT = join(import.meta.dirname, "../../..");
const work = fs.mkdtempSync(join(tmpdir(), "erf-check-push-"));
process.on("exit", () => fs.rmSync(work, { recursive: true, force: true }));
const [fleet, project] = [join(work, "fleet"), join(work, "hello")];
const [ssh, page] = [await boxPort(0), await boxPort(4)];

const env = { ...process.env, ERF_FLEET: fleet, GIT_CONFIG_GLOBAL: join(work, "gitconfig") };
async function run(command: string[], cwd: string) {
  const child = Bun.spawn(command, { cwd, env, stdout: "pipe", stderr: "pipe" });
  const [out, errors, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  return { code, said: `${out}${errors}` };
}
async function must(...command: string[]) {
  const { code, said } = await run(command, fleet);
  if (code !== 0) throw new Error(`${command.join(" ")}: ${said}`);
  return said;
}
const erf = (args: string[], cwd = project) => run([process.execPath, join(ROOT, "packages/cli/erf.ts"), ...args, "--target", `127.0.0.1:${ssh}`], cwd);
const push = async (...more: string[]) => {
  const { code, said } = await erf(["app", "push", "erf", ...more]);
  if (code !== 0) throw new Error(said);
  return said;
};

// The fleet of whoever has this box.
fs.writeFileSync(env.GIT_CONFIG_GLOBAL, "[user]\nname = test\nemail = test@localhost\n[init]\ndefaultBranch = master\n");
fs.cpSync(join(ROOT, "templates/fleet"), fleet, { recursive: true });
fs.mkdirSync(join(fleet, "boxes/erf"), { recursive: true });
const [pulled, files] = (await onBox("cd /etc/nixos; git rev-parse HEAD; git archive HEAD | base64 -w0")).split("\n") as [string, string];
fs.writeFileSync(join(work, "box.tar"), Buffer.from(files, "base64"));
await must("tar", "-xf", join(work, "box.tar"), "-C", join(fleet, "boxes/erf"));
fs.writeFileSync(join(fleet, "boxes/erf/.pulled"), `${pulled}\n`);
const [type, key] = (await must("ssh-keyscan", "-t", "ed25519", "-p", String(ssh), "127.0.0.1")).split("\n").find((line) => line.includes(" ssh-ed25519 "))!.split(" ").slice(1);
fs.writeFileSync(join(fleet, "known_hosts"), `erf.local ${type} ${key}\n`);
await must("git", "init", "-q");
await must("git", "add", "-A");
await must("git", "commit", "-qm", "a box");

fs.cpSync(join(import.meta.dirname, "hello"), project, { recursive: true });
fs.writeFileSync(join(project, ".env"), "SECRET=stays here");
const code = fs.readFileSync(join(project, "hello.py"), "utf8");
const change = (from: string, to: string) => fs.writeFileSync(join(project, "hello.py"), code.replace(from, () => to));

/** From this computer, not from the box. */
async function visit() {
  const [, text, visits] = /^(.*) Visit (\d+)\n$/.exec(await (await fetch(`http://127.0.0.1:${page}/`)).text())!;
  return { text, visits: Number(visits) };
}
const images = () => onBox("d hello image ls --format '{{.Repository}}:{{.Tag}}'");

test("a folder that can't be an app is refused, before anything happens", async () => {
  const head = await onBox("git -C /etc/nixos rev-parse HEAD");
  const empty = join(work, "empty");
  const jackett = join(work, "Jackett");
  fs.mkdirSync(empty);
  fs.cpSync(project, jackett, { recursive: true });
  expect(await erf(["app", "push", "erf"], empty)).toMatchObject({ code: 1, said: expect.stringContaining("there is no Dockerfile") });
  expect(await erf(["app", "push", "erf"], jackett)).toMatchObject({ code: 1, said: expect.stringContaining("an app of the catalog") });
  expect(await onBox("git -C /etc/nixos rev-parse HEAD")).toBe(head);
});

test("a project with only a Dockerfile runs on the box, at the address that it says", async () => {
  expect(await push()).toContain("hello runs on erf: http://erf.local:8080");
  expect((await visit()).text).toBe("Hello, world!");
  // More than the box itself asks for in the rest of this.
  for (const _ of Array(300)) await visit();
  await agrees();
});

test("a command in the app, from this computer: what it prints and ends with is as it is", async () => {
  const shell = (...command: string[]) => run([process.execPath, join(ROOT, "packages/cli/erf.ts"), "--target", `127.0.0.1:${ssh}`, "erf", "apps", "shell", "hello", "--", ...command], project);
  expect(await shell("sh", "-c", 'echo "$0  $HOME"; ls /hello.py; exit 7', "a b")).toEqual({ code: 7, said: "a b  /root\n/hello.py\n" });
  // What erf itself ends with when the box doesn't know a command: it would do this one again.
  expect(await shell("sh", "-c", "echo once; exit 99")).toEqual({ code: 99, said: "once\n" });
  expect(await run([process.execPath, join(ROOT, "packages/cli/erf.ts"), "--target", `127.0.0.1:${ssh}`, "erf", "apps", "shel"], project)).toMatchObject({ code: 2, said: expect.stringContaining("Did you mean erf apps shell?") });
  // For ssh that is a connection that broke off.
  expect(await shell("sh", "-c", "exit 255")).toEqual({ code: 254, said: "" });
});

test("only what the box needs of the project goes along, and erf pull brings that to the fleet", async () => {
  expect(await onBox("git -C /etc/nixos ls-files apps/hello")).toBe("apps/hello/app.toml\napps/hello/compose.yml");
  expect(await erf(["pull", "erf"])).toMatchObject({ code: 0 });
  expect(fs.readdirSync(join(fleet, "boxes/erf/apps/hello")).toSorted()).toEqual(["app.toml", "compose.yml"]);
});

test("pushed again after a change: the new text, and the count goes on", async () => {
  const before = await visit();
  const old = await images();
  change("Hello, world!", "Hello again!");
  await push();
  const after = await visit();
  expect(after.text).toBe("Hello again!");
  expect(after.visits).toBeGreaterThan(before.visits);
  expect((await images()).split("\n"), "the old one is gone").toEqual([expect.not.stringContaining(old)]);
  await agrees();
});

test("the same once more, on a box that lost the image, as one that was restored: it answers again", async () => {
  const before = await visit();
  await onBox("systemctl stop erf-app-hello.service; d hello rm -f $(d hello ps -aq) > /dev/null; d hello image prune -af > /dev/null");
  expect(await images(), "control").toBe("");
  await push();
  const after = await visit();
  expect(after.text).toBe("Hello again!");
  expect(after.visits).toBeGreaterThan(before.visits);
});

test("one that asks for the internet: only when someone agrees, and that once", async () => {
  fs.writeFileSync(join(project, "app.toml"), 'manifestVersion = 2\nname = "hello"\nports.web.port = 8080\negress.internet.mode = "open"\n');
  const head = await onBox("git -C /etc/nixos rev-parse HEAD");
  // There is no terminal here.
  expect(await erf(["app", "push", "erf"])).toMatchObject({ code: 2, said: expect.stringContaining("hello also asks for:\n- Internet: everything\n") });
  expect(await onBox("git -C /etc/nixos rev-parse HEAD")).toBe(head);
  expect(await push("--yes")).toContain("- Internet: everything");
  expect(await onBox("jq -r .apps.hello.network.egress.internet.mode /etc/erf/apps.json")).toBe("open");
  expect(await push(), "nothing new").not.toContain("asks for");
});

test("one that spoils its data and crashes is undone, and says why", async () => {
  const before = await visit();
  change("HTTPServer((", 'VISITS.write_text("0")\nraise SystemExit("no such luck")\nHTTPServer((');
  const { code, said } = await erf(["app", "push", "erf"]);
  expect(code).toBe(1);
  expect(said).toContain("no such luck");
  expect(said).toContain("keeps crashing. The one before is back, with its data");
  const after = await until("the one before answers", visit);
  expect(after.text).toBe("Hello again!");
  expect(after.visits).toBeGreaterThan(before.visits);
  await agrees();
  expect(await onBox("git -C /etc/nixos log -1 --format=%s")).toBe('Revert "box: app hello"');
});

test("it is still there after a restart of the box", async () => {
  const before = await visit();
  await restart();
  const after = await until("it answers", visit);
  expect(after.text).toBe("Hello again!");
  expect(after.visits).toBeGreaterThan(before.visits);
});
