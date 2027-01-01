// Turns an app's compose.yml, as resolved by `docker compose config`, into what its realm runs, or refuses it. Refused is
// what would reach past the realm: it shares the box's kernel, and other users' processes are visible in /proc. What is
// only another way to write something is rewritten, and what `leaveOut` in app.toml names is left out. Both are told.
//
// Usage: compose.ts <resolved.json> <policy as JSON> <output directory>. Runs while the system is built (realms.nix), so
// without internet.
//        compose.ts --without-empty <compose.yml>   prints it without keys that have nothing below them

import * as fs from "node:fs";
import { join, normalize } from "node:path";
import type { Image } from "./realm.ts";

type Policy = {
  id: string;
  dataDir: string;
  /** The folder with its compose.yml, in the store. */
  source: string;
  hostNetwork: boolean;
  devices: string[];
  /** Such as "53/udp". */
  ports: string[];
  /** Names of the secrets that people enter. */
  entered: string[];
  /** Of the passwords that the box made. */
  made?: string[];
  /** Names that only have a value on the box: secrets, and all that people enter. */
  later?: string[];
  /** From app.toml. */
  settings?: Record<string, string>;
  /** When people sign in with their account of the box: "<its name>=<its address in the containers>". */
  signIn?: string;
  /** Whether the box's sign-in is in front of it: then it needs none of its own. */
  door?: true;
  leaveOut?: string[];
  mounts?: Record<string, string>;
  /** Only when it uses a shared folder. */
  shared?: SharedFolders;
  /** From state.json, so perhaps written by hand: see Variable in packages/contract/request.ts. Null: see variablesOf in realms.nix. */
  variables?: unknown;
};
type SharedFolders = {
  /** From state.json, so perhaps written by hand. Folder in the app's data -> the shared one, or one inside it, that takes its place. */
  uses: Record<string, { use?: unknown; can?: unknown }>;
  /** Their limits, or where they are on a drive. */
  folders: Record<string, string | { drive: string; path: string | null; isKnown: boolean }>;
  /** Where the box mounts them for this app. */
  givenDir: string;
  uid: number;
  subidBase: number;
  /** Who the app runs as in its containers, when compose.yml doesn't say. */
  user: number;
};
type Volume = { type: string; source?: string; target: string; read_only?: boolean; volume?: { subpath?: string } };
type Port = { published?: string | number; target: number; protocol?: string; host_ip?: string };
type Deploy = { resources?: { limits?: Resources; reservations?: Resources } };
type Resources = { cpus?: unknown; memory?: unknown; pids?: unknown; devices?: unknown };
type Service = Record<string, unknown> & {
  image?: string;
  user?: string;
  network_mode?: string;
  volumes?: Volume[];
  devices?: (string | { source: string })[];
  security_opt?: string[];
  /** As written when one of them has a variable: Compose leaves the list alone then. */
  ports?: (string | Port)[];
  /** As written, `NAME=value`, when one of them has a variable or no value. */
  environment?: Record<string, string | null> | string[];
  env_file?: string | (string | { path: string })[];
};
type Network = { name?: string; external?: boolean; driver?: string } | null;
type Compose = { services?: Record<string, Service>; networks?: Record<string, Network>; volumes?: Record<string, Record<string, unknown> | null> };

/** What was thought about; anything else in the format, now or in a later version of it, is refused. */
const KNOWN = new Set(
  `cap_add cap_drop cgroup cgroup_parent command container_name cpus depends_on devices dns entrypoint env_file environment
  expose extra_hosts gpus group_add healthcheck hostname image init ipc labels links mem_limit mem_reservation memswap_limit
  network_mode networks oom_score_adj pid pids_limit platform ports privileged profiles pull_policy read_only restart
  security_opt shm_size stdin_open stop_grace_period stop_signal tmpfs tty ulimits user userns_mode uts volumes working_dir
  build`.split(/\s+/),
);
const KNOWN_TOP = new Set(["name", "services", "networks", "volumes"]);
/** Docker's own default, so asking for these changes nothing. */
const HARMLESS_CAPS = new Set("AUDIT_WRITE CHOWN DAC_OVERRIDE FOWNER FSETID KILL MKNOD NET_BIND_SERVICE NET_RAW SETFCAP SETGID SETPCAP SETUID SYS_CHROOT".split(" "));

const DOCKER_SOCKET = ["/var/run/docker.sock", "/run/docker.sock"];
/** The group that the firewall knows the realm's Docker by; see engineGid in realms.nix. */
const ENGINE_GID = 65535;
/** What a part asks for to be able to do less. */
const LIMITS = new Set(["cap_drop", "read_only", "security_opt", "user", "no-new-privileges:true", "no-new-privileges=true", "no-new-privileges"]);
/** The box's clock, which many files mount. */
const CLOCK = ["/etc/localtime", "/etc/timezone"];
/** What the home of whoever builds this is called; see `resolve` in realms.nix. */
const HOME = "/~/";

/** Also by joining another container, which may be on it. */
const isOnBox = ({ network_mode }: Service, { hostNetwork }: Policy) =>
  hostNetwork && /^(host$|service:|container:)/.test(network_mode ?? "");

const within = (path: string, { dataDir }: Policy) => path.startsWith(`${dataDir}/`) && !path.includes("$") && normalize(`${path}/`) === `${path}/`;

