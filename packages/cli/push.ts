// What `erf apps push` makes of a project with a Dockerfile: the id of the app, and the app.toml and compose.yml that the box gets.
// Of the project itself only those two go along, if they are there; the rest is what the Dockerfile puts in the image.

import { check, isId, type Schema } from "@erf/common/app-file.ts";
import { Refused } from "@erf/common/release.ts";
import { newAsks } from "@erf/common/versions.ts";
import type { Asked } from "@erf/contract/request.ts";

/** Of `docker image inspect`. */
type Config = { ExposedPorts?: Record<string, object> | null; Volumes?: Record<string, object> | null };
type Service = { build?: unknown; image?: string; ports?: unknown[]; volumes?: (string | { source?: string; target?: string })[] };
type Compose = { services?: Record<string, Service | null> };
type Port = { port: number; protocol?: string; type?: string };
type App = { ports: Record<string, Port>; settings?: object; secrets?: object; inputs?: object };
type Project = {
  id: string;
  /** What its folder is called. */
  folder: string;
  /** With its own hash, so each one has another name. */
  image: string;
  config: Config;
  /** The files of the project, null for one that it doesn't have. */
  toml: string | null;
  compose: string | null;
  /** The ports of the other apps that are installed. */
  taken: number[];
  /** The one that people know already. */
  port?: number;
};

export function idOf(folder: string) {
  const id = folder.toLowerCase().replace(/[ ._-]/g, "");
  if (!isId(id)) throw new Refused(`the app gets its id from the name of this folder, and ${JSON.stringify(folder)} can't be one: use at most 27 letters and digits, and not "realms"`);
  return id;
}

const exposedIn = ({ ExposedPorts }: Config) => Object.keys(ExposedPorts ?? {}).flatMap((port) => (port.endsWith("/tcp") ? [Number.parseInt(port)] : []));

function onlyExposed(config: Config) {
  const [port, ...more] = exposedIn(config);
  if (port === undefined) throw new Refused("the Dockerfile doesn't say on which port the app answers: add a line such as EXPOSE 8000");
  if (more.length > 0) throw new Refused(`the image has more than one port (${[port, ...more].join(", ")}): say which one is its page, in a compose.yml with build: . and ports: ["8080:${port}"]`);
  return port;
}

/** Below 1024 an app can't have it. The address of the app stays the same as long as it has one. */
const freePort = (inside: number, taken: number[]) => [inside, inside + 8000, ...Array.from({ length: 1000 }, (_, n) => 20_000 + n)].find((port) => port >= 1024 && !taken.includes(port))!;

const isThisFolder = (build: unknown) => {
  const { context = ".", ...more } = typeof build === "string" ? { context: build } : (Object(build) as { context?: string });
  return [".", "./"].includes(context) && Object.keys(more).length === 0;
};

function parse(text: string): Compose {
  try {
    return Object(Bun.YAML.parse(text));
  } catch (error) {
    throw new Refused(`compose.yml: ${(error as Error).message}`);
  }
}

const mountOf = (volume: NonNullable<Service["volumes"]>[number]) => {
  if (typeof volume !== "string") return volume;
  const [source, target] = volume.split(":");
  return { source, target };
};
/** What compose.yml mounts from its own folder, which doesn't go along. */
export const mountedFrom = (compose: string) =>
  Object.values(parse(compose).services ?? {}).flatMap((service) => (service?.volumes ?? []).flatMap((volume) => mountOf(volume).source ?? [])).filter((source) => /^\.{1,2}(\/|$)/.test(source));

/** The project's own, in which the image takes the place of `build`. */
function withImage(text: string, image: string, config: Config): Compose {
  const compose = parse(text);
  const services = Object.entries(compose.services ?? {});
  const other = services.find(([, service]) => service?.build !== undefined && !isThisFolder(service.build));
  if (other) throw new Refused(`compose.yml builds ${JSON.stringify(other[0])} in another way than with only the Dockerfile in this folder, and erf can't do that`);
  if (!services.some(([, service]) => service?.build !== undefined)) throw new Refused("compose.yml has no part with `build: .`, so nothing would run what the Dockerfile builds");
  for (const [name, service] of services) {
    const targets = (service?.volumes ?? []).map((volume) => slashless(mountOf(volume).target ?? ""));
    const lost = service?.build !== undefined && Object.keys(config.Volumes ?? {}).find((path) => !targets.includes(slashless(path)));
    if (lost) throw new Refused(`the image has a VOLUME ${lost}, and compose.yml doesn't say where to keep that: give ${JSON.stringify(name)} a line under volumes, such as ./data:${lost}`);
  }
  return { ...compose, services: Object.fromEntries(services.map(([name, service]) => (service?.build === undefined ? [name, service] : [name, { ...without(service, "build"), image }]))) };
}
const slashless = (path: string) => path.replace(/(.)\/+$/, "$1");
const without = <T extends object>(from: T, name: keyof T) => Object.fromEntries(Object.entries(from).filter(([key]) => key !== name));

/** Of what the Dockerfile builds: the others are a database and such. */
function pageIn({ services = {} }: Compose, image: string) {
  const ports = Object.values(services).flatMap((service) => (service?.image === image ? (service.ports ?? []) : []));
  const [port, ...more] = ports.flatMap((one) => Number((one as { published?: unknown } | null)?.published ?? /^(?:.*:)?(\d+):\d+(?:\/tcp)?$/.exec(String(one))?.[1]) || []);
  if (port === undefined || more.length > 0) throw new Refused('compose.yml has to give what it builds one port, such as ports: ["3000:3000"], or an app.toml has to say which one is its page, as ports.web.port');
  return port;
}

