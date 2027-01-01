// One app goes to a newer version, when an Admin asks for the one that they saw: with its data, and back to exactly what it was
// when that doesn't work, also after a power cut. The others run on. And code that someone puts on the box goes the same way.
// The same with `erf apps update`. Needs a box that checks/01 just was on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { cutPowerDuring, moments, onBox, putFile, until } from "../box.ts";
import { note, SERVE } from "../notes.ts";
import { PASSWORD, visitor } from "../person.ts";
import { answers, APPLIED, asGithub, ASIDE, begin, COPIES, ended, hands, isKeptAside, OTHER_APP, resumed, undone } from "./begin.ts";
import { app, listed, looks, makeRepo, publisher, versionsInGit } from "./published.ts";

setDefaultTimeout(400_000);
const { github, serves, LOOKS_HERE } = await asGithub();
const { ann, runs, writes } = await begin("0.1.0", SERVE, { ...LOOKS_HERE, also: `${LOOKS_HERE.also}; ${OTHER_APP}` });
await ann.installs("other");
const publish = publisher(github);

const CHANGES = "echo changed > /data/note; sync";
const ASKS = `[egress]
internet = { mode = "listed", names = ["example.org"], reason = "For posters." }
apps.other.reason = "To search."`;
const one = await makeRepo("a", `write_app $dir/apps/notes 9991 $(image busybox) "${SERVE}"`);
const two = await makeRepo("b", app("notes", 9991, "2.0-1", { image: "older", serve: `${CHANGES}; ${SERVE}`, more: ASKS }));
const four = await makeRepo("d", app("notes", 9991, "4.0-1", { serve: SERVE, more: ASKS.replace('"example.org"', '"example.org", "example.net"') }));
const bad = await makeRepo("c", app("notes", 9991, "3.0-1", { image: "older", serve: `${CHANGES}; exit 1` }));
const LIST = [listed("notes", "2.0-1", two), listed("notes", "1.0-1", one)];
const CRASHES = "the app keeps crashing";

const startOf = (id: string) => onBox(`d ${id} inspect -f "{{.State.StartedAt}}" ${id}-web-1`);
const lastLine = async () => (await ann.sees("history")).lines[0];
/** Something that no copy has yet; and nothing is kept aside. */
async function writesAnew() {
  await onBox(`settled; for dir in ${ASIDE}; do [ ! -e $dir ] || btrfs subvolume delete $dir > /dev/null; done`);
  await writes(`note-${Date.now()}`);
}
const tom = visitor();

test("Ann hears of a newer version, and what it asks for more", async () => {
  await serves();
  await publish(1, LIST);
  await looks();
  expect((await ann.sees("apps/notes"))).toMatchObject({
    version: "1.0-1",
    update: { version: "2.0-1", date: "2027-01-11", asks: [{ what: "internet", name: "example.org", reason: "For posters." }, { what: "app", app: "other", reason: "To search." }] },
  });
  const { apps, notices } = await ann.seesBox();
  expect([apps.notes!.newer, apps.other!.newer]).toEqual(["2.0-1", undefined]);
  expect(notices!.find(({ kind }) => kind === "app-updates")).toMatchObject({ apps: ["notes"] });
  expect((await ann.sees("apps/other")).update).toBeUndefined();
});

test("Tom, who is no Admin, neither hears of it nor can do it", async () => {
  await ann.confirms();
  const { code } = await ann.does("people/add", { name: "Tom" });
  await tom.does("codes/use", { code, password: PASSWORD, device: "phone" });
  expect((await tom.seesBox()).apps.notes!.newer).toBeUndefined();
  expect((await tom.ask("apps/notes/update", { version: "2.0-1" })).status).toBe(403);
  expect((await visitor().ask("apps/notes/update", { version: "2.0-1" })).status).toBe(401);
  expect(await onBox("ls /run/erf/requests")).toBe("");
});

test("a version that is not the newest any more is refused, and nothing happens", async () => {
  await publish(2, [listed("notes", "3.0-1", bad), ...LIST]);
  await onBox("rm /var/lib/erf/updates.json");
  const start = await startOf("notes");
  for (const version of ["2.0-1", "1.0-1", "9.9-1"]) {
    await ann.does("apps/notes/update", { version });
    expect((await ann.app("notes")).failure, version).toMatchObject({ action: "update", code: "newer", reverted: false });
  }
  expect((await ann.ask("apps/notes/update", { version: "../x" })).status).toBe(400);
  // As a dashboard that was broken into could do it.
  await hands("more", { app: "notes", update: "3.0-1", enabled: false });
  expect(await ended()).toMatchObject({ state: "rejected" });
  expect(await versionsInGit()).toEqual({ notes: "1.0-1" });
  expect(await startOf("notes")).toBe(start);
  await runs("0.1.0");
  await looks();
  expect((await ann.sees("apps/notes")).update).toMatchObject({ version: "3.0-1", asks: [] });
});

