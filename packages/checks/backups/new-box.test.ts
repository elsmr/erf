// The machine is replaced: a new installation knows the places for backups and how to sign in there, and nothing else. With the
// recovery code it gets first its settings back, then the apps. Needs a new box that checks/01 has been on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { onBox, until } from "../box.ts";
import { PASSWORD } from "../person.ts";
import { answers, backsUp, beginWithBackups, CODE, countOf, FINE, putCounter, rows, S3, savesSettings, SECRETS, settled, tokenOfCounter, troubles } from "./begin.ts";

setDefaultTimeout(400_000);
const ann = await beginWithBackups();
/** What someone has on paper, and what this checks with. */
const SHEET = "/root/sheet";
const PLACES_WANT_ITS_CODE = { offsite: "wrong-code", s3: "wrong-code", usb: "wrong-code" };
const hasCode = () => onBox(`[ -e ${CODE} ] && echo yes || echo no`);
const lock = () => onBox("sha256sum < /etc/nixos/flake.lock");
const places = async () => troubles(await ann.seesBackups()).places;

await ann.does("look", { name: "Ann's box" });
await ann.does("time-zone", { timeZone: "Europe/Stockholm" });
// With an app that the catalog drops afterwards.
await putCounter("dropped", 9989);
await onBox(`cd /etc/nixos; jq '.apps.dropped = { enabled: true, running: false }' state.json > /tmp/state.json; cp /tmp/state.json state.json; switch`);
await settled();
await onBox(`jq -e '.apps | has("dropped")' /etc/erf/backup.json > /dev/null || fail "control: there is no such app"`);
await savesSettings();
// As on a sheet that someone made anew.
await onBox("erf-backup replace-code > /dev/null");
await settled();
const token = await tokenOfCounter();
const head = await onBox("git -C /etc/nixos rev-parse HEAD");
const seen = { lock: "", backups: 0 };

test("a new box makes no new recovery code next to the backups that are there", async () => {
  expect(troubles(await ann.seesBackups()).config).toBeNull();
  const before = await lock();
  // A backup that still runs would save the empty box as its newest settings.
  await onBox("systemctl stop erf-backup-config.path");
  await settled();
  await onBox(`rm -r /var/lib/erf-src/apps/dropped; cp ${CODE} ${SHEET}
    systemctl stop 'erf-app-*.target' 'user@[345]????.service' erf-dashboard
    rm -rf /etc/localtime /etc/nixos/.git /var/lib/erf/{people,stopped} /var/lib/erf/backup/* ${CODE} /data/apps/* /data/.backup /var/cache/erf-backup
    # As if the app had already run here.
    echo TOKEN=other > ${SECRETS}/apps/counter.env
    echo '{ "version": 1, "apps": {} }' > /etc/nixos/state.json
    nix flake update erf --flake /etc/nixos 2> /dev/null; git -C /etc/nixos init -q
    systemctl start erf-backup-config.path; switch`);
  seen.lock = await lock();
  expect(seen.lock, "control: it has another erf").not.toBe(before);
  await onBox("systemctl start erf-dashboard");
  await settled();
  expect(await onBox("curl -sf --unix-socket /run/erf-dashboard/admin.sock localhost/api/backups | jq -c '.places | map_values(.warning.code)'")).toBe(JSON.stringify(PLACES_WANT_ITS_CODE));
  expect((await ann.ask("backups")).status, "with the cookie from before").toBe(401);
  expect(await hasCode()).toBe("no");
});

test("also not for a place that is empty, whose backups would need another one than the rest", async () => {
  await onBox(`mv ${S3}/box ${S3}/../box; mkdir ${S3}/box; systemctl restart check-s3; sleep 1; systemctl start erf-backup-config`);
  expect(await onBox("curl -sf --unix-socket /run/erf-dashboard/admin.sock localhost/api/backups | jq -c '.places | map_values(.warning.code)'")).toBe(JSON.stringify(PLACES_WANT_ITS_CODE));
  expect(await hasCode()).toBe("no");
  expect(await onBox(`ls -A ${S3}/box`)).toBe("");
  await onBox(`rm -r ${S3}/box; mv ${S3}/../box ${S3}/box; systemctl restart check-s3; sleep 1`);
});

