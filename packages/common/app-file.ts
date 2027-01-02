// app.toml of the box's own apps, which can be from anyone. Nix never reads it, as that would take a text with a path for a
// file of settings: lib/apps.nix gets what this makes of it. `erf` looks with it before anything gets on a box.
//
// Usage: bun app-file.ts all <a file with Asked, as JSON>   writes to $out
//        bun app-file.ts one <One, as JSON>

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import { join } from "node:path";

export type Uids = Record<string, number>;
type Asks = { app: string; /** The uid that it has files of, or that its file asks for. */ wish?: number };

const UIDS = { min: 31000, max: 59999 };
/** The catalog has those below 50000, and people were told to start there for their own apps. */
const GIVEN = { min: 55000, max: 59999 };
const MAX_SIZE = 2 ** 16;
/** What the images of `erf apps push` begin with: a name that never exists on the internet, so nobody else can give the box one. */
export const PUSHED = "erf.invalid/";

export const isUid = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= UIDS.min && (value as number) <= UIDS.max;
/** 27: Linux takes no longer name for a user, which is erf-<id>. NixOS would refuse to build all of the box. */
export const isId = (name: string) => /^[a-z0-9]{1,27}$/.test(name) && name !== "realms";

/** Someone can have written state.json by hand. */
export const uidsIn = (state: { uids?: unknown }): Uids =>
  Object.fromEntries(Object.entries(state.uids && typeof state.uids === "object" ? state.uids : {}).filter((entry): entry is [string, number] => isId(entry[0]) && isUid(entry[1])));

/** Null for a link, which could lead anywhere, and for one that is too big. */
export function readSmall(path: string): string | null {
  const stat = fs.lstatSync(path, { throwIfNoEntry: false });
  return stat?.isFile() && stat.size <= MAX_SIZE ? fs.readFileSync(path, "utf8") : null;
}

