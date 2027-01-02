// bun checks/185-apps-lock.ts   Which versions a box takes from the signed list by itself, which one it offers for an app, and what
// that asks for more: packages/common/versions.ts. No box.
import assert from "node:assert/strict";
import type { AppVersion } from "@erf/common/release.ts";
import { appLine, newAsks, newerThan, versionsToTake } from "@erf/common/versions.ts";

const version = (app: string, number: number, more: Partial<AppVersion> = {}): AppVersion => ({
  app, version: `1.${number}-1`, date: "2027-01-01", manifestVersion: 1, uid: 40001, secrets: [], images: [],
  commit: String(number).repeat(40), narHash: `sha256-${"A".repeat(43)}=`, files: { "app.toml": `${app} ${number}` }, ...more,
});
const [three, two, one] = [version("notes", 3), version("notes", 2), version("notes", 1)];
const withdrawn = { ...three, withdrawn: true as const };
type OnBox = { isInstalled?: boolean; hasData?: boolean; runs?: AppVersion };
const take = (list: AppVersion[], { isInstalled = false, hasData = false, runs }: OnBox | undefined = {}, line?: AppVersion) =>
  versionsToTake(list, line ? { notes: appLine(line) } : {}, () => ({ isInstalled, hasData, files: runs?.files ?? {} })).map((one) => one.version);

for (const [what, taken, wanted] of [
  ["one that the box doesn't know", versionsToTake([three, two], {}, () => null).map((one) => one.version), ["1.3-1"]],
  ["not installed: the newest", take([three, two, one], {}, one), ["1.3-1"]],
  ["and then nothing more", take([three, two, one], {}, three), []],
  ["not one that was withdrawn", take([withdrawn, two, one], {}, one), ["1.2-1"]],
  ["off one that was withdrawn since", take([withdrawn, two, one], {}, three), ["1.2-1"]],
  ["but not with data that it may have changed", take([withdrawn, two, one], { hasData: true }, three), []],
  ["with data of an older one: the newest", take([three, two], { hasData: true }, two), ["1.3-1"]],
  ["with data of one that this erf can't read: nothing", take([two], { hasData: true }, three), []],
  ["with data of one that isn't in the list, and no line: nothing", take([two, one], { hasData: true, runs: three }), []],
  ["the same without data: the newest that it can", take([two], {}, three), ["1.2-1"]],
  ["installed, and this erf can't read it: nothing", take([two], { isInstalled: true, hasData: true }, three), []],
  ["all withdrawn", take([withdrawn], {}), []],
  ["installed: the one that it is, by its files", take([three, two, one], { isInstalled: true, runs: two }), ["1.2-1"]],
  ["also when that was withdrawn", take([withdrawn, two], { isInstalled: true, runs: three }), ["1.3-1"]],
  ["installed, with the number of one in the list but other files", take([three, two], { isInstalled: true, runs: { ...two, files: { "app.toml": "other" } } }), []],
  ["installed, and it has a line already", take([three, two, one], { isInstalled: true, runs: one }, one), []],
  ["the same number from another commit", take([{ ...three, commit: "f".repeat(40) }], {}, three), ["1.3-1"]],
] as const) {
  assert.deepEqual(taken, wanted, what);
  console.log(`ok    ${what}`);
}

const offered = (list: AppVersion[], line?: AppVersion) => newerThan(list, "notes", line && appLine(line))?.version ?? null;
assert.deepEqual(
  [offered([three, two, one], one), offered([withdrawn, two, one], one), offered([withdrawn, two], two), offered([withdrawn, two], three), offered([three, two]), offered([three], one)],
  ["1.3-1", "1.2-1", null, null, null, null],
);
console.log("ok    only what comes after its own in the list is newer");