test("with the code it gets its settings back, but not its old version of erf", async () => {
  seen.backups = await countOf("offsite", "config", SHEET);
  expect(await onBox(`erf-backup restore-config < ${SHEET}`)).toMatch(/doesn't have them.*: dropped$/m);
  await onBox("git -C /etc/nixos pull -q --ff-only /var/lib/erf/deploy HEAD");
  expect(await lock()).toBe(seen.lock);
  expect(JSON.parse(await onBox("jq .apps.dropped /etc/nixos/state.json"))).toEqual({ enabled: false, running: false });
  await onBox("nixos-rebuild switch --flake /etc/nixos#box");
  expect(await countOf("offsite", "config", SHEET), "the empty box is not in the backups").toBe(seen.backups);
  expect(await onBox("readlink /etc/localtime")).toBe("/etc/zoneinfo/Europe/Stockholm");
  await onBox(`git -C /etc/nixos merge-base --is-ancestor ${head} HEAD || fail "the history is gone"`);
});

test("Ann is back, and signs in again", async () => {
  // While the settings are being saved.
  expect(await onBox("systemctl start --no-block erf-backup-config; sleep 0.7; erf-backup finish-restore")).toContain("Ann (admin)");
  await settled();
  await until("the dashboard answers", async () => (await ann.ask("session")).status === 200);
  expect((await ann.ask("session")).body).toMatchObject({ hostName: await onBox("hostname"), name: "Ann's box" });
  expect((await ann.ask("backups")).status, "with the cookie from before").toBe(401);
  await ann.does("sign-in", { name: "Ann", password: PASSWORD, device: "another laptop" });
  expect(await places()).toEqual(FINE.places);
});

test("an app without its data waits for it, and doesn't start", async () => {
  expect((await ann.seesBox()).apps.jackett).toMatchObject({ enabled: true, running: false });
  expect((await ann.seesBackups()).apps.jackett!.waiting).toBe(true);
  await backsUp();
  expect(await onBox("ls -d /data/apps/jackett 2> /dev/null || true")).toBe("");
  expect(troubles(await ann.seesBackups()).config).toBeNull();
});

test("each app gets its data back, with its password", async () => {
  await onBox("erf-backup restore jackett");
  await answers("jackett");
  expect(await rows()).toBe("1");
  expect((await ann.seesBackups()).apps.jackett!.waiting).toBe(false);
  expect(await onBox("ls /var/lib/erf/stopped/jackett 2> /dev/null || true"), "it would not start after a restart").toBe("");
  await onBox("erf-backup restore counter");
  await answers("counter");
  expect(await tokenOfCounter()).toBe(token);
  await backsUp();
  expect((await ann.seesBackups()).apps).toMatchObject({ jackett: { warning: null }, counter: { warning: null } });
});

test("Ann removes an app that came back", async () => {
  await ann.does("apps/counter/remove");
  expect(await ann.app("counter")).toMatchObject({ enabled: false, failure: null });
});

test("what host.nix says about the time zone wins, and nobody can change it then", async () => {
  await onBox(`sed -i '$ s|^|time.timeZone = "Asia/Tokyo"; |' /etc/nixos/host-base.nix; switch`);
  expect(await onBox("date +%Z")).toBe("JST");
  expect((await ann.seesBox()).timeZone).toEqual({ name: "Asia/Tokyo", isFixed: true });
  expect((await ann.ask("time-zone", { timeZone: "Europe/Stockholm" })).status).toBe(409);
  expect(await onBox("erf time-zone set Europe/Stockholm 2>&1 || date +%Z")).toMatch(/host\.nix.*\nJST$/s);
});
