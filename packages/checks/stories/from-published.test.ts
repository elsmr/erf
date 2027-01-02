// Someone has had a box for a while, with the newest version that is published, and gets the one that is about to be published, by
// the erf-apply that she has. Needs a box that checks/01 has been on, of which it leaves nothing.
import { expect, setDefaultTimeout, test } from "bun:test";
import type { PersonInfo } from "@erf/contract/request.ts";
import { onBox, putFile, restart, sendFile, until } from "../box.ts";
import { claims, PASSWORD, visitor } from "../person.ts";
import { choosesPlace } from "./place.ts";

setDefaultTimeout(600_000);
const MADE = "/root/made";
/** Only a release has what boxes download; without one, the same from the worktree. */
const FILE = process.env.ERF_FILE;

await onBox(`rm -rf ${MADE} /var/lib/check-s3; mkdir ${MADE}`);
if (FILE) await sendFile(FILE, `${MADE}/new.tar.gz`);
const published = JSON.parse(
  await onBox(`PATH=$PATH:$(nix build --no-link --print-out-paths nixpkgs#cosign)/bin $(nix build --no-link --print-out-paths nixpkgs#bun)/bin/bun -e '
    import { INDEX_URL, openIndex } from "/var/lib/erf-src/packages/common/release.ts";
    const { versions } = openIndex(await (await fetch(INDEX_URL)).text()).erf;
    console.log(JSON.stringify(versions.find(({ withdrawn }) => !withdrawn)));'`),
) as { version: string; url: string; sha256: string; narHash: string };
await onBox(`curl -sfL -o ${MADE}/${published.version}.tar.gz "${published.url}"; sha256sum -c <<< "${published.sha256}  ${MADE}/${published.version}.tar.gz"`);

const [major, minor] = published.version.split(".").map(Number);
const NEW = FILE ? await onBox(`tar -xzOf ${MADE}/new.tar.gz --wildcards "*/VERSION"`) : `${major}.${minor! + 1}.0`;
await onBox(`dir=/tmp/erf-${NEW}; rm -rf $dir; mkdir $dir
  ${FILE ? `tar -xzf ${MADE}/new.tar.gz --strip-components=1 -C $dir` : "cp -r /var/lib/erf-src/. $dir; rm -rf $dir/{.changes,.github,checks,dev}"}
  echo ${NEW} > $dir/VERSION
  nix hash path $dir > ${MADE}/${NEW}.hash; tar -czf ${MADE}/${NEW}.tar.gz -C /tmp erf-${NEW}; rm -r $dir`);

// Her own app, as that version told people to write it.
const readme = await onBox(`tar -xzOf ${MADE}/${published.version}.tar.gz --wildcards "*/templates/fleet/README.md"`);
const example = [...readme.matchAll(/^```toml\n(.*?)^```/gms)].map(([, text]) => text).join("").replace("3000", "9993");
expect(example, "an example in its README").toContain("9993");
await onBox(`write_app ${MADE}/photos 9993 public.ecr.aws/docker/library/busybox:1.37@sha256:5b0da975d434fb4475a57a353c505122dffbe8b066b7414a3a4391e20bc41028 "exec httpd -f -p 9993 -h /library"
  sed -i 's|\\["./data:/data"\\]|["./data:/data", "./library:/library"]|' ${MADE}/photos/compose.yml`);
await putFile(`${MADE}/photos/app.toml`, example);

