// What people give an app in its environment: in the dashboard, with `erf` and in state.json, undone when the app doesn't work with
// it, and still there after an update, a restart and a restore. And that a secret one is nowhere else. Needs a box that checks/01
// just was on.
import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AppDetail, VariableValues } from "@erf/contract/request.ts";
import { boxPort, onBox, putFile, restart, until } from "../box.ts";
import { button, field, openBrowser } from "../browser.ts";
import { claims, PASSWORD, visitor } from "../person.ts";
import { choosesPlace } from "../stories/place.ts";
import { agrees, answers, CATALOG } from "./begin.ts";

setDefaultTimeout(400_000);
const PORT = 9975;
const BUSYBOX = await onBox("image busybox");
const putApp = async (id: string, port: number, version: string, services: string, settings = "") => {
  await putFile(`${CATALOG}/${id}/app.toml`, `manifestVersion = 2\nversion = "${version}"\nuid = ${40_000 + port}\nname = "${id}"\nstartTimeout = 60\nports.web.port = ${port}\n${settings}`);
  await putFile(`${CATALOG}/${id}/compose.yml`, `name: ${id}\nservices:\n${services}`);
};
/** `first`: a part that only runs at the start. */
const putTaker = (version: string, { first = true } = {}) =>
  putApp("taker", PORT, version, `  web:
    image: ${BUSYBOX}
    restart: unless-stopped
    stop_grace_period: 1s
    ports: ["${PORT}:${PORT}"]
    volumes: ["./data:/data"]
    environment: { LEVEL: "info", PASS: "\${PASS}", URL: "\${APP_URL}", COST: "$$5", RELEASE: "${version}" }
    command: ["sh", "-c", 'case "$$MODE" in bad*) exit 1;; esac; exec httpd -f -p ${PORT} -h /etc']
    healthcheck: { test: ["CMD", "nc", "-z", "127.0.0.1", "${PORT}"], interval: 2s }
${first ? `    depends_on: { first: { condition: service_completed_successfully } }
  first:
    image: ${BUSYBOX}
    environment: { LEVEL: "info" }
    command: ["true"]` : ""}`, 'secrets.PASS = "${password:32}"');
const updatesBox = () => onBox("settled; nix flake update erf --flake /etc/nixos 2> /dev/null; switch");
await putTaker("1.0-1");
await putApp("nosy", 9976, "1.0-1", `  web: { image: "${BUSYBOX}", command: ["httpd", "-f", "-p", "9976", "-h", "/etc"], ports: ["9976:9976"] }`);
await updatesBox();

// The box makes it up: what goes there in a script is in its journal. In every secret value.
const MARKER = await onBox("mkdir -m 700 /tmp/check; printf %s zebra$RANDOM$RANDOM$RANDOM > /tmp/check/marker; cat /tmp/check/marker");
await onBox(`systemd-run -q --unit=check-watch -E PATH="$PATH" bash -c 'while :; do grep -lsaF -f /tmp/check/marker /proc/[0-9]*/cmdline >> /tmp/check/seen; done'
  sh -c "sleep 2; :" $(cat /tmp/check/marker) & wait $!; echo /proc/$!/cmdline > /tmp/check/control; [ -s /tmp/check/seen ] || fail "control: it does not see a process"; : > /tmp/check/seen; date +%s > /tmp/check/since`);

const ann = await claims("Ann");
const browser = await openBrowser({ 80: await boxPort(1) });
afterAll(() => browser.close());

const detail = () => ann.sees("apps/taker") as Promise<AppDetail>;
const variable = async (key: string) => (await detail()).variables!.find(({ part, name }) => `${part}/${name}` === key);
const inState = async () => JSON.parse(await onBox("jq -c '.apps.taker.variables // {}' /etc/nixos/state.json"));
const inApp = (name: string) => onBox(`in_app taker printenv ${name} || echo "(none)"`);
const started = () => onBox("d taker inspect -f '{{.State.StartedAt}}' taker-web-1");
/** As root writes it in the file. */
const isUp = () => until("it works", () => onBox(`systemctl is-active -q erf-app-taker && curl -sf -o /dev/null localhost:${PORT}/hostname && echo yes || true`), 90);
async function sets(variables: VariableValues, more = {}) {
  await ann.confirms();
  await ann.does("apps/taker/variables", { variables, ...more });
  return (await ann.app("taker", 400)).failure;
}
const HARD = `${MARKER} "q" 'a' \\ \\n $HOME \${PASS} $(id) \`id\` #%n é =`;

