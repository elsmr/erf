// Someone has had a box for a while, with the newest version that is published. She gets one that can't start, and then the
// one that is about to be published, each by the erf-apply that she has. Then an address, one more update, and all of it on
// an empty box. Needs a box that checks/01 has been on, of which it leaves nothing. 11 minutes, so not for each pull request.
import { expect, setDefaultTimeout, test } from "bun:test";
import type { AddressPage, BoxInfo, PersonInfo } from "@erf/contract/request.ts";
import { onBox, putFile, restart, sendFile, until } from "../box.ts";
import { claims, PASSWORD, visitor } from "../person.ts";
import { choosesPlace } from "./place.ts";

setDefaultTimeout(600_000);
const MADE = "/root/made";
const SECRETS = "/var/lib/erf/secrets";
/** Of the box that is empty at first. */
const OTHER_PASSWORD = "another horse battery";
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
const series = NEW.replace(/\.[^.]*$/, "");
const [BAD, NEXT] = [`${series}.98`, `${series}.99`];

/** `line`: for a module. */
async function makes(version: string, line = "") {
  const source = FILE
    ? `tar -xzf ${MADE}/new.tar.gz --strip-components=1 -C $dir`
    : // With the Jackett of the catalog, as this box has no registry: see checks/01.
      "cp -r /var/lib/erf-src/. $dir; rm -rf $dir/{.changes,.github,checks,dev}; [ ! -e /var/lib/erf-check/jackett.yml ] || cp /var/lib/erf-check/jackett.yml $dir/apps/jackett/compose.yml";
  await onBox(`dir=/tmp/erf-${version}; rm -rf $dir; mkdir $dir; ${source}
    echo ${version} > $dir/VERSION
    ${line && `echo '{ ${line} }' > $dir/modules/check.nix; sed -i "s|^    ./apply.nix|&\\n    ./check.nix|" $dir/modules/erf.nix`}
    nix hash path $dir > ${MADE}/${version}.hash; tar -czf ${MADE}/${version}.tar.gz -C /tmp erf-${version}; rm -r $dir`);
}
await makes(NEW);
await makes(BAD, 'boot.kernelParams = [ "rdinit=/nope" ];');
await makes(NEXT, 'environment.etc.check.text = "";');

/** As `erf boxes install` leaves an empty box. */
async function startsWith(version: string, url = `file://${MADE}/${version}.tar.gz`) {
  await onBox(`settled
    systemctl stop erf-apply.{timer,path} "erf-app-*.target" erf-dashboard "erf-backup*"; systemctl stop "user@[345]????.service"
    rm -rf /etc/nixos/{*,.git}; tar -xzf ${MADE}/${version}.tar.gz -C /etc/nixos --strip-components=3 --wildcards "*/templates/box/*"
    cp /var/lib/erf-src/dev/test-vm.nix /etc/nixos/host.nix; sed -i "s|./test-registry.nix|{ systemd.timers.erf-updates.enable = false; }|" /etc/nixos/host.nix
    cd /etc/nixos; git init -qb master; git add -A
    nix flake lock /etc/nixos --override-input erf "${url}" 2> /dev/null
    git add -A; git -c user.name=erf -c user.email=erf@localhost commit -qm "box: install"
    nixos-rebuild boot --flake /etc/nixos#box > /tmp/switch.log 2>&1 || { tail -n 30 /tmp/switch.log; fail "${version} can't be built"; }
    nix-env -p /nix/var/nix/profiles/system --delete-generations old; /nix/var/nix/profiles/system/bin/switch-to-configuration boot
    for dir in /data/apps/* /data/realms/* /data/folders/* /data/.backup/*/* /data/.backup/*/*/*; do [ ! -e $dir ] || btrfs subvolume delete -R $dir > /dev/null || true; done
    rm -rf /etc/localtime /data/{*,.backup} /var/lib/erf /var/cache/erf /var/cache/private/erf*`);
  await restart();
}

await startsWith(published.version, published.url);
const ann = await claims("Ann");
const tom = visitor();
const paper = { code: "" };

const runs = () => onBox("jq -r .version /run/current-system/etc/erf/apply.json");
/** As erf-apply is told once the box found it in the list, which these are not in. */
const gets = (version: string) => onBox(`settled; ask_update ${version} "file://${MADE}/${version}.tar.gz" "$(cat ${MADE}/${version}.hash)"; settled`);