// As `erf boxes install` leaves an empty box, but for that app.
await onBox(`settled
  systemctl stop erf-apply.{timer,path} "erf-app-*.target" erf-dashboard "erf-backup*"; systemctl stop "user@[345]????.service"
  rm -rf /etc/nixos/{*,.git}; tar -xzf ${MADE}/${published.version}.tar.gz -C /etc/nixos --strip-components=3 --wildcards "*/templates/box/*"
  mkdir -p /etc/nixos/apps; cp -r ${MADE}/photos /etc/nixos/apps/
  cp /var/lib/erf-src/dev/test-vm.nix /etc/nixos/host.nix; sed -i "s|./test-registry.nix|{ systemd.timers.erf-updates.enable = false; }|" /etc/nixos/host.nix
  cd /etc/nixos; git init -qb master; git add -A
  nix flake lock /etc/nixos --override-input erf "${published.url}" 2> /dev/null
  git add -A; git -c user.name=erf -c user.email=erf@localhost commit -qm "box: install"
  nixos-rebuild boot --flake /etc/nixos#box > /tmp/switch.log 2>&1 || { tail -n 30 /tmp/switch.log; fail "${published.version} can't be built"; }
  nix-env -p /nix/var/nix/profiles/system --delete-generations old; /nix/var/nix/profiles/system/bin/switch-to-configuration boot
  for dir in /data/apps/* /data/realms/* /data/folders/* /data/.backup/*/* /data/.backup/*/*/*; do [ ! -e $dir ] || btrfs subvolume delete -R $dir > /dev/null || true; done
  rm -rf /etc/localtime /data/{*,.backup} /var/lib/erf /var/cache/erf /var/cache/private/erf*`);
await restart();
const ann = await claims("Ann");
const tom = visitor();

const runs = () => onBox("jq -r .version /run/current-system/etc/erf/apply.json");
/** For the shell: asks Radicale, with the password that the box made for it. */
const RADICALE = `secrets=/var/lib/erf/secrets/apps/radicale.env name=$(cut -d: -f1 /data/apps/radicale/data/users)
  radicale() { curl -sSf -m 30 -u "$name:$(sed -n "s/^PASSWORD=//p" $secrets)" "$@"; }`;
const EVENT = "BEGIN:VCALENDAR\\r\\nVERSION:2.0\\r\\nPRODID:-//check//EN\\r\\nBEGIN:VEVENT\\r\\nUID:party\\r\\nDTSTAMP:20270101T120000Z\\r\\nDTSTART:20270201T120000Z\\r\\nSUMMARY:Party\\r\\nEND:VEVENT\\r\\nEND:VCALENDAR\\r\\n";
const party = () => onBox(`${RADICALE}\nradicale "localhost:5232/$name/plans/party.ics" | tr -d "\\r" | sed -n "s/^SUMMARY://p"`);
const note = () => onBox("in_app photos cat /data/note");

/** What an update leaves alone, whatever the version. */
async function whatStays() {
  const people = ((await ann.sees("people")) as PersonInfo[]).map(({ id, name, role }) => [id, name, role]).toSorted();
  const files = await onBox('cd /data/apps; stat -c "%n %u:%g %a" radicale photos; grep "^PASSWORD=" /var/lib/erf/secrets/apps/radicale.env | sha256sum');
  return { people, files };
}
const before = {} as { all: Awaited<ReturnType<typeof whatStays>>; backup: string };

/** What Ann had, as she left it: Radicale runs, and her own app was stopped. */
async function hasAll() {
  await onBox("settled");
  await until("her apps are as she left them", async () => {
    const { photos, radicale } = (await ann.seesBox()).apps;
    return radicale!.running && radicale!.healthy && !photos!.running && photos!.busy === null;
  });
  const { notices, apps, me } = await ann.seesBox();
  expect(notices).toEqual([]);
  for (const [name, { failure }] of Object.entries(apps)) expect(failure, name).toBeNull();
  expect(me!.name).toBe("Ann");
  expect((await tom.seesBox()).me!.name).toBe("Tom");
  expect(await whatStays()).toEqual(before.all);
  expect(await party()).toBe("Party");
  expect(await onBox("systemctl --failed --no-legend")).toBe("");
  expect(await onBox("git -C /etc/nixos status --porcelain"), "all settings are in git").toBe("");
}
/** Everything is saved by something that happens, such as choosing a place: that makes the first one. */
async function backsUp(happens: () => Promise<unknown>) {
  await until("no backup is running", async () => !(await ann.seesBackups()).running);
  await until("no app is busy", async () => Object.values((await ann.seesBox()).apps).every(({ busy }) => busy === null));
  // That of the settings starts by itself after a change, and what asks for another one then only gets that.
  const start = Number(await onBox("while [ $(systemctl is-active erf-backup-config) = activating ]; do sleep 0.1; done; date +%s"));
  await happens();
  const { apps, config } = await until("there is a new backup of everything", async () => {
    const all = await ann.seesBackups();
    const saved = [all.apps.photos!, all.apps.radicale!, all.config];
    return !all.running && saved.every(({ backups }) => backups.some(({ time }) => time >= start)) && all;
  });
  for (const [name, { warning }] of Object.entries({ ...apps, config })) expect(warning, name).toBeNull();
}

