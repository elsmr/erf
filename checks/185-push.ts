// What `erf apps push` makes of a project, and what it refuses. No box, a second; packages/checks/apps/push.test.ts has the rest.

import * as fs from "node:fs";
import { join } from "node:path";
import { asksOf, filesFor, idOf, mountedFrom } from "../packages/cli/push.ts";

const schema = JSON.parse(fs.readFileSync(join(import.meta.dirname, "../apps/manifest-4.schema.json"), "utf8"));
const failed: string[] = [];
const expect = (what: string, found: unknown, wanted: unknown) => {
  if (JSON.stringify(found) !== JSON.stringify(wanted)) failed.push(`${what}: ${JSON.stringify(found)}, not ${JSON.stringify(wanted)}`);
};
const refused = (what: string, make: () => unknown, says: string) => {
  try {
    failed.push(`${what}: not refused, but ${JSON.stringify(make())}`);
  } catch (error) {
    if (!(error as Error).message.includes(says)) failed.push(`${what}: ${(error as Error).message}, not ${says}`);
  }
};

const image = "erf.invalid/hello:0123456789ab";
const exposes = (...ports: string[]) => ({ ExposedPorts: Object.fromEntries(ports.map((port) => [port, {}])) });
type Project = Parameters<typeof filesFor>[1];
const make = (project: Partial<Project>) => {
  const files = filesFor(schema, { id: "hello", folder: "hello", image, config: exposes("8000/tcp"), toml: null, compose: null, taken: [80], ...project });
  const { ports } = Bun.TOML.parse(files["app.toml"]) as any;
  const { services, volumes } = Bun.YAML.parse(files["compose.yml"]) as any;
  return { page: ports.web?.port, services, volumes };
};
const appOf = (project: Partial<Project>) => make(project).services.app;

expect("an id", ["hello", "My-App_2.0", "my app"].map(idOf), ["hello", "myapp20", "myapp"]);
for (const name of ["a".repeat(28), "realms", "Realms", "café", "---", "a+b"]) refused(name, () => idOf(name), "can't be one");

expect("only a Dockerfile", make({}), { page: 8000, services: { app: { image, restart: "unless-stopped", init: true, ports: ["8000:8000/tcp"] } } });
expect("its name", Bun.TOML.parse(filesFor(schema, { id: "say", folder: 'say "hi"', image, config: exposes("1024/tcp"), toml: null, compose: null, taken: [] })["app.toml"]), { manifestVersion: 1, name: 'say "hi"', ports: { web: { port: 1024 } } });
expect("a port of the box", appOf({ config: exposes("80/tcp") }).ports, ["8080:80/tcp"]);
expect("a port of another app", appOf({ taken: [8000, 16000] }).ports, ["20000:8000/tcp"]);
expect("the address that it has", appOf({ port: 8000, config: exposes("9000/tcp") }).ports, ["8000:9000/tcp"]);
expect("the address of before, which another app has now", appOf({ port: 8123, taken: [8123] }).ports, ["8000:8000/tcp"]);
refused("no port", () => make({ config: {} }), "EXPOSE");
refused("only udp", () => make({ config: exposes("53/udp") }), "EXPOSE");
refused("two ports", () => make({ config: exposes("80/tcp", "3000/tcp") }), "80, 3000");
const stores = make({ config: { ...exposes("8000/tcp"), Volumes: { "/data": {}, "/var/lib/x y/": {} } } });
expect("what it stores", [stores.services.app.volumes, stores.volumes], [["data:/data", "var-lib-x-y:/var/lib/x y/"], { data: {}, "var-lib-x-y": {} }]);

refused("two that would be one folder", () => make({ config: { ...exposes("1/tcp"), Volumes: { "/a/b": {}, "/a-b": {} } } }), "/a/b, /a-b");

const toml = (...lines: string[]) => ["manifestVersion = 1", 'name = "Hello"', ...lines].join("\n");
expect("its own app.toml", make({ toml: toml("ports.web.port = 3000", "settings.MODE = 'x'", "inputs.KEY = { kind = 'secret', name = 'Key' }") }).services.app, {
  ...{ image, restart: "unless-stopped", init: true, ports: ["3000:8000/tcp"] },
  environment: { MODE: "${MODE}", KEY: "${KEY}" },
});
expect("which one is its page", appOf({ toml: toml("ports.web.port = 3000", "ports.game = { port = 4000, protocol = 'udp' }"), config: exposes("3000/tcp", "9000/tcp") }).ports, ["3000:3000/tcp", "4000:4000/udp"]);
refused("a mistake in it", () => make({ toml: toml("ports.web.port = 3000", "nme = 1") }), "app.toml, line 4: nme");
refused("a port of the box in it", () => make({ toml: toml("ports.web.port = 80") }), "80 is a port of the box itself");
refused("a port of another app in it", () => make({ toml: toml("ports.web.port = 8123"), taken: [8123] }), "8123");

