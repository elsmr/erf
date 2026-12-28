// Turns an app's compose.yml, as resolved by `docker compose config`, into what its realm runs, or refuses it. Refused is
// what would reach past the realm: it shares the box's kernel, and other users' processes are visible in /proc.
//
// Usage: compose.ts <resolved.json> <policy as JSON> <output directory>. Runs while the system is built (realms.nix).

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
};
type Volume = { type: string; source?: string; target: string };
type Service = Record<string, unknown> & {
  image?: string;
  user?: string;
  network_mode?: string;
  volumes?: Volume[];
  devices?: (string | { source: string })[];
  security_opt?: string[];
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

/** Also by joining another container, which may be on it. */
const isOnBox = ({ network_mode }: Service, { hostNetwork }: Policy) =>
  hostNetwork && /^(host$|service:|container:)/.test(network_mode ?? "");

const within = (path: string, { dataDir }: Policy) => path.startsWith(`${dataDir}/`) && !path.includes("$") && normalize(`${path}/`) === `${path}/`;

/** The folder of a mount, also of a named volume. */
const folderOf = ({ type, source }: Volume, { dataDir }: Policy) => (type === "volume" ? `${dataDir}/${source}` : source!);

/** Where a file is that the app brings along, if it is one. Links could lead out of there. */
function shipped(volume: Volume, policy: Policy): string | undefined {
  if (volume.type !== "bind" || !within(volume.source!, policy)) return undefined;
  const path = join(policy.source, volume.source!.slice(policy.dataDir.length));
  return fs.existsSync(path) && fs.realpathSync(path) === path && fs.statSync(path).isFile() ? path : undefined;
}

/** What a service asks for that no app gets, in words for the box's people. */
function refusals(service: Service, policy: Policy): string[] {
  // Not `=== true`: an unresolved ${VARIABLE} is refused as well.
  const on = (key: string) => service[key] !== undefined && service[key] !== false;
  const shares = (key: string) => /^host$|\$/.test(String(service[key] ?? ""));
  const devices = (service.devices ?? []).map((device) => (typeof device === "string" ? device.split(":")[0]! : device.source));
  const group = Number(/^\d+:(\d+)$/.exec(service.user ?? "")?.[1] ?? ENGINE_GID);
  const binds = (service.volumes ?? []).filter(({ type }) => type === "bind").map(({ source }) => source!);
  const list = (key: string) => (service[key] ?? []) as string[];
  // In a command, all programs on the box could read it. With $$ it is only the name, for a shell in the container.
  const elsewhere = JSON.stringify({ ...service, environment: undefined });
  return [
    ...Object.keys(service).map((key) => !KNOWN.has(key) && !key.startsWith("x-") && `something erf does not know (${key})`),
    ...list("cap_add").map((cap) => !HARMLESS_CAPS.has(cap.replace(/^CAP_/, "")) && `extra rights (cap_add: ${cap})`),
    ...list("security_opt").map((option) => !/^no-new-privileges([:=]true)?$/.test(option) && `less protection (security_opt: ${option})`),
    ...((service.ports ?? []) as { published?: string; protocol?: string }[]).map(
      ({ published, protocol = "tcp" }) =>
        !policy.ports.includes(`${published}/${protocol}`) &&
        `port ${published === undefined ? "of Docker's choice" : `${published}/${protocol}`}; add it to \`ports\``,
    ),
    ...policy.entered.map((name) => new RegExp(`(?<!\\$)(\\$\\$)*\\$\\{?${name}\\b`).test(elsewhere) && `what someone entered (${name}) elsewhere than in \`environment\``),
    binds.some((source) => DOCKER_SOCKET.includes(source)) && "control over its own Docker (docker.sock)",
    on("privileged") && "full control over the box (privileged)",
    shares("pid") && "to see all programs on the box (pid: host)",
    shares("ipc") && "to share memory with all programs on the box (ipc: host)",
    shares("cgroup") && "to see how the box is divided up (cgroup: host)",
    shares("uts") && "to share the box's name (uts: host)",
    shares("userns_mode") && "to share the box's users (userns_mode: host)",
    on("cgroup_parent") && "to leave its resource limits (cgroup_parent)",
    on("gpus") && "a graphics card by `gpus`; use `devices`",
    on("env_file") && "a file with settings (env_file); use `secrets` in app.toml",
    // It would need the internet for all of the app, and what comes out is another thing every time.
    on("build") && "to be built on the box (build); use an image",
    (service.network_mode ?? "").includes("$") && "a network that is not fixed (network_mode)",
    shares("network_mode") && !policy.hostNetwork && "the box's own network (network_mode: host)",
    isOnBox(service, policy) && on("cap_add") && "extra rights on the box's own network (cap_add)",
    isOnBox(service, policy) && on("group_add") && "extra groups on the box's own network (group_add)",
    isOnBox(service, policy) && group >= ENGINE_GID && "the box's own network without saying as who; add `user: <uid>:<gid>`, below 65535",
    ...devices.map((device) => !policy.devices.includes(device) && `the device ${device}`),
    ...(service.volumes ?? []).map((volume) => {
      const { type, source, target } = volume;
      if (type === "tmpfs" || (type === "bind" && DOCKER_SOCKET.includes(source!))) return false;
      // One without a name would be with the images, which backups leave out and removing the app throws away.
      if (type !== "bind" && !(type === "volume" && source)) return `a volume without a name, or of another kind, for ${target}; use a directory`;
      return !within(folderOf(volume, policy), policy) && `files outside of its own (${source})`;
    }),
    !on("build") && !/@sha256:[0-9a-f]{64}$/.test(service.image ?? "") && `an image that can change (${service.image}); add its @sha256`,
  ].filter((reason) => typeof reason === "string");
}

const resolved = ({ devices: _, ...service }: Service, policy: Policy): Service => ({
  ...service,
  ...(service.volumes && {
    volumes: service.volumes.map((volume) => {
      const file = shipped(volume, policy);
      return file ? { ...volume, source: file, read_only: true } : volume;
    }),
  }),
  // The engine must be the last to go when the app runs out of memory.
  oom_score_adj: service.oom_score_adj ?? 500,
  // Below what the app may have in all, or a fork bomb takes the engine down as well.
  pids_limit: service.pids_limit ?? 2048,
  // Or it could take the group of Docker after all.
  ...(isOnBox(service, policy) && { cap_drop: ["ALL"], security_opt: [...(service.security_opt ?? []), "no-new-privileges=true"] }),
});

const [input, policyJson, out] = process.argv.slice(2) as [string, string, string];
const policy: Policy = JSON.parse(policyJson);
const compose: Compose = JSON.parse(fs.readFileSync(input, "utf8"));
const services = Object.entries(compose.services ?? {});

// What becomes a folder in the app's data.
const mounts = services.flatMap(([, { volumes = [], user }]) =>
  volumes.filter((volume) => volume.type !== "tmpfs" && !shipped(volume, policy)).map((volume) => ({ ...volume, user, folder: folderOf(volume, policy) })),
);
// A directory that another part can write in could be a link to elsewhere by the time Docker opens it.
const nested = [...new Set(mounts.map(({ folder }) => folder))].filter((folder) => mounts.some((other) => folder.startsWith(`${other.folder}/`)));
const twice = Object.keys(compose.volumes ?? {}).filter((name) => mounts.some(({ type, folder }) => type === "bind" && folder === `${policy.dataDir}/${name}`));
const whole = [
  ...Object.keys(compose).filter((key) => !KNOWN_TOP.has(key) && !key.startsWith("x-")).map((key) => `something erf does not know (${key})`),
  ...Object.entries(compose.networks ?? {})
    .filter(([, network]) => network?.external || !["bridge", undefined].includes(network?.driver) || !network?.name?.startsWith(`${policy.id}_`))
    .map(([name]) => `a network that is not its own (${name})`),
  ...Object.entries(compose.volumes ?? {})
    .filter(([, volume]) => Object.entries(volume ?? {}).some(([key, value]) => !["name", "labels"].includes(key) && !(key === "driver" && value === "local")))
    .map(([name]) => `a volume that is not its own, or of another kind (${name})`),
  ...mounts
    .filter(({ type, source }) => type === "volume" && source && !Object.hasOwn(compose.volumes ?? {}, source))
    .map(({ source }) => `a volume that is not under \`volumes\` (${source})`),
  ...nested.map((source) => `a directory inside another one of its volumes (${source})`),
  ...twice.map((name) => `the same directory for a volume and for ./${name}; give one of them another name`),
].map((reason) => `it wants ${reason}`);
const refused = whole.concat(services.flatMap(([name, service]) => refusals(service, policy).map((reason) => `its part "${name}" wants ${reason}`)));
if (refused.length > 0 || services.length === 0) {
  console.error(`erf: ${policy.id} can't be installed: ${refused.join("; ") || "its compose.yml has nothing to run"}`);
  process.exit(1);
}

const devices = services.filter(([, service]) => service.devices).map(([name, { devices }]) => [name, { devices }] as const);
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
const images = services.map(([, { image, platform }]): Image => ({
  image: image!,
  ...(typeof platform === "string" && { platform }),
}));

const write = (name: string, text: string) => fs.writeFileSync(join(out, name), text);
const running = Object.fromEntries(services.map(([name, service]) => [name, resolved(service, policy)]));
write("compose.json", JSON.stringify({ ...compose, services: running, ...(compose.volumes && { volumes }) }, null, 2));
if (devices.length > 0) write("devices.json", JSON.stringify({ services: Object.fromEntries(devices) }));
// "<uid>:<gid> <path>", ids as in the container, "-" to leave it to the image.
write("directories", [...new Set(directories)].map((line) => `${line}\n`).join(""));
write("images.json", JSON.stringify(images));