const PORT = "ports.web.port = 1\n";
for (const [what, before, after, wanted] of [
  ["the same", PORT, PORT, []],
  ["a website, but not one below what it had", 'egress.internet = { mode = "listed", names = ["a.org"] }', 'egress.internet = { mode = "listed", names = ["x.a.org", "b.org"], reason = "News." }', [{ what: "internet", name: "b.org", reason: "News." }]],
  ["all websites", 'egress.internet = { mode = "listed", names = ["a.org"] }', 'egress.internet.mode = "open"', [{ what: "internet", name: null, reason: null }]],
  ["less", 'egress.internet.mode = "open"\negress.lan.mode = "all"', 'egress.internet = { mode = "listed", names = ["a.org"] }', []],
  ["names that it doesn't use", "", 'egress.internet = { mode = "none", names = ["a.org"] }', []],
  ["a device at home", "", 'egress.lan = { mode = "listed", devices = [{ id = "192.168.1.20", name = "TV" }, { id = "192.168.1.21" }] }', [{ what: "lan", name: "TV", id: "192.168.1.20", reason: null }, { what: "lan", name: "192.168.1.21", id: "192.168.1.21", reason: null }]],
  ["another device by the same name", 'egress.lan = { mode = "listed", devices = [{ id = "192.168.1.20", name = "TV" }] }', 'egress.lan = { mode = "listed", devices = [{ id = "192.168.1.1", name = "TV" }] }', [{ what: "lan", name: "TV", id: "192.168.1.1", reason: null }]],
  ["more for strangers", 'public = { paths = ["/share/"], except = ["/share/x", "/share/y"] }', 'public = { paths = ["/share/", "/s/"], except = ["/share/x"] }', [{ what: "strangers", path: "/s/", reason: null }, { what: "strangers", path: "/share/y", reason: null }]],
  ["the door of the box goes", 'signIn.door = true', 'signIn.callbacks = ["/x"]', [{ what: "no-sign-in", path: null, reason: null }]],
  ["the app lets people in itself, behind the door", "signIn.door = true", 'signIn = { door = true, header = "Remote-User" }', [{ what: "no-sign-in", path: null, reason: null }]],
  ["paths past the door", 'signIn = { door = true, open = ["/rest/"] }', 'signIn = { door = true, open = ["/rest/x", "/api/"] }', [{ what: "no-sign-in", path: "/api/", reason: null }]],
  ["a door since", "", "signIn.door = true", []],
  ["less for strangers", 'public.paths = ["/"]', 'public.paths = ["/share/"]', []],
  ["another app", "egress.apps.a = {}", 'egress.apps = { a = {}, b.reason = "To search." }', [{ what: "app", app: "b", reason: "To search." }]],
  ["a port, on another protocol", 'ports.x = { port = 5, name = "X" }', 'ports.x = { port = 5, protocol = "udp", name = "X" }', [{ what: "port", port: 5, protocol: "udp", name: "X", reason: null }]],
  ["a port that was only for apps", 'ports.x.port = 5\ningress.ports.x = "apps"', "ports.x.port = 5", [{ what: "port", port: 5, protocol: "tcp", name: null, reason: null }]],
  ["a device, and the network of the box", "", 'devices."/dev/dri".reason = "Films."\nhostNetwork = {}', [{ what: "device", device: "/dev/dri", reason: "Films." }, { what: "box-network", reason: null }]],
  ["to find devices, and then to be found", "", "mdns = { query = true, reason = \"The TV.\" }", [{ what: "mdns", can: "query", reason: "The TV." }]],
  ["to be found as well", "mdns.query = true", "mdns = { query = true, respond = true }", [{ what: "mdns", can: "respond", reason: null }]],
  ["only to find, where it could be found", "mdns.respond = true", "mdns.query = true", []],
  ["to change a folder that it only read", '[folders.media]\nshare = "useful"\nwrites = false', '[folders.media]\nshare = "useful"\n[folders.db]\nshare = "risky"', [{ what: "folder", folder: "media", can: "change", reason: null }]],
] as const) {
  assert.deepEqual(newAsks(before, after), wanted, what);
  console.log(`ok    asks for more: ${what}`);
}
