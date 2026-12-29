// The box finds new versions by itself, with `erf update` and through the dashboard: only in a list that the release workflow
// signed, and only the version that someone saw. Needs a box that checks/01 just was on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { onBox, putFile, until } from "../box.ts";
import { SERVE } from "../notes.ts";
import { hashOf, MADE, makeVersion, type More } from "../versions.ts";
import { APPLIED, begin, ended } from "./begin.ts";

setDefaultTimeout(240_000);
type Listed = { version: string; kind: string; restart: boolean; withdrawn?: boolean; url: string; [more: string]: unknown };
type Index = { signed: string; erf: { channels: { stable: string; beta: string }; versions: Listed[] } };

const PATHS = await onBox('nix build --no-link --print-out-paths nixpkgs#{bun,cosign,openssl.bin} | sed "s|$|/bin|" | paste -sd:');
/** github.mts instead of GitHub and Sigstore. `env`: who signs, when it is not the release workflow. */
const github = (command: string, env = "") => onBox(`PATH=$PATH:${PATHS}; ${env} bun --no-install ${MADE}/github.mts ${command}`);
await putFile(`${MADE}/github.mts`, await Bun.file(join(import.meta.dirname, "github.mts")).text());
await github(`make ${MADE}`);
const LOOKS_HERE: More = {
  nix: `networking.hosts."127.0.0.1" = [ "raw.githubusercontent.com" "github.com" "release-assets.githubusercontent.com" ]; security.pki.certificateFiles = [ ./web.crt ];
    systemd.services.erf-updates = { path = lib.mkBefore [ "${MADE}" ]; environment.NODE_EXTRA_CA_CERTS = "${MADE}/web.crt"; };`,
  also: `cp ${MADE}/web.crt $dir/modules/`,
};
const { ann, runs } = await begin("0.1.0", SERVE, LOOKS_HERE);
for (const version of ["0.2.0", "0.2.1", "0.2.2", "0.3.0"]) await makeVersion(version, "older", SERVE, LOOKS_HERE);

const versionOf = (version: string, hash: string): Listed => ({
  version, date: "2027-01-11", kind: "fixes", notes: [`{box} is faster than ${version}.`], sha256: "", narHash: hash, size: 1, restart: false, boot: [],
  url: `https://github.com/elsmr/erf/releases/download/v${version}/erf.tar.gz`,
});
const hashes = { "0.1.0": await hashOf("0.1.0"), "0.2.0": await hashOf("0.2.0"), "0.2.2": await hashOf("0.2.2"), "0.3.0": await hashOf("0.3.0") };
/** Publishes the list with that number. The hash of 0.2.1 in it is of another one. */
async function publish(serial: number, change: (index: Index) => Index = (index) => index, env = "") {
  const index = change({
    signed: new Date().toISOString(),
    erf: {
      channels: { stable: "0.2.0", beta: "0.3.0" },
      versions: [{ ...versionOf("0.3.0", hashes["0.3.0"]), withdrawn: true }, versionOf("0.2.1", hashes["0.1.0"]), versionOf("0.2.0", hashes["0.2.0"]), versionOf("0.1.0", hashes["0.1.0"])],
    },
  });
  await putFile(`${MADE}/list`, JSON.stringify({ serial, ...index }));
  await github(`sign ${MADE} ${MADE}/list`, env);
}
const withVersions = (change: (versions: Listed[]) => Listed[]) => (index: Index): Index => ({ ...index, erf: { ...index.erf, versions: change(index.erf.versions) } });
const withStable = (index: Index, stable: string): Index => ({ ...index, erf: { ...index.erf, channels: { ...index.erf.channels, stable } } });
/** What goes wrong at GitHub. */
const goesWrong = (mode: string) => onBox(`echo ${mode} > ${MADE}/mode`);
const goesWell = () => onBox(`rm ${MADE}/mode`);

