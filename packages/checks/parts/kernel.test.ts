// A version with another kernel: the box restarts into it by itself and finishes the update there, also when the power goes off
// right after that restart, and then makes the change that was waiting. After a change of the kernel, of modules/machine.nix, or
// of what erf-apply does around a restart. The other kernel is a download. Needs a box that checks/01 just was on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { cutPowerDuring, onBox, onBoxSoon, until } from "../box.ts";
import { note, SERVE, writeNote } from "../notes.ts";
import { claims } from "../person.ts";
import { answers, APPLIED, built, ended, hands, hasImage, isApplied, OTHER_KERNEL, resumed, system, versionNow } from "../updates/begin.ts";
import { ask, makeVersion, startsAt, urlOf } from "../versions.ts";

setDefaultTimeout(400_000);
const kernel = () => onBox("uname -r");
const bootId = () => onBoxSoon("cat /proc/sys/kernel/random/boot_id");
const first = { kernel: await kernel(), boot: await bootId() };

await Promise.all([
  makeVersion("one", "busybox", SERVE),
  // With the other kernel its app waits for a file: time to cut the power before erf-apply is done.
  makeVersion("kernel", "older", `uname -r | grep -qxF ${first.kernel} || until [ -e /data/go ]; do sleep 0.2; done; ${SERVE}`, {
    nix: OTHER_KERNEL,
    also: "sed -i 's|interval: 2s|interval: 2s, start_period: 90s|' $dir/apps/notes/compose.yml; grep -q start_period $dir/apps/notes/compose.yml",
  }),
]);
const downloads = async () => {
  const start = Date.now();
  await onBox(`cp -r /etc/nixos /tmp/ahead; nix build --no-link --no-write-lock-file --override-input erf "${urlOf("kernel")}" /tmp/ahead#nixosConfigurations.box.config.system.build.toplevel 2> /tmp/ahead.log || { tail /tmp/ahead.log; exit 1; }`);
  console.log(`the other kernel: ${((Date.now() - start) / 1000).toFixed(1)} s`);
};
// Meanwhile, so that the update doesn't wait for it.
const downloaded = downloads();
await startsAt("one", ["notes"]);
const ann = await claims("Ann");
await answers("notes");
await writeNote("buy milk");

const placeWaiting = () => onBox('jq -r ".backup.places.waiting.disk // \\"not there\\"" /etc/nixos/state.json');

// A VM has no USB controller that can save power, so nothing here says that a disk works.
test("the power saving of USB 2 is off, with the bit that this kernel has for it", async () => {
  const bit = await onBox(`src=$(nix build --no-link --print-out-paths /etc/nixos#nixosConfigurations.box.config.boot.kernelPackages.kernel.src 2> /dev/null)
    tar -xOf $src --wildcards '*/drivers/usb/host/xhci.h' | sed -nE 's/^#define XHCI_HW_LPM_DISABLE\\s+BIT_ULL\\(([0-9]+)\\)$/\\1/p'`);
  expect(bit).toMatch(/^[0-9]+$/);
  expect(await onBox("$(cat /proc/sys/kernel/modprobe) xhci_hcd; cat /sys/module/xhci_hcd/parameters/quirks")).toBe(String(2 ** Number(bit)));
});

test("another kernel: the box restarts into it, and the power goes off right after that", async () => {
  await downloaded;
  await onBox("systemctl stop erf-apply.path");
  await hands("waiting", { app: "backup:waiting", place: { disk: "none" } });
  // Of a dashboard that was broken into, to keep the box from restarting.
  await hands("odd", { app: "notes", update: { toString: 1, valueOf: 1 } });
  await hands("x".repeat(245), { app: "notes", update: "9.9-1" });
  await onBox(`${ask("kernel")}; systemctl start erf-apply.path`);
  await until("the box restarts", async () => (await bootId()) !== first.boot);
  expect(await kernel(), "control: it is another one").not.toBe(first.kernel);
  await cutPowerDuring(`until_true eval "jq -e '.restarting and .attempt == 1' /var/lib/erf/inflight.json > /dev/null 2>&1"
    systemctl kill -s STOP erf-apply; jq -e .restarting /var/lib/erf/inflight.json > /dev/null || fail "it was over before the power cut"
    echo cue; sleep 60`);
});

test("the new version runs on its kernel, with the app and its data", async () => {
  const boot = await bootId();
  expect(await placeWaiting(), "control: that change still waits").toBe("not there");
  await onBox("touch /data/apps/notes/data/go");
  expect(await ended()).toMatchObject(APPLIED);
  expect(await resumed(), "control: the power cut interrupted the update").toBe(1);
  expect(await bootId(), "it restarts only once for a kernel").toBe(boot);
  expect(await kernel()).not.toBe(first.kernel);
  expect(await onBox("readlink -f /run/booted-system/kernel"), "the kernel of its version").toBe(await onBox("readlink -f /run/current-system/kernel"));
  expect(await versionNow()).toBe("kernel");
  await answers("notes");
  expect(await hasImage(), "Notes is of that version").toBe(true);
  expect(await note()).toBe("buy milk");
  await until("the dashboard answers", ann.seesBox);
});

test("then the box makes the change that was waiting", async () => {
  await isApplied("waiting");
  await onBox("settled");
  expect(await placeWaiting()).toBe("none");
  expect(await onBox("git -C /etc/nixos diff --name-only HEAD"), "changes that are not in git").toBe("");
  const wanted = await built();
  expect(await system(), "what runs").toBe(wanted);
  expect(await onBox("readlink -f /nix/var/nix/profiles/system"), "what starts next time").toBe(wanted);
});