/** The folder of a mount, also of a named volume. */
const folderOf = ({ type, source }: Volume, { dataDir }: Policy) => (type === "volume" ? `${dataDir}/${source}` : source!);

/** Where a file or folder is that the app brings along, if it does. Links could lead out of there. */
function shipped(volume: Volume, policy: Policy): string | undefined {
  if (volume.type !== "bind" || !within(volume.source!, policy)) return undefined;
  const path = join(policy.source, volume.source!.slice(policy.dataDir.length));
  return fs.existsSync(path) && fs.realpathSync(path) === path ? path : undefined;
}

const portOf = ({ published, protocol = "tcp" }: Port) => `${published}/${protocol}`;
const deviceOf = (device: string | { source: string }) => (typeof device === "string" ? device.split(":")[0]! : device.source);
/** Text from the file, which must not read as words of the box: in quotes when it is more than one word, and never long. */
function named(text: unknown) {
  const line = String(text).replace(/[\p{C}\s;]+/gu, " ").replaceAll('"', "'");
  const short = line.length > 120 ? `${line.slice(0, 120)}…` : line;
  return /^[\w.:/@=~${}+-]*$/.test(line) ? short : `"${short}"`;
}
/** It is an argument for Docker, which could take it for an option. */
const IMAGE = /^[a-z0-9][A-Za-z0-9._:/-]*(@sha256:[0-9a-f]{64})?$/;

// --- what is only another way to write something ---

/** With the values that app.toml or the file itself gives. `$$` is a dollar sign, for Compose as well. */
function withSettings<T>(value: T, { settings = {}, later = [] }: Policy, unknown: Set<string>): T {
  const fill = (text: string): string =>
    text.replace(/\$\$|\$(?:([A-Za-z_]\w*)|\{([A-Za-z_]\w*)(?:(:?)([-+?])([^{}]*))?\})/g, (all, short, long, colon, sign, word = "") => {
      const name = short ?? long;
      if (!name || later.includes(name) || name === "APP_URL" || name === "PUBLIC_URL") return all;
      const own = Object.hasOwn(settings, name) ? settings[name] : undefined;
      const isSet = own !== undefined && (own !== "" || !colon);
      if (sign === "+") return isSet ? word : "";
      if (isSet) return own.replaceAll("$", "$$$$");
      if (sign === "-") return word;
      if (own === undefined) unknown.add(name);
      return own ?? all;
    });
  const walk = (one: unknown): unknown => {
    if (typeof one === "string") return fill(one);
    if (Array.isArray(one)) return one.map(walk);
    return one && typeof one === "object" ? Object.fromEntries(Object.entries(one).map(([key, inner]) => [key, walk(inner)])) : one;
  };
  return walk(value) as T;
}