/** For the shell: `erf update`, with whether it worked on its last line. */
const command = (version: string) => `NODE_EXTRA_CA_CERTS=${MADE}/web.crt PATH=${MADE}/bin:$PATH:${PATHS} erf update ${version} 2>&1 && echo true || echo false`;
const resultOf = (printed: string) => {
  const lines = printed.split("\n");
  return { worked: lines.at(-1) === "true", text: lines.slice(0, -1).join("\n"), end: lines.at(-2) ?? "" };
};
const update = async (version = "") => resultOf(await onBox(command(version)));

/** The box, and whether erf-apply was asked for anything. */
const now = () => onBox(`git -C /etc/nixos rev-parse HEAD; readlink /nix/var/nix/profiles/system; readlink -f /run/current-system
  d notes inspect -f "{{.State.StartedAt}}" notes-web-1; ls /var/lib/erf/update 2> /dev/null || true; ls /var/lib/erf/apply/update-*.json | wc -l`);
async function refuses(what: string, reason: string, version = "0.2.0") {
  const before = await now();
  expect(before, "control: nothing is asked").not.toContain("/var/lib/erf/update");
  const { worked, end } = await update(version);
  expect(worked, what).toBe(false);
  expect(end, what).toContain(reason);
  expect(await now(), what).toBe(before);
}
const seenSerial = () => onBox("cat /var/lib/erf/seen-serial 2> /dev/null || true");

test("without internet, or when GitHub does something odd, there is no list", async () => {
  await refuses("no internet", "can't reach GitHub");
  await onBox(`systemd-run -q --unit=check-github --collect -E PATH="$PATH:${PATHS}" bash -c 'exec bun --no-install ${MADE}/github.mts serve ${MADE}'`);
  await publish(5);
  await onBox(`until_true curl -s --cacert ${MADE}/web.crt -o /dev/null https://github.com`);
  for (const [mode, reason] of Object.entries({
    down: "doesn't have the list",
    redirect: "points somewhere else",
    endless: "far too long",
    slow: "can't reach GitHub",
    "no-sigstore": "can't reach sigstore.dev",
    clock: "clock is wrong",
  })) {
    await goesWrong(mode);
    await refuses(mode, reason);
  }
  await goesWell();
  expect(await seenSerial(), "it accepted none").toBe("");
});

test("the list says what is newer, and what changes", async () => {
  const { worked, text } = await update();
  expect(worked).toBe(true);
  expect(text).toMatch(/runs version 0\.1\.0\.[^]*0\.2\.1  \(2027-01-11, fixes, beta\)[^]*0\.2\.0  \(2027-01-11, fixes\)[^]*- erf is faster than 0\.2\.0\.[^]*To install one/);
  expect(text, "withdrawn").not.toContain("0.3.0");
  expect(text).not.toContain("This list is from");
  expect(await seenSerial()).toBe("5");
});

test("a list that the release workflow didn't sign is refused", async () => {
  const WORKFLOW = "elsmr/erf/.github/workflows/release.yml@refs/heads/master";
  for (const [what, env, reason] of [
    ["another repository", "REPO_NAME=other/erf", "not made by the release workflow"],
    ["another workflow", `WORKFLOW=${WORKFLOW.replace("release", "checks")}`, "not made by the release workflow"],
    ["another branch", `WORKFLOW=${WORKFLOW.replace("master", "other")}`, "not made by the release workflow"],
    ["without approval", "ENVIRONMENT=other", "nobody approved"],
  ] as const) {
    await publish(6, undefined, env);
    await refuses(what, reason);
  }
  await publish(6);
  await onBox(`sed -i "s/faster/slower/" ${MADE}/index.json; grep -q slower ${MADE}/index.json`);
  await refuses("a changed list", "not made by the release workflow");
  await onBox(`jq -c '.bundle = {}' ${MADE}/index.json > ${MADE}/x; mv ${MADE}/x ${MADE}/index.json`);
  await refuses("without a signature", "not made by the release workflow");
  await onBox(`echo "<html>" > ${MADE}/index.json`);
  await refuses("something else", "not a list of versions");
});

