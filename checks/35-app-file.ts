// What an app.toml can and can't say, what is wrong then and on which line. No box, a second.

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { check, checkAll, BOX_PORTS, withUids, wishIn } from "@erf/common/app-file.ts";

const root = join(import.meta.dirname, "..");
const schemaFile = join(root, "apps/manifest-4.schema.json");
const schema = JSON.parse(fs.readFileSync(schemaFile, "utf8"));
const failed: string[] = [];
const expect = (what: string, found: unknown, wanted: unknown) => {
  if (JSON.stringify(found) !== JSON.stringify(wanted)) failed.push(`${what}: ${JSON.stringify(found)}, not ${JSON.stringify(wanted)}`);
};

const BASE = ["manifestVersion = 1", 'version = "1.0-1"', 'name = "Own"', "ports.web.port = 3100"];
/** `first` instead of the line with the same key. */
const file = (first: string, last = "") => [first, ...BASE.filter((line) => line.split(" ")[0] !== first.split(" ")[0]), last].join("\n");
const without = (key: string) => BASE.filter((line) => !line.startsWith(key)).join("\n");
const right = (what: string, text: string) => expect(what, check(schema, "own", text).mistake ?? "right", "right");
const wrong = (text: string, says: string) => {
  const { app, mistake = "right" } = check(schema, "own", text);
  if (app || !mistake.includes(says)) failed.push(`${JSON.stringify(text.slice(0, 120))}: ${mistake}, not ${says}`);
};
const first = (line: string, says: string) => wrong(file(line), says);
const last = (lines: string, says: string) => wrong(file("", lines), says);

for (const id of fs.readdirSync(join(root, "apps"))) {
  const path = join(root, "apps", id, "app.toml");
  if (fs.existsSync(path)) expect(id, check(schema, id, fs.readFileSync(path, "utf8")).mistake ?? "right", "right");
  const compose = join(root, "apps", id, "compose.yml");
  if (!fs.existsSync(compose)) continue;
  const { services } = Bun.YAML.parse(fs.readFileSync(compose, "utf8")) as { services: Record<string, { volumes?: string[] }> };
  const { folders = {} } = Bun.TOML.parse(fs.readFileSync(path, "utf8")) as { folders?: Record<string, { name?: string }> };
  const stored = Object.values(services).flatMap(({ volumes = [] }) => volumes.map((volume) => volume.split(":")[0]!.replace("./", "")));
  expect(`${id}: folders without a name`, stored.filter((folder) => !folders[folder]?.name), []);
}

for (const line of [
  'limits.memory = "50%"',
  'needs.memory = "2G"\nneeds.disk = "500M"',
  'version = "0.25.232-ls73-2"',
  "startTimeout = 3600",
  `description = "${"é".repeat(160)}"`,
  'signIn.callbacks = ["/auth/login", "app.immich:///oauth-callback"]',
  'signIn.door = true\nsignIn.header = "Remote-User"\nsignIn.open = ["/rest/"]',
  'signIn.callbacks = ["/login"]\nsignIn.part = "web"\nsignIn.command = ["sh", "-c", "tell $SIGN_IN_ID"]',
  'public = { paths = ["/share/", "/api/"], except = ["/api/auth/"], signIn = ["/api/auth/login"] }',
  'secrets.P = "${password:20}"\nsecrets.K = "${hex:16}"\naccount = { password = "P", key = "K", part = "web", command = ["sh", "-c", "make $P"] }',
  'secrets.P = "${password:20}"\naccount.password = "P"',
  "secrets.TOKEN = '${base64:999}'",
  'devices."/dev/dri".reason = "To play films."',
  'login = { registry = "docker.io", username = "x", secret = "own" }',
  'egress.apps.gone.reason = "To search with it."',
  'inputs.KEY = { kind = "secret", name = "Key", link = "https://example.com" }',
  'folders.a = { kind = "data", share = "risky", writes = false, reason = "To show it." }',
  'folders."." = { kind = "data" }',
]) right(line, file(line));
right("no version", without("version"));

