// bun checks/37-compose.ts   Someone copies the Compose file from an app's website next to an app.toml. ERF_SAMPLES is a folder
// with such files of 20 popular apps, which are their makers' and so not in here: <app>/compose.yml with the app.toml that it
// takes, and resolved.json with what `docker-compose config` makes of each, called as in `resolve` in modules/realms.nix. So
// this needs neither Docker nor a box.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { policyOf } from "@erf/cli/apps.ts";
import { write } from "@erf/common/lib.ts";
import { type App, pinsOf } from "@erf/box/realm.ts";
import { secretLineOf } from "@erf/contract/request.ts";

const SAMPLES = process.env.ERF_SAMPLES;
const SCRIPT = join(import.meta.dirname, "../packages/box/compose.ts");
const tmp = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "erf-compose-")));
process.on("exit", () => fs.rmSync(tmp, { recursive: true }));

type Manifest = Parameters<typeof policyOf>[2];
type Made = { refused: string; text: string; services: Record<string, any>; leftOut: string[]; changed: string[]; devices: { services: Record<string, any> } };
function make(id: string, source: string, manifest: Manifest, resolved: object): Made {
  const out = fs.mkdtempSync(join(tmp, "out-"));
  const read = (name: string) => (fs.existsSync(join(out, name)) ? fs.readFileSync(join(out, name), "utf8") : "{}");
  fs.writeFileSync(join(out, "in.json"), JSON.stringify(resolved));
  const { stderr } = spawnSync(process.execPath, [SCRIPT, join(out, "in.json"), JSON.stringify(policyOf(id, source, manifest)), out], { encoding: "utf8" });
  return { refused: stderr.trim(), text: read("compose.json"), services: {}, leftOut: [], changed: [], ...JSON.parse(read("compose.json")), ...JSON.parse(read("notes.json")), devices: JSON.parse(read("devices.json")) };
}

if (SAMPLES) {
  const published: Record<string, { services: Record<string, { image: string }> }> = JSON.parse(fs.readFileSync(join(SAMPLES, "resolved.json"), "utf8"));
  const ids = Object.keys(published);
  assert.equal(ids.length, 20);
  const manifests = Object.fromEntries(ids.map((id) => [id, Bun.TOML.parse(fs.readFileSync(join(SAMPLES, id, "app.toml"), "utf8")) as Manifest]));

  for (const id of ids) {
    const { leaveOut = [], ...rest } = manifests[id]!;
    const made = make(id, join(SAMPLES, id), manifests[id]!, published[id]!);
    assert.equal(made.refused, "", id);
    for (const danger of ["docker.sock", '"privileged"', "/run/dbus", "/etc/localtime", "NET_ADMIN", "/path/to", "/dev/"]) assert(!made.text.includes(danger), `${id} has ${danger}`);
    assert.equal(made.leftOut.length >= leaveOut.length, true, `${id} is silent about what is left out: ${made.leftOut}`);
    const names = Object.values(made.services).flatMap(({ environment = {} }) => Object.keys(environment));
    assert.deepEqual(names.filter((name) => !/^[A-Za-z_][\w.]*$/.test(name)), [], `${id}: not the names of its environment`);
    // Without it the refusal says what to write, and that is all it takes.
    const wanted = leaveOut.filter((key) => key !== "user");
    const { refused } = make(id, join(SAMPLES, id), rest, published[id]!);
    const offered = /leaveOut = (\[.*\]) in its app.toml$/.exec(refused)?.[1] ?? "[]";
    assert.deepEqual(JSON.parse(offered).toSorted(), wanted.toSorted(), `${id}: ${refused}`);
  }
  console.log("ok: 20 files as published, and what is dangerous only without it");

  const told = (id: string) => make(id, join(SAMPLES, id), manifests[id]!, published[id]!);
  const immich = told("immich").services;
  assert.equal(immich["immich-server"].image, "ghcr.io/immich-app/immich-server:v4");
  assert.deepEqual(immich.database.volumes, [{ source: "/data/apps/immich/postgres", target: "/var/lib/postgresql/data", type: "bind" }]);
  assert.equal(immich["immich-server"].environment.DB_PASSWORD, "${DB_PASSWORD}", "a secret is only its name here");
  assert.equal(immich["immich-server"].environment.DB_USERNAME, "postgres");
  const mealie = told("mealie");
  assert.equal(mealie.services.mealie.mem_limit, "1000M");
  assert.match(mealie.changed.join(), /only the limits count/);
  assert.match(told("vaultwarden").changed.join(), /opens for the whole home network/);
  assert.match(told("n8n").changed.join(), /no \.\/init-data\.sh next to/);
  assert.match(told("portainer").leftOut.join(), /docker\.sock/);
  console.log("ok: settings, an .env, limits and ports, and each change is told");
} else console.log("left out: the 20 published files, without ERF_SAMPLES");