/** In its database. Who signs in to it does that through the box, which checks/209 tries. */
const norish = (query: string) => onBox(`d norish exec norish-db-1 psql -U postgres -d norish -v ON_ERROR_STOP=1 -tAc "${query}"`);
const recipe = () => norish("select name from check_recipe");
/** For the shell: the settings of Jackett, or with arguments for curl, changes them. At an address of its own it has no password. */
const JACKETT = `jackett() {
    local jar; jar=$(mktemp)
    curl -sL -m 30 -o /dev/null -b $jar -c $jar "localhost:9117/UI/Login?cookiesChecked=1"
    sed -n "s/^PASSWORD=/password=/p" ${SECRETS}/apps/jackett.env | tr -d "\\n" | curl -s -m 30 -o /dev/null -b $jar -c $jar -d @- localhost:9117/UI/Dashboard
    curl -s -m 30 -b $jar "$@" localhost:9117/api/v2.0/server/config; rm $jar
  }`;

/** What an update leaves alone, whatever the version. */
async function whatStays() {
  const people = ((await ann.sees("people")) as PersonInfo[]).map(({ id, name, role }) => [id, name, role]).toSorted();
  const files = await onBox(`cd /data/apps; stat -c "%n %u:%g %a" jackett norish photos
    grep -E "^(MASTER_KEY|POSTGRES_PASSWORD|OBSCURA_CDP_TOKEN)=" ${SECRETS}/apps/norish.env | sort | sha256sum
    jq -c "[.APIKey, .CacheTtl]" jackett/config/Jackett/ServerConfig.json | sha256sum`);
  return { people, files };
}
const timeZone = async () => (await ann.seesBox()).timeZone!.name;
const before = {} as { all: Awaited<ReturnType<typeof whatStays>>; me: BoxInfo["me"] };
/** Photos and Jackett run, and Norish was stopped. */
const isHealthy = async () => {
  const { photos, jackett, norish } = (await ann.seesBox()).apps;
  return [photos!, jackett!].every(({ running, healthy }) => running && healthy) && !norish!.running && norish!.busy === null;
};
async function isQuiet() {
  const { notices, apps } = await ann.seesBox();
  // That there is a new SSH key, it says for a while.
  expect(notices!.filter(({ kind }) => kind !== "ssh-key")).toEqual([]);
  for (const [name, { failure }] of Object.entries(apps)) expect(failure, name).toBeNull();
}
async function hasData() {
  expect(await onBox("in_app photos cat /data/note; curl -s localhost:9993/beach")).toBe("buy milk\nbeach");
  expect(await onBox(`${JACKETT}\njackett | jq .cache_ttl`)).toBe("1234");
  expect(await onBox("systemctl --failed --no-legend")).toBe("");
  expect(await onBox("git -C /etc/nixos status --porcelain"), "all settings are in git").toBe("");
}
/** What Ann had, as she left it. */
async function hasAll() {
  await onBox("settled");
  await until("her apps are healthy", isHealthy);
  await isQuiet();
  expect((await ann.seesBox()).me!.name).toBe("Ann");
  expect(await whatStays()).toEqual(before.all);
  expect((await tom.seesBox()).me!.name).toBe("Tom");
  await hasData();
}
async function backsUp() {
  await until("no backup is running", async () => !(await ann.seesBackups()).running);
  await until("no app is busy", async () => Object.values((await ann.seesBox()).apps).every(({ busy }) => busy === null));
  const start = Number(await onBox("date +%s"));
  await ann.does("backups");
  const { apps, config } = await until("there is a new backup of everything", async () => {
    const all = await ann.seesBackups();
    const saved = [all.apps.photos!, all.apps.jackett!, all.config];
    return !all.running && saved.every(({ backups }) => backups.some(({ time }) => time >= start - 2)) && all;
  });
  for (const [name, { warning }] of Object.entries({ ...apps, config })) expect(warning, name).toBeNull();
}

/** From another device at home. */
const opensAddress = () => onBox('home -o /dev/null -w "%{http_code}" https://$domain/');
const address = () => ann.sees("address") as Promise<AddressPage>;
const usesNames = () => onBox('serves_names; echo "nameserver 127.0.0.2" > /etc/resolv.conf');
const usesNamesNoMore = () => onBox("cp /tmp/https/resolv.conf /etc/resolv.conf");