/** `- NAME` means the value from outside, as null does. */
function environmentOf({ environment = {} }: Service): Record<string, string | null> {
  if (!Array.isArray(environment)) return environment;
  return Object.fromEntries(environment.map((line) => (line.includes("=") ? [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)] : [line, null])));
}
function hostsOf({ extra_hosts = [] }: Service): string[] {
  return Array.isArray(extra_hosts) ? (extra_hosts as string[]) : Object.entries(extra_hosts as Record<string, string>).map(([name, address]) => `${name}=${address}`);
}
/** What only counts when people sign in with the box. Many apps don't take an empty value for one that isn't there. */
const isForDoor = (value: string | null) => /\$\{?SIGN_IN_DOOR/.test(value ?? "");
const isForSignIn = (value: string | null) => /\$\{?SIGN_IN_/.test(value ?? "") && !isForDoor(value);

/** For all of an app together. More would fill the disk, or keep the box busy. */
const MAX_PORTS = 1000;
/** "127.0.0.1:8000-8001:80-81/udp" */
const PORT = /^(?:(?:(\[.*\]|[^:]*):)?(\d+)(?:-(\d+))?:)?(\d+)(-\d+)?(?:\/(\w+))?$/;
/** 1 for what is no range, or not a right one. */
function countOf(port: string | Port) {
  const [, , first, last] = typeof port === "string" ? (PORT.exec(port) ?? []) : [];
  const count = Number(last ?? 0) - Number(first ?? 0) + 1;
  return last && count >= 1 ? count : 1;
}
function portsOf(port: string | Port): Port[] {
  if (typeof port !== "string") return [port];
  const [, host_ip, first, last, target, , protocol] = PORT.exec(port) ?? [];
  if (!target || Number(last ?? first) < Number(first)) return [{ published: port, target: 0 }];
  const count = countOf(port);
  return Array.from({ length: count }, (_, i) => ({
    target: Number(target) + (last ? i : 0),
    ...(first && { published: String(Number(first) + i) }),
    ...(protocol && { protocol }),
    ...(host_ip && { host_ip }),
  }));
}

function mountOf(volume: Volume, { dataDir, mounts = {} }: Policy): Volume {
  const { type, source = "" } = volume;
  // One with a variable in it: Compose takes it for a name.
  const isPath = type === "volume" && /^(\.{0,2}\/|~\/|\.$)/.test(source);
  const path = source.startsWith(HOME) ? `~/${source.slice(HOME.length)}` : isPath && source.startsWith(".") ? join(dataDir, source) : source;
  const { volume: _, ...rest } = volume;
  if (Object.hasOwn(mounts, path)) return { ...rest, type: "bind", source: join(dataDir, mounts[path]!) };
  return path === source && !isPath ? volume : { ...rest, type: "bind", source: path };
}

/** The same service in the way that the rest of this file knows, and what is different then. */
function rewritten({ logging, develop, deploy, env_file, ...service }: Service, policy: Policy, tell: (text: string) => void): Service {
  const { settings = {}, later = [] } = policy;
  const isGone = (name: string) => (policy.leaveOut ?? []).includes(name);
  const { limits = {}, reservations = {} } = (deploy as Deploy | null)?.resources ?? {};
  const given = Object.fromEntries(
    Object.entries({ cpus: limits.cpus, mem_limit: limits.memory, pids_limit: limits.pids, mem_reservation: reservations.memory, gpus: reservations.devices }).filter(([, value]) => value !== undefined),
  );
  if (logging) tell("what it logs goes to the box's log (logging)");
  if (develop) tell("what is for who makes the app does nothing (develop)");
  if (deploy) tell(`of \`deploy\` only the limits count (${Object.keys(given).join(", ") || "none"})`);
  const list = service.ports?.flatMap(portsOf);
  for (const { host_ip, ...port } of list ?? []) if (host_ip && !isGone("ports") && !isGone(portOf(port))) tell(`port ${portOf(port)} opens for the whole home network, not only for ${named(host_ip)}`);

  const isClock = ({ type, source = "" }: Volume) => type === "bind" && CLOCK.includes(source);
  const volumes = service.volumes?.map((volume) => mountOf(volume, policy));
  if (volumes?.some(isClock)) tell("it gets the time zone as TZ, not the box's own files");
  for (const [index, volume] of (volumes ?? []).entries()) {
    const { source: before = "" } = service.volumes![index]!;
    const { type, source = "", target } = volume;
    if (type !== "bind" || !within(source, policy) || isGone("volumes") || isGone(mountName(volume))) continue;
    const name = source.slice(policy.dataDir.length + 1);
    const inApp = join(policy.source, name);
    if (Object.hasOwn(policy.mounts ?? {}, before.replace(HOME, "~/"))) tell(`${named(before.replace(HOME, "~/"))} is the app's folder ${named(name)}`);
    if (shipped(volume, policy)) {
      if (fs.statSync(inApp).isDirectory()) tell(`the app can only read ${named(`./${name}`)}, which is next to its compose.yml`);
    } else if (fs.lstatSync(inApp, { throwIfNoEntry: false })) tell(`${named(`./${name}`)} is a link, or behind one, which the box doesn't follow: the app gets a folder of its own`);
    else if (/\.\w+$/.test(name) && /\.\w+$/.test(target)) tell(`there is no ${named(`./${name}`)} next to its compose.yml: the app gets an empty folder`);
  }

  const files = [env_file ?? []].flat().map((file) => (typeof file === "string" ? file : file.path).replace(`${policy.dataDir}/`, ""));
  const isThere = files.some((file) => fs.existsSync(join(policy.source, file)));
  if (files.length > 0 && !isThere) tell(`the settings and secrets of app.toml take the place of ${named(files.join(", "))}`);
  const own = (name: string) => settings[name]!.replaceAll("$", "$$$$");
  const environment = {
    ...(files.length > 0 && !isThere && { ...Object.fromEntries(Object.keys(settings).map((name) => [name, own(name)])), ...Object.fromEntries(later.map((name) => [name, `\${${name}}`])) }),
    // Filled in at each start: erf-up in modules/realms.nix.
    ...(volumes?.some(isClock) && { TZ: "${ERF_TIME_ZONE}" }),
    ...environmentOf(service),
  };
  const wanted = Object.entries(environment).filter(([, value]) => (policy.signIn || !isForSignIn(value)) && (policy.door || !isForDoor(value)));
  const filled = Object.fromEntries(wanted.map(([name, value]) => [name, value === null && Object.hasOwn(settings, name) ? own(name) : value]));
  const isAsWho = service.network_mode === "host" && !isGone("network_mode") && policy.hostNetwork && service.user === undefined;
  if (isAsWho) tell("it runs as root of its own part of the box: on the box's network it has to say as who");
  return {
    ...service,
    ...given,
    ...(volumes && { volumes: volumes.filter((volume) => !isClock(volume)) }),
    ...(list && { ports: list.map(({ host_ip: _, ...port }) => port) }),
    ...((service.environment || Object.keys(filled).length > 0) && { environment: filled }),
    ...(policy.signIn && Object.values(filled).some(isForSignIn) && { extra_hosts: [...hostsOf(service), policy.signIn] }),
    ...(isThere && { env_file }),
    ...(isAsWho && { user: "0:0" }),
  };
}

/** How `leaveOut` names a mount. */
const mountName = ({ type, source, target }: Volume) => (type === "bind" && DOCKER_SOCKET.includes(source!) ? "docker.sock" : source || target);

/** All that `leaveOut` can name in it. */
const namesIn = (service: Service) => [
  ...Object.keys(service).filter((key) => key !== "image"),
  ...((service.cap_add ?? []) as string[]),
  ...(service.security_opt ?? []),
  ...((service.ports ?? []) as Port[]).map(portOf),
  ...(service.devices ?? []).map(deviceOf),
  ...(service.volumes ?? []).map(mountName),
];

/** Without what `leaveOut` names. */
function without(service: Service, { leaveOut = [] }: Policy): Service {
  const stays = (name: string) => !leaveOut.includes(name);
  const only = <T>(list: T[] | undefined, nameOf: (one: T) => string) => list?.filter((one) => stays(nameOf(one)));
  const lists = {
    cap_add: only(service.cap_add as string[] | undefined, String),
    security_opt: only(service.security_opt, String),
    ports: only(service.ports as Port[] | undefined, portOf),
    devices: only(service.devices, deviceOf),
    volumes: only(service.volumes, mountName),
  };
  return Object.fromEntries(Object.entries({ ...service, ...Object.fromEntries(Object.entries(lists).filter(([, list]) => list)) }).filter(([key]) => key === "image" || stays(key))) as Service;
}

// --- what people chose for its environment ---

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
/** As readVariable, and then secretLineOf, in packages/contract/request.ts. */
const VARIABLE = /^([a-zA-Z0-9][a-zA-Z0-9._-]{0,99})\/([A-Za-z_][A-Za-z0-9_.-]{0,199})$/;
const secretLineOf = (key: string) => `ERF_VAR_${[...key].map((letter) => letter.charCodeAt(0).toString(16)).join("")}`;
const isSecret = (value: unknown) => isObject(value) && Object.keys(value).length === 1 && value.secret === true;
const isLine = (value: unknown) => typeof value === "string" && /^[^\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Noncharacter_Code_Point}]{0,2000}$/u.test(value);

/** Never with a value in it. */
function variableProblems({ variables = {} }: Policy): string[] {
  if (variables === null) return ["its variables in state.json are too long, or not a list with names"];
  if (!isObject(variables)) return ["its variables in state.json are not a list with names"];
  return Object.entries(variables).flatMap(([key, value]) => [
    ...(VARIABLE.test(key) ? [] : [`${named(key)} in its variables in state.json has to be a part and a name, such as web/LOG_LEVEL`]),
    ...(isLine(value) || isSecret(value) ? [] : [`its variable ${named(key)} in state.json has to be one line of text, or { "secret": true }`]),
  ]);
}

/** By name, as Compose takes them: the value of a secret one is only there when the app starts. */
const chosenFor = (part: string, { variables }: Policy): Record<string, string> =>
  Object.fromEntries(
    Object.entries(isObject(variables) ? variables : {}).flatMap(([key, value]) => {
      const [, of, name = ""] = VARIABLE.exec(key) ?? [];
      return of === part ? [[name, typeof value === "string" ? value.replaceAll("$", "$$$$") : `\${${secretLineOf(key)}}`]] : [];
    }),
  );

/** Of what the box fills in or made only that, so that nobody replaces it without knowing. */
function ownOf(service: Service, { made = [], later = [] }: Policy) {
  const fromOf = (value: string) => {
    const names = [...value.matchAll(/\$\$|\$\{?([A-Za-z_]\w*)/g)].flatMap(([, name]) => name ?? []);
    if (names.some((name) => made.includes(name))) return "made";
    if (names.some((name) => /^(APP_URL|PUBLIC_URL|SIGN_IN_.*|ACCOUNT_.*)$/.test(name))) return "box";
    if (names.includes("ERF_TIME_ZONE")) return "time-zone";
    return names.some((name) => later.includes(name)) ? "inputs" : null;
  };
  return Object.fromEntries(
    Object.entries(environmentOf(service)).flatMap(([name, written]): [string, string | { from: string }][] => {
      // `PORT: 80` is still a number here.
      const value = written === null ? null : String(written);
      // Without one it is what the app's service has under this name, if it does.
      const from = fromOf(value ?? `$${name}`);
      if (from) return [[name, { from }]];
      return value === null ? [] : [[name, value.replaceAll("$$", "$")]];
    }),
  );
}

// --- shared folders ---

const isIn = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);

/** A volume as the app gets it: with a shared folder in the place of its own, or on a folder inside it. */
function withShared(volume: Volume, policy: Policy): Volume[] {
  if (!policy.shared || volume.type === "tmpfs" || shipped(volume, policy)) return [volume];
  const { uses, givenDir } = policy.shared;
  const folder = folderOf(volume, policy);
  const names = Object.keys(uses).filter((name) => isIn(`${policy.dataDir}/${name}`, folder));
  // Without anything else of how the app mounts its own folder. And Docker must not make one that isn't there.
  const given = names.map((name) => ({
    type: "bind",
    source: `${givenDir}/${name}`,
    target: join(volume.target, `${policy.dataDir}/${name}`.slice(folder.length)),
    read_only: uses[name]!.can === "read" || volume.read_only === true,
    bind: { create_host_path: false },
  }));
  return names.some((name) => `${policy.dataDir}/${name}` === folder) ? given : [volume, ...given];
}

const isPath = (value: unknown): value is string => typeof value === "string" && !/[\x00-\x1f\x7f]/.test(value) && !value.split("/").some((part) => ["", ".", ".."].includes(part));
const isFolder = (folder?: SharedFolders["folders"][string] | null) =>
  typeof folder === "string" ? /^\d+[KMGT%]$/.test(folder) : folder?.isKnown === true && /^[a-z0-9]{4,32}$/.test(folder.drive) && (folder.path === null || isPath(folder.path));

/** What state.json says about shared folders that can't be, in words for the box's people. */
function sharedProblems(mounts: (Volume & { folder: string })[], { dataDir, shared }: Policy): string[] {
  if (!shared) return [];
  if (typeof shared.uses !== "object" || shared.uses === null || Array.isArray(shared.uses)) return ["its folders in state.json are not a list with names"];
  const names = Object.keys(shared.uses);
  return names.flatMap((name) => {
    const { use, can }: { use?: unknown; can?: unknown } = Object(shared.uses[name]);
    const own = mounts.filter(({ folder }) => isIn(`${dataDir}/${name}`, folder));
    return [
      (own.length === 0 || !/^[A-Za-z0-9._ -]+(\/[A-Za-z0-9._ -]+)*$/.test(name) || normalize(name) !== name) && `it has no folder "${name}" that can be a shared one`,
      own.some(({ volume }) => volume?.subpath) && `it uses only a part of its volume for "${name}", which can't be a shared folder`,
      names.some((other) => other !== name && isIn(name, other)) && `"${name}" is inside another folder that is a shared one`,
      // As FOLDER_ID in request.ts: a backup of it is known by this id.
      !(isPath(use) && /^[a-z0-9]{4,32}(\/|$)/.test(use) && isFolder(shared.folders[use.split("/")[0]!])) && `the shared folder for "${name}" is not there`,
      can !== "read" && can !== "change" && `it doesn't say whether it can read or change "${name}"`,
    ].filter((problem) => typeof problem === "string");
  });
}

/** The ids in shared folders on disk, the same on every box: below those of the first app, see subidBase in realms.nix. */
const DISK_IDS = 524288 - 65536;
/** Who the files of each app's main user belong to there, so that `chmod 600` doesn't close them to another app's. */
const MAIN_ON_DISK = 1000;
/** Of the box itself. Mounted for every app, and no app has it. */
const BOX_ON_DISK = DISK_IDS + 65535;

/** For X-mount.idmap: "b:<on disk>:<on the box>:<how many>", for the ids that the app has in its containers. */
function idmap(main: number, { uid, subidBase }: SharedFolders) {
  const onBox = (id: number) => (id === 0 ? uid : subidBase + id - 1);
  const onDisk = (id: number) => DISK_IDS + (id === main ? MAIN_ON_DISK : id === MAIN_ON_DISK ? main : id);
  const starts = [...new Set([0, main, MAIN_ON_DISK].flatMap((id) => [id, id + 1]))].filter((id) => id < 65535).sort((a, b) => a - b);
  const ranges = starts.map((id, index) => `b:${onDisk(id)}:${onBox(id)}:${(starts[index + 1] ?? 65535) - id}`);
  return [...ranges, `b:${BOX_ON_DISK}:${BOX_ON_DISK}:1`].join(" ");
}

/** What an app asks for and doesn't get, in words for the box's people. `key`: how `leaveOut` names it. */
type Refusal = { reason: string; key?: string };
const no = (reason: string, key?: string): Refusal => ({ reason, key });

/** In a command, all programs on the box could read it. With $$ it is only the name, for a shell in the container. */
const isUsedIn = (name: string, part: unknown) => new RegExp(`(?<!\\$)(\\$\\$)*\\$\\{?${name}\\b`).test(JSON.stringify(part ?? null));

function refusals(service: Service, policy: Policy): Refusal[] {
  // Not `=== true`: an unresolved ${VARIABLE} is refused as well.
  const on = (key: string) => service[key] !== undefined && service[key] !== false;
  const shares = (key: string) => /^host$|\$/.test(String(service[key] ?? ""));
  const group = Number(/^\d+:(\d+)$/.exec(service.user ?? "")?.[1] ?? ENGINE_GID);
  const list = (key: string) => (service[key] ?? []) as string[];
  const { image = "" } = service;
  return [
    ...Object.keys(service).map((key) => !KNOWN.has(key) && !key.startsWith("x-") && no(`something erf does not know (${named(key)})`, key)),
    ...list("cap_add").map((cap) => !HARMLESS_CAPS.has(cap.replace(/^CAP_/, "")) && no(`extra rights (cap_add: ${named(cap)})`, cap)),
    ...list("security_opt").map((option) => !/^no-new-privileges([:=]true)?$/.test(option) && no(`less protection (security_opt: ${named(option)})`, option)),
    ...((service.ports ?? []) as Port[]).map(
      (port) =>
        !policy.ports.includes(portOf(port)) &&
        no(`port ${port.published === undefined ? "of Docker's choice" : named(portOf(port))}; add it to \`ports\``, portOf(port)),
    ),
    ...policy.entered.map((name) => isUsedIn(name, { ...service, environment: undefined }) && no(`what someone entered (${name}) elsewhere than in \`environment\``)),
    on("privileged") && no("full control over the box (privileged)", "privileged"),
    shares("pid") && no("to see all programs on the box (pid: host)", "pid"),
    shares("ipc") && no("to share memory with all programs on the box (ipc: host)", "ipc"),
    shares("cgroup") && no("to see how the box is divided up (cgroup: host)", "cgroup"),
    shares("uts") && no("to share the box's name (uts: host)", "uts"),
    shares("userns_mode") && no("to share the box's users (userns_mode: host)", "userns_mode"),
    on("cgroup_parent") && no("to leave its resource limits (cgroup_parent)", "cgroup_parent"),
    on("gpus") && no("a graphics card by `gpus`; use `devices`", "gpus"),
    on("env_file") && no("settings from a file next to it (env_file); put them under `settings` and `secrets` in app.toml", "env_file"),
    // It would need the internet for all of the app, and what comes out is another thing every time.
    on("build") && no("to be built on the box (build); use an image", "build"),
    (service.network_mode ?? "").includes("$") && no("a network that is not fixed (network_mode)", "network_mode"),
    shares("network_mode") && !policy.hostNetwork && no("the box's own network (network_mode: host)", "network_mode"),
    isOnBox(service, policy) && on("cap_add") && no("extra rights on the box's own network (cap_add)", "cap_add"),
    isOnBox(service, policy) && on("group_add") && no("extra groups on the box's own network (group_add)", "group_add"),
    isOnBox(service, policy) && group >= ENGINE_GID && no("the box's own network without saying as who; add `user: <uid>:<gid>`, below 65535"),
    ...(service.devices ?? []).map(deviceOf).map((device) => !policy.devices.includes(device) && no(`the device ${named(device)}`, device)),
    ...(service.volumes ?? []).map((volume) => {
      const { type, source, target } = volume;
      if (type === "tmpfs") return false;
      if (type === "bind" && DOCKER_SOCKET.includes(source!)) return no("control over its own Docker (docker.sock)", "docker.sock");
      // One without a name would be with the images, which backups leave out and removing the app throws away.
      if (type !== "bind" && !(type === "volume" && source)) return no(`a volume without a name, or of another kind, for ${named(target)}; use a directory`, mountName(volume));
      return !within(folderOf(volume, policy), policy) && no(`files outside of its own (${named(source)}); name a folder of the app for it under \`mounts\``, source);
    }),
    !IMAGE.test(image) && no(image.includes("$") ? `an image without a value for all of its name (${named(image)}); add that to \`settings\`` : `an image that has no right name (${named(image)})`),
  ].filter((one) => one !== false);
}

const resolved = ({ devices: _, ...service }: Service, policy: Policy): Service => ({
  ...service,
  ...(service.volumes && {
    volumes: service.volumes.flatMap((volume) => {
      const file = shipped(volume, policy);
      return file ? [{ ...volume, source: file, read_only: true }] : withShared(volume, policy);
    }),
  }),
  // Links in a shared folder lead nowhere; see modules/folders.nix.
  ...(service.volumes?.some((volume) => withShared(volume, policy).some((one) => one !== volume)) && { runtime: "erf" }),
  // The engine must be the last to go when the app runs out of memory.
  oom_score_adj: service.oom_score_adj ?? 500,
  // Below what the app may have in all, or a fork bomb takes the engine down as well.
  pids_limit: service.pids_limit ?? 2048,
  // Or it could take the group of Docker after all.
  ...(isOnBox(service, policy) && { cap_drop: ["ALL"], security_opt: [...(service.security_opt ?? []), "no-new-privileges=true"] }),
});

const [input, policyJson, out] = process.argv.slice(2) as [string, string, string];
if (input === "--without-empty") {
  // Common in examples, with only comments below it. Compose refuses it.
  const text = fs.readFileSync(policyJson, "utf8");
  const key = /^( +)(?:environment|labels|ports|volumes|devices|extra_hosts|cap_add|env_file|depends_on):[ \t]*(?:#.*)?\r?\n(?=(?:[ \t]*(?:#.*)?\r?\n)*(?:[ \t]*(?:#.*)?(?![\s\S])|(?!\1[ \t]|\1-)[ \t]*[^\s#]))/gm;
  fs.writeSync(1, text.replace(key, ""));
  process.exit(0);
}
const asked: Policy = JSON.parse(policyJson);
const secretLines = Object.entries(isObject(asked.variables) ? asked.variables : {}).filter(([, value]) => isSecret(value)).map(([key]) => [secretLineOf(key), key] as const);
const policy: Policy = { ...asked, entered: [...asked.entered, ...secretLines.map(([line]) => line)] };
const published: Compose = JSON.parse(fs.readFileSync(input, "utf8"));
const isLeftOut = (key?: string) => key !== undefined && (policy.leaveOut ?? []).includes(key);
const [changed, leftOut, unknown] = [new Set<string>(), new Map<string, string>(), new Set<string>()];

/** Which exact image a tag was when it was downloaded, written down by packages/box/apply.ts. Empty: someone wants a newer one. */
const PINS = join(policy.source ?? "", "images.json");
const pins = ((): Record<string, unknown> => {
  if (!policy.source || !fs.existsSync(PINS)) return {};
  try {
    return Object(JSON.parse(fs.readFileSync(PINS, "utf8")));
  } catch {
    // As a refusal: a typing mistake must not stop the changes and updates of the whole box.
    console.error(`erf: ${policy.id} can't be installed: its images.json is not valid JSON`);
    process.exit(1);
  }
})();
const pinned = (service: Service): Service => {
  const pin = Object.hasOwn(pins, service.image ?? "") && pins[service.image!];
  return pin ? { ...service, image: `${service.image}@${pin}` } : service;
};

const isForeign = (network: Network) => !!network?.external || !["bridge", undefined].includes(network?.driver);
const filled: Compose = withSettings(published, policy, unknown);
const wantedPorts = Object.values(filled.services ?? {}).flatMap(({ ports = [] }) => ports);
if (wantedPorts.reduce((sum, port) => sum + countOf(port), 0) > MAX_PORTS) {
  console.error(`erf: ${policy.id} can't be installed: it wants more than ${MAX_PORTS} ports`);
  process.exit(1);
}

const networks = Object.entries(filled.networks ?? {}).map(([name, network]): [string, Network] => {
  const own = `${policy.id}_${name}`;
  if (isLeftOut(`networks.${name}`) && isForeign(network)) return [name, { name: own }];
  if (!network || network.external || network.name?.startsWith(`${policy.id}_`)) return [name, network];
  if (network.name) changed.add(`its network ${named(name)} is only its own, also with the name ${named(network.name)}`);
  return [name, { ...network, name: own }];
});
const compose: Compose = { ...filled, ...(filled.networks && { networks: Object.fromEntries(networks) }) };
const services = Object.entries(compose.services ?? {}).map(([name, service]) => {
  const tell = (text: string) => changed.add(`${named(name)}: ${text}`);
  // Before the rewriting, which makes other things of these.
  const rest = Object.fromEntries(Object.entries(service).filter(([key]) => !["env_file", "deploy"].includes(key) || !isLeftOut(key)));
  const known = rewritten(rest, policy, tell);
  const wanted = refusals(known, policy);
  const names = [...namesIn(service), ...namesIn(known)];
  for (const key of policy.leaveOut ?? []) {
    const reasons = wanted.filter((one) => one.key === key).map(({ reason }) => reason.split(";")[0]!);
    const what = LIMITS.has(key) ? `a limit that its maker set on it (${key})` : named(key);
    if (reasons.length > 0 || names.includes(key)) leftOut.set(`${name} ${key}`, `${named(name)}: ${reasons.join(", ") || what}`);
  }
  return [name, pinned(without(known, policy))] as const;
});

for (const key of Object.keys(isObject(policy.variables) ? policy.variables : {})) {
  const [, part, name] = VARIABLE.exec(key) ?? [];
  if (part && !services.some(([one]) => one === part)) changed.add(`${named(name)} does nothing: the app has no part ${named(part)} any more`);
}

// What becomes a folder in the app's data.
const mounts = services.flatMap(([, { volumes = [], user }]) =>
  volumes.filter((volume) => volume.type !== "tmpfs" && !shipped(volume, policy)).map((volume) => ({ ...volume, user, folder: folderOf(volume, policy) })),
);
// A directory that another part can write in could be a link to elsewhere by the time Docker opens it.
const nested = [...new Set(mounts.map(({ folder }) => folder))].filter((folder) => mounts.some((other) => folder.startsWith(`${other.folder}/`)));
const twice = Object.keys(compose.volumes ?? {}).filter((name) => mounts.some(({ type, folder }) => type === "bind" && folder === `${policy.dataDir}/${name}`));
/** Settings that change nothing. */
const isPlainVolume = (volume: Record<string, unknown> | null) =>
  Object.entries(volume ?? {}).every(
    ([key, value]) =>
      ["name", "labels"].includes(key) || key.startsWith("x-") || (key === "driver" && value === "local") || (key === "external" && value === false) || (key === "driver_opts" && Object.keys(value ?? {}).length === 0),
  );
const whole = [
  ...Object.keys(compose).filter((key) => !KNOWN_TOP.has(key) && !key.startsWith("x-")).map((key) => no(`something erf does not know (${named(key)})`, key)),
  ...Object.entries(compose.networks ?? {})
    .filter(([, network]) => isForeign(network) || !network?.name?.startsWith(`${policy.id}_`))
    .map(([name]) => no(`a network that is not its own (${named(name)})`, `networks.${name}`)),
  ...Object.entries(compose.volumes ?? {})
    .filter(([, volume]) => !isPlainVolume(volume))
    .map(([name]) => no(`a volume that is not its own, or of another kind (${named(name)})`, `volumes.${name}`)),
  ...mounts
    .filter(({ type, source }) => type === "volume" && source && !Object.hasOwn(compose.volumes ?? {}, source))
    .map(({ source }) => no(`a volume that is not under \`volumes\` (${named(source)})`)),
  ...(policy.entered ?? []).filter((name) => isUsedIn(name, compose.networks)).map((name) => no(`what someone entered (${name}) elsewhere than in \`environment\``)),
  ...nested.map((source) => no(`a directory inside another one of its volumes (${named(source)})`)),
  ...twice.map((name) => no(`the same directory for a volume and for ${named(`./${name}`)}; give one of them another name`)),
];
for (const [name, network] of Object.entries(published.networks ?? {})) {
  if (isLeftOut(`networks.${name}`) && isForeign(filled.networks![name]!)) leftOut.set(`networks.${name}`, `the network ${named(network?.name ?? name)}, which is not its own`);
}
for (const { reason, key } of whole) if (isLeftOut(key)) leftOut.set(key!, reason);
const problems = [
  ...whole.filter(({ key }) => !isLeftOut(key)).map(({ reason, key }) => ({ key, reason: `it wants ${reason}` })),
  ...sharedProblems(mounts, policy).map((reason) => no(reason)),
  ...variableProblems(policy).map((reason) => no(reason)),
  ...services.flatMap(([name, service]) => refusals(service, policy).map(({ reason, key }) => ({ key, reason: `its part "${named(name)}" wants ${reason}` }))),
];
if (problems.length > 0 || services.length === 0) {
  const keys = [...new Set(problems.flatMap(({ key }) => key ?? []))];
  // Whoever wrote the file decides how much this is.
  const refused = [...new Set(problems.map(({ reason }) => reason))].join("; ").slice(0, 5000) || "its compose.yml has nothing to run";
  // Only when that is all it takes.
  const wayOut = keys.length > 0 && keys.join().length < 5000 && problems.every(({ key }) => key) ? `. To run it without: leaveOut = ${JSON.stringify(keys)} in its app.toml` : "";
  console.error(`erf: ${policy.id} can't be installed: ${refused}${wayOut}`);
  process.exit(1);
}
for (const key of policy.leaveOut ?? []) if (![...leftOut.keys()].some((one) => one === key || one.endsWith(` ${key}`))) changed.add(`\`leaveOut\` names ${named(key)}, which it doesn't ask for`);
for (const name of unknown) changed.add(`${named(`\${${name}}`)} has no value: it is not under \`settings\`, \`secrets\` or \`inputs\` in app.toml`);

// Drivers find a device in /sys, which Docker can't make for a part on the box's network here: no rights over that network.
const devices = services
  .filter(([, service]) => service.devices)
  .map(([name, service]) => [name, { devices: service.devices, ...(isOnBox(service, policy) && { volumes: ["/sys:/sys:ro"] }) }] as const);
const ownerOf = (user = "") => (/^\d+(:\d+)?$/.test(user) ? (user.includes(":") ? user : `${user}:${user}`) : "-");
// Unlike a plain folder, Docker gives an empty volume the owner that it has in the image: many images don't run as root,
// and could not write in it otherwise. What has data stays as it is, so nobody else may change the owner of a volume.
const directories = mounts.map(({ type, user, folder }) => `${type === "volume" ? "-" : ownerOf(user)} ${folder}`);
const volumes = Object.fromEntries(
  Object.keys(compose.volumes ?? {}).map((name) => [
    name,
    { driver: "local", driver_opts: { type: "none", o: "bind", device: `${policy.dataDir}/${name}` } },
  ]),
);
// What modules/folders.nix mounts before the app starts.
const { shared } = policy;
const given = Object.entries(shared?.uses ?? {}).map(([name, { use, can }]) => {
  const own = `${policy.dataDir}/${name}`;
  const users = mounts.filter(({ folder }) => isIn(own, folder)).map(({ user }) => ownerOf(user).split(":")[0]!);
  const asked = Number(users.find((user) => user !== "-") ?? shared!.user);
  const main = asked < 65535 ? asked : 0;
  const [id, ...inside] = String(use).split("/");
  const folder = shared!.folders[id!]!;
  const mode = can === "read" ? "ro" : "rw";
  if (typeof folder === "string") return [use, name, mode, folder, idmap(main, shared!)].join("\t");
  return [use, name, mode, "-", "-", [folder.drive, ...(folder.path === null ? [] : [folder.path]), ...inside].join("/"), main, shared!.uid, shared!.subidBase].join("\t");
});
// Where a shared folder goes inside one of the app's own. Not in a volume, which Docker only fills while it is empty.
const places = mounts.flatMap(({ type, user, folder }) =>
  Object.keys(shared?.uses ?? {})
    .map((name) => `${policy.dataDir}/${name}`)
    .filter((own) => type === "bind" && own !== folder && isIn(own, folder))
    .map((own) => `${ownerOf(user)} ${own}`),
);
const images = services.map(([, { image, platform }]): Image => ({
  image: image!,
  ...(typeof platform === "string" && { platform }),
}));

const write = (name: string, text: string) => fs.writeFileSync(join(out, name), text);
const running = Object.fromEntries(
  services.map(([name, service]) => {
    const chosen = chosenFor(name, policy);
    return [name, { ...resolved(service, policy), ...(Object.keys(chosen).length > 0 && { environment: { ...environmentOf(service), ...chosen } }) }];
  }),
);
const startsOnly = services.flatMap(([, { depends_on }]) => (isObject(depends_on) ? Object.entries(depends_on).flatMap(([part, how]) => (isObject(how) && how.condition === "service_completed_successfully" ? [part] : [])) : []));
const kept = Object.fromEntries(Object.entries(compose).filter(([key]) => !isLeftOut(key)));
write("compose.json", JSON.stringify({ ...kept, services: running, ...(compose.volumes && { volumes }) }, null, 2));
if (devices.length > 0) write("devices.json", JSON.stringify({ services: Object.fromEntries(devices) }));
// "<uid>:<gid> <path>", ids as in the container, "-" to leave it to the image.
write("directories", [...new Set([...directories, ...places])].map((line) => `${line}\n`).join(""));
if (given.length > 0) write("folders", given.map((line) => `${line}\n`).join(""));
write("images.json", JSON.stringify(images));
write("parts.json", JSON.stringify(Object.fromEntries(services.map(([name, service]) => [name, { ...(startsOnly.includes(name) && { startsOnly: true }), own: ownOf(service, policy) }]))));
// "<name in the app's secrets> <part>/<name>"
if (secretLines.length > 0) write("secrets", secretLines.map((line) => `${line.join(" ")}\n`).join(""));
// What the app gets otherwise than its file says, for the box's people.
if (changed.size + leftOut.size > 0) write("notes.json", JSON.stringify({ leftOut: [...leftOut.values()], changed: [...changed] }));