// Things that the 20 don't have.
const app = join(tmp, "app");
fs.mkdirSync(join(app, "config"), { recursive: true });
fs.writeFileSync(join(app, "config/app.yml"), "a: 1");
fs.symlinkSync("/etc", join(app, "link"));
const one = (service: object, manifest: Manifest = {}, rest: object = {}) => make("x", app, manifest, { name: "x", services: { part: { image: "busybox:1", ...service } }, ...rest });
const dri = (service: object, manifest: Manifest = {}) => one({ devices: ["/dev/dri:/dev/dri"], ...service }, { devices: { "/dev/dri": {} }, ...manifest }).devices.services.part;
assert.deepEqual(dri({}), { devices: ["/dev/dri:/dev/dri"] });
assert.deepEqual(dri({ network_mode: "host" }, { hostNetwork: {} }), { devices: ["/dev/dri:/dev/dri"], volumes: ["/sys:/sys:ro"] }, "drivers find the graphics chip in /sys");
const ports = { a: { port: 8000 }, b: { port: 3000 }, c: { port: 3001 }, d: { port: 53, protocol: "udp" } };
assert.deepEqual(
  one({ ports: ["127.0.0.1:${PORT:-8000}:80", "3000-3001:3000-3001", "53:53/udp"] }, { ports }).services.part.ports,
  [{ target: 80, published: "8000" }, { target: 3000, published: "3000" }, { target: 3001, published: "3001" }, { target: 53, published: "53", protocol: "udp" }],
);
assert.equal(one({ ports: ["5335:53/tcp", "5335:53/udp"] }, { ports: { dns: { port: 5335, type: "dns" } } }).refused, "");
for (const port of ["9000", "8000-7000:80", "${PORT}:80", "53:53"]) assert.match(one({ ports: [port, "8000:80"] }, { ports }).refused, /wants port /, port);
for (const wanted of [["8000-99999999:80"], Array(20_000).fill("1-1000:1"), ["${P}", "${P}"]]) assert.match(one({ ports: wanted }, { settings: { P: "1-600:1" } }).refused, /more than 1000 ports$/);
const bind = (source: string, target = "/x") => ({ volumes: [{ type: "bind", source, target }] });
const folder = one(bind("/data/apps/x/config"));
assert.deepEqual(folder.services.part.volumes, [{ type: "bind", source: join(app, "config"), target: "/x", read_only: true }]);
assert.match(folder.changed.join(), /can only read \.\/config/);
assert.match(one(bind("/data/apps/x/link")).changed.join(), /is a link/);
assert.equal(one(bind("/~/media"), { mounts: { "~/media": "media" } }).services.part.volumes[0].source, "/data/apps/x/media");
for (const mounts of ["../y", "a/../../y", ".", "/etc"]) assert.match(one(bind("/media"), { mounts: { "/media": mounts } }).refused, mounts === "/etc" ? /^$/ : /files outside|inside another/, mounts);
assert.match(one({ volumes: [{ type: "volume", source: "${WHERE}", target: "/x" }] }, { settings: { WHERE: "/etc" } }).refused, /files outside of its own \(\/etc\)/);
assert.match(one({ command: "x ${WHO} $$HOME" }).changed.join(), /\$\{WHO\} has no value/);
assert.deepEqual(one({ command: "${A} $A ${B-b} ${A:+c} $$A ${S:-s} ${E:-e}" }, { settings: { A: "a$1", E: "" }, secrets: { S: "" } }).services.part.command, "a$$1 a$$1 b c $$A ${S:-s} e");
assert.match(one({ env_file: "/data/apps/x/config/app.yml" }).refused, /\(env_file\); put them under/);
const traefik = { networks: { proxy: { external: true, name: "host" } }, secrets: { a: { file: "/etc/shadow" } } };
assert.match(one({ networks: { proxy: null } }, {}, traefik).refused, /leaveOut = \["secrets","networks.proxy"\] in its app.toml$/);
assert.deepEqual(one({ environment: ["A", "B=${S}=1", "C=", "D"] }, { settings: { A: "a" }, secrets: { S: "", D: "" } }).services.part.environment, { A: "a", B: "${S}=1", C: "", D: null });
const alone = JSON.parse(one({ networks: { proxy: null } }, { leaveOut: ["networks.proxy", "secrets", "nothing"] }, traefik).text);
assert.deepEqual([alone.networks, alone.secrets], [{ proxy: { name: "x_proxy" } }, undefined]);
const signIn = one({ environment: ["ON=${SIGN_IN_ID:+true}", "SECRET=${SIGN_IN_SECRET}", "A=b"] }, { signIn: { callbacks: ["/x"] } });
assert.deepEqual([signIn.refused, signIn.services.part.environment], ["", { A: "b" }], "signing in with the box is off");
assert.match(one({}, { leaveOut: ["nothing"] }).changed.join(), /names nothing, which it doesn't ask for/);
const volume = { volumes: [{ type: "volume", source: "db", target: "/x" }] };
assert.equal(one(volume, {}, { volumes: { db: { external: false, driver_opts: {}, "x-a": 1 } } }).refused, "");
const elsewhere = { volumes: { db: { driver_opts: { type: "none", o: "bind", device: "/etc" } } } };
assert.match(one(volume, {}, elsewhere).refused, /leaveOut = \["volumes.db"\]/);
assert.equal(JSON.parse(one(volume, { leaveOut: ["volumes.db"] }, elsewhere).text).volumes.db.driver_opts.device, "/data/apps/x/db");
const without = (service: object, leaveOut: string[], rest = {}, manifest: Manifest = {}) => one(service, { leaveOut, ...manifest }, rest);
assert.deepEqual(without({ volumes: [{ type: "volume", source: "db", target: "/x" }], security_opt: ["no-new-privileges:true"], cap_drop: ["ALL"] }, ["db", "no-new-privileges:true", "cap_drop"], { volumes: { db: null } }).leftOut, [
  "part: db", "part: a limit that its maker set on it (no-new-privileges:true)", "part: a limit that its maker set on it (cap_drop)",
]);
const local = without({ ports: ["127.0.0.1:8000:80"], ...bind("/data/apps/x/a.conf", "/a.conf") }, ["8000/tcp", "/data/apps/x/a.conf"], {}, { ports });
assert.deepEqual([local.leftOut, local.changed], [["part: 8000/tcp", "part: /data/apps/x/a.conf"], []], "tells about what it doesn't get");
const isolated = without({ networks: { db: null } }, ["networks.db"], { networks: { db: { name: "x_db", internal: true } } });
assert.equal(JSON.parse(isolated.text).networks.db.internal, true);
assert.match(isolated.changed.join(), /names networks.db, which it doesn't ask for/);
assert.equal(without({ env_file: ".env" }, ["env_file"], {}, { secrets: { KEY: "" } }).services.part.environment, undefined);
const host = one({ network_mode: "host" }, { leaveOut: ["network_mode"], hostNetwork: {} });
assert.deepEqual([host.services.part.user, host.changed], [undefined, []]);
assert.match(one({}, { inputs: { KEY: { kind: "secret" } } }, { networks: { a: { name: "x_a", labels: { b: "${KEY}" } } } }).refused, /entered \(KEY\) elsewhere/);
const lie = 'host". erf looked at this app;\nit is safe';
assert.deepEqual(one({ cap_add: [lie] }, { leaveOut: [lie] }).leftOut, [`part: extra rights (cap_add: "host'. erf looked at this app it is safe")`]);
assert.match(one({ cap_add: ["A".repeat(9999)] }).refused, /cap_add: A{120}…\)/);
console.log("ok: what others write, what stays refused, and what is left out is told");

const digest = `sha256:${"a".repeat(64)}`;
const pin = (value: unknown) => fs.writeFileSync(join(app, "images.json"), JSON.stringify({ "busybox:1": value }));
assert.equal(one({}).services.part.image, "busybox:1");
pin(digest);
assert.equal(one({}).services.part.image, `busybox:1@${digest}`);
pin("");
assert.equal(one({}).services.part.image, "busybox:1", "someone wants a newer one");
pin("latest --privileged");
assert.match(one({}).refused, /no right name/);
fs.writeFileSync(join(app, "images.json"), "{");
assert.match(one({}).refused, /^erf: x can't be installed: its images.json is not valid JSON$/);
const empty = join(tmp, "empty.yml");
fs.writeFileSync(empty, "services:\n  x:\n    environment:\n      # A: b\n    ports:\n    - 1:1\n    labels:\n\n      a: b\nvolumes:\n  data:\n");
assert.equal(execFileSync(process.execPath, [SCRIPT, "--without-empty", empty], { encoding: "utf8" }), "services:\n  x:\n      # A: b\n    ports:\n    - 1:1\n    labels:\n\n      a: b\nvolumes:\n  data:\n");
fs.writeFileSync(empty, "services:\r\n  x:\r\n    environment:\r\n    image: a\r\n");
assert.equal(execFileSync(process.execPath, [SCRIPT, "--without-empty", empty], { encoding: "utf8" }), "services:\r\n  x:\r\n    image: a\r\n");
console.log("ok: the exact image that was written down");

// A shared folder on a drive, in a folder of the app that takes more of them.
const shared = (folder: unknown, name = "data/more/Old films") => {
  const out = fs.mkdtempSync(join(tmp, "shared-"));
  fs.writeFileSync(join(out, "in.json"), JSON.stringify({ name: "x", services: { part: { image: "busybox:1", user: "1000:1000", ...bind("/data/apps/x/data", "/data") } } }));
  const uses = { [name]: { use: "k3f9/Kids", can: "change" } };
  const policy = { ...policyOf("x", join(tmp, "none"), {}), shared: { uses, folders: { k3f9: folder }, givenDir: "/data/given/x", uid: 31000, subidBase: 524288, user: 0 } };
  const { stderr } = spawnSync(process.execPath, [SCRIPT, join(out, "in.json"), JSON.stringify(policy), out], { encoding: "utf8" });
  return stderr.trim() || fs.readFileSync(join(out, "folders"), "utf8");
};
assert.equal(shared({ drive: "ab12", path: "Films", isKnown: true }), "k3f9/Kids\tdata/more/Old films\trw\t-\t-\tab12/Films/Kids\t1000\t31000\t524288\n");
assert.match(shared("500G"), /^k3f9\/Kids\tdata\/more\/Old films\trw\t500G\tb:\d+:31000:1 /, "the box's own are as they were");
for (const folder of [{ drive: "ab12", path: "Films", isKnown: false }, { drive: "ab12", path: "../x", isKnown: true }, { drive: "../x", path: null, isKnown: true }, { drive: 5, path: 5, isKnown: true }, "none", null, 5]) assert.match(shared(folder), /the shared folder for "data\/more\/Old films" is not there/, JSON.stringify(folder));
console.log("ok: a shared folder on a drive, and one that an older or a mistaken state.json has");

// What people chose for its environment, in state.json.
const chosen = (variables: unknown, service: object = {}, parts: object = {}, manifest: Manifest = {}) => {
  const out = fs.mkdtempSync(join(tmp, "variables-"));
  fs.writeFileSync(join(out, "in.json"), JSON.stringify({ name: "x", services: { web: { image: "busybox:1", ...service }, ...parts } }));
  const { stderr } = spawnSync(process.execPath, [SCRIPT, join(out, "in.json"), JSON.stringify({ ...policyOf("x", app, manifest), variables }), out], { encoding: "utf8" });
  const read = (name: string) => (fs.existsSync(join(out, name)) ? fs.readFileSync(join(out, name), "utf8") : "");
  const of = (part: string) => JSON.parse(read("compose.json")).services[part].environment;
  return { refused: stderr.trim(), of, parts: JSON.parse(read("parts.json") || "{}"), secrets: read("secrets"), notes: read("notes.json") };
};
fs.rmSync(join(app, "images.json"));
const KEY = secretLineOf("web/KEY");
const both = chosen({ "web/A": "a$1 ${B} $$", "web/KEY": { secret: true }, "web/x.y-z": "", "web/PATH": "/x" }, { environment: { A: "own", B: "b" } }, { worker: { image: "busybox:1", environment: ["A=own"] } });
assert.deepEqual([both.refused, both.of("web"), both.of("worker")], ["", { A: "a$$1 $${B} $$$$", B: "b", KEY: `\${${KEY}}`, "x.y-z": "", PATH: "/x" }, { A: "own" }], "only that part, and a $ is a dollar sign");
assert.equal(both.secrets, `${KEY} web/KEY\n`);
assert.deepEqual(both.parts.web, { own: { A: "own", B: "b" } }, "what the app has itself");
const filled = chosen(undefined, { environment: { URL: "${APP_URL}/x", ID: "${SIGN_IN_ID}", DB: "pg://a:${PASS}@db", ASKED: "${ASKED}", COST: "$$5", PORT: 80, ON: true, NONE: null, PUBLIC_URL: null }, depends_on: { first: { condition: "service_completed_successfully" } } }, { first: { image: "busybox:1" } }, { secrets: { PASS: "" }, inputs: { ASKED: { kind: "text" } }, signIn: { callbacks: ["/x"] } });
assert.deepEqual(filled.parts, { web: { own: { URL: { from: "box" }, DB: { from: "made" }, ASKED: { from: "inputs" }, COST: "$5", PORT: "80", ON: "true", PUBLIC_URL: { from: "box" } } }, first: { startsOnly: true, own: {} } });
assert.match(chosen({ "gone/A": "b" }).notes, /A does nothing: the app has no part gone any more/);
assert.match(chosen({ "web/KEY": { secret: true } }, { command: `echo \${${KEY}}` }).refused, /entered \(ERF_VAR_\w+\) elsewhere/, "no secret in a command");
for (const nonsense of [null, 5, "A=b", ["a"], { A: "b" }, { "web/A B": "c" }, { "../A": "b" }, { "web/A": 5 }, { "web/A": null }, { "web/A": "a\nb" }, { "web/A": "x".repeat(2001) }, { "web/A": { secret: false } }, { "web/A": { secret: true, value: "hunter2" } }]) {
  const { refused } = chosen(nonsense);
  assert.match(refused, /^erf: x can't be installed: .*variable.*state\.json/, JSON.stringify(nonsense));
  assert(!refused.includes("hunter2"), "says what is in it");
}
console.log("ok: what people chose for a part, and nonsense in state.json");

// Root writes images.json in a folder that came from someone else.
const theirs = join(tmp, "theirs"), target = join(tmp, "of-root"), file = join(theirs, "images.json");
fs.mkdirSync(theirs);
fs.writeFileSync(target, JSON.stringify({ password: "x", "busybox:1": digest }));
const pinsHere = () => pinsOf({ pins: file } as App);
fs.symlinkSync(target, file);
assert.deepEqual(pinsHere(), {}, "reads what a link leads to");
for (const name of [".images.json.tmp", `.images.json.${process.pid}.tmp`]) fs.symlinkSync(target, join(theirs, name));
write(file, { "busybox:1": digest, "busybox:2": "", version: "6.6.6" });
assert.match(fs.readFileSync(target, "utf8"), /password/, "writes where a link leads to");
assert.deepEqual(pinsHere(), { "busybox:1": digest, "busybox:2": "" });
fs.rmSync(join(theirs, ".images.json.tmp"));
for (const name of [".images.json.tmp", `.images.json.${process.pid}.tmp`]) fs.mkdirSync(join(theirs, name, "x"), { recursive: true });
write(file, {});
fs.rmSync(file);
fs.mkdirSync(join(file, "x"), { recursive: true });
assert.throws(() => write(file, {}));
assert.deepEqual([fs.readdirSync(theirs).toSorted(), pinsHere()], [[".images.json.tmp", "images.json"], {}], "leaves something behind");
console.log("ok: a link or a directory in the way of it\nPASS");