const MACHINE = `
runtime = "vm"
[vm]
cpus = 2
memory = "2G"
disk = "32G"
image = { url = "https://example.org/system.qcow2.xz", sha256 = "${"0".repeat(64)}" }`;
const V2 = "manifestVersion = 2";
right("a virtual machine", file(V2, MACHINE));
right("another port inside it", file(V2, `ports.web.inside = [80, 3100]\n${MACHINE}`));
right("containers that say so", file(V2, 'runtime = "compose"'));
for (const line of ['needs.https.reason = "Your browser keeps the passwords shut without it."', 'needs.https = {}\nneeds.memory = "2G"']) right(line, file(V2, line));
right("any number of shared folders in one", file("manifestVersion = 3", 'folders."more/films" = { kind = "media", many = true }'));
right("looking for devices at home", file("manifestVersion = 4", 'mdns = { query = true, reason = "To find the TV." }\nhostNetwork = {}\nfolders.a = { kind = "media", many = true }'));
last("mdns.query = true", "mdns: it needs manifestVersion = 4");
wrong(file("manifestVersion = 4", 'mdns.respond = "yes"'), 'mdns.respond: it has to be true or false, not "yes"');
last('folders.a = { kind = "media", many = true }', "folders.a.many: it needs manifestVersion = 3");
first('needs.https.reason = "x"', "line 1: needs.https: it needs manifestVersion = 2");
last(MACHINE, "runtime: it needs manifestVersion = 2");

const NO_PAGE = `${V2}\n${without("manifestVersion").replace("ports.web.port = 3100", "")}`;
for (const ports of [
  'ports.api = { port = 3100, type = "api", name = "For other programs" }',
  'ports.game = { port = 7777, protocol = "udp", name = "The game" }\nports.more = { port = 8888, name = "Its control" }',
  'ports.ui = { port = 3100, type = "web", path = "/web" }',
  'ports.web.port = 3100\nports.api = { port = 3101, type = "api" }',
  'ports.web = { port = 3100, type = "web" }',
  'ports.web.port = 3100\nports.dns = { port = 5335, type = "dns" }',
  `ports.ui = { port = 3100, type = "web", inside = [80, 3100] }\n${MACHINE}`,
]) right(ports, `${NO_PAGE}\n${ports}`);
const NAMED = 'ports.api = { port = 3100, type = "api", name = "x" }';
for (const [text, says] of [
  ["ports = {}", "ports: it has none"],
  ["ports.api.port = 3100", "ports.api: people only get to see its address, so it has to have a name"],
  ['ports.web.port = 3100\nports.admin = { port = 3101, type = "web" }', 'ports.admin: for now only one port can have type = "web", and "web" has it already'],
  ['ports.a = { port = 3100, type = "web" }\nports.b = { port = 3101, type = "web" }', 'ports.b: for now only one port can have type = "web", and "a" has it already'],
  ['ports.web = { port = 3100, type = "api" }', 'ports.web.type: a port with this name is a page; give it another name'],
  ['ports.ui = { port = 3100, type = "web", protocol = "udp" }', "ports.ui: it is not tcp"],
  ['ports.api = { port = 3100, type = "api", name = "x", protocol = "udp" }', "ports.api: it is not tcp"],
  ['ports.api = { port = 3100, type = "game" }', 'ports.api.type: it has to be "web" or "api" or "dns", not "game"'],
  ['ports.web.port = 3100\nports.dns = { port = 5335, type = "dns", protocol = "udp" }', 'ports.dns.protocol: one with type = "dns" is over both udp and tcp, so leave this out'],
  ['ports.web.port = 3100\nports.dns = { port = 5353, type = "dns" }', "ports.dns: 5353 is a port of the box itself"],
  ['ports.web.port = 3100\nports.dns = { port = 5335, type = "dns" }\nports.game = { port = 5335, protocol = "udp" }', "ports: it has a port twice"],
  ['ports.web.port = 3100\nports.a = { port = 5335, type = "dns" }\nports.b = { port = 5336, type = "dns" }', 'ports: only one port can have type = "dns"'],
  ['ports.web.port = 3100\nports.dns = { port = 5335, type = "dns" }\ningress.ports.dns = "lan"', "ingress.ports.dns: people let it answer for the home, or nobody gets there"],
  [`ports.web.port = 3100\nports.dns = { port = 5335, type = "dns" }\n${MACHINE}`, "ports.dns: a virtual machine can't have a udp port"],
  ...["signIn.door = true", "public = {}", "needs.https = {}"].map((line) => [`${line}\n${NAMED}`, 'it is for an app with a page, a port with type = "web"']),
  [`${NAMED}\n${MACHINE}`, 'ports: a virtual machine has to have a page, a port with type = "web": that is how the box sees that it works'],
] as [string, string][]) wrong(`${NO_PAGE}\n${text}`, says);
first('ports.api = { port = 3101, type = "api" }', "ports.api.type: it needs manifestVersion = 2");