/** The least that runs it. What the Dockerfile has as VOLUME is a folder of the app, so it stays, and is in the backups. */
function made({ image, config }: Project, { ports, settings, secrets, inputs }: App, inside?: number) {
  const all = Object.values(ports);
  const exposed = exposedIn(config);
  const insideOf = (port: number) => inside ?? (all.length === 1 && exposed.length === 1 ? exposed[0]! : port);
  const names = Object.keys({ ...settings, ...secrets, ...inputs });
  const volumes = Object.keys(config.Volumes ?? {}).map((path) => ({ name: path.replace(/[^A-Za-z0-9]+/g, " ").trim().replaceAll(" ", "-") || "data", path }));
  if (new Set(volumes.map(({ name }) => name)).size < volumes.length) throw new Refused(`these would be one folder on the box: ${volumes.map(({ path }) => path).join(", ")}. Give one of them another name in the Dockerfile`);
  return {
    services: {
      app: {
        image,
        restart: "unless-stopped",
        // Many programs don't listen to being stopped when they are the first one.
        init: true,
        ports: all.flatMap(({ port, protocol = "tcp", type }) => (type === "dns" ? ["tcp", "udp"] : [protocol]).map((one) => `${port}:${insideOf(port)}/${one}`)),
        ...(names.length > 0 && { environment: Object.fromEntries(names.map((name) => [name, `\${${name}}`])) }),
        ...(volumes.length > 0 && { volumes: volumes.map(({ name, path }) => `${name}:${path}`) }),
      },
    },
    ...(volumes.length > 0 && { volumes: Object.fromEntries(volumes.map(({ name }) => [name, {}])) }),
  };
}

export function filesFor(schema: Schema, project: Project) {
  const { id, folder, image, config, compose, taken, port } = project;
  const own = compose === null ? null : withImage(compose, image, config);
  const inside = project.toml === null && !own ? onlyExposed(config) : undefined;
  const page = own && project.toml === null ? pageIn(own, image) : inside && (port && !taken.includes(port) ? port : freePort(inside, taken));
  const inUse = (one: number) => new Refused(`port ${one} is in use on the box already: choose another one in ${own ? "compose.yml" : "app.toml"}${own && project.toml !== null ? " and app.toml" : ""}`);
  // First, as the box's own ports are a mistake on a line of an app.toml, and there is none.
  if (page && taken.includes(page)) throw inUse(page);
  const toml = project.toml ?? `manifestVersion = 1\nname = ${JSON.stringify(folder.slice(0, 40))}\nports.web.port = ${page}\n`;
  const { app, mistake } = check(schema, id, toml);
  if (!app) throw new Refused(mistake!.replace(`apps/${id}/`, ""));
  // newAsks doesn't read that one.
  if (!Object.hasOwn(Bun.TOML.parse(toml), "manifestVersion")) throw new Refused("app.toml: it needs manifestVersion = 2 in the place of `format`");
  const { ports } = app as App;
  const used = Object.values(ports).find((one) => taken.includes(one.port));
  if (used) throw inUse(used.port);
  // As JSON, which is YAML too: Bun leaves out quotes that Compose needs, as in "2026-12-31".
  return { "app.toml": toml, "compose.yml": `${JSON.stringify(own ?? made(project, app as App, inside), null, 2)}\n` };
}

/** As the dashboard says it. */
function lineOf(asked: Asked, box: string): string {
  switch (asked.what) {
    case "internet":
      return `Internet: ${asked.name ?? "everything"}`;
    case "lan":
      return `Home network: ${asked.id === null ? "everything" : asked.name === null || asked.name === asked.id ? asked.id : `${asked.name} (${asked.id})`}`;
    case "app":
      return `Other apps: ${asked.app}`;
    case "port":
      return `Port: ${[asked.name, `${asked.port} ${asked.protocol.toUpperCase()}`].filter(Boolean).join(", ")}`;
    case "device":
      return `Device: ${asked.device}`;
    case "box-network":
      return `Network: ${box}'s own, directly`;
    case "mdns":
      return `Home network: ${asked.can === "query" ? "find devices" : "announce itself"}`;
    case "folder":
      return `Shared folders: ${asked.folder} (can ${asked.can === "read" ? "read" : "read and change"}), once you choose one`;
    case "strangers":
      return `Everyone on the internet, at ${asked.path}, once the app is open to everyone`;
    case "no-sign-in":
      return `Sign-in: no longer ${box}'s own in front of ${asked.path ?? "it"}`;
  }
}
/** What someone has to agree to: all that `after` asks for and `before`, the app.toml on the box, doesn't. Its page is what an app is for. */
export function asksOf(before: string, after: string, box: string): string[] {
  const { ports = {} } = Bun.TOML.parse(after) as Partial<App>;
  const page = Object.entries(ports).find(([name, { type }]) => (type ?? name) === "web")?.[1].port;
  return newAsks(before, after)
    .filter((asked) => asked.what !== "port" || asked.port !== page)
    .map((asked) => `${lineOf(asked, box)}${asked.reason ? ` (${asked.reason})` : ""}`);
}
