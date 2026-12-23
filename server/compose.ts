// Turns an app's compose.yml, as resolved by `docker compose config`, into what its realm runs, or refuses it. Refused is
// what would reach past the realm: it shares the box's kernel, and other users' processes are visible in /proc.
//
// Usage: compose.ts <resolved.json> <policy as JSON> <output directory>. Runs while the system is built (realms.nix).

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import { join } from "node:path";
import type { RealmImage } from "./lib.ts";

type Policy = { id: string; dataDir: string; source: string; host: boolean; devices: string[] };
type Volume = { type: string; source?: string; target: string };
type Service = Record<string, unknown> & {
  image?: string;
  build?: { context: string };
  user?: string;
  network_mode?: string;
  volumes?: Volume[];
  devices?: (string | { source: string })[];
  security_opt?: string[];
};
type Compose = { services: Record<string, Service>; volumes?: Record<string, unknown> };

const DOCKER_SOCKET = ["/var/run/docker.sock", "/run/docker.sock"];

/** What a service asks for that no app gets, in words for the family. */
function refusals(service: Service, policy: Policy): string[] {
  // Not `=== true`: an unresolved ${VARIABLE} is refused as well.
  const on = (key: string) => service[key] !== undefined && service[key] !== false;
  const shares = (key: string) => /^host$|\$/.test(String(service[key] ?? ""));
  const devices = (service.devices ?? []).map((device) => (typeof device === "string" ? device.split(":")[0]! : device.source));
  const within = (source: string) => source.startsWith(`${policy.dataDir}/`) && !source.includes("$");
  return [
    on("privileged") && "full control over the box (privileged)",
    shares("pid") && "to see all programs on the box (pid: host)",
    shares("ipc") && "to share memory with all programs on the box (ipc: host)",
    shares("cgroup") && "to see how the box is divided up (cgroup: host)",
    shares("uts") && "to share the box's name (uts: host)",
    shares("userns_mode") && "to share the box's users (userns_mode: host)",
    on("cgroup_parent") && "to leave its resource limits (cgroup_parent)",
    on("gpus") && "a graphics card by `gpus`; use `devices`",
    on("env_file") && "a file with settings (env_file); use `secrets` in default.nix",
    shares("network_mode") && !policy.host && "the box's own network (network_mode: host)",
    service.network_mode === "host" && on("cap_add") && "extra rights on the box's own network (cap_add)",
    ...devices.map((device) => !policy.devices.includes(device) && `the device ${device}`),
    ...(service.volumes ?? []).map(({ type, source, target }) => {
      if (type === "tmpfs" || (type === "bind" && DOCKER_SOCKET.includes(source!))) return false;
      // Backups leave out Docker's own directory, where named volumes are.
      return type === "bind" ? !within(source!) && `files outside of its own (${source})` : `a named volume for ${target}; use a directory`;
    }),
    service.build === undefined && !/@sha256:[0-9a-f]{64}$/.test(service.image ?? "") && `an image that can change (${service.image}); add its @sha256`,
  ].filter((reason) => typeof reason === "string");
}

function contentHash(dir: string) {
  const files = fs.readdirSync(dir, { recursive: true, encoding: "utf8" }).filter((name) => fs.statSync(join(dir, name)).isFile());
  const hash = createHash("sha256");
  for (const name of files.sort()) hash.update(`${name}\0`).update(fs.readFileSync(join(dir, name))).update("\0");
  return hash.digest("hex").slice(0, 16);
}

function resolved(name: string, { devices: _, ...service }: Service, { id, dataDir, source }: Policy): Service {
  const context = service.build?.context.replace(dataDir, source);
  const onHost = service.network_mode === "host";
  return {
    ...service,
    // Named after its contents, so that the previous version stays around for an undo.
    ...(context && { build: { ...service.build, context }, image: `erf-build/${id}-${name}:${contentHash(context)}` }),
    // The engine must be the last to go when the app runs out of memory.
    oom_score_adj: service.oom_score_adj ?? 500,
    // Below what the app may have in all, or a fork bomb takes the engine down as well.
    pids_limit: service.pids_limit ?? 2048,
    // The firewall knows Docker by its group id. Nothing on the box's network may take that.
    ...(onHost && { cap_drop: ["ALL"], security_opt: [...(service.security_opt ?? []), "no-new-privileges=true"] }),
  };
}

const [input, policyJson, out] = process.argv.slice(2) as [string, string, string];
const policy: Policy = JSON.parse(policyJson);
const compose: Compose = JSON.parse(fs.readFileSync(input, "utf8"));
const services = Object.entries(compose.services);

const refused = services.flatMap(([name, service]) => refusals(service, policy).map((reason) => `its part "${name}" wants ${reason}`));
if (refused.length > 0) {
  console.error(`erf: ${policy.id} can't be installed: ${refused.join("; ")}`);
  process.exit(1);
}

const result = services.map(([name, service]) => [name, resolved(name, service, policy)] as const);
const devices = services.filter(([, service]) => service.devices).map(([name, { devices }]) => [name, { devices }] as const);
const owner = (user: string | undefined) => {
  const [uid, gid = uid] = (user ?? "").split(":");
  return /^\d+$/.test(uid!) && /^\d+$/.test(gid!) ? `${uid} ${gid}` : "- -";
};
const directories = services.flatMap(([, { volumes = [], user }]) =>
  volumes.filter(({ type, source }) => type === "bind" && !DOCKER_SOCKET.includes(source!)).map(({ source }) => `${source} ${owner(user)}`),
);

const lines = (values: string[]) => [...new Set(values)].map((value) => `${value}\n`).join("");
fs.writeFileSync(join(out, "compose.json"), JSON.stringify({ ...compose, services: Object.fromEntries(result) }, null, 2));
if (devices.length > 0) fs.writeFileSync(join(out, "devices.json"), JSON.stringify({ services: Object.fromEntries(devices) }));
// "<path> <uid> <gid>", ids as in the container, "-" to leave it to the image.
fs.writeFileSync(join(out, "directories"), lines(directories));
const images: RealmImage[] = result.map(([service, { image, platform, build }]) => ({
  image: image!,
  ...(typeof platform === "string" && { platform }),
  ...(build && { build: service }),
}));
fs.writeFileSync(join(out, "images.json"), JSON.stringify(images));