right("only for other apps", `${NO_PAGE}\n${NAMED}\ningress.from = "apps"`);
right("one port of it", file(V2, 'ports.telemetry.port = 4318\ningress.ports.telemetry = "apps"'));
right("a port that is more open", file(V2, 'ports.game.port = 7777\ningress = { from = "apps", ports.game = "lan" }'));
for (const [text, says] of [
  ['ingress.from = "private"', 'ingress.from: it has to be "apps" or "lan", not "private"'],
  ['ports.x.port = 3101\ningress.ports.x = "public"', 'ingress.ports.x: it has to be "apps" or "lan", not "public"'],
  ['ingress.ports.x = "apps"', "ingress.ports.x: it has no port with that name"],
  ['ingress.ports.web = "apps"', "ingress.ports.web: this port is its page, so say it in ingress.from"],
  [`ingress.from = "apps"\n${MACHINE}`, "ingress.from: a virtual machine has an address of its own at home, which the box can't close"],
  [`ports.x.port = 3101\ningress.ports.x = "apps"\n${MACHINE}`, "ingress.ports: a virtual machine has an address of its own at home, which the box can't close"],
] as [string, string][]) wrong(file(V2, text), says);
first('ingress.from = "apps"', "ingress.from: it needs manifestVersion = 2");
last('ports.x.port = 3101\ningress.ports.x = "apps"', "ingress.ports: it needs manifestVersion = 2");
for (const [text, says] of [
  ['runtime = "docker"', 'runtime: it has to be "compose" or "vm", not "docker"'],
  ['runtime = "vm"', "runtime: it is a virtual machine, and has no [vm] that says which"],
  [MACHINE.replace('runtime = "vm"', ""), 'vm: it is only for an app with runtime = "vm"'],
  [MACHINE.replace("https://example.org", "file:///etc"), "vm.image.url: it can't be"],
  [MACHINE.replace("https://example.org", "https://example.org/$(reboot)#' x"), "vm.image.url: it can't be"],
  [MACHINE.replace('"2G"', '"2G,help"'), "vm.memory: it can't be"],
  [`${MACHINE}\nargs = ["-hda", "/dev/sda"]`, "vm.args: there is no such field"],
  ...['devices."/dev/dri" = {}', "hostNetwork = {}", "user = 911", 'settings.A = "b"', 'leaveOut = ["docker.sock"]', "secrets.P = '${password:20}'", 'folders.a.kind = "data"', "signIn.door = true"].map((line) => [`${line}\n${MACHINE}`, "a virtual machine can't have this"]),
  [`limits.memory = "50%"\n${MACHINE}`, "limits.memory: it follows from vm.memory"],
  [`ports.more = { port = 3101, protocol = "udp" }\n${MACHINE}`, "ports.more: a virtual machine can't have a udp port"],
  ["needs.https = true", "needs.https: it has to be a table, not true"],
  ['needs.https.level = "some"', "needs.https.level: there is no such field"],
  ["ports.web.inside = [80]", 'ports.web.inside: it is only for an app with runtime = "vm"'],
  [`ports.web.inside = []\n${MACHINE}`, "ports.web.inside: it has to be one port, or for the page more"],
] as [string, string][]) wrong(file(V2, text), says);