test(`Ann has a box with ${published.version}, the newest that is published`, async () => {
  expect(await onBox("jq -r .nodes.erf.locked.narHash /etc/nixos/flake.lock"), "what is in the file").toBe(published.narHash);
  expect(await runs()).toBe(published.version);
  await ann.confirms();
  const { code } = await ann.does("people/add", { name: "Tom" });
  await tom.does("codes/use", { code, password: PASSWORD, device: "phone" });
});

test("Ann has an app with a calendar, and one of her own with a note", async () => {
  await Promise.all(["photos", "radicale"].map((app) => ann.installs(app)));
  await onBox('in_app photos sh -c "echo buy milk > /data/note"');
  await until("Radicale is healthy", async () => (await ann.seesBox()).apps.radicale!.healthy);
  await onBox(`${RADICALE}
    radicale -X MKCALENDAR "localhost:5232/$name/plans/"
    printf '${EVENT}' | radicale -X PUT -H "Content-Type: text/calendar" --data-binary @- "localhost:5232/$name/plans/party.ics"
    [ "$(curl -s -o /dev/null -w "%{http_code}" "localhost:5232/$name/plans/party.ics")" = 401 ] || fail "control: it opens without the password"`);
});

test("Ann makes a backup, and stops an app", async () => {
  await backsUp(() => choosesPlace(ann));
  await ann.confirms();
  await ann.does("backup-code/show");
  await ann.does("apps/photos/stop");
  expect((await ann.app("photos")).failure).toBeNull();
  const [newest] = (await onBox("erf-backup list photos")).split("\n");
  Object.assign(before, { all: await whatStays(), backup: newest!.split(" ")[0]! });
  expect(before.backup).toMatch(/^[0-9a-f]{8}$/);
  await hasAll();
});

test(`Ann gets ${NEW}, with all of it`, async () => {
  // As erf-apply is told once the box found it in the list, which this one is not in.
  await onBox(`settled; ask_update ${NEW} "file://${MADE}/${NEW}.tar.gz" "$(cat ${MADE}/${NEW}.hash)"; settled`);
  expect(await runs()).toBe(NEW);
  await until("the update is over", async () => {
    const { installing, available, last } = (await ann.seesBox()).updates!;
    return installing === null && available === null && last?.version === NEW && last.failure === null;
  });
  await hasAll();
  await ann.does("apps/photos/start");
  expect((await ann.app("photos")).failure).toBeNull();
  await until("her own app is healthy", async () => (await ann.seesBox()).apps.photos!.healthy);
  expect(await note()).toBe("buy milk");
});

test("Ann goes on with her backups, and gets something back from one of before", async () => {
  await backsUp(() => ann.does("backups"));
  const ids = (await ann.seesBackups()).apps.photos!.backups.map(({ id }) => id.slice(0, 8));
  expect(ids, "the one of before, beside the new one").toContain(before.backup);
  await onBox("in_app photos rm /data/note");
  await onBox(`erf-backup restore photos "" ${before.backup} 2>&1`);
  await until("her own app is healthy", async () => (await ann.seesBox()).apps.photos!.healthy);
  expect(await note()).toBe("buy milk");
});
