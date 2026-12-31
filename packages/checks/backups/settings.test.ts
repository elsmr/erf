// The settings of a box and the data of its apps get to every place, the recovery code to nobody else, and someone chooses which
// folders go along. Needs a new box that checks/01 has been on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { onBox, until } from "../box.ts";
import { answers, begin, CODE, COUNTER, countOf, fills, FINE, isBackedUp, PLACES, restic, SECRETS, settled, signInOf, troubles } from "./begin.ts";

setDefaultTimeout(300_000);
const ann = await begin();
/** The codes one after another, in files: what onBox is told ends up in the journal, where they are looked for. */
const [OLD, NEW, LAST] = ["/root/code-old", "/root/code-new", "/root/code-last"];
await onBox(`cp ${CODE} ${OLD}`);

const code = (file = CODE) => onBox(`cat ${file}`);
const hasUnseenCode = async () => (await ann.seesBox()).notices!.some(({ kind }) => kind === "backup-code-unseen");
const finds = async (command: string, text: string) => (await onBox(`journalctl --sync; text="${text}"; if ${command} > /dev/null; then echo yes; else echo no; fi`)) === "yes";
/** `sources`: commands that look for "$text", and something they surely find, as a control. */
async function isNowhere(file: string, sources: Record<string, { command: string; known: string }>) {
  for (const [name, { command, known }] of Object.entries(sources)) {
    expect(await finds(command, known), `control: ${name}`).toBe(true);
    expect(await finds(command, `$(cat ${file})`), name).toBe(false);
  }
}

test("the settings are at all three places, and the apps not yet", async () => {
  expect(await onBox(`stat -c %U:%a ${CODE}`)).toBe("root:600");
  expect(await code()).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){5}[0-9A-HJKMNP-TV-Z]{4}$/);
  for (const place of PLACES) expect(await countOf(place, "config"), place).toBeGreaterThanOrEqual(1);
  const now = await ann.seesBackups();
  expect(now.config.backups.length).toBeGreaterThanOrEqual(3);
  expect(troubles(now)).toMatchObject({ config: null, apps: { jackett: "never" } });
});

test("a change is in the backups, with the secrets but not the recovery code", async () => {
  const before = await countOf("s3", "config");
  await ann.does("apps/jackett/stop");
  await ann.app("jackett");
  await settled();
  expect(await countOf("s3", "config")).toBeGreaterThan(before);
  await restic("s3", "restore latest --tag config --target /tmp/r --quiet");
  expect(await onBox("git -C /tmp/r/etc/nixos rev-parse HEAD")).toBe(await onBox("git -C /etc/nixos rev-parse HEAD"));
  await onBox(`cmp /tmp/r${signInOf("offsite")} ${signInOf("offsite")}`);
  expect(await onBox("find /tmp/r -name '*recovery-code*'; rm -r /tmp/r")).toBe("");
  await ann.does("apps/jackett/start");
  await answers("jackett");
});

test("the recovery code is in no other place on the box", async () => {
  await isNowhere(CODE, {
    "the store": { command: 'grep -rsF -e "$text" $(nix-store -qR /run/current-system)', known: "erf-backup" },
    git: { command: 'git -C /etc/nixos log -p --all | grep -F -e "$text"', known: "box: a check of backups" },
    "the logs": { command: 'journalctl -b --no-pager | grep -F -e "$text"', known: "erf-backup" },
    // -R: those in /etc are links.
    "what the dashboard can read": { command: 'grep -RF -e "$text" /var/lib/erf/backup /etc/erf', known: "jackett" },
  });
});

test("every table with people is in the backup, or left out on purpose: PEOPLE_TABLES", async () => {
  expect(await onBox('journalctl -b --no-pager -u erf-backup-config -o cat | grep "this version does not know them" || true')).toBe("");
});

test("the folder of an app can't run code as root", async () => {
  await onBox(`mkdir /data/apps/evil; cd /data/apps/evil; echo 'preload = ["./evil.ts"]' > bunfig.toml
    echo 'require("fs").writeFileSync("/tmp/evil", "")' > evil.ts
    erf-backup status > /dev/null || true`);
  expect(await onBox("rm -r /data/apps/evil; ls /tmp/evil 2> /dev/null || true")).toBe("");
});