const PASSWORD = 'secrets.P = "${password:20}"\n';
for (const [line, says] of [
  ['limits.memory = "25%\\nTasksMax=infinity\\n[Unit]"', 'line 1: limits.memory: it can\'t be "25%\\nTasksMax=infinity\\n[Unit]"'],
  ['needs.memory = "50%"', "needs.memory: it can't be"],
  ['color = "red"', "apps/own/app.toml, line 1: color: there is no such field"],
  ['ports.web.port = "3100"', 'line 1: ports.web.port: it has to be a number, without quotes, not "3100"'],
  ["ports.web.port = 70000", "it can't be 70000, only from 0 to 65535"],
  ["ports.web.port = 80", "ports.web: 80 is a port of the box itself"],
  ['ports.more = { port = 5353, protocol = "udp" }', "line 1: ports.more: 5353 is a port of the box itself"],
  ["ports.more.port = 3100", "ports: it has a port twice"],
  ['ports.web.path = "@example.org/"', "ports.web.path: it can't be \"@example.org/\""],
  ['uid = "50001"', 'uid: it has to be a number, without quotes, not "50001"'],
  ["uid = 62400", "uid: it can't be 62400, only from 31000 to 59999"],
  ['version = "4.0.1"', "version: it can't be \"4.0.1\""],
  ["startTimeout = 3601", "startTimeout: it can't be 3601, only from 1 to 3600"],
  ["startTimeout = 1.5", "startTimeout: it can't be 1.5"],
  [`name = "${"a".repeat(41)}"`, "line 1: name: it is too long, at most 40 characters"],
  ['name = "Own\\nBox"', "name: it can't be"],
  ['name = "Im\\u200bmich"', "name: it can't be"],
  ['name = "\\u202ehcimmI"', "name: it can't be"],
  ['egress.internet = { mode = "open", reason = "Two\\nlines" }', "line 1: egress.internet.reason: it can't be"],
  [`settings.X = "${"x".repeat(2001)}"`, "settings.X: it is too long"],
  ["format = 1", "format: there is no such field"],
  ['ingress.from = "private"', 'ingress.from: it has to be "apps" or "lan", not "private"'],
  ['folders.a.kind = "films"', 'folders.a.kind: it has to be "settings" or "data" or "media" or "cache", not "films"'],
  ['folders."../norish".kind = "data"', "folders.\"../norish\": this can't be a name here"],
  ['folders."a/..".kind = "data"', "this can't be a name here"],
  ['folders = { a = { kind = "data" }, "a/b" = { kind = "cache" } }', "folders: one of these is inside another one"],
  ['folders.a = { kind = "data", share = "yes" }', 'folders.a.share: it has to be "useful" or "risky", not "yes"'],
  ["folders.a = {}", "folders.a: it has no `kind`"],
  ['egress.apps."80 } accept" = {}', "egress.apps.\"80 } accept\": this can't be a name here"],
  ['devices."/dev/null ]; id; [ -e /dev/null" = {}', "this can't be a name here"],
  ['login = { registry = "registry.example", username = "x", secret = "recovery-code" }', "login.secret: it can only be the app's id"],
  ['login = { registry = "docker.io", username = "x", secret = "own", passwordFile = "/x" }', "login.passwordFile: there is no such field"],
  ['inputs.KEY = { kind = "secret", name = "Key", default = "x" }', "a default that it can't have"],
  ['inputs.A = { kind = "choices", name = "A", options = { x = "X", y = "Y" }, default = "x z" }', "a default that it can't have"],
  ['inputs.A = { kind = "choice", name = "A" }', "has no options"],
  [`${PASSWORD}inputs.P = { kind = "text", name = "A" }`, "line 2: inputs.P: it has the name of a secret"],
  ['inputs.PATH = { kind = "text", name = "A" }', "inputs.PATH: this can't be a name here"],
  ['secrets.ERF_VAR_6162 = "${password:20}"', "secrets.ERF_VAR_6162: this can't be a name here"],
  ['settings.PUBLIC_URL = "x"', "settings.PUBLIC_URL: this can't be a name here"],
  ['settings.SIGN_IN_ID = "x"', "this can't be a name here"],
  ["secrets.ACCOUNT_NAME = '${hex:16}'", "this can't be a name here"],
  ['signIn.callbacks = ["javascript:/x"]', "signIn.callbacks: it can't be"],
  ['signIn.callbacks = ["https://example.org/"]', "signIn.callbacks: it can't be"],
  ['signIn.callbacks = ["/login"]\nsignIn.command = ["true"]', "a command without a part"],
  ['signIn.header = "Remote-User"', "neither callbacks nor a door"],
  ['signIn.door = true\nsignIn.header = "Cookie"', "line 2: signIn.header: it can't be"],
  ['signIn.door = true\nsignIn.open = ["/"]', "signIn.open: it can't be"],
  ['public.paths = ["/a b/*"]', "public.paths: it can't be"],
  ['public = { paths = ["/share"], except = ["/share/x"] }', "not under one of public.paths"],
  ['account.password = "P"', "account.password: it is not a password under [secrets]"],
  [`${PASSWORD}account = { password = "P", key = "K" }`, "account.key: it is not under [secrets]"],
  [`${PASSWORD}account = { password = "P", command = ["true"] }`, "a command without a part"],
  ...["http://example.org", "javascript:alert(1)", "https://example.org@evil", "https://example.org/ x", "https://localhost"].map((link) => [`links.docs = "${link}"`, "links.docs: it can't be"]),
  ...["hex", "password:32", "${password:4}", "${jwt:32}", "${password:32} x", "${password}"].map((value) => [`secrets.TOKEN = '${value}'`, "secrets.TOKEN: it can't be"]),
  ...["A; touch x", "1A", "LD_PRELOAD", "BASH_ENV", "PATH", "_type", "__proto__"].map((name) => [`secrets."${name}" = '\${hex:32}'`, "this can't be a name here"]),
  // What the box computes or finds, or an app could say that it is somewhere else.
  ...['icon = "../../x"', 'source = "/etc"', 'dataDir = "/data/apps/norish"', "isOwn = false", "enable = true", 'constructor = "x"'].map((line) => [line, `${line.split(" ")[0]}: there is no such field`]),
] as [string, string][]) first(line, says);