test("Ann sees which there are, and of which parts", async () => {
  await ann.installs("taker");
  await ann.installs("nosy");
  const { parts, variables } = await detail();
  expect(parts.map(({ name, startsOnly }) => [name, startsOnly])).toEqual([["first", true], ["web", undefined]]);
  expect(variables).toContainEqual({ part: "web", name: "LEVEL", own: "info" });
  expect(variables).toContainEqual({ part: "web", name: "PASS", own: { from: "made" } });
  expect(variables).toContainEqual({ part: "web", name: "URL", own: { from: "box" } });
  expect(variables).toContainEqual({ part: "web", name: "COST", own: "$5" });
});

test("she sets some at once, secret unless she says otherwise, and the app has them to the letter", async () => {
  const plain = HARD.replace(MARKER, "plain");
  expect(await sets({ "web/KEY": { value: HARD }, "web/LEVEL": { value: plain, secret: false }, "web/PATH_TO": { value: "", secret: false } })).toBeNull();
  await isUp();
  expect(await inApp("KEY")).toBe(HARD);
  expect(await inApp("LEVEL")).toBe(plain);
  expect(await inState()).toEqual({ "web/KEY": { secret: true }, "web/LEVEL": plain, "web/PATH_TO": "" });
  expect(await variable("web/KEY")).toEqual({ part: "web", name: "KEY", value: { secret: true } });
  expect(await variable("web/LEVEL")).toEqual({ part: "web", name: "LEVEL", value: plain, own: "info" });
  expect(await variable("first/LEVEL"), "the other part").toEqual({ part: "first", name: "LEVEL", own: "info" });
  await agrees();
});

test("another value for a secret one restarts it too", async () => {
  const before = await started();
  expect(await sets({ "web/KEY": { value: `second ${MARKER}` } })).toBeNull();
  await isUp();
  expect(await inApp("KEY")).toBe(`second ${MARKER}`);
  expect(await started()).not.toBe(before);
});

test("what can't be is refused, as is everyone who may not", async () => {
  await ann.confirms();
  const wrong = [{}, { KEY: { value: "x" } }, { "gone/KEY": { value: "x" } }, { "web/A B": { value: "x" } }, { "web/A": { value: "a\nb" } }, { "web/A": { value: " x" } }, { "web/A": { value: "" } }, { "web/A": "x" }, { "web/A": { value: "x".repeat(2001) } }, { "web/A": { value: 5 } }];
  for (const variables of wrong) expect((await ann.ask("apps/taker/variables", { variables })).status, JSON.stringify(variables).slice(0, 60)).toBe(400);
  expect(await ann.ask("apps/taker/variables", { variables: { "web/A": { value: "x" } } }, { proof: false })).toMatchObject({ status: 403, body: { code: "password-needed" } });
  const { code } = JSON.parse(await onBox(`curl -sf --unix-socket /run/erf-dashboard/admin.sock -H "Content-Type: application/json" -d '{"name":"Ben"}' localhost/api/people/add`));
  const ben = visitor();
  await ben.does("codes/use", { code, password: PASSWORD, device: "phone" });
  await ben.confirms();
  expect((await ben.ask("apps/taker/variables", { variables: { "web/A": { value: "x" } } })).status).toBe(403);
  expect((await ben.ask("apps/taker")).status).toBe(403);
});

test("what the box fills in itself only changes once she confirms it, and comes back", async () => {
  const made = await inApp("PASS");
  await ann.confirms();
  for (const key of ["web/PASS", "web/URL"]) expect(await ann.ask("apps/taker/variables", { variables: { [key]: { value: "x" } } })).toMatchObject({ status: 409, body: { code: "of-box" } });
  expect(await sets({ "web/PASS": { value: `own ${MARKER}` } }, { confirmed: true })).toBeNull();
  await isUp();
  expect(await inApp("PASS")).toBe(`own ${MARKER}`);
  expect(await sets({ "web/PASS": null }, { confirmed: true })).toBeNull();
  await isUp();
  expect(await inApp("PASS")).toBe(made);
});