const compose = "services:\n  web:\n    build: .\n    ports: ['127.0.0.1:3000:80']\n  db:\n    image: postgres:18\n    ports: ['5432:5432']\n";
expect("its own compose.yml", make({ compose }), { page: 3000, services: { web: { ports: ["127.0.0.1:3000:80"], image }, db: { image: "postgres:18", ports: ["5432:5432"] } } });
expect("both", make({ compose, toml: toml("ports.web.port = 5432") }).page, 5432);
expect("built with what is the same", make({ compose: compose.replace("build: .", "build: { context: ./ }\n    image: mine") }).services.web.image, image);
refused("nothing that it builds", () => make({ compose: compose.replace("build: .", "image: x") }), "build: .");
refused("another folder", () => make({ compose: compose.replace("build: .", "build: ./web") }), "in another way");
refused("another Dockerfile", () => make({ compose: compose.replace("build: .", "build: { dockerfile: Other }") }), "in another way");
refused("two pages", () => make({ compose: compose.replace("['127.0.0.1:3000:80']", "['1:1', '2:2']") }), "one port");
refused("a port of the box in it", () => make({ compose: compose.replace("3000:80", "80:80") }), "port 80 is in use on the box already: choose another one in compose.yml");
expect("a text that looks like something else", make({ compose: `${compose}    environment: { V: "2023-10-16", N: "1_000" }\n` }).services.db.environment, { V: "2023-10-16", N: "1_000" });
const keeps = (volumes: string) => make({ compose: compose.replace("build: .", `build: .\n    volumes: ${volumes}`), config: { ...exposes("80/tcp"), Volumes: { "/data/": {} } } });
expect("a VOLUME that it keeps", [keeps("['./x:/data']"), keeps("[{ type: volume, source: x, target: /data }]")].length, 2);
refused("a VOLUME that it doesn't keep", () => keeps("['./x:/other']"), "VOLUME /data/");
expect("what it mounts from the project", mountedFrom("services: { a: { volumes: ['./x:/x', 'y:/y', '/z:/z', { type: bind, source: ../w, target: /w }] }, b: }"), ["./x", "../w"]);
refused("no YAML", () => make({ compose: "services: [" }), "compose.yml: ");

const plain = filesFor(schema, { id: "hello", folder: "hello", image, config: exposes("8000/tcp"), toml: null, compose: null, taken: [] })["app.toml"];
expect("nothing to agree to", [asksOf("", plain, "home"), asksOf(plain, plain.replace("8000", "9000"), "home")], [[], []]);
const wants = toml(
  "ports.web.port = 3000",
  "ports.game = { port = 4000, protocol = 'udp', name = 'Players' }",
  "hostNetwork = {}",
  "devices.'/dev/dri' = { reason = 'To draw' }",
  "egress.internet = { mode = 'open' }",
  "egress.lan = { mode = 'listed', devices = [{ id = '192.168.1.5', name = 'Printer' }] }",
  "egress.apps.immich = {}",
  "folders.films = { kind = 'media', share = 'useful' }",
  "public.paths = ['/share/']",
);
const all = ["Internet: everything", "Home network: Printer (192.168.1.5)", "Other apps: immich", "Port: Players, 4000 UDP", "Device: /dev/dri (To draw)", "Network: home's own, directly", "Shared folders: films (can read and change), once you choose one", "Everyone on the internet, at /share/, once the app is open to everyone"];
expect("the example is right", make({ toml: wants }).page, 3000);
expect("all of it, the first time", asksOf("", wants, "home"), all);
expect("all of it, in a later push", asksOf(plain, wants, "home"), all);
expect("only what is new", asksOf(wants.replace("mode = 'open'", "mode = 'none'"), wants, "home"), all.slice(0, 1));
const door = `${wants}\nsignIn.door = true`;
expect("without the sign-in of the box", asksOf(door, wants, "home"), ["Sign-in: no longer home's own in front of it"]);
refused("the oldest form", () => make({ toml: "format = 1\nname = 'Hello'\ndescription = ''\nport = 3000\n" }), "manifestVersion");

console.log(failed.length > 0 ? failed.map((one) => `FAIL: ${one}`).join("\n") : "PASS");
process.exit(failed.length > 0 ? 1 : 0);