wrong(file("manifestVersion = 5", 'color = "red"'), "it needs a newer version");
wrong(without("manifestVersion"), "it has no `manifestVersion`");
wrong(without("ports"), "it has no `ports`");
wrong(`${without("ports")}\nports.other.port = 3100`, "ports: it has no `web`");
wrong(`${without("ports")}\nports.web = { port = 3100, protocol = "udp" }`, "ports.web: it is not tcp");

// The file has 6 lines when `last` begins.
last('description = "Own', "line 6: ");
last("[links]\n<<<<<<< HEAD", "line 7: ");
last('leaveOut = [\n  "a"\n  "b",\n]', "line 6: ");
last("[ports.more]\nport = 3200\n[ports.more]\nport = 3300", "line 8: ");
last('[ports.more]\nname = "More"', "line 6: ports.more: it has no `port`");
last('signIn = { callbacks = ["/x"], part = "web", command = ["""\n[links]\ndocs = 1\n"""] }\ncolor = 1', "line 10: color");
// Where it wants a table, Nix takes a text with a / for a file with settings, and would run that.
for (const field of ["folders", "folders.a", "limits", "egress", "egress.internet", "egress.apps.a", "hostNetwork", "inputs.A", "login", "ports.a", 'devices."/dev/dri"', "links", "signIn", "account", "public"]) {
  last(`${field} = "/etc/hostname"`, `line 6: ${field}: it has to be a table, not "/etc/hostname"`);
}
last('inputs.A = { kind = "choice", name = "A", options = "/etc/hostname" }', 'inputs.A.options: it has to be a table, not "/etc/hostname"');
last('egress.lan.devices = ["/etc/hostname"]', 'egress.lan.devices: it has to be a table, not "/etc/hostname"');
last('mounts = { _type = "override", priority = 1, content = "/etc/hostname" }', "mounts._type: this can't be a name here");
wrong(file('color\u202e = "red"'), "line 1: ");

// Off, with what its data hangs on.
const { mistake: _, ...rest } = check(schema, "own", file('color = "red"', 'folders.films.kind = "media"'));
expect("what is left of a wrong file", rest, { name: "Own", folders: { films: { kind: "media" } }, port: 3100 });

const { port: page } = check(schema, "own", `${NO_PAGE}\nports.ui = { port = 3100, type = "web" }\ncolor = "red"`);
expect("the page of a wrong file, whatever its name", page, 3100);

// Of 0.1.0, from before manifestVersion: people have files like this one.
const old = `format = 1
uid = 35700
name = "Own"
description = "Movies\\nand ${"x".repeat(200)}"
port = 5700
path = "/web"
ports = [5701, 5353]
devices = ["/dev/dri"]
hostNetwork = true
secrets = { KEY = "base64", TOKEN = "hex" }
limits.memory = "50%"
startTimeout = 7200
[egress]
internet.mode = "open"
apps = ["jackett"]
[folders]
media = { kind = "media", name = "Movies and shows" }`;
expect("a file of 0.1.0", check(schema, "own", old), {
  app: {
    name: "Own",
    description: `Movies and ${"x".repeat(149)}`,
    devices: { "/dev/dri": {} },
    secrets: { KEY: "${base64:32}", TOKEN: "${hex:32}" },
    limits: { memory: "50%" },
    startTimeout: 3600,
    egress: { internet: { mode: "open" }, apps: { jackett: {} } },
    folders: { media: { kind: "media", name: "Movies and shows" } },
    ports: { "tcp-5701": { port: 5701, protocol: "tcp" }, "tcp-5353": { port: 5353, protocol: "tcp" }, "udp-5701": { port: 5701, protocol: "udp" }, web: { port: 5700, path: "/web" } },
    hostNetwork: {},
  },
});
wrong(old.replace("[5701, 5353]", '["5701"]'), "ports: it has to be a table, not a list");