test("one that breaks the app is undone, with the others of that change", async () => {
  const before = await inState();
  const failure = await sets({ "web/MODE": { value: `bad ${MARKER}` }, "web/KEY": { value: `third ${MARKER}` }, "web/LEVEL": { value: "other", secret: false } });
  expect(failure).toMatchObject({ action: "variables", reverted: true });
  await isUp();
  expect(await inState()).toEqual(before);
  expect([await inApp("MODE"), await inApp("KEY")]).toEqual(["(none)", `second ${MARKER}`]);
  await agrees();
});

test("also when erf-apply is cut off halfway", async () => {
  const before = await inState();
  await ann.confirms();
  await ann.does("apps/taker/variables", { variables: { "web/MODE": { value: `bad ${MARKER}` } } });
  await until("it is at it", async () => (await inState())["web/MODE"] !== undefined, 60);
  await onBox("systemctl kill -s KILL erf-apply; systemctl reset-failed erf-apply; systemctl start --no-block erf-apply");
  expect((await ann.app("taker")).failure).toMatchObject({ reverted: true });
  await isUp();
  expect(await inState()).toEqual(before);
  expect(await inApp("KEY")).toBe(`second ${MARKER}`);
  await agrees();
});

test("with erf, from a pipe", async () => {
  const says = (command: string) => onBox(`${command} 2>&1 || true`);
  expect(await says("echo x | erf apps variables taker --set LEVEL")).toContain("so say for which: --part <part>. Its parts are:\n  web  ");
  expect(await says("echo x | erf apps variables taker --set LEVEL --part worker")).toContain("has no part worker");
  expect(await says("echo x | erf apps variables taker --set PASS --part web")).toContain("To go on, add --yes");
  expect(await says("echo debug | erf apps variables taker --set LEVEL --part web --visible")).toContain("LEVEL=debug\n      taker came with: info");
  expect(await inApp("LEVEL")).toBe("debug");
  const said = await says("printf 'KEY=fourth %s\\nMORE=%s\\n' $(cat /tmp/check/marker) $(cat /tmp/check/marker) | erf apps variables taker --set-all --part web");
  expect(said).toContain("KEY=(secret)");
  expect(said).not.toContain(MARKER);
  expect([await inApp("KEY"), await inApp("MORE")]).toEqual([`fourth ${MARKER}`, MARKER]);
  await says("erf apps variables taker --clear MORE --part web");
  expect(await inApp("MORE")).toBe("(none)");
  expect(JSON.parse(await onBox("erf apps variables taker --json"))).toEqual((await detail()).variables!);
});

test("with erf on her own computer", async () => {
  const [fleet, port] = [fs.mkdtempSync(join(tmpdir(), "erf-check-variables-")), await boxPort(0)];
  try {
    const key = /ssh-ed25519 \S+/.exec(await Bun.$`ssh-keyscan -t ed25519 -p ${port} 127.0.0.1`.quiet().text())![0];
    fs.mkdirSync(join(fleet, "boxes/erf"), { recursive: true });
    fs.writeFileSync(join(fleet, "boxes/erf/host.nix"), "{ }\n");
    fs.writeFileSync(join(fleet, "known_hosts"), `erf.local ${key}\n`);
    const erf = async (args: string[], input: string) => {
      const command = [process.execPath, join(import.meta.dirname, "../../cli/erf.ts"), "--target", `127.0.0.1:${port}`, "erf", "apps", "variables", ...args];
      const child = Bun.spawn(command, { cwd: fleet, env: { ...process.env, ERF_FLEET: fleet }, stdin: new Blob([input]), stdout: "pipe", stderr: "pipe" });
      return (await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()])).join("");
    };
    expect(await erf(["taker", "--set", "AWAY", "--part", "web", "--visible"], "a $b 'c'\n")).toContain("AWAY=a $b 'c'");
    expect(await inApp("AWAY")).toBe("a $b 'c'");
    expect(await erf(["taker", "--set", "AWAY", "--part", "web", "--visible"], "")).toContain("Nothing came in");
    await erf(["taker", "--clear", "AWAY", "--part", "web"], "");
    expect(await inApp("AWAY")).toBe("(none)");
  } finally {
    fs.rmSync(fleet, { recursive: true });
  }
});