test("only the dashboard can ask for the recovery code, and only with a password", async () => {
  const may = (user: string) => onBox(`runuser -u ${user} -- test -w /run/erf-recovery-code.sock && echo yes || echo no`);
  expect([await may("nobody"), await may("erf-jackett"), await may("erf")]).toEqual(["no", "no", "yes"]);
  expect(await hasUnseenCode()).toBe(true);
  for (const what of ["show", "replace"]) expect(await ann.ask(`backup-code/${what}`, {}), what).toMatchObject({ status: 403, body: { code: "password-needed" } });
  expect(await code()).toBe(await code(OLD));
  expect(await hasUnseenCode()).toBe(true);
});

test("Ann sees it with hers, as often as she wants", async () => {
  await ann.confirms();
  const { status, headers, body } = await ann.ask("backup-code/show", {});
  expect({ status, body }).toEqual({ status: 200, body: { code: await code(OLD), places: expect.any(Array) } });
  expect(body.places).toHaveLength(3);
  expect(headers.get("cache-control")).toStartWith("no-store");
  expect(await hasUnseenCode()).toBe(false);
  expect((await ann.seesBackups()).sheetShown).not.toBeNull();
  // However long ago it was first shown.
  await onBox("echo 1000000000 > /var/lib/erf/backup/sheet-shown.json");
  await ann.confirms();
  expect((await ann.does("backup-code/show")).code).toBe(await code(OLD));
  expect((await ann.seesBackups()).sheetShown).toBeGreaterThan(1_000_000_000);
  await Bun.sleep(31_000);
  expect((await ann.ask("backup-code/show", {})).status, "a password from a while ago").toBe(403);
});

test("Ann replaces it, but not during a backup", async () => {
  await onBox(`systemd-run -q --collect --unit=check-lock $(command -v flock) /run/erf-backup.lock $(command -v sleep) infinity
    until_true eval "! flock -n /run/erf-backup.lock true"`);
  await ann.confirms();
  expect(await ann.ask("backup-code/replace", {})).toMatchObject({ status: 409, body: { code: "backup-running" } });
  await onBox("systemctl stop check-lock");
  await ann.confirms();
  const { code: shown } = await ann.does("backup-code/replace");
  await onBox(`cp ${CODE} ${NEW}`);
  expect(shown).toBe(await code(NEW));
  expect(shown).not.toBe(await code(OLD));
  for (const place of PLACES) {
    await restic(place, "cat config", NEW);
    await expect(restic(place, "cat config", OLD), `the old one at ${place}`).rejects.toThrow("wrong password");
  }
  expect(await hasUnseenCode()).toBe(false);
});

test("Ann closes the page while it is replaced: finished, and it counts as unseen", async () => {
  await ann.confirms();
  await expect(ann.ask("backup-code/replace", {}, { signal: AbortSignal.timeout(1000) })).rejects.toThrow("timed out");
  await until("it is replaced", async () => (await onBox("systemctl list-units --no-legend 'erf-recovery-code@*'")) === "");
  await onBox(`cp ${CODE} ${LAST}; sleep 1`);
  expect(await code(LAST)).not.toBe(await code(NEW));
  expect(await hasUnseenCode()).toBe(true);
});

test("none of those codes stayed anywhere, only who saw them", async () => {
  for (const file of [OLD, NEW, LAST]) {
    await isNowhere(file, {
      "the logs": { command: '{ journalctl -b --no-pager; journalctl -b --no-pager --namespace="*"; } | grep -F -e "$text"', known: "erf-backup" },
      "a file": { command: 'grep -rsF -e "$text" /var/lib/erf/backup /var/lib/erf/people /var/lib/erf/apply /var/cache /run/erf /run/erf-dashboard /tmp', known: "Ann" },
    });
  }
  expect(await onBox("journalctl -b --no-pager -u erf-dashboard -o cat")).toMatch(/^Ann .* was shown the recovery code/m);
});

