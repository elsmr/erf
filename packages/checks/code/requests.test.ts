// What the dashboard may ask of root: parseRequest stands between them, also for who broke into the dashboard. No box.
import { expect, test } from "bun:test";
import { MOST, parseRequest } from "@erf/contract/request.ts";

const isKnown = (app: string) => app === "notes";
const parse = (request: unknown) => parseRequest(JSON.stringify(request), isKnown);
const many = <T>(count: number, one: (index: number) => T) => Array.from({ length: count }, (_, index) => one(index));
const named = <T>(count: number, name: (index: number) => string, value: T) => Object.fromEntries(many(count, (index) => [name(index), value]));

/** For an app that is there. */
const notes = (...patches: object[]) => patches.map((patch) => ({ app: "notes", ...patch }));
const ingress = (...chosen: unknown[]) => notes(...chosen.map((ingress) => ({ ingress })));
const sites = (...names: unknown[]) => notes({ egress: { internet: { mode: "listed", names } } });
const atHome = (...devices: unknown[]) => notes({ egress: { lan: { mode: "listed", devices } } });
const variables = (...chosen: unknown[]) => notes(...chosen.map((variables) => ({ variables })));
const inputs = (...chosen: unknown[]) => notes(...chosen.map((inputs) => ({ inputs })));
const folders = (...chosen: unknown[]) => notes(...chosen.map((folders) => ({ folders })));
const devices = (...chosen: unknown[]) => notes(...chosen.map((devices) => ({ devices })));
const shared = (...settings: unknown[]) => settings.map((sharedFolder) => ({ app: "folder:k3f9", sharedFolder }));
const drive = (...settings: unknown[]) => settings.map((drive) => ({ app: "drive:ab12", drive }));
const place = (...places: unknown[]) => places.map((place) => ({ app: "backup:away", place }));
const address = (...addresses: unknown[]) => addresses.map((address) => ({ app: "address:", address }));
const homeDns = (...settings: unknown[]) => settings.map((homeDns) => ({ app: "home-dns:", homeDns }));

const TV = { id: "192.168.1.20", name: "TV" };
const STICK = { kind: "usb", id: "10c4:ea60", name: "Zigbee stick" };
const LONG = "x".repeat(2000);

const taken = {
  "an app": notes({ enabled: true }, { enabled: false, running: false }, { enabled: false, deleteData: true }, { deleteData: true }, { update: "4.0.2-1" }, { backup: { "media/Old films": false, ".": true } }),
  "who can open it": ingress(null, { from: "apps" }, { from: "lan", ports: { telemetry: "apps", voice: "private" } }, { from: "private" }, { from: "public" }, { from: "public", whole: true }, { from: "lan", ports: named(MOST, (n) => `p${n}`, "lan") }),
  "what it can reach": [
    ...sites(), ...sites("example.com", "a-b.example.co.uk"), ...sites(...many(MOST, (n) => `n${n}.example`)),
    ...atHome(), ...atHome(TV, { id: "10.0.0.1", name: "" }),
    ...notes({ egress: {} }, { egress: { internet: null, lan: null, apps: null } }, { egress: { internet: { mode: "none", names: [] }, lan: { mode: "all", devices: [] }, apps: ["jackett", "gone"] } }, { egress: { internet: { mode: "open", names: [] } } }),
  ],
  "what people enter": inputs({}, { PASSWORD: "zebra \"q\" 'a' \\ $HOME ${KEY} $(id) `id` #%n é =", KEY: null }, { _a1: LONG }),
  "its variables": variables({}, { "web/A": { value: "x" }, "db-1/LOG.level": { value: "", secret: false }, "web/B": null }, { "web/A": { value: LONG, secret: true } }, named(MOST, (n) => `web/A${n}`, null)),
  "its folders": folders({}, { films: { use: "k3f9", can: "read" }, "media/Old films": { use: "k3f9/Été & co/Kids", can: "change" }, config: null }, { films: { use: `k3f9${"/a".repeat(10)}`, can: "read" } }, named(MOST, (n) => `f${n}`, null)),
  "its devices": devices([], [STICK, { ...STICK, serial: "0001", port: "1-4.2" }]),
  "a shared folder": shared(null, { backup: false }, { name: "Films", limit: "500G" }, { name: "Films", kind: "media", limit: "50%", backup: true }, { name: "Photos", kind: "data", limit: "100%" }, { name: "x".repeat(60), limit: "none", drive: "ab12", path: "Films/Kids" }, { name: "All of it", limit: "none", drive: "ab12" }, { name: "Deep", limit: "none", drive: "ab12", path: "a/".repeat(9) + "a" }),
  "a drive": drive(null, { name: "Arjan extra", uuid: "ABCD-1234" }),
  "a place for backups": place(null, { disk: "ABCD-1234" }, { removed: true }, { repository: "sftp://me@nas.lan:22/backups/erf" }, { repository: "s3:http://127.0.0.1:9024/box" }, { repository: "s3:https://s3.example.com/my.box" }),
  "its address, and names at home": [...address(null, "lab.example.com"), ...homeDns(null, { ip: "192.168.1.2" }, { ip: "192.168.1.2", app: "pihole" })],
};
for (const [what, requests] of Object.entries(taken)) {
  test(`${what}: as it was asked`, () => {
    for (const request of requests) expect(parse(request) as unknown, JSON.stringify(request).slice(0, 200)).toEqual(request);
  });
}