/** Exactly what Ann had, in spite of what the newer one did. */
async function isBack() {
  expect(await versionsInGit()).toEqual({ notes: "1.0-1" });
  await runs("0.1.0");
  await isKeptAside();
  await answers("other");
}

test("one that spoils its data and crashes: back to the version and the data of before, and the other app runs on", async () => {
  await writesAnew();
  const start = await startOf("other");
  await ann.does("apps/notes/update", { version: "3.0-1" });
  await until("it says that it is being updated", async () => (await ann.seesBox()).apps.notes!.busy?.action === "update");
  await onBox('in_app other sh -c "echo during > /data/during"');
  const { failure } = await ann.app("notes", 300);
  expect(failure).toMatchObject({ action: "update", reason: CRASHES, reverted: true, dataFrom: expect.any(Number) });
  await isBack();
  expect(await startOf("other")).toBe(start);
  expect(await lastLine()).toMatchObject({ what: "app-update", app: "notes", from: "1.0-1", version: "3.0-1", by: { name: "Ann" }, failure: { reason: CRASHES, reverted: true } });
  expect((await ann.seesBox()).updates!.last, "nothing about the box itself").toMatchObject({ version: "0.1.0", failure: null });
});

const inJob = (what: string) => `jq -e .${what} /var/lib/erf/inflight.json > /dev/null 2>&1`;
const subject = (text: string) => `[[ $(git -C /etc/nixos log -1 --format=%s) = ${text} ]]`;
/** Until that is so, for the shell. */
const cutDuring = (version: string, when: string, seconds = 0) =>
  cutPowerDuring(`settled; echo '{ "app": "notes", "update": "${version}" }' > /tmp/wish; chmod 644 /tmp/wish
    runuser -u erf -- sh -c "cat /tmp/wish > /run/erf/requests/.cut; mv /run/erf/requests/.cut /run/erf/requests/cut.json"
    until ${when}; do sleep 0.02; done; sleep ${seconds}; echo cue; sleep 60`);

for (const [name, when, seconds] of moments<[string, string, number]>(
  [
    ["its data is copied", inJob("copies"), 0],
    ["the box began to switch", "systemctl is-active -q erf-switch", 2],
    ["it began to be undone", `${subject("Revert*")} && ${inJob("undoing")}`, 0],
    ["its data is put back", "ls -d /data/.backup/replaced/notes-* > /dev/null 2>&1", 0],
  ],
  [["its data is put back", "ls -d /data/.backup/replaced/notes-* > /dev/null 2>&1", 0]],
)) {
  test(`the power goes off after ${name}, with one that crashes: undone, without GitHub`, async () => {
    await serves().catch(() => {});
    await writesAnew();
    await cutDuring("3.0-1", when, seconds);
    expect(await ended()).toMatchObject({ app: "notes", ...undone(CRASHES) });
    await isBack();
    expect(await resumed(), "control: it interrupted the update").toBe(1);
  });
}

const kept = { id: "", note: "" };

test("the power goes off during a good one: finished, with a copy of the data and the images of before", async () => {
  await serves();
  await publish(3, [listed("notes", "3.0-1", bad, { withdrawn: true }), ...LIST]);
  await onBox("rm -f /var/lib/erf/updates.json");
  await writesAnew();
  kept.note = await note();
  await cutDuring("2.0-1", subject('"box: versions of apps: notes 2.0-1"'), 1);
  const { id, ...status } = await ended();
  expect(status).toMatchObject({ app: "notes", ...APPLIED });
  expect(await resumed(), "control: it interrupted the update").toBe(1);
  await until("the new version made of the data what it needs", async () => (await note()) === "changed");
  expect(await versionsInGit()).toEqual({ notes: "2.0-1" });
  expect(await onBox("git -C /etc/nixos status --porcelain")).toBe("");
  expect(await onBox(`cat ${COPIES}/${id}/notes/data/note; ls ${COPIES}/${id}`)).toBe(`${kept.note}\nnotes`);
  await onBox("d notes image inspect $(image busybox) > /dev/null");
  const detail = await ann.sees("apps/notes");
  expect([detail.version, detail.update]).toEqual(["2.0-1", undefined]);
  expect(await lastLine()).toMatchObject({ what: "app-update", from: "1.0-1", version: "2.0-1" });
  expect((await lastLine()).failure).toBeUndefined();
  kept.id = id;
});

