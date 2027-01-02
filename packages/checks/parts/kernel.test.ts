// Versions with another kernel, for which the box restarts by itself. One on which Bun doesn't run, so no dashboard and no
// erf-apply: after three tries the box is back on the old kernel, with its data and what was waiting. And a good one, also when
// the power goes off right after that restart. After a change of the kernel, of modules/machine.nix, or of what erf-apply or
// erf-started does around a restart. The other kernel is a download. Needs a box that checks/01 just was on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { cutPowerDuring, onBox, onBoxSoon, until } from "../box.ts";
import { note, SERVE, writeNote } from "../notes.ts";
import { claims } from "../person.ts";
import { answers, APPLIED, built, ended, hands, hasImage, isApplied, isJudged, isKeptAside, lineOf, NOT_STARTED, OTHER_KERNEL, resumed, system, undone, versionNow } from "../updates/begin.ts";
import { ask, goTo, makeVersion, startsAt, urlOf } from "../versions.ts";

setDefaultTimeout(400_000);
const kernel = () => onBoxSoon("uname -r");
const bootId = () => onBoxSoon("cat /proc/sys/kernel/random/boot_id");
const isRestarted = (before: string) => until("the box restarts", async () => (await bootId()) !== before);
const first = await kernel();

// As when Bun doesn't run on that kernel. With a dashboard that is broken by itself erf-apply would undo it, long before erf-started.
const NO_BUN = `${OTHER_KERNEL} boot.kernelParams = [ "check.nobun" ];
  systemd.services.erf-dashboard.unitConfig.ConditionKernelCommandLine = "!check.nobun"; systemd.services.erf-apply.unitConfig.ConditionKernelCommandLine = "!check.nobun";
  systemd.services.erf-started.environment.LIMIT = lib.mkForce "12";`;
await Promise.all([
  makeVersion("one", "busybox", SERVE),
  makeVersion("nobun", "older", `echo changed > /data/note; ${SERVE}`, { nix: NO_BUN }),
  // With the other kernel its app waits for a file: time to cut the power before erf-apply is done.
  makeVersion("good", "older", `uname -r | grep -qxF ${first} || until [ -e /data/go ]; do sleep 0.2; done; ${SERVE}`, {
    nix: OTHER_KERNEL,
    also: "sed -i 's|interval: 2s|interval: 2s, start_period: 90s|' $dir/apps/notes/compose.yml; grep -q start_period $dir/apps/notes/compose.yml",
  }),
]);
const downloads = async () => {
  const start = Date.now();
  await onBox(`cp -r /etc/nixos /tmp/ahead; nix build --no-link --no-write-lock-file --override-input erf "${urlOf("good")}" /tmp/ahead#nixosConfigurations.box.config.system.build.toplevel 2> /tmp/ahead.log || { tail /tmp/ahead.log; exit 1; }`);
  console.log(`the other kernel: ${((Date.now() - start) / 1000).toFixed(1)} s`);
};
// Meanwhile, so that the updates don't wait for it.
const downloaded = downloads();
await startsAt("one", ["notes"]);
const ann = await claims("Ann");
await answers("notes");
await writeNote("buy milk");

const placeWaiting = () => onBox('jq -r ".backup.places.waiting.disk // \\"not there\\"" /etc/nixos/state.json');
/** That version and nothing else: in git, now, at the next start, and in the app, with what Ann wrote. */
async function runs(version: string) {
  expect(await versionNow()).toBe(version);
  expect(await onBox("readlink -f /run/booted-system/kernel"), "the kernel of its version").toBe(await onBox("readlink -f /run/current-system/kernel"));
  expect(await onBox("git -C /etc/nixos diff --name-only HEAD"), "changes that are not in git").toBe("");
  const wanted = await built();
  expect(await system(), "what runs").toBe(wanted);
  expect(await onBox("readlink -f /nix/var/nix/profiles/system"), "what starts next time").toBe(wanted);
  await until("Notes has the image of that version", hasImage);
  await answers("notes");
  expect(await note()).toBe("buy milk");
  await until("the dashboard answers", ann.seesBox);
}

// A VM has no USB controller that can save power, so nothing here says that a disk works.
test("the power saving of USB 2 is off, with the bit that this kernel has for it", async () => {
  const bit = await onBox(`src=$(nix build --no-link --print-out-paths /etc/nixos#nixosConfigurations.box.config.boot.kernelPackages.kernel.src 2> /dev/null)
    tar -xOf $src --wildcards '*/drivers/usb/host/xhci.h' | sed -nE 's/^#define XHCI_HW_LPM_DISABLE\\s+BIT_ULL\\(([0-9]+)\\)$/\\1/p'`);
  expect(bit).toMatch(/^[0-9]+$/);
  expect(await onBox("$(cat /proc/sys/kernel/modprobe) xhci_hcd; cat /sys/module/xhci_hcd/parameters/quirks")).toBe(String(2 ** Number(bit)));
});

const bad = { kernel: "", system: "" };
test("another kernel, on which Bun doesn't run: the box restarts into it, and nobody gets a dashboard", async () => {
  await downloaded;
  const before = await bootId();
  await onBox("systemctl stop erf-apply.path");
  await hands("waiting", { app: "backup:waiting", place: { disk: "none" } });
  // Of a dashboard that was broken into, to keep the box from restarting.
  await hands("odd", { app: "notes", update: { toString: 1, valueOf: 1 } });
  await hands("x".repeat(245), { app: "notes", update: "9.9-1" });
  await onBox(`${ask("nobun")}; systemctl start erf-apply.path`);
  await isRestarted(before);
  Object.assign(bad, { kernel: await kernel(), system: await system() });
  expect(bad.kernel, "control: it is another one").not.toBe(first);
  expect(await onBoxSoon("systemctl is-active erf-dashboard erf-apply || true"), "control").toBe("inactive\ninactive");
});

test("after three tries the box is back on the old kernel, with the data of before and the change that was waiting", async () => {
  await until("the old kernel is back", async () => (await kernel()) === first, 300);
  expect(await lineOf(bad.system)).toEndWith("+0-3");
  await isJudged();
  await onBox("systemctl start erf-apply");
  expect(await ended()).toMatchObject(undone(`${NOT_STARTED}: the dashboard does not answer`));
  await isApplied("waiting");
  await onBox("settled");
  expect(await placeWaiting()).toBe("none");
  await runs("one");
  await isKeptAside();
  expect(await lineOf(await system()), "power cuts can't use it up").not.toContain("+");
  expect(await onBox("ls /var/lib/erf/failed-start.json 2> /dev/null || true"), "or it can say the same about another start").toBe("");
});

test("a good one: the power goes off right after the restart, and the new version runs on its kernel", async () => {
  const before = await bootId();
  await onBox(goTo("good"));
  await isRestarted(before);
  await cutPowerDuring(`until_true eval "jq -e '.restarting and .attempt == 1' /var/lib/erf/inflight.json > /dev/null 2>&1"
    systemctl kill -s STOP erf-apply; jq -e .restarting /var/lib/erf/inflight.json > /dev/null || fail "it was over before the power cut"
    echo cue; sleep 60`);
  const boot = await bootId();
  await onBox("touch /data/apps/notes/data/go");
  expect(await ended()).toMatchObject(APPLIED);
  expect(await resumed(), "control: the power cut interrupted the update").toBe(1);
  expect(await bootId(), "it restarts only once for a kernel").toBe(boot);
  expect(await kernel()).toBe(bad.kernel);
  await runs("good");
});