test(`Ann has a box with ${published.version}, the newest that is published`, async () => {
  expect(await onBox("jq -r .nodes.erf.locked.narHash /etc/nixos/flake.lock"), "what is in the file").toBe(published.narHash);
  expect(await runs()).toBe(published.version);
  await ann.confirms();
  const { code } = await ann.does("people/add", { name: "Tom" });
  await tom.does("codes/use", { code, password: PASSWORD, device: "phone" });
});

test("Ann has two apps and one of her own", async () => {
  // As that version told people to write it.
  const readme = await onBox(`tar -xzOf ${MADE}/${published.version}.tar.gz --wildcards "*/templates/fleet/README.md"`);
  const example = [...readme.matchAll(/^```toml\n(.*?)^```/gms)].map(([, text]) => text).join("").replace("3000", "9993");
  expect(example, "an example in its README").toContain("9993");
  await onBox(`write_app /etc/nixos/apps/photos 9993 public.ecr.aws/docker/library/busybox:1.37@sha256:5b0da975d434fb4475a57a353c505122dffbe8b066b7414a3a4391e20bc41028 "exec httpd -f -p 9993 -h /library"
    sed -i 's|\\["./data:/data"\\]|["./data:/data", "./library:/library"]|' /etc/nixos/apps/photos/compose.yml`);
  await putFile("/etc/nixos/apps/photos/app.toml", example);
  await onBox("switch");
  for (const app of ["norish", "jackett"]) await ann.does(`apps/${app}/install`);
  await ann.installs("photos");
  await onBox('in_app photos sh -c "echo buy milk > /data/note; echo beach > /library/beach"');
  for (const app of ["jackett", "norish"]) {
    // They are downloaded.
    const { failure } = await until(`${app} is healthy`, async () => {
      const found = (await ann.seesBox()).apps[app]!;
      return found.busy === null && (found.healthy || found.failure) && found;
    }, 400);
    expect(failure, app).toBeNull();
  }
  await norish("create table check_recipe as select 'soup' as name");
  expect(await recipe(), "control: norish keeps it").toBe("soup");
  await until("jackett has settings", () => onBox(`${JACKETT}\njackett | jq -e .port`));
  await onBox(`${JACKETT}\njackett | jq -c '.cache_ttl = 1234' > /tmp/settings; jackett -H "Content-Type: application/json" -d @/tmp/settings > /dev/null; rm /tmp/settings`);
});

test("Ann makes a backup, and stops an app", async () => {
  await choosesPlace(ann);
  await ann.does("backups/apps/photos/on", { folder: "library" });
  await onBox("settled");
  await until("the photos are backed up too", async () => (await ann.seesBackups()).apps.photos!.folders.library!.on);
  await backsUp();
  await ann.confirms();
  paper.code = (await ann.does("backup-code/show")).code;
  await ann.does("apps/norish/stop");
  expect((await ann.app("norish")).failure).toBeNull();
  before.all = await whatStays();
  await hasAll();
});

test("Ann gets a version that can't start, and is back on hers with all of it", async () => {
  await gets(BAD);
  expect(await runs(), "control: it was installed").toBe(BAD);
  await restart();
  await onBox("serves_place");
  expect(await runs()).toBe(published.version);
  await until("it says that this was undone", async () => {
    const { installing, last } = (await ann.seesBox()).updates!;
    return installing === null && last?.version === BAD && last.failure?.reverted;
  });
  const { notices } = await ann.seesBox();
  expect(notices!.map(({ kind }) => kind)).toEqual(["update-failed"]);
  await ann.does(`notices/${notices![0]!.id}/dismiss`);
  await hasAll();
});

test(`Ann gets ${NEW}, with all of it`, async () => {
  await gets(NEW);
  expect(await runs()).toBe(NEW);
  await until("the update is over", async () => {
    const { installing, available, last } = (await ann.seesBox()).updates!;
    return installing === null && available === null && last?.version === NEW && last.failure === null;
  });
  await hasAll();
  expect(await timeZone()).toBeNull();
  // As her browser does, and then that of someone elsewhere.
  for (const timeZone of ["Europe/Stockholm", "Asia/Tokyo"]) await ann.does("time-zone", { timeZone, isFirst: true });
  expect(await timeZone()).toBe("Europe/Stockholm");
  await ann.does("apps/norish/start");
  expect((await ann.app("norish")).failure).toBeNull();
  await until("norish is healthy", async () => (await ann.seesBox()).apps.norish!.healthy);
  expect(await recipe()).toBe("soup");
  await ann.does("apps/norish/stop");
  expect((await ann.app("norish")).failure).toBeNull();
});