test("in a browser", async () => {
  const page = await (await browser.newContext()).newPage();
  page.setDefaultTimeout(60_000);
  await page.goto("http://erf.local");
  await field(page, "Username").fill("ann");
  await field(page, "Password").fill(PASSWORD);
  await button(page, "Sign in").click();
  await button(page, "Menu of Ann").waitFor();
  await page.goto("http://erf.local/#/apps/taker/settings/variables");
  await page.getByText("taker came with: info").waitFor();
  await button(page, "Add a variable").click();
  await field(page, "Name").fill("SEEN");
  await field(page, "Value").fill("yes");
  await page.getByRole("switch").uncheck();
  expect(await button(page, "Save").isDisabled(), "no part chosen").toBe(true);
  expect(await page.getByRole("radio").evaluateAll((all) => all.map((one) => one.closest("label")!.textContent!.slice(0, 3)))).toEqual(["web", "fir"]);
  await page.getByRole("radio").first().check();
  await button(page, "Save").click();
  await button(page, "Remove SEEN").waitFor();
  await until("the app has it", async () => (await inApp("SEEN")) === "yes", 90);
  await ann.app("taker");
  await button(page, "Remove SEEN").click();
  await button(page, "Remove SEEN").waitFor({ state: "detached" });
  await until("it is gone", async () => (await inApp("SEEN")) === "(none)", 90);
  await ann.app("taker");
  await page.close();
});

/** A switch that stops an app, or can't start it, says that it failed. */
const byHand = (filter: string, isRight = true) => onBox(`settled; cd /etc/nixos; jq '${filter}' state.json > /tmp/state.json; cp /tmp/state.json state.json; ${isRight ? "switch" : "(switch) > /dev/null || true"}`);
test("by hand in state.json; nonsense there stops only that app", async () => {
  await byHand('.apps.taker.variables["web/HAND"] = "a$b"');
  await isUp();
  expect(await inApp("HAND")).toBe("a$b");
  await byHand('.apps.taker.variables["web/HAND"] = 5', false);
  await until("only that one is down", async () => {
    const { apps } = await ann.seesBox();
    return apps.taker!.healthy === false && apps.nosy!.healthy === true;
  }, 60);
  expect(await onBox("cat /etc/erf/compose/taker/refused")).toContain('its variable web/HAND in state.json has to be one line of text');
  await byHand('.apps.taker.variables["web/HAND"] = {"__toString": "x"}', false);
  await byHand('.apps.nosy.variables = {"__toString": "x"}', false);
  expect(await onBox("cat /etc/erf/compose/nosy/refused"), "what Nix would call").toContain("too long, or not a list with names");
  await byHand('.apps.nosy.variables = {"_type": "order"}', false);
  expect(await onBox("jq -c .apps.nosy.variables /etc/erf/apps.json"), "what its modules would read").toBe("null");
  await byHand('del(.apps.nosy.variables) | .apps.taker.variables["web/HAND"] = {secret: true}', false);
  expect(await until("it says what is missing", async () => (await onBox("journalctl -u erf-app-taker --since=-2min -o cat")).includes("its variable web/HAND is secret, and has no value on this box"), 60)).toBe(true);
  await byHand('del(.apps.taker.variables["web/HAND"])');
  await onBox("systemctl start erf-app-taker.target");
  await isUp();
});

test("they stay after a restart of the box, and after a restore from before them", async () => {
  await choosesPlace(ann);
  expect(await sets({ "web/KEY": null, "web/LEVEL": null })).toBeNull();
  const backup = await until("there is a backup", async () => {
    const { running, apps } = await ann.seesBackups();
    if (running) return false;
    if (!apps.taker!.backups[0]) await ann.does("backups");
    return apps.taker!.backups[0];
  }, 300);
  expect(await sets({ "web/KEY": { value: `fifth ${MARKER}` }, "web/LEVEL": { value: "late", secret: false } })).toBeNull();
  await ann.confirms();
  await ann.does("backups/apps/taker/restore", { place: backup.place, backup: backup.id });
  const restored = await until("the restore is over", async () => {
    const { restore } = (await ann.seesBackups()).apps.taker!;
    return ["done", "failed"].includes(restore!.state) && restore!;
  }, 300);
  expect(restored.state).toBe("done");
  await restart();
  await isUp();
  expect([await inApp("KEY"), await inApp("LEVEL")]).toEqual([`fifth ${MARKER}`, "late"]);
});