test("an old list is refused, and what can't be right in one", async () => {
  await publish(4);
  await refuses("an older list", "an old one");
  expect(await seenSerial(), "only of those it accepted").toBe("5");
  await publish(6, withVersions((all) => all.map((one) => (one.version === "0.2.0" ? { ...one, url: one.url.replace("elsmr", "other") } : one))));
  await refuses("another address", "is not where");
  await publish(7, withVersions((all) => all.filter(({ version }) => version !== "0.1.0")));
  await refuses("from before the version that runs", "doesn't have 0.1.0");
  expect(await seenSerial(), "only of those it accepted").toBe("6");
});

test("versions that are not to be had", async () => {
  await publish(7);
  await refuses("a withdrawn one", "was withdrawn", "0.3.0");
  await refuses("an unknown one", "there is no version 0.9.0", "0.9.0");
  await refuses("an address", "there is no version https", "https://example.org/erf.tar.gz");
});

test("a second update at the same time is refused", async () => {
  await onBox("systemctl stop erf-apply.path; touch /var/lib/erf/update");
  const { worked, text } = await update("0.2.0");
  expect(worked).toBe(false);
  expect(text).toContain("being updated right now");
  await onBox('[ ! -s /var/lib/erf/update ] || fail "it asked for it all the same"; rm /var/lib/erf/update; systemctl start erf-apply.path');
});

test("with a clock that is wrong the box says so", async () => {
  await onBox("systemctl stop systemd-timesyncd");
  // The certificates are from today.
  for (const days of [-2000, 60]) {
    const { worked, text } = resultOf(await onBox(`at=$(date +%s) up=$(cut -d. -f1 /proc/uptime)
      date -s @$((at + ${days} * 86400)) > /dev/null
      printed=$(${command("0.2.0")})
      date -s @$((at + $(cut -d. -f1 /proc/uptime) - up)) > /dev/null
      echo "$printed"`));
    expect(worked, `${days} days`).toBe(false);
    expect(text, `${days} days`).toContain("clock is wrong");
    expect(await onBox("ls /var/lib/erf/update 2> /dev/null || true")).toBe("");
  }
  await onBox("systemctl start systemd-timesyncd");
  // The stand-in works out its Date header once a second.
  await Bun.sleep(2000);
});

const nowWithoutAsked = async () => (await now()).split("\n").slice(0, -1);

test("a file that is not the one in the list is refused", async () => {
  const before = await nowWithoutAsked();
  const { worked, text } = await update("0.2.1");
  expect(worked).toBe(false);
  expect(text).toContain("version 0.2.1 is not the one that was published");
  expect(await nowWithoutAsked()).toEqual(before);
  expect(await ended()).toMatchObject({ state: "failed", reason: "version 0.2.1 is not the one that was published" });
});

test("a good version is installed, over https", async () => {
  const { worked, text } = await update("0.2.0");
  expect(worked, text).toBe(true);
  expect(text).toEndWith("This box runs version 0.2.0.");
  expect(await ended()).toMatchObject(APPLIED);
  await runs("0.2.0");
  // Or `erf pull` would not take it.
  expect(JSON.parse(await onBox("git -C /etc/nixos show HEAD:flake.lock | jq -c '.nodes.erf.locked | del(.lastModified, .narHash)'"))).toEqual({
    type: "tarball",
    url: "https://github.com/elsmr/erf/releases/download/v0.2.0/erf.tar.gz",
  });
  await refuses("an older version", "is older than 0.2.0", "0.1.0");
  await refuses("the version that runs", "already runs", "0.2.0");
});

test("the version that runs is withdrawn and the list is old: it says so", async () => {
  await publish(8, (index) => ({
    ...withVersions((all) => all.filter(({ version }) => version !== "0.2.1").map((one) => (one.version === "0.2.0" ? { ...one, withdrawn: true } : one)))(index),
    signed: "2026-01-01T00:00:00Z",
  }));
  const { worked, text } = await update();
  expect(worked).toBe(true);
  expect(text).toMatch(/runs version 0\.2\.0, which was withdrawn\.[^]*nothing newer[^]*This list is from 2026-01-01/);
});