test("Ann goes on with her backups, and gets something back from one of before", async () => {
  await backsUp();
  await onBox("in_app photos rm /data/note");
  // The oldest, from before the photos themselves were in it: those stay.
  const oldest = (await onBox("erf-backup list photos")).split("\n").at(-1)!.split(" ")[0]!;
  await onBox(`erf-backup restore photos "" ${oldest} 2>&1`);
  await hasAll();
});

test("Ann gets an address, and an SSH key", async () => {
  await usesNames();
  const [domain, key] = (await onBox('echo "$domain $key"')).split(" ");
  await ann.confirms();
  await ann.does("address/on", { domain, key });
  const now = await until("the address is there", async () => {
    const found = await address();
    return ["on", "failed"].includes(found.state) && found;
  });
  expect(now).toMatchObject({ state: "on" });
  await hasAll();
  const { me } = await ann.seesBox();
  before.me = me;
  expect(await opensAddress()).toBe("200");
  await ann.confirms();
  await ann.does(`people/${me!.id}/ssh-key`, { key: "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIAABAgMEBQYHCAkKCwwNDg8QERITFBUWFxgZGhscHR4f laptop" });
  await backsUp();
});

test("Ann gets another version, and keeps the address", async () => {
  await gets(NEXT);
  expect(await runs()).toBe(NEXT);
  await hasAll();
  expect(await timeZone()).toBe("Europe/Stockholm");
  expect(await address()).toMatchObject({ state: "on" });
  expect(await opensAddress()).toBe("200");
  await backsUp();
  await until("no backup is running", async () => !(await ann.seesBackups()).running);
  await usesNamesNoMore();
});

test("Ann has all of it on an empty box, with the address", async () => {
  await startsWith(NEXT);
  await usesNames();
  await onBox(`[ ! -e ${SECRETS}/address.json ] && [ ! -e /data/apps/photos ] || fail "control: this is no empty box"`);
  // What a person types on a new box, before `erf boxes restore <box>`.
  await choosesPlace(await claims("Ann", OTHER_PASSWORD));
  await onBox(`settled; erf-backup restore-config <<< ${paper.code} 2>&1`);
  // As tryOut in packages/cli/erf.ts.
  await onBox(`$(realpath /var/lib/erf/deploy-system)/bin/switch-to-configuration test > /tmp/switch.log 2>&1 || { tail -n 30 /tmp/switch.log; fail "the settings do not start"; }
    git -C /etc/nixos pull -q --ff-only /var/lib/erf/deploy HEAD
    erf-backup finish-restore; settled; until_true curl -sf -o /dev/null localhost`);
  await tom.does("sign-in", { name: "Tom", password: PASSWORD, device: "phone" });
  await ann.does("sign-in", { name: "Ann", password: OTHER_PASSWORD, device: "laptop" });
  const { me } = await ann.seesBox();
  expect(me).toEqual(before.me);
  expect(await timeZone()).toBe("Europe/Stockholm");
  expect(await onBox("cat /var/lib/erf/ssh/admin"), "her SSH key").toMatch(new RegExp(` ${me!.id} .*laptop$`, "m"));
  await until("the address is back", async () => {
    const now = await address();
    return now.state === "on" && !now.problem && now.until !== null;
  });

  for (const app of ["photos", "jackett", "norish"]) await onBox(`erf-backup restore ${app} 2>&1`);
  await until("her apps are healthy", isHealthy);
  await isQuiet();
  expect(await opensAddress()).toBe("200");
  await hasData();
  // The first time it has to be downloaded, which the dashboard says.
  await until("norish is healthy", async () => {
    const { running, busy, healthy } = (await ann.seesBox()).apps.norish!;
    if (!running && !busy) await ann.ask("apps/norish/start", {});
    return healthy;
  }, 400);
  expect(await recipe()).toBe("soup");
  await usesNamesNoMore();
});
