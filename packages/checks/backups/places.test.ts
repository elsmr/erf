// Someone adds a place for backups, changes it and removes it, and what the box keeps to sign in there never goes to another
// server, also when the dashboard's own process asks for that. Needs a new box that checks/01 has been on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { onBox, putFile, until } from "../box.ts";
import { answers, backsUp, beginWithBackups, isBackedUp, savesSettings, SECRETS, settled, signInOf, troubles, UUID, VAULT } from "./begin.ts";

setDefaultTimeout(300_000);
const ann = await beginWithBackups();
const EXTRA = { kind: "ssh", host: "127.0.0.1", user: "vault", path: "extra/box" };
const HERS = "sftp://vault@127.0.0.1:22/extra/box";

const setUp = async () => {
  const { setup, places } = await until("the place is set up", async () => {
    const now = await ann.seesBackups();
    return ["done", "failed"].includes(now.setup!.state) && now;
  });
  return { state: setup!.state, code: setup!.warning?.code ?? null, setup: setup!, places };
};
async function saves(name: string, wish: unknown) {
  await ann.confirms();
  await ann.does(`backups/places/${name}/save`, wish);
  return setUp();
}
async function removes(name: string) {
  await ann.confirms();
  await ann.does(`backups/places/${name}/remove`, { understood: true });
  await Bun.sleep(2000);
  const now = await setUp();
  await settled();
  return now;
}
const troubleAt = async (name: string) => troubles(await ann.seesBackups()).places[name];

/** What someone in the dashboard's process can do: writes such a request to root, past the checks of the dashboard. */
const writes = (directory: string, request: unknown) =>
  onBox(`runuser -u erf -- bash -c 'f=/run/erf/${directory}/check; cat > $f.tmp; mv $f.tmp $f.json' <<'JSON'\n${JSON.stringify(request)}\nJSON`);
async function asksRoot(request: unknown) {
  await writes("backup-setup", request);
  await Bun.sleep(2000);
  const now = await setUp();
  await settled();
  return now;
}
/** To erf-apply, which only changes the configuration. */
async function pointsExtraTo(repository: string) {
  await writes("requests", { app: "backup:extra", place: { repository } });
  await Bun.sleep(1000);
  await settled();
  await savesSettings();
}

/** Another computer, as far as ssh can tell. */
async function startsOtherServer() {
  await putFile("/tmp/sshd", `Port 2222
HostKey /tmp/hostkey
UsePAM yes
PasswordAuthentication yes
Subsystem sftp internal-sftp
PidFile none
Banner /tmp/banner`);
  await onBox(`systemctl stop check-sshd 2> /dev/null || true; rm -f /tmp/hostkey*; ssh-keygen -q -t ed25519 -N "" -f /tmp/hostkey
    systemd-run -q --collect --unit=check-sshd "$(systemctl cat sshd | grep -oE '/nix/store/[^ ]*/bin/sshd' | head -n 1)" -D -f /tmp/sshd; sleep 1`);
}
const signInsThere = async () => Number(await onBox('journalctl --sync; journalctl -b --no-pager -o cat -u check-sshd | grep -cE "^(Accepted|Failed) " || true'));

test("Ann types a wrong password: nothing is kept", async () => {
  expect(await saves("extra", { place: EXTRA, secret: "wrong" })).toMatchObject({ state: "failed", code: "sign-in-refused" });
  expect((await ann.seesBackups()).places.extra).toBeUndefined();
  expect(await onBox(`ls -A ${SECRETS} | grep extra || true`)).toBe("");
});

test("Ann adds a place with a password, and what is saved goes there too", async () => {
  const { state, code, setup, places } = await saves("extra", { place: EXTRA, secret: "letmein" });
  expect({ state, code, name: setup.name }).toEqual({ state: "done", code: null, name: "extra" });
  expect(Date.now() / 1000 - setup.time).toBeLessThan(600);
  expect(places.extra).toMatchObject({ preset: false, place: { user: "vault" } });
  expect(await onBox("git -C /etc/nixos show HEAD:state.json | jq -r .backup.places.extra.repository")).toBe(HERS);
  await settled();
  await isBackedUp(ann);
  await answers("jackett");
  expect((await ann.seesBackups()).apps.jackett!.backups.map(({ place }) => place)).toContain("extra");
});