// As a box asks it, with files that try to break what reads them.
const dir = fs.mkdtempSync(join(tmpdir(), "erf-35-"));
const put = (name: string, content: string | Buffer) => {
  fs.writeFileSync(join(dir, name), content);
  return { file: join(dir, name), hasCompose: true };
};
const found = checkAll({
  schema: schemaFile,
  ports: BOX_PORTS,
  apps: {
    fine: put("fine", file("")),
    deep: put("deep", `a = ${"[".repeat(30_000)}${"]".repeat(30_000)}`),
    tables: put("tables", `[${"a.".repeat(30_000)}a]`),
    huge: put("huge", `# ${"x".repeat(2 ** 17)}`),
    latin: put("latin", Buffer.from('name = "caf\xe9"', "latin1")),
    nul: put("nul", 'name = "\0"'),
    slow: put("slow", file("", `egress.internet.names = ["${"a.".repeat(900)}!"]`)),
    empty: put("empty", ""),
    alone: { ...put("alone", file("")), hasCompose: false },
    gone: { file: null, hasCompose: true },
    "my-app": put("dash", file("")),
    realms: put("realms", file("")),
  },
});
// Who has which uid, as far as the box can say while it builds. A folder that can't be an app asks for nothing.
const uidsOf = (apps: Record<string, unknown>, given = {}, taken: number[] = [], catalog = {}) => {
  const [asked, out] = [join(dir, "asked"), join(dir, "out")];
  fs.writeFileSync(asked, JSON.stringify({ schema: schemaFile, ports: BOX_PORTS, apps, given, taken, catalog }));
  const { status } = spawnSync(process.execPath, [join(root, "packages/common/app-file.ts"), "all", asked], { env: { ...process.env, out }, stdio: "inherit" });
  return status === 0 && Object.values(JSON.parse(fs.readFileSync(out, "utf8")) as Record<string, { uid?: number }>).map(({ uid }) => uid ?? null);
};
const asks = put("asks", file("uid = 50001"));
expect("next to a folder with a dash", uidsOf({ own: asks, "my-app": asks }), [50001, null]);
expect("two that ask for the same", uidsOf({ own: asks, other: asks }), [null, null]);
expect("one of which has it", uidsOf({ own: asks, other: asks }, { own: 50001 }), [50001, null]);
expect("of the catalog", uidsOf({ own: asks }, {}, [50001]), [null]);
expect("with the id of one in the catalog, whose user is there", uidsOf({ own: asks }, {}, [], { own: 33001 }), [33001]);
expect("the same, but it was there before that", uidsOf({ own: asks }, { own: 50001 }, [], { own: 33001 }), [50001]);
expect("a name that JavaScript knows", uidsOf({ constructor: asks }), [50001]);
fs.rmSync(dir, { recursive: true });
expect("only the right one runs", Object.keys(found).filter((id) => found[id]!.app), ["fine"]);
for (const [id, says] of Object.entries({ huge: "at most 64 KB", latin: "saved as UTF-8", alone: "no compose.yml", gone: "no app.toml", "my-app": "can only have a-z and 0-9", realms: "not be realms" })) {
  if (!found[id]!.mistake?.includes(says)) failed.push(`${id}: ${found[id]!.mistake}, not ${says}`);
}

expect("a uid in the file", [wishIn('name = "x"\nuid = 50001 # x\r\n[a]\nuid = 50002'), wishIn("[a]\nuid = 50002"), wishIn("uid = 0"), wishIn("uid = 50001x")], [50001, undefined, undefined, undefined]);
expect("uids", withUids({ gone: 55000 }, [{ app: "a", wish: 50001 }, { app: "b", wish: 50001 }, { app: "c" }, { app: "d", wish: 39117 }, { app: "e", wish: 55000 }], [39117]), { gone: 55000, a: 50001, b: 55001, c: 55002, d: 55003, e: 55004 });

console.log(failed.length ? failed.map((one) => `FAIL: ${one}`).join("\n") : "ok: app.toml");
process.exit(failed.length ? 1 : 0);
