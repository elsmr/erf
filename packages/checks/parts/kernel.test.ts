// Versions with another kernel, for which the box restarts by itself. One on which Bun doesn't run, so no dashboard and no
// erf-apply: after three tries the box is back on the old kernel, with its data and what was waiting. Then a good one. After a
// change of the kernel, of modules/machine.nix, or of what erf-apply or erf-started does around a restart. The other kernel is a
// download. Needs a box that checks/01 just was on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { onBox, onBoxSoon, until } from "../box.ts";
import { note, SERVE, writeNote } from "../notes.ts";
import { claims } from "../person.ts";
import { answers, APPLIED, built, ended, goes, hands, hasImage, isApplied, isJudged, isKeptAside, lineOf, NOT_STARTED, OTHER_KERNEL, system, undone, versionNow, watchKernel } from "../updates/begin.ts";
import { ask, makeVersion, startsAt, urlOf } from "../versions.ts";

setDefaultTimeout(400_000);
const bootId = () => onBoxSoon("cat /proc/sys/kernel/random/boot_id");
const bootedSystem = () => onBoxSoon("readlink -f /run/booted-system");
const kernel = await watchKernel();

// As when Bun doesn't run on that kernel. With a dashboard that is broken by itself erf-apply would undo it, long before erf-started.
const NO_BUN = `${OTHER_KERNEL} boot.kernelParams = [ "check.nobun" ];
  systemd.services.erf-dashboard.unitConfig.ConditionKernelCommandLine = "!check.nobun"; systemd.services.erf-apply.unitConfig.ConditionKernelCommandLine = "!check.nobun";
  systemd.services.erf-started.environment.LIMIT = lib.mkForce "8";`;
await Promise.all([
  makeVersion("one", "busybox", SERVE),
  makeVersion("nobun", "older", `echo changed > /data/note; ${SERVE}`, { nix: NO_BUN }),
  makeVersion("good", "older", SERVE, { nix: OTHER_KERNEL }),
]);
const downloads = async () => {
  const start = Date.now();
  await onBox(`cp -r /etc/nixos /tmp/ahead; for url in ${urlOf("nobun")} ${urlOf("good")}; do
      nix build --no-link --no-write-lock-file --override-input erf $url /tmp/ahead#nixosConfigurations.box.config.system.build.toplevel 2> /tmp/ahead.log || { tail /tmp/ahead.log; exit 1; }
    done`);
  console.log(`both versions, with the other kernel: ${((Date.now() - start) / 1000).toFixed(1)} s`);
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

const last = { good: await system(), bad: "" };
test("another kernel, on which Bun doesn't run: the box restarts into it, and nobody gets a dashboard", async () => {
  await downloaded;
  const before = await bootId();
  await onBox("systemctl stop erf-apply.path");
  await hands("waiting", { app: "backup:waiting", place: { disk: "none" } });
  // Of a dashboard that was broken into, to keep the box from restarting.
  await hands("odd", { app: "notes", update: { toString: 1, valueOf: 1 } });
  await hands("x".repeat(245), { app: "notes", update: "9.9-1" });
  await onBox(`${ask("nobun")}; systemctl start erf-apply.path`);
  await until("the box restarts", async () => (await bootId()) !== before);
  last.bad = await bootedSystem();
  expect(await onBoxSoon("systemctl is-active erf-dashboard erf-apply || true"), "control").toBe("inactive\ninactive");
});

test("after three tries the box is back on the old kernel, with the data of before and the change that was waiting", async () => {
  await until("the old kernel is back", async () => (await bootedSystem()) === last.good, 300);
  expect(await lineOf(last.bad)).toEndWith("+0-3");
  await isJudged();
  await onBox("systemctl start erf-apply");
  expect(await ended()).toMatchObject(undone(`${NOT_STARTED}: the dashboard does not answer`));
  await isApplied("waiting");
  await onBox("settled");
  expect(await placeWaiting()).toBe("none");
  await runs("one");
  expect(await kernel()).toEqual({ kernel: "old", starts: 4 });
  await isKeptAside();
  expect(await lineOf(await system()), "power cuts can't use it up").not.toContain("+");
  expect(await onBox("ls /var/lib/erf/failed-start.json 2> /dev/null || true"), "or it can say the same about another start").toBe("");
});

test("a good one: the box restarts into it once, and has the new version with the same data", async () => {
  expect(await goes("good")).toMatchObject(APPLIED);
  await runs("good");
  expect(await kernel()).toEqual({ kernel: "new", starts: 1 });
});