test("and after an update, in which the other part went", async () => {
  expect(await sets({ "first/LEVEL": { value: "x", secret: false } })).toBeNull();
  await putTaker("1.1-1", { first: false });
  await updatesBox();
  await isUp();
  expect([await inApp("RELEASE"), await inApp("KEY"), await inApp("LEVEL")]).toEqual(["1.1-1", `fifth ${MARKER}`, "late"]);
  expect((await detail()).changed!.join()).toContain("LEVEL does nothing: the app has no part first any more");
  expect(await sets({ "first/LEVEL": null })).toBeNull();
});

test("a secret one is only in the app and in its secrets", async () => {
  await answers(PORT, "hostname");
  await onBox(`systemctl stop check-watch 2> /dev/null || true; seen=$(grep -vxFf /tmp/check/control /tmp/check/seen | sort -u) || true; [ -z "$seen" ] || fail "in the list of processes: $(head -n 3 <<< "$seen"), and the control was $(cat /tmp/check/control)"
    nowhere() { ! grep -qsaF -f /tmp/check/marker || fail "it is in $1"; }
    since=$(cat /tmp/check/since)
    git -C /etc/nixos log --all -p | nowhere git
    journalctl --since=@$since -o export | nowhere "the journal"
    journalctl --namespace=erf-apps --since=@$since -o export | nowhere "what apps write"
    for path in apps apps/taker history notices; do curl -s --unix-socket /run/erf-dashboard/admin.sock localhost/api/$path | nowhere "the answer of $path"; done
    ! grep -rsaF -f /tmp/check/marker /etc/nixos /etc/erf /run/erf /var/lib/erf /data/apps --exclude-dir=secrets -l | grep . || fail "it is there"
    ! find /nix/store -maxdepth 1 -newer /tmp/check/marker -exec grep -rlsaF -f /tmp/check/marker {} + | grep . || fail "it is in the store"
    file=/var/lib/erf/secrets/apps/taker.env
    grep -qF -f /tmp/check/marker $file || fail "control: not in the app's secrets either"
    [ "$(stat -c '%a %U' $file)" = "600 root" ] || fail "others can read it: $(stat -c '%a %U' $file)"
    main=$(d taker inspect -f '{{.State.Pid}}' taker-web-1)
    grep -qaF -f /tmp/check/marker /proc/$main/environ || fail "control: not in the app"
    for user in erf erf-nosy; do for path in $file /proc/$main/environ; do ! runuser -u $user -- cat $path > /dev/null 2>&1 || fail "$user can read $path"; done; done`);
});

test("it goes with the app's data", async () => {
  await ann.confirms();
  await ann.does("apps/taker/remove", { deleteData: true });
  await ann.app("taker");
  expect(await onBox("[ ! -e /var/lib/erf/secrets/apps/taker.env ] && jq -c '.apps.taker.variables // {}' /etc/nixos/state.json")).toBe("{}");
});

test("a key that she brings along is there from the first start", async () => {
  expect(await sets({ "web/PASS": { value: `brought ${MARKER}` } }, { confirmed: true })).toBeNull();
  await ann.installs("taker");
  await isUp();
  expect(await inApp("PASS")).toBe(`brought ${MARKER}`);
});

test("the settings of a backup bring back a secret one that she took away since", async () => {
  const line = () => onBox("grep -c ^ERF_VAR_ /var/lib/erf/secrets/apps/taker.env || true");
  // It is gone since the restart.
  await onBox("serves_place");
  await ann.does("backups");
  const since = Number(await onBox("stat -c %Y /var/lib/erf/secrets/apps/taker.env"));
  const { id } = await until("the settings are in a backup", async () => {
    const { running, config } = await ann.seesBackups();
    return !running && config.backups[0]!.time >= since && config.backups[0]!;
  }, 300);
  expect(await sets({ "web/PASS": null }, { confirmed: true })).toBeNull();
  expect(await line()).toBe("0");
  await onBox(`erf-backup restore-config away ${id} < /var/lib/erf/secrets/recovery-code`);
  expect(await line()).toBe("1");
});