const startsOfApps = () => onBox('d jackett inspect -f "{{.State.StartedAt}}" jackett-jackett-1; d counter inspect -f "{{.State.StartedAt}}" counter-web-1');

test("Ann backs up the apps, which run on", async () => {
  await fills();
  const before = await startsOfApps();
  await ann.does("backups");
  expect((await ann.seesBackups()).running).toBe(true);
  await isBackedUp(ann);
  await answers("jackett");
  const now = await ann.seesBackups();
  expect(troubles(now)).toEqual(FINE);
  const { jackett } = now.apps;
  for (const { backups } of [jackett!, now.config]) expect(backups.length).toBeGreaterThanOrEqual(3);
  expect(jackett!.backups[0]!.size).toBeGreaterThan(20_000_000);
  expect(jackett!.folders.config!.size).toBeGreaterThan(20_000_000);
  expect(now.next).toBeGreaterThan(Date.now() / 1000);
  for (const place of PLACES) {
    expect(now.places[place]!.used, place).toBeGreaterThan(20_000_000);
    expect(await countOf(place, "app=jackett"), place).toBe(1);
    expect(await countOf(place, `app=jackett,version=${(await ann.sees("apps/jackett")).version}`), `which version made it, in ${place}`).toBe(1);
  }
  expect(await onBox("ls -A /data/.backup/snapshot"), "its snapshot").toBe("");
  expect(await startsOfApps()).toBe(before);
  console.log(await onBox('journalctl -b -u erf-backup -o cat --no-pager | grep "stood still for"'));
  await onBox("erf-backup status");
});

test("what is saved of an app is of one moment, with its password and without films", async () => {
  await restic("s3", "restore latest --tag app=counter --target /tmp/r --quiet");
  const [a, b] = (await onBox("cat /tmp/r/data/files/a /tmp/r/data/files/b")).split("\n").map(Number);
  expect([b, b! + 1], "a is written before b").toContain(a!);
  expect(await onBox(`cmp /tmp/r/secrets.env ${SECRETS}/apps/counter.env; [ -e ${COUNTER}/files/big/x ]; ls -d /tmp/r/data/files/big 2> /dev/null || true; rm -r /tmp/r`)).toBe("");
});

test("Ann switches off the backup of a folder, and on again, while the app runs", async () => {
  const start = () => onBox("systemctl show -P InvocationID erf-app-jackett");
  const refused = await ann.ask("backups/apps/jackett/off", { folder: "config" });
  expect([refused.status, JSON.stringify(refused.body)]).toEqual([409, expect.stringContaining("gone for good")]);
  expect((await ann.ask("backups/apps/jackett/off", { folder: "nope", understood: true })).status).toBe(404);
  const before = await start();
  await ann.does("backups/apps/jackett/off", { folder: "config", understood: true });
  expect((await ann.seesBackups()).apps.jackett!.busy).toBe(true);
  await settled();
  expect((await ann.seesBackups()).apps.jackett).toMatchObject({ warning: { code: "partly-off" }, folders: { config: { on: false } } });
  expect(await start()).toBe(before);
  expect((await ann.seesBox()).apps.jackett!.failure).toBeNull();
  await ann.does("backups/apps/jackett/on", { folder: "config" });
  await settled();
  expect((await ann.seesBackups()).apps.jackett).toMatchObject({ warning: null, folders: { config: { on: true } } });
});

test("root can start one at the box itself, without signing in", async () => {
  await onBox("curl -sf --unix-socket /run/erf-dashboard/admin.sock -d '{}' localhost/api/backups");
  await isBackedUp(ann);
});

test("no other website can start a backup, and a cookie alone sends none elsewhere", async () => {
  expect(await onBox("curl -s -o /dev/null -w '%{http_code}' -d '{}' localhost/api/backups")).toBe("403");
  const wish = { place: { kind: "ssh", host: "h", user: "u" }, secret: "x" };
  expect(await ann.ask("backups/places/x/save", wish, { proof: false })).toMatchObject({ status: 403, body: { code: "password-needed" } });
});
