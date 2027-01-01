// Versions that the box can't start with: it goes back by itself, with what changed in apps since, and says why. What becomes of
// the data of apps then: starts-data.test.ts. Not on a Lima box: what makes a box go back is in machine.nix, which that doesn't
// have. Needs a box that checks/01 just was on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { onBox, putFile, until } from "../box.ts";
import { SERVE } from "../notes.ts";
import { makeVersion } from "../versions.ts";
import { answers, APPLIED, begin, built, CANT_START, changesSettings, diskOfPlace, ended, goes, goesBackTo, hasImage, lineOf, NOT_STARTED, OTHER_APP, system, undone } from "./begin.ts";

setDefaultTimeout(600_000);
const { ann, runs } = await begin("one");
await makeVersion("nostart", "older", SERVE, { nix: CANT_START });
await makeVersion("newapp", "older", SERVE, { nix: CANT_START, also: OTHER_APP });
await makeVersion("nodashstart", "older", SERVE, {
  nix: `boot.kernelParams = [ "check.nodashboard" ]; systemd.services.erf-dashboard.unitConfig.ConditionKernelCommandLine = "!check.nodashboard";
    systemd.services.erf-started.environment.LIMIT = lib.mkForce "20";`,
});

/** After goesBackTo: version one again, all of it. */
async function isBack(reason: string) {
  expect(await ended()).toMatchObject(undone(reason));
  await until("the image is back, which the update removed", hasImage);
  await runs("one");
  expect(await lineOf(await system()), "power cuts can't use it up").not.toContain("+");
}
const headOfRepo = () => onBox("git -C /etc/nixos rev-parse HEAD");
const commit = (message: string) => onBox(`cd /etc/nixos; git add -A; git -c user.name=erf -c user.email=erf@localhost commit -qm "${message}"`);

const ownWrites = (text: string) => onBox(`in_app own sh -c "echo ${text} > /data/x"; sync`);

// A VM has no USB controller that can save power, so nothing here says that a disk works.
test("the power saving of USB 2 is off, with the bit that this kernel has for it", async () => {
  const bit = await onBox(`src=$(nix build --no-link --print-out-paths /etc/nixos#nixosConfigurations.box.config.boot.kernelPackages.kernel.src 2> /dev/null)
    tar -xOf $src --wildcards '*/drivers/usb/host/xhci.h' | sed -nE 's/^#define XHCI_HW_LPM_DISABLE\\s+BIT_ULL\\(([0-9]+)\\)$/\\1/p'`);
  expect(bit).toMatch(/^[0-9]+$/);
  expect(await onBox("$(cat /proc/sys/kernel/modprobe) xhci_hcd; cat /sys/module/xhci_hcd/parameters/quirks")).toBe(String(2 ** Number(bit)));
});

test("Ann has an app of her own, without an exact image", async () => {
  await putFile("/etc/nixos/apps/own/app.toml", 'manifestVersion = 1\nversion = "1.0-1"\nuid = 50001\nname = "own"\nports.web.port = 9993');
  await putFile("/etc/nixos/apps/own/compose.yml", `services:
  web:
    image: localhost:5999/check/busybox:1
    command: [httpd, -f, -p, "9993", -h, /etc]
    ports: ["9993:9993"]
    volumes: ["./data:/data"]`);
  await onBox("cd /etc/nixos; jq '.apps.own.enabled = true' state.json > /tmp/state.json; cp /tmp/state.json state.json");
  await commit("box: an own app");
  // The app can fail to start in it, without its image; erf-apply gets that.
  await onBox("nixos-rebuild switch --flake /etc/nixos#box > /tmp/switch.log 2>&1 || tail -n 1 /tmp/switch.log; systemctl start erf-apply");
  await answers("own");
  // The box writes that down after the switch, so git is ahead of what runs.
  expect(await onBox("git -C /etc/nixos log -1 --format=%s")).toBe("box: the exact images of own");
  expect(await system(), "control: git is ahead of what runs").not.toBe(await built());
});

test("a version that can't start: after three tries the box runs the one from before, with what changed in apps since", async () => {
  await ownWrites("before");
  const before = await system();
  expect(await goes("nostart")).toMatchObject(APPLIED);
  await runs("nostart");
  await answers("own");
  await ownWrites("after");
  await changesSettings(1);
  const [disk, bad] = [await diskOfPlace(), await system()];
  await goesBackTo(before);
  await isBack(NOT_STARTED);
  expect(await lineOf(bad)).toEndWith("+0-3");
  expect(await diskOfPlace(), "what changed after the update").toBe(disk);
  expect(await onBox("git -C /etc/nixos log -1 --format=%s%b")).toBe(`Revert "box: erf nostart"${NOT_STARTED}`);
  await answers("own");
  expect(await onBox("cat /data/apps/own/data/x")).toBe("before");
});

const good = { system: "" };

test("the same version again, because someone asks: installed, and its starts count again", async () => {
  good.system = await system();
  expect(await goes("nostart")).toMatchObject(APPLIED);
  await runs("nostart");
  expect(await lineOf(await system())).toEndWith("+3");
});

test("then another that can't start, and more changes than the menu keeps, with an app that only that one has: the box runs without them, and says so", async () => {
  expect(await goes("newapp")).toMatchObject(APPLIED);
  await runs("newapp");
  await ann.installs("other");
  // As many as the menu keeps: see dev/test-vm.nix.
  await changesSettings(3);
  await onBox(`grep -q "init=${good.system}/" /boot/loader/entries/*.conf || fail "the start menu lost the last version that did start"`);
  await goesBackTo(good.system, 1800);
  await isBack(`${NOT_STARTED}. What was changed in apps after that update is undone too: it didn't work with the version from before`);
  expect(await onBox("jq .apps.other /etc/nixos/state.json"), "an app that this version doesn't know").toBe("null");
}, 2_400_000);

test("a version whose dashboard doesn't answer after a restart: the same, and it says why", async () => {
  const before = await system();
  expect(await goes("nodashstart")).toMatchObject(APPLIED);
  await runs("nodashstart");
  await goesBackTo(before);
  await isBack(`${NOT_STARTED}: the dashboard does not answer`);
  expect(await onBox("ls /var/lib/erf/failed-start.json 2> /dev/null || true"), "or it can say the same about another start").toBe("");
});

test("something else than an update that can't start: the box only says so", async () => {
  await onBox(`sed -i 's/boot.kernelParams = \\[/& "rdinit=\\/nope"/' /etc/nixos/host.nix; grep -q rdinit /etc/nixos/host.nix`);
  await commit("box: deploy");
  const [before, head, bad] = [await system(), await headOfRepo(), await built()];
  await onBox(`nix-env -p /nix/var/nix/profiles/system --set ${bad}; ${bad}/bin/switch-to-configuration boot > /dev/null 2>&1; sync`);
  await goesBackTo(before);
  const said = await ended();
  expect(said).toMatchObject(undone(NOT_STARTED));
  await Bun.sleep(1000);
  await onBox("systemctl start erf-apply");
  expect((await ended()).time, "only once").toBe(said.time);
  expect(await headOfRepo()).toBe(head);
  expect(await onBox("git -C /etc/nixos diff --name-only HEAD")).toBe("");
  expect(await system()).toBe(before);
  expect(await onBox("readlink -f /nix/var/nix/profiles/system")).toBe(bad);
});