// --- through the dashboard, which is not root ---

const hasLooked = () => until("the box has looked", async () =>
  (await onBox("ls /run/erf/requests/{look-for-updates,install-newest} 2> /dev/null || true; systemctl is-active erf-updates || true")) === "inactive");
const known = async () => (await ann.seesBox()).updates!;
/** Else it doesn't look again within a minute. */
const forgets = () => onBox("rm /var/lib/erf/updates.json");
const withNewest = (index: Index) => withVersions((all) => [{ ...versionOf("0.2.2", hashes["0.2.2"]), kind: "security", restart: true }, ...all])(withStable(index, "0.2.2"));

test("Ann is not offered an older version, and asking for it does nothing", async () => {
  const { platform, updates } = await ann.seesBox();
  expect(platform).toEqual({ version: "0.2.0", updated: expect.any(Number) });
  expect(updates!.available).toBeNull();
  await publish(9, (index) => withStable(index, "0.1.0"));
  await ann.does("updates/look");
  await hasLooked();
  expect(await known()).toMatchObject({ available: null, problem: null });
  await ann.does("updates/install", { version: "0.1.0" });
  await hasLooked();
  expect(await ended()).toMatchObject({ ...APPLIED, version: "0.2.0" });
});

test("Ann hears of a list of someone else, and of GitHub being down", async () => {
  await publish(10, withNewest, "REPO_NAME=other/erf");
  await goesWrong("real-sigstore");
  await forgets();
  await ann.does("updates/look");
  await hasLooked();
  expect(await known()).toMatchObject({ available: null, problem: "refused" });
  await goesWrong("down");
  await ann.does("updates/install", { version: "0.2.2" });
  await hasLooked();
  await goesWell();
  expect(await known()).toMatchObject({ available: null, problem: "unreachable", installing: null });
});

test("a folder in place of a request is only moved away", async () => {
  await onBox("runuser -u erf -- mkdir -p /run/erf/requests/look-for-updates/x");
  await hasLooked();
  await onBox("rm -r /run/erf/requests/look-for-updates.*");
});

test("Ann gets only the version that she saw, whatever the dashboard writes in its request", async () => {
  await publish(10, withNewest);
  await ann.does("updates/look");
  await hasLooked();
  expect((await known()).available).toMatchObject({ version: "0.2.2", kind: "security", restart: true });
  expect((await ann.seesBox()).notices!.find(({ kind }) => kind === "update-available")).toMatchObject({ version: "0.2.2" });
  const before = await now();
  await ann.does("updates/install", { version: "0.2.1" });
  await hasLooked();
  expect(await known()).toMatchObject({ problem: "newer", available: { version: "0.2.2" }, installing: null });
  await onBox(`runuser -u erf -- sh -c 'echo "{\\"version\\":\\"0.1.0\\",\\"url\\":\\"https://example.org\\"}" > /run/erf/requests/.x; mv /run/erf/requests/.x /run/erf/requests/install-newest'`);
  await hasLooked();
  await onBox(`runuser -u erf -- ln -s ${MADE}/0.2.2.hash /run/erf/requests/install-newest`);
  await hasLooked();
  expect(await now()).toBe(before);
});

test("Ann installs the newest", async () => {
  await ann.does("updates/install", { version: "0.2.2" });
  await until("the dashboard says that it is being installed", async () => (await known()).installing !== null);
  await hasLooked();
  expect(await ended()).toMatchObject(APPLIED);
  await runs("0.2.2");
  expect((await ann.seesBox()).platform!.version).toBe("0.2.2");
  expect(await known()).toMatchObject({ available: null, installing: null, last: { version: "0.2.2", failure: null } });
});