test("a stop and a start leave those images, and after a week they go with the copy", async () => {
  await ann.does("apps/notes/stop");
  await ann.app("notes");
  await ann.does("apps/notes/start");
  await answers("notes");
  await onBox("settled; systemctl start erf-apply; d notes image inspect $(image busybox) > /dev/null");
  await onBox(`cd ${COPIES}; older=update-$(($(date +%s) - 8 * 86400)); mv ${kept.id} $older; mv ${kept.id}.json $older.json; systemctl start erf-apply`);
  expect(await onBox(`ls ${COPIES}`)).toBe("");
  expect(await onBox("d notes image inspect $(image busybox) > /dev/null 2>&1 && echo there || echo gone")).toBe("gone");
});

// --- someone's own code ---

/** As `erf apps push` asks for it, but with an image from here. */
async function pushes(serve: string, { more = "", files = {}, uid }: { more?: string; files?: object; uid?: number } = {}) {
  await onBox(`dir=/tmp/push; rm -rf $dir; ${app("mine", 9993, "1.0-1", { serve, more })}; sed -i "${uid ? `s/^uid.*/uid = ${uid}/` : "/^uid/d"}" $dir/apps/mine/app.toml`);
  const texts = JSON.parse(await onBox("cd /tmp/push/apps/mine; jq -n --rawfile a app.toml --rawfile b compose.yml '{ \"app.toml\": $a, \"compose.yml\": $b }'")) as object;
  await putFile("/tmp/wish", JSON.stringify({ app: "mine", files: { ...texts, ...files }, by: "root" }));
  await onBox("settled; mv /tmp/wish /var/lib/erf/update");
  return ended();
}
const MINE = "exec httpd -f -p 9993 -h /data";
const mine = () => onBox('curl -s -o /dev/null localhost:9993 && in_app mine sh -c "cat /data/x /data/y 2> /dev/null; true"');

test("a new app of someone's own only gets its place, and is installed after that", async () => {
  expect(await pushes(MINE, { files: { "../../flake.nix": "{ }" } })).toMatchObject({ state: "rejected" });
  expect(await pushes(MINE, { more: 'color = "red"' })).toMatchObject({ app: "mine", state: "reverted", reason: expect.stringContaining("color: there is no such field") });
  expect(await onBox("ls /etc/nixos/apps 2> /dev/null || true"), "nothing stays of it").toBe("");
  // With the uid of an app that was removed, it could read what that left.
  await ann.does("apps/other/remove");
  await ann.app("other");
  expect(await pushes(MINE, { uid: 49992 })).toMatchObject({ app: "mine", ...APPLIED });
  expect(await onBox("id -u erf-mine; id -u erf-other")).toMatch(/^5\d{4}\n49992$/);
  expect((await ann.seesBox()).apps.mine).toMatchObject({ enabled: false, isOwn: true });
  await ann.installs("mine");
  await onBox('in_app mine sh -c "echo first > /data/x"; sync');
  expect(await mine()).toBe("first");
});

test("a newer one takes its place with the data, and one that spoils that and crashes is undone", async () => {
  // Whatever else is in its folder.
  await onBox('cd /etc/nixos; echo x > "apps/mine/café 1.png"; git add -A; git -c user.name=erf -c user.email=erf@localhost commit -qm "box: a check"');
  expect(await pushes(`echo second > /data/y; ${MINE}`)).toMatchObject(APPLIED);
  expect(await mine()).toBe("first\nsecond");
  expect(await pushes(`${MINE} -v`)).toMatchObject(APPLIED);
  expect(await onBox(`cat ${COPIES}/*.json | jq -r .copies[].app`), "only the newest copy").toBe("mine");
  const status = await pushes("echo spoilt > /data/x; echo no such luck; exit 1");
  expect(status).toMatchObject({ app: "mine", ...undone(CRASHES), log: expect.stringContaining("no such luck") });
  await answers("mine");
  expect(await mine()).toBe("first\nsecond");
  expect(await onBox("git -C /etc/nixos status --porcelain")).toBe("");
  expect(await lastLine()).toMatchObject({ what: "app-push", app: "mine", by: "root", failure: { reverted: true } });
});

test("root updates it with erf, which asks first when the app wants to reach more", async () => {
  const update = (options: string) => onBox(`code=0; erf apps update notes ${options} < /dev/null 2>&1 || code=$?; echo "ended with $code"`);
  await serves();
  await publish(4, [listed("notes", "4.0-1", four), ...LIST]);
  await onBox("rm -f /var/lib/erf/updates.json");
  await looks();
  const asked = await update("");
  expect(asked).toContain("Internet: example.net. For posters.");
  expect(asked).not.toContain("example.org");
  expect(asked).toEndWith("ended with 2");
  expect((await ann.sees("apps/notes")).version).toBe("2.0-1");
  expect(await update("--yes")).toMatch(/is updated, to version 4\.0, at http[^]*ended with 0$/);
  expect((await ann.sees("apps/notes")).version).toBe("4.0-1");
  expect(await update("")).toContain("There is nothing newer");
});