test("her password is only where it belongs", async () => {
  expect(await onBox(`stat -c %U:%a ${signInOf("extra")}; grep -c letmein ${signInOf("extra")}`)).toBe("root:600\n1");
  expect(await onBox("grep -rlF letmein /var/lib/erf/apply /var/lib/erf/backup /etc/nixos/state.json || true")).toBe("");
  expect(await onBox('journalctl -b --no-pager -u "erf-*" | grep -F letmein || true')).toBe("");
});

test("her password goes to no other server, whoever asks root", async () => {
  await startsOtherServer();
  const before = await signInsThere();
  const others = ["sftp://vault@LOCALHOST:22/extra/box", "sftp://vault@127.0.0.1:2222/extra/box", "sftp://ann@127.0.0.1:22/extra/box", "sftp://vault@127.0.0.1:22/evil", "s3:http://127.0.0.1:9024/box"];
  for (const repository of others) expect(await asksRoot({ name: "extra", setting: { repository } }), repository).toMatchObject({ state: "failed", code: "sign-in-elsewhere" });
  const { state, code, places } = await asksRoot({ name: "offsite", setting: { repository: "sftp://vault@127.0.0.1:2222/backups" } });
  expect({ state, code, preset: places.offsite!.preset }).toEqual({ state: "failed", code: "sign-in-elsewhere", preset: true });
  await pointsExtraTo("sftp://vault@127.0.0.1:2222/extra/box");
  expect([await troubleAt("extra"), await troubleAt("offsite")]).toEqual(["sign-in-elsewhere", null]);
  expect(await signInsThere()).toBe(before);
  await pointsExtraTo(HERS);
  expect(await troubleAt("extra")).toBeNull();
});

test("Ann moves the place to another address, with the password again", async () => {
  const there = { ...EXTRA, port: 2222 };
  const before = await signInsThere();
  await ann.confirms();
  expect((await ann.ask("backups/places/extra/save", { place: there })).status, "without it").toBe(400);
  expect(await saves("extra", { place: there, secret: "letmein" })).toMatchObject({ state: "done" });
  await settled();
  expect(await troubleAt("extra")).toBeNull();
  expect(await signInsThere(), "control: who signs in there is seen").toBeGreaterThan(before);
});

test("nor does it go to a server that waits with asking until the change is refused", async () => {
  const repository = "sftp://mallory@127.0.0.1:2222/box";
  await pointsExtraTo(repository);
  expect(await troubleAt("extra")).toBe("sign-in-elsewhere");
  const failsAsMallory = (since: string) => onBox(`journalctl --sync; journalctl --since "@${since}" --no-pager -o cat -u check-sshd | grep "^Failed .* mallory" || true`);
  expect(await asksRoot({ name: "extra", setting: { repository }, secret: "wrong" })).toMatchObject({ state: "failed", code: "sign-in-refused" });
  expect(await failsAsMallory("0"), "control: another password is seen").not.toBe("");
  const before = await signInsThere();
  const since = await onBox("date +%s; systemctl stop erf-apply.path");
  await writes("backup-setup", { name: "extra", setting: { repository }, secret: "theirs" });
  await until("it waits for erf-apply", async () => (await onBox("ls /run/erf/requests")).includes(".json"));
  expect(await signInsThere(), "control: her own password works there").toBeGreaterThan(before);
  // sshd reads its banner first, which can be a pipe.
  await onBox(`sleep 2; while [ "$(systemctl show -P ActiveState erf-backup-config)" = activating ]; do sleep 1; done
    mkfifo /tmp/banner; systemctl start --no-block erf-backup-config; sleep 10
    [ -n "$(ss -Hltn "sport = :2222")" ] || fail "control: that server is not there"
    [ -z "$(ss -Htn state established "sport = :2222")" ] || fail "the box is at that server, before the change is through"
    runuser -u erf -- bash -c 'for f in /run/erf/requests/*.json; do echo nonsense > $f.tmp; mv $f.tmp $f; done'
    systemctl start erf-apply.path`);
  expect((await setUp()).state).toBe("failed");
  await onBox("sleep 5 <> /tmp/banner; rm /tmp/banner");
  await settled();
  expect(await failsAsMallory(since)).toBe("");
  await pointsExtraTo("sftp://vault@127.0.0.1:2222/extra/box");
  expect(await troubleAt("extra")).toBeNull();
});