/** Without a parser: root does this, also for a file that is broken. */
export function wishIn(text: string): number | undefined {
  const uid = Number(/^[ \t]*uid[ \t]*=[ \t]*(\d+)[ \t]*(#.*)?\r?$/m.exec(text.split(/^[ \t]*\[/m)[0]!)?.[1]);
  return isUid(uid) ? uid : undefined;
}

export function ownApps(repo: string): Asks[] {
  const dir = join(repo, "apps");
  const folders = fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory() && isId(entry.name)) : [];
  return folders.map(({ name }) => ({ app: name, wish: wishIn(readSmall(join(dir, name, "app.toml")) ?? "") })).toSorted((a, b) => (a.app < b.app ? -1 : 1));
}

/**
 * `given`, with a uid for each of `apps` that isn't in it: what it asks for, or one that nobody has. Who comes first goes
 * first. They stay for ever, also when the app goes: what is left of its files must not become another app's.
 */
export function withUids(given: Uids, apps: Asks[], taken: number[]): Uids {
  const wishes = apps.flatMap(({ wish }) => wish ?? []);
  return apps.reduce<Uids>((uids, { app, wish }) => {
    if (Object.hasOwn(uids, app)) return uids;
    const used = [...Object.values(uids), ...taken];
    const free = () => Array.from({ length: GIVEN.max - GIVEN.min + 1 }, (_, n) => GIVEN.min + n).find((uid) => !used.includes(uid) && !wishes.includes(uid));
    const uid = wish !== undefined && !used.includes(wish) ? wish : free();
    return uid === undefined ? uids : { ...uids, [app]: uid };
  }, given);
}

// --- what is in it ---

type Table = Record<string, unknown>;
type Path = string[];
type Mistake = { path: Path; text: string };
/** As lib/app-file.nix makes it: only what is in there. */
export type Schema = {
  type?: "object" | "array" | "string" | "integer" | "boolean";
  enum?: string[] | number[];
  pattern?: string;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  items?: Schema;
  properties?: Record<string, Schema>;
  required?: string[];
  propertyNames?: { pattern: string; not?: { pattern: string } };
  additionalProperties?: false | Schema;
};
/** `folders` and `port`: of a file with a mistake, what the app's data hangs on, as far as that is right. */
export type Checked = { app?: Table; mistake?: string; isNewer?: true; name?: string; folders?: Table; port?: number };
/** Those of the box itself. */
type Ports = Record<"tcp" | "udp", number[]>;
type Asked = {
  schema: string;
  ports: Ports;
  apps: Record<string, { /** null when it isn't there. */ file: string | null; hasCompose: boolean }>;
  /** Of state.json, and of the catalog's apps that are installed. */
  given: unknown;
  taken: number[];
  /** Of all apps in the catalog. */
  catalog: Uids;
};
type One = Pick<Asked, "schema" | "ports"> & { file: string; id: string };

/** The newest version of the manifest that this erf can read. */
export const NEWEST = 4;
/** Nix looks at the same texts again, and its patterns crash on very long ones. */
const MAX_TEXT = 2000;
const ODD = /[\p{C}\u2028\u2029]/gu;

const isTable = (value: unknown): value is Table => typeof value === "object" && value !== null && !Array.isArray(value);
const isTexts = (value: unknown): value is string[] => Array.isArray(value) && value.every((one) => typeof one === "string");
const fits = (pattern: string, text: string) => new RegExp(pattern).test(text);
const mapValues = <T, U>(table: Record<string, T>, change: (value: T, name: string) => U) => Object.fromEntries(Object.entries(table).map(([name, value]) => [name, change(value, name)]));

function shown(value: unknown) {
  if (isTable(value)) return "a table";
  if (Array.isArray(value)) return "a list";
  return typeof value === "string" && value.length > 60 ? "this text" : (JSON.stringify(value) ?? "this");
}

function wrongIn(schema: Schema, value: unknown, path: Path): Mistake[] {
  const no = (text: string): Mistake[] => [{ path, text }];
  const hasToBe = (what: string) => no(`it has to be ${what}, not ${shown(value)}`);
  if (schema.enum) return (schema.enum as unknown[]).includes(value) ? [] : hasToBe(schema.enum.map((one) => JSON.stringify(one)).join(" or "));
  if (schema.type === "boolean") return typeof value === "boolean" ? [] : hasToBe("true or false");
  if (schema.type === "integer") {
    if (typeof value !== "number") return hasToBe("a number, without quotes");
    const { minimum = -Infinity, maximum = Infinity } = schema;
    return Number.isInteger(value) && value >= minimum && value <= maximum ? [] : no(`it can't be ${shown(value)}, only from ${minimum} to ${maximum}`);
  }
  if (schema.type === "string") {
    if (typeof value !== "string") return hasToBe("a text, in quotes");
    const max = schema.maxLength ?? (schema.pattern ? MAX_TEXT : Infinity);
    if ([...value].length > max) return no(`it is too long, at most ${max} characters`);
    return schema.pattern && !fits(schema.pattern, value) ? no(`it can't be ${shown(value)}`) : [];
  }
  if (schema.type === "array") return Array.isArray(value) ? value.flatMap((one) => wrongIn(schema.items!, one, path)) : hasToBe("a list, between [ and ]");
  if (!isTable(value)) return hasToBe("a table");
  const { properties = {}, required = [], propertyNames, additionalProperties } = schema;
  return [
    ...required.filter((name) => !Object.hasOwn(value, name)).map((name) => ({ path, text: `it has no \`${name}\`` })),
    ...Object.entries(value).flatMap(([name, inner]): Mistake[] => {
      const at = [...path, name];
      if (Object.hasOwn(properties, name)) return wrongIn(properties[name]!, inner, at);
      if (!additionalProperties) return [{ path: at, text: "there is no such field" }];
      // `_type` means something to Nix, and the other to JavaScript.
      const isRight = !["_type", "__proto__"].includes(name) && name.length <= 200 && (!propertyNames || (fits(propertyNames.pattern, name) && !(propertyNames.not && fits(propertyNames.not.pattern, name))));
      return isRight ? wrongIn(additionalProperties, inner, at) : [{ path: at, text: "this can't be a name here" }];
    }),
  ];
}

type Input = { kind: string; options?: Record<string, string>; default?: string };
type Runs = { command?: string[]; part?: string };
type Port = { port: number; protocol?: "tcp" | "udp"; type?: "web" | "api" | "dns"; name?: string; inside?: number[] };
/** What the schema can say nothing about; the file is right for that. */
type Right = {
  ports: Record<string, Port>;
  secrets?: Record<string, string>;
  inputs?: Record<string, Input>;
  settings?: Table;
  folders?: Table;
  login?: { secret: string };
  signIn?: Runs & { callbacks?: string[]; door?: boolean; header?: string; open?: string[] };
  account?: Runs & { password: string; key?: string };
  public?: { paths?: string[]; except?: string[] };
  runtime?: "compose" | "vm";
  vm?: Table;
  limits?: { memory?: string };
  ingress?: { from?: string; ports?: Record<string, string> };
};
/** For containers, or for what is in front of them. */
const NOT_IN_VM = ["account", "devices", "folders", "hostNetwork", "inputs", "leaveOut", "login", "mounts", "public", "secrets", "settings", "signIn", "user"];

function canBeDefault({ kind, options = {}, default: value }: Input) {
  if (value === undefined) return true;
  if (kind === "choice") return Object.hasOwn(options, value);
  if (kind === "choices") return value.split(" ").every((one) => Object.hasOwn(options, one));
  return kind === "text" || (kind === "yes-no" && ["true", "false"].includes(value));
}

/** As in lib/app-file.nix. */
const isPage = (name: string, { type }: { type?: unknown }) => (type ?? (name === "web" ? "web" : undefined)) === "web";
const pagesOf = (ports: Right["ports"]) => Object.entries(ports).flatMap(([name, port]) => (isPage(name, port) ? [name] : []));

const SINCE_2: Path[] = [["runtime"], ["vm"], ["needs", "https"], ["ingress", "ports"]];
const isIn = (table: unknown, [name, ...rest]: Path): boolean => name === undefined || (isTable(table) && Object.hasOwn(table, name) && isIn(table[name], rest));

const rule = (isRight: boolean, path: Path, text: string): Mistake[] => (isRight ? [] : [{ path, text }]);

const ALWAYS_AT_HOME = "a virtual machine has an address of its own at home, which the box can't close";

function brokenInVm(app: Right): Mistake[] {
  const { vm, limits, ports, ingress = {} } = app;
  const onlyInVm = 'it is only for an app with runtime = "vm"';
  if (app.runtime !== "vm") return [...rule(!vm, ["vm"], onlyInVm), ...Object.entries(ports).flatMap(([name, { inside }]) => rule(!inside, ["ports", name, "inside"], onlyInVm))];
  return [
    ...rule(pagesOf(ports).length > 0, ["ports"], 'a virtual machine has to have a page, a port with type = "web": that is how the box sees that it works'),
    ...rule(vm !== undefined, ["runtime"], "it is a virtual machine, and has no [vm] that says which"),
    ...NOT_IN_VM.flatMap((name) => rule(!Object.hasOwn(app, name), [name], "a virtual machine can't have this")),
    ...rule(limits?.memory === undefined, ["limits", "memory"], "it follows from vm.memory"),
    ...rule(ingress.from !== "apps", ["ingress", "from"], ALWAYS_AT_HOME),
    ...rule(ingress.ports === undefined, ["ingress", "ports"], ALWAYS_AT_HOME),
    // QEMU passes on what comes in, but with restrict=on no answer goes back.
    ...Object.entries(ports).flatMap(([name, { protocol, type }]) => rule(protocol !== "udp" && type !== "dns", ["ports", name], "a virtual machine can't have a udp port")),
    ...Object.entries(ports).flatMap(([name, { inside }]) => rule(!inside || inside.length === 1 || (isPage(name, ports[name]!) && inside.length > 1), ["ports", name, "inside"], "it has to be one port, or for the page more")),
  ];
}

function brokenPorts(app: Right, own: Ports): Mistake[] {
  const { ports } = app;
  const all = Object.entries(ports);
  const [page, ...others] = pagesOf(ports);
  const dns = all.filter(([, { type }]) => type === "dns");
  const uses = all.flatMap(([, { port, protocol = "tcp", type }]) => (type === "dns" ? [`${port}/tcp`, `${port}/udp`] : [`${port}/${protocol}`]));
  const needPage: Path[] = [["signIn"], ["public"], ["needs", "https"]];
  return [
    ...rule(all.length > 0, ["ports"], "it has none"),
    ...rule((ports.web?.type ?? "web") === "web", ["ports", "web", "type"], "a port with this name is a page; give it another name"),
    ...Object.keys(app.ingress?.ports ?? {}).flatMap((name) => [
      ...rule(Object.hasOwn(ports, name), ["ingress", "ports", name], "it has no port with that name"),
      ...rule(name !== page, ["ingress", "ports", name], "this port is its page, so say it in ingress.from"),
    ]),
    ...dns.flatMap(([name, port]) => [
      ...rule(port.protocol === undefined, ["ports", name, "protocol"], "one with type = \"dns\" is over both udp and tcp, so leave this out"),
      ...rule(!own.udp.includes(port.port), ["ports", name], `${port.port} is a port of the box itself`),
      ...rule(!Object.hasOwn(app.ingress?.ports ?? {}, name), ["ingress", "ports", name], "people let it answer for the home, or nobody gets there"),
    ]),
    ...rule(dns.length <= 1, ["ports"], 'only one port can have type = "dns"'),
    ...others.map((name) => ({ path: ["ports", name], text: `for now only one port can have type = "web", and ${JSON.stringify(page)} has it already` })),
    ...all.flatMap(([name, { port, protocol = "tcp" }]) => rule(!own[protocol].includes(port), ["ports", name], `${port} is a port of the box itself`)),
    ...all.flatMap(([name, port]) => rule((port.protocol ?? "tcp") === "tcp" || !(isPage(name, port) || port.type === "api"), ["ports", name], "it is not tcp")),
    ...rule(new Set(uses).size === uses.length, ["ports"], "it has a port twice"),
    ...(page === undefined
      ? [
          ...all.flatMap(([name, port]) => rule(Boolean(port.name) || port.type === "dns", ["ports", name], "people only get to see its address, so it has to have a name")),
          ...needPage.flatMap((path) => rule(!isIn(app, path), path, 'it is for an app with a page, a port with type = "web"')),
        ]
      : []),
  ];
}

function brokenRules(app: Right, id: string, own: Ports): Mistake[] {
  const { secrets = {}, inputs = {}, settings = {}, folders = {}, login, signIn, account } = app;
  const { paths = [], except = [] } = app.public ?? {};
  const runs = ({ command = [], part }: Runs = {}) => (command.length > 0) === (part !== undefined);
  const parts = Object.keys(folders).map((folder) => folder.split("/"));
  return [
    ...brokenInVm(app),
    ...Object.entries(inputs).flatMap(([name, input]) => [
      ...rule(!Object.hasOwn(secrets, name), ["inputs", name], "it has the name of a secret"),
      ...rule(canBeDefault(input), ["inputs", name], "it has a default that it can't have"),
      ...rule(input.kind.startsWith("choice") === Object.keys(input.options ?? {}).length > 0, ["inputs", name], "it has no options to choose from, or it has them and is nothing to choose"),
    ]),
    ...Object.keys(settings).flatMap((name) => rule(!Object.hasOwn(secrets, name) && !Object.hasOwn(inputs, name), ["settings", name], "it has the name of a secret or an input")),
    ...Object.keys(folders).flatMap((folder) => rule(folder === "." || !folder.split("/").some((part) => part === "." || part === ".."), ["folders", folder], "this can't be a name here")),
    ...rule(!parts.some((one) => parts.some((other) => other.length < one.length && other.every((part, n) => part === one[n]))), ["folders"], "one of these is inside another one"),
    ...rule(account === undefined || (Object.hasOwn(secrets, account.password) && secrets[account.password]!.startsWith("${password:")), ["account", "password"], "it is not a password under [secrets]"),
    ...rule(account?.key === undefined || Object.hasOwn(secrets, account.key), ["account", "key"], "it is not under [secrets]"),
    ...rule(runs(account), ["account"], "it has a command without a part, or a part without a command"),
    ...rule(runs(signIn), ["signIn"], "it has a command without a part, or a part without a command"),
    ...rule(!signIn || (signIn.callbacks ?? []).length > 0 || signIn.door === true, ["signIn"], "it has neither callbacks nor a door"),
    ...rule(!signIn || signIn.door === true || (signIn.header === undefined && (signIn.open ?? []).length === 0), ["signIn"], "it has a header or open paths, but no door"),
    ...rule(except.every((closed) => paths.some((open) => open.endsWith("/") && closed.startsWith(open))), ["public", "except"], "it has a path that is not under one of public.paths"),
    ...brokenPorts(app, own),
    ...rule(login === undefined || login.secret === id, ["login", "secret"], `it can only be the app's id, ${JSON.stringify(id)}`),
  ];
}

/** As every box has them; see boxPorts in lib/app-file.nix. */
export const BOX_PORTS: Ports = { tcp: [22, 53, 80, 65080], udp: [53, 5353, 51820] };

/**
 * 0.1.0 has `format = 1` instead, from before the manifest had a version. What has another type stays as it is, for the
 * schema to refuse. It didn't look at the protocol of a port, nor at the box's own ones, which never worked: without those
 * here. Nor at how long a text is.
 */
function upgraded(old: Table): Table {
  if (old.format !== 1 || Object.hasOwn(old, "manifestVersion")) return old;
  const { format: _, port, path, hostNetwork, ports: more = [], ...rest } = old;
  const asSet = (value: unknown) => (isTexts(value) ? Object.fromEntries(value.map((one) => [one, {}])) : value);
  const short = (value: unknown, max: number) => (typeof value === "string" ? [...value.replace(ODD, " ")].slice(0, max).join("") : value);
  const isPorts = Array.isArray(more) && more.every((one) => typeof one === "number");
  const others = (["tcp", "udp"] as const).flatMap((protocol) => (isPorts ? more : []).filter((one) => !BOX_PORTS[protocol].includes(one)).map((one) => [`${protocol}-${one}`, { port: one, protocol }]));
  const { devices, secrets, egress, folders, startTimeout } = rest;
  return {
    ...rest,
    manifestVersion: 1,
    name: short(rest.name, 40),
    ports: isPorts ? { ...Object.fromEntries(others), web: { ...(port !== undefined && { port }), ...(path !== undefined && { path }) } } : more,
    ...("description" in rest && { description: short(rest.description, 160) }),
    ...(hostNetwork !== undefined && hostNetwork !== false && { hostNetwork: hostNetwork === true ? {} : hostNetwork }),
    ...(devices !== undefined && { devices: asSet(devices) }),
    ...(isTable(secrets) && { secrets: mapValues(secrets, (form) => (form === "hex" || form === "base64" ? `\${${form}:32}` : form)) }),
    ...(isTable(egress) && Object.hasOwn(egress, "apps") && { egress: { ...egress, apps: asSet(egress.apps) } }),
    ...(isTable(folders) && { folders: mapValues(folders, (folder) => (isTable(folder) && Object.hasOwn(folder, "name") ? { ...folder, name: short(folder.name, 60) } : folder)) }),
    ...(typeof startTimeout === "number" && { startTimeout: Math.min(startTimeout, 3600) }),
  };
}

// --- where it is ---

const KEY = /\s*(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([A-Za-z0-9_-]+))\s*(\.)?/y;
/** The keys at the start of a text: `a."b c" = 1`. */
function keysIn(text: string): Path {
  const next = (from: number): Path => {
    KEY.lastIndex = from;
    const [all, quoted, literal, bare, dot] = KEY.exec(text) ?? [];
    return all === undefined ? [] : [quoted ?? literal ?? bare ?? "", ...(dot ? next(from + all.length) : [])];
  };
  return next(0);
}

/** Roughly, as the parser doesn't say. Undefined when it isn't in there. */
export function lineOf(text: string, path: Path): number | undefined {
  const { found } = text.split("\n").reduce<{ table: Path; isInText: boolean; found: { line: number; keys: Path }[] }>(
    ({ table, isInText, found }, content, index) => {
      const isOther = (content.match(/"""|'''/g) ?? []).length % 2 === 1;
      const header = isInText ? null : /^\s*\[\[?(.*)/.exec(content);
      const keys = isInText ? [] : header ? keysIn(header[1]!) : content.includes("=") ? keysIn(content) : [];
      const at = header ? keys : [...table, ...keys];
      return { table: header ? keys : table, isInText: isInText !== isOther, found: keys.length > 0 ? [...found, { line: index + 1, keys: at }] : found };
    },
    { table: [], isInText: false, found: [] },
  );
  const starts = (long: Path, short: Path) => short.every((key, n) => key === long[n]);
  const above = found.filter(({ keys }) => starts(path, keys)).toSorted((a, b) => b.keys.length - a.keys.length);
  return path.length === 0 ? undefined : (above[0] ?? found.find(({ keys }) => starts(keys, path)))?.line;
}

const parse = (text: string) => Bun.TOML.parse(text) as Table;
function problemOf(text: string): string | null {
  try {
    parse(text);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message.replace(/^TOML Parse error: /, "") : "it is no TOML";
  }
}
/** The first line with which it can't go on, whatever comes before it. */
function brokenLine(text: string) {
  const lines = text.split("\n");
  return (lines.findLastIndex((_, n) => problemOf(lines.slice(0, n).join("\n")) === null)) + 1;
}

// --- all of it ---

export const readable = (text: string) => [...text.replace(ODD, "?")].slice(0, 400).join("");

/** `text`: null when the file can't be read as one. */
export function check(schema: Schema, id: string, text: string | null, own = BOX_PORTS): Checked {
  const wrong = (line: number | undefined, what: string) => ({ mistake: readable(`apps/${id}/app.toml${line ? `, line ${line}` : ""}: ${what}`) });
  if (text === null) return wrong(undefined, `it has to be a file of at most ${MAX_SIZE / 1024} KB, saved as UTF-8`);
  const problem = problemOf(text);
  if (problem !== null) return wrong(brokenLine(text), problem);
  const content = upgraded(parse(text));
  const { manifestVersion, uid: _, ...app } = content;
  const right = Object.fromEntries(Object.entries(app).filter(([name, value]) => Object.hasOwn(schema.properties!, name) && wrongIn(schema.properties![name]!, value, [name]).length === 0)) as Partial<Right> & { name?: string };
  const ports = isTable(app.ports) ? app.ports : {};
  const port = Object.entries(ports).flatMap(([name, one]) => (isTable(one) && isPage(name, one) ? [one.port] : []))[0];
  const rest = {
    ...(right.name && { name: right.name }),
    ...(right.folders && brokenRules({ ports: { web: { port: 1 } }, folders: right.folders }, id, own).length === 0 && { folders: right.folders }),
    ...(wrongIn({ type: "integer", minimum: 1, maximum: 65535 }, port, []).length === 0 && { port: port as number }),
  };
  // In a newer version, other fields are to be expected.
  if (Number.isInteger(manifestVersion) && (manifestVersion as number) > NEWEST) return { ...rest, isNewer: true, mistake: "it needs a newer version" };
  const isIn1 = manifestVersion === 1;
  const since2 = [
    ...[...SINCE_2, ...Object.keys(ports).map((name) => ["ports", name, "type"])].flatMap((path) => rule(!isIn1 || !isIn(app, path), path, "it needs manifestVersion = 2")),
    ...rule(!isIn1 || !isTable(app.ingress) || app.ingress.from !== "apps", ["ingress", "from"], "it needs manifestVersion = 2"),
    ...rule(!isIn1 || !isTable(app.ports) || Object.hasOwn(ports, "web"), ["ports"], "it has no `web`"),
  ];
  const since3 = Object.keys(isTable(app.folders) ? app.folders : {}).flatMap((name) => rule((manifestVersion as number) >= 3 || !isIn(app, ["folders", name, "many"]), ["folders", name, "many"], "it needs manifestVersion = 3"));
  const since4 = rule((manifestVersion as number) >= 4 || !isIn(app, ["mdns"]), ["mdns"], "it needs manifestVersion = 4");
  const found = [...since2, ...since3, ...since4, ...wrongIn(schema, content, [])];
  const [first] = found.length > 0 ? found : brokenRules(app as Right, id, own);
  if (!first) return { app };
  const { path, text: what } = first;
  const name = path.map((key) => (/^[\w-]+$/.test(key) ? key : JSON.stringify(key))).join(".");
  return { ...rest, ...wrong(lineOf(text, path), name ? `${name}: ${what}` : what) };
}

/** Each in a process of its own: whatever one does to the parser or a pattern, only that app is off. */
export function checkAll({ schema, ports, apps }: Pick<Asked, "schema" | "ports" | "apps">): Record<string, Checked> {
  return mapValues(apps, ({ file, hasCompose }, id): Checked => {
    if (!isId(id)) return { mistake: readable(`apps/${id}: the name of this folder can only have a-z and 0-9, at most 27 of them, and not be realms`) };
    if (file === null) return { mistake: `apps/${id}: there is no app.toml in this folder` };
    const { status, stdout } = spawnSync(process.execPath, [import.meta.path, "one", JSON.stringify({ schema, ports, file, id } satisfies One)], { encoding: "utf8", timeout: 20_000, killSignal: "SIGKILL", maxBuffer: 2 ** 22, stdio: ["ignore", "pipe", "ignore"] });
    if (status !== 0) return { mistake: `apps/${id}/app.toml: it can't be read` };
    const checked = JSON.parse(stdout) as Checked;
    if (checked.app?.runtime === "vm") return { ...checked, app: undefined, mistake: `apps/${id}: for now only apps from the catalog can be a virtual machine, as one can talk to every device at home` };
    return checked.app && !hasCompose ? { ...checked, app: undefined, mistake: `apps/${id}: there is no compose.yml in this folder` } : checked;
  });
}

/**
 * Only what state.json says, or what nobody else has: here nothing can be written down. With the id of an app in the catalog it
 * is the uid of that one: the box has its user by then, and NixOS never gives a user another uid.
 */
function uidOf(app: string, wishes: Record<string, number | undefined>, given: Uids, taken: number[], catalog: Uids) {
  const wish = Object.hasOwn(catalog, app) ? catalog[app] : wishes[app];
  const others = [...Object.values(given), ...taken, ...Object.entries(wishes).flatMap(([other, one]) => (other === app ? [] : [one]))];
  if (Object.hasOwn(given, app)) return given[app];
  return wish === undefined || others.includes(wish) ? undefined : wish;
}

const textOf = (path: string) => {
  try {
    return fs.lstatSync(path).isFile() && fs.statSync(path).size <= MAX_SIZE ? new TextDecoder("utf-8", { fatal: true }).decode(fs.readFileSync(path)) : null;
  } catch {
    return null;
  }
};

if (import.meta.main) {
  const [, , what, asked] = process.argv;
  if (what === "one") {
    const { schema, ports, file, id } = JSON.parse(asked!) as One;
    fs.writeSync(1, JSON.stringify(check(JSON.parse(fs.readFileSync(schema, "utf8")) as Schema, id, textOf(file), ports)));
  } else {
    const { given, taken, catalog, ...rest } = JSON.parse(fs.readFileSync(asked!, "utf8")) as Asked;
    const wishes = mapValues(rest.apps, ({ file }, id) => (file && isId(id) ? wishIn(readSmall(file) ?? "") : undefined));
    const uids = uidsIn({ uids: given });
    fs.writeFileSync(process.env.out!, JSON.stringify(mapValues(checkAll(rest), (checked, id) => ({ ...checked, uid: uidOf(id, wishes, uids, taken, catalog) }))));
  }
}