const REFUSED: [reason: string, requests: unknown[]][] = [
  ["not an object", [null, [], "notes", 1]],
  ["unknown app", [{}, { enabled: true }, { app: 1, enabled: true }, { app: "nope", enabled: true }, { app: "", enabled: true }, { app: "backup", place: null }]],
  ["expected app plus enabled, running, backup, inputs, variables, folders, ingress, egress, devices and/or deleteData", notes({}, { enabled: true, image: "x" }, { sharedFolder: null }, { place: null }, { account: "x" })],
  ["enabled and running must be booleans", notes({ enabled: "yes" }, { running: 1 }, { enabled: null })],
  ["deleteData must be true, and goes only with removing the app", notes({ deleteData: false }, { deleteData: "yes" }, { deleteData: true, enabled: true }, { deleteData: true, enabled: 0 }, { deleteData: true, running: false })],
  ["not a version to update to", notes({ update: "1.0", enabled: true }, { update: 1 }, { update: "" }, { update: "../x" }, { update: "1 2" }, { update: "1\n" }, { update: "1".repeat(101) })],
  ["backup must be folders with booleans", notes({ backup: null }, { backup: [] }, { backup: "all" }, { backup: { media: "yes" } }, { backup: { media: true, config: "yes" } }, { backup: { "a\nb": true } }, { backup: { "": true } })],
  [
    "ingress must be apps, lan, private or public, whole only goes with public, and ports are names with apps, lan or private",
    ingress(
      ...["lan", [], {}, { from: "everyone" }, { from: ["lan"] }, { from: "lan", name: "x.example.com" }],
      ...[{ from: "lan", whole: true }, { from: "public", whole: false }, { ports: { telemetry: "lan" } }],
      ...[{ from: "lan", ports: { telemetry: "public" } }, { from: "lan", ports: { voice: "lan", telemetry: "public" } }, { from: "lan", ports: { "telemetry }": "lan" } }, { from: "lan", ports: { "80 } accept": "lan" } }, { from: "lan", ports: { Telemetry: "lan" } }, { from: "lan", ports: null }, { from: "lan", ports: ["lan"] }],
      { from: "lan", ports: named(MOST + 1, (n) => `p${n}`, "lan") },
    ),
  ],
  [
    "egress must be websites, devices at home and apps",
    [
      ...notes({ egress: null }, { egress: [] }, { egress: { home: null } }),
      // They end up in the settings of a DNS server.
      ...sites("example.com/#/1.1.1.1"), ...sites("a.com\nserver=1.1.1.1"), ...sites("example"), ...sites("Example.com"), ...sites("*.example.com"), ...sites("1.1.1.1"), ...sites(5), ...sites(`${"a".repeat(64)}.com`),
      ...sites(...many(MOST + 1, (n) => `n${n}.example`)),
      ...notes({ egress: { internet: { mode: "listed" } } }, { egress: { internet: { mode: "all", names: [] } } }, { egress: { internet: { mode: "open accept", names: [] } } }, { egress: { internet: { mode: "not open", names: [] } } }, { egress: { internet: { mode: "none", names: [], reason: "x" } } }),
      // And in firewall rules.
      ...atHome({ id: "0.0.0.0/0", name: "" }), ...atHome({ id: "010.0.0.1", name: "" }), ...atHome({ id: "10.0.0.256", name: "" }), ...atHome({ id: "10.0.0", name: "" }), ...atHome({ id: "10.0.0.1.2", name: "" }), ...atHome({ id: "fd66::2", name: "" }),
      ...atHome({ id: "10.0.0.1" }), ...atHome({ ...TV, name: "a\nb" }), ...atHome({ ...TV, name: "x".repeat(65) }), ...atHome({ ...TV, port: 80 }), ...atHome("10.0.0.1"), ...atHome(...many(MOST + 1, () => TV)),
      ...notes({ egress: { lan: { mode: "open", devices: [] } } }, { egress: { lan: { mode: "all accept", devices: [] } } }, { egress: { lan: { mode: "not all", devices: [] } } }, { egress: { lan: { mode: "all" } } }, { egress: { lan: { mode: "none", devices: [], names: [] } } }),
      ...notes({ egress: { apps: ["80 } accept"] } }, { egress: { apps: "jackett" } }, { egress: { apps: [""] } }, { egress: { apps: { jackett: {} } } }, { egress: { apps: many(MOST + 1, (n) => `a${n}`) } }),
    ],
  ],
  ["an app can only be given devices of the kind usb", devices([{ ...STICK, kind: "pci" }], [STICK, {}])],
  [
    "devices must be a list, each with kind, id and name, and maybe serial and port",
    devices(
      ...[null, {}, [null], many(MOST + 1, () => STICK), [{ ...STICK, id: "10C4:EA60" }], [{ ...STICK, id: "10c4:ea60:1" }], [{ ...STICK, id: "x10c4:ea60" }], [{ kind: "usb", id: STICK.id }], [{ ...STICK, name: "a\nb" }]],
      ...[[{ ...STICK, serial: 1 }], [{ ...STICK, port: "../1-4" }], [{ ...STICK, port: "1-4/.." }], [{ ...STICK, path: "/dev/sda" }]],
    ),
  ],
  [
    "folders must be folders of the app, each with a shared folder and read or change, or null",
    folders(
      ...[null, [], { films: "k3f9" }, { films: { use: "k3f9", can: "all" } }, { films: { use: "k3f9" } }, { films: { use: "k3f9", can: "read", as: "root" } }],
      // Root opens each part, in folders that apps write in.
      ...["../../etc", "k3f9/../x", "k3f9/a\tb", "k3f9//x", "k3f9/", "k3f9/ Kids", "k3f9/.", "K3F9", "k3f", "k3f9;x", "/etc", `k3f9/${"x".repeat(61)}`, `k3f9${"/a".repeat(11)}`, 5].map((use) => ({ films: { use, can: "read" } })),
      ...["../checkshelf/config", "films/", "/films", "./films", "films//a", "a\nb", ""].map((name) => ({ [name]: { use: "k3f9", can: "read" } })),
      named(MOST + 1, (n) => `f${n}`, null),
    ),
  ],
  [
    "inputs must be names with one line of text, of at most 2000 characters",
    // It becomes a line in a file that systemd reads, next to the app's other passwords.
    inputs(null, [], "x", { KEY: "" }, { KEY: "a\nOWN=b" }, { KEY: "a\u2028b" }, { KEY: "a\0" }, { KEY: 1 }, { KEY: `${LONG}x` }, { "KEY\nOWN": "b" }, { "KEY=x": "b" }, { "1KEY": "b" }, { "": "b" }, { ["K".repeat(101)]: "b" }),
  ],
  [
    "variables must be <part>/<NAME>, each with a value of one line of at most 2000 characters and maybe secret: false, or null",
    variables(
      ...[null, [], { KEY: { value: "x" } }, { "web/A B": { value: "x" } }, { "web/A\nB": { value: "x" } }, { "web/a/B": { value: "x" } }, { "../A": { value: "x" } }, { "web/1A": { value: "x" } }],
      ...["x", {}, { value: 5 }, { value: "a\nb" }, { value: `${LONG}x` }, { value: "x", secret: "no" }, { value: "x", secret: null }, { value: "x", own: true }].map((one) => ({ "web/A": one })),
      named(MOST + 1, (n) => `web/A${n}`, null),
    ),
  ],
  ["not a shared folder", [{ app: "folder:../../apps", sharedFolder: null }, { app: "folder:", sharedFolder: null }, { app: "folder:k3f9" }, { app: "folder:k3f9", sharedFolder: null, enabled: true }]],
  [
    "a shared folder needs a name of at most 60 characters without /, and a limit such as 500G or 50%, or a drive and maybe a path on it",
    shared(
      ...[{}, [], "Films", { name: "Films" }, { name: "Films", limit: "none" }, { backup: "yes" }, { name: "Films", limit: "1G", owner: "root" }, { name: "Films", limit: "1G", kind: "cache" }, { name: "Films", limit: "1G", backup: "yes" }],
      ...["a/b", "..", ".", "", " Films", "a\nb", "x".repeat(61), 5].map((name) => ({ name, limit: "1G" })),
      ...["0G", "1G;reboot", "1", "101%", "0%", "-1G", "10000G", 5].map((limit) => ({ name: "Films", limit })),
      { name: "Films", limit: "1G", path: "Films" },
      ...[{ drive: "../x" }, { drive: 5 }, { limit: "1G" }, { backup: true }, { path: "../x" }, { path: "/etc" }, { path: "" }, { path: ["x"] }, { path: "a/".repeat(10) + "a" }].map((one) => ({ name: "Films", limit: "none", drive: "ab12", ...one })),
    ),
  ],
  ["not a drive", [{ app: "drive:../x", drive: null }, { app: "drive:ab12" }, { app: "drive:ab12", drive: null, enabled: true }]],
  ["a drive needs a name of at most 60 characters without /, and its uuid", drive({}, [], { name: "x" }, { uuid: "ABCD-1234" }, { name: "a/b", uuid: "ABCD-1234" }, { name: 5, uuid: "ABCD-1234" }, { name: "x", uuid: "x; reboot" }, { name: "x", uuid: "ABC" }, { name: "x", uuid: "ABCD-1234", path: "/" })],
  [
    "not a backup place",
    [
      ...[{ app: "backup:", place: null }, { app: "backup:../x", place: null }, { app: "backup:Away", place: null }, { app: "backup:away;x", place: null }, { app: "backup:away" }, { app: "backup:away", place: null, enabled: true }],
      ...place("x", [], {}, { disk: "../sda" }, { disk: "ABCD-1234;x" }, { disk: 5 }, { removed: false }, { disk: "ABCD-1234", removed: true }),
      // They end up in a command that root runs.
      ...place(...["/srv/backups", "sftp://nas/backups", "sftp://-oProxyCommand=x@nas:22/b", "sftp://me@-nas:22/b", "sftp://me@nas:22//etc", "sftp://me@nas:22/../etc", "sftp://me@nas:22/a b", "sftp://me@nas:/b", "s3:https://x:/box", "s3:ftp://x/box", "s3:https://x/B", "s3:https://x/box/../y", 5].map((repository) => ({ repository }))),
    ],
  ],
  ["not an address", [...address("example", "Lab.example.com", "a.com\nb.com", 5, undefined), { app: "address:", address: null, enabled: true }]],
  ["not for DNS at home", [...homeDns({}, [], "192.168.1.2", { ip: "192.168.1.256" }, { ip: "192.168.1.2", app: "a b" }, { ip: "192.168.1.2", port: 53 }, undefined), { app: "home-dns:", homeDns: null, enabled: true }]],
];
for (const [reason, requests] of REFUSED) {
  test(`refused: ${reason}`, () => {
    for (const request of requests) expect(() => parse(request), JSON.stringify(request).slice(0, 200)).toThrow(new Error(reason));
  });
}

test("refused: half a request", () => {
  for (const raw of ["", '{"app":', "{}{}"]) expect(() => parseRequest(raw, isKnown), raw).toThrow(SyntaxError);
});

test("who asked for it is not a part of it: root looks that up itself", () => {
  expect(parse({ app: "notes", enabled: true, by: { id: "1", name: "Ann" } })).toEqual({ app: "notes", enabled: true });
  expect(() => parse({ app: "notes", by: "root" })).toThrow("expected app plus");
});