test("nor to another computer at the same address, which is trusted for another place", async () => {
  await startsOtherServer();
  const decoy = { name: "decoy", setting: { repository: "sftp://vault@127.0.0.1:2222/decoy" }, secret: "letmein\n", trustNewHost: true };
  expect((await asksRoot(decoy)).state).toBe("done");
  expect([await troubleAt("decoy"), await troubleAt("extra")]).toEqual([null, "other-host"]);
  expect(await saves("extra", { secret: "letmein", trustNewHost: true })).toMatchObject({ state: "done" });
  await settled();
  expect(await troubleAt("extra")).toBeNull();
  await removes("decoy");
  expect(await saves("extra", { place: EXTRA, secret: "letmein" })).toMatchObject({ state: "done" });
  await settled();
  expect(await troubleAt("extra")).toBeNull();
  await onBox("systemctl stop check-sshd; rm /tmp/sshd /tmp/hostkey*");
});

test("Ann removes the place: the box forgets how to sign in, and the backups stay there", async () => {
  await ann.confirms();
  expect((await ann.ask("backups/places/extra/remove", {})).status, "without a warning").toBe(409);
  const { state, places } = await removes("extra");
  expect({ state, extra: places.extra }).toEqual({ state: "done", extra: undefined });
  expect(await onBox(`ls ${signInOf("extra")} 2> /dev/null || true; ls ${VAULT}/extra/box/config`)).toBe(`${VAULT}/extra/box/config`);
});

test("the same at the command line", async () => {
  const add = (password: string) => onBox(`erf backup add-place vault@127.0.0.1/extra/box --json <<< ${password}`);
  await expect(add("wrong")).rejects.toThrow("The sign-in doesn’t work");
  expect(JSON.parse(await add("letmein"))).toMatchObject({ name: "offsite-2", kind: "ssh" });
  await isBackedUp(ann);
  await settled();
  expect(await troubleAt("offsite-2")).toBeNull();
  expect(await onBox("erf backup places")).toContain("vault@127.0.0.1:22/extra/box");
  await expect(onBox("erf backup remove-place offsite-2")).rejects.toThrow("The backups that are there stay. To go on, add --yes");
  await onBox("erf backup remove-place offsite-2 --yes");
  expect((await ann.seesBackups()).places["offsite-2"]).toBeUndefined();
  await settled();
});

test("Ann removes a place of host.nix, and only a disk on USB can take its place", async () => {
  expect((await removes("usb")).places.usb).toBeUndefined();
  const ownDisk = await onBox("blkid -o value -s UUID $(findmnt -no SOURCE /data)");
  for (const disk of [ownDisk, UUID]) {
    await ann.confirms();
    await ann.does("backups/places/usb/save", { place: { kind: "disk", disk } });
    await Bun.sleep(2000);
    expect(await setUp(), disk).toMatchObject({ state: "failed", code: "unplugged" });
    expect((await ann.seesBackups()).places.usb).toBeUndefined();
  }
  expect(await ann.sees("backups/disks")).toBeArray();
  await onBox(`cd /etc/nixos; jq 'del(.backup)' state.json > /tmp/state.json; cp /tmp/state.json state.json; switch`);
  await settled();
  expect((await ann.seesBackups()).places.usb!.preset).toBe(true);
  await backsUp();
  await answers("jackett");
});
