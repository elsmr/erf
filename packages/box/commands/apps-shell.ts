// A shell in an app, for root alone: the dashboard must not get to any Docker, so it has no part in this.
//
// An app that broke out of its containers can have put anything in the place of its Docker. So root never asks that itself: the
// app's own user does, without what root has in its environment, and not at root's terminal. That user's home is the app's as well.
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { isatty } from "node:tty";
import { promisify } from "node:util";
import { plain, tell } from "@erf/common/commands.ts";
import { readJson } from "@erf/common/lib.ts";
import { detailOf, findApp, type Found } from "./app.ts";
import { ask, type Call, type Command, WrongUse } from "./command.ts";

/** Of docker inspect. Has the secrets of the app. */
export type Container = {
  Id: string;
  Image: string;
  RestartCount: number;
  State: { Running: boolean; Restarting: boolean; StartedAt: string };
  Config: { User: string; WorkingDir: string; Env: string[] | null; Labels: Record<string, string> };
  HostConfig: Record<string, unknown> & { Binds?: string[] | null; PortBindings?: Record<string, { HostPort: string }[] | null> | null };
  /** `Name`: of a volume. */
  Mounts: { Type: string; Name?: string; Destination: string; RW: boolean }[];
};
/** One in /etc/erf/apply.json. */
type App = { uid: number; port?: number; vm?: unknown };

const TIMEOUT = 30_000;
/** Docker waits longer each time before it starts one again, at most a minute. */
const SETTLES = 60_000;
/** Docker lets go of a terminal on ctrl-p ctrl-q, and keeps back each ctrl-p until then. */
const KEYS = ["--detach-keys", "ctrl-_,ctrl-@,ctrl-_"];
/** Where a container of ours has the tools of ERF_BUSYBOX. */
const TOOLS = "/.erf";
/** As Docker's own, for an image that doesn't say. */
const PATH = "PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

const isTerminal = () => [0, 1, 2].every((fd) => isatty(fd));
/** In a session of its own, or it could still open /dev/tty; --pty makes one too. */
const asApp = (id: string, { uid }: App, command: string[], isTyped = false) =>
  [
    isTyped ? "runuser" : "setsid",
    [...(isTyped ? ["--pty"] : ["--wait", "runuser"]), "-u", `erf-${id}`, "--", ...command],
    { env: { PATH: process.env.PATH, TERM: process.env.TERM, HOME: "/var/empty", DOCKER_HOST: `unix:///run/user/${uid}/docker.sock`, DOCKER_CONFIG: "/var/empty" } },
  ] as const;

/** Undefined when that fails. */
async function quietly(id: string, app: App, command: string[], input = "") {
  const [file, args, options] = asApp(id, app, command);
  const going = promisify(execFile)(file, args, { ...options, timeout: TIMEOUT, maxBuffer: 2 ** 22 });
  going.child.stdin?.on("error", () => {}).end(input);
  return going.then(({ stdout }) => stdout, () => undefined);
}

/** `isCut`: perhaps the terminal went away, or it was Ctrl+C. Then Docker lets the program in the container go on. */
async function here(id: string, app: App, command: string[]) {
  const [file, args, options] = asApp(id, app, command, isTerminal());
  // With only some of the three at a terminal, as before a | , it has those through here.
  const child = spawn(file, args, { ...options, stdio: [0, 1, 2].map((fd) => (isTerminal() || !isatty(fd) ? "inherit" : "pipe")) });
  child.stdin?.on("error", () => {});
  if (child.stdin) process.stdin.pipe(child.stdin);
  child.stdout?.pipe(process.stdout);
  child.stderr?.pipe(process.stderr);
  const cut = Promise.withResolvers<number>();
  for (const [signal, code] of [["SIGHUP", 129], ["SIGINT", 130], ["SIGTERM", 143]] as const) process.on(signal, () => cut.resolve(code));
  const code = await Promise.race([once(child, "close").then(([status]) => (status as number | null) ?? 130), cut.promise]);
  return { code, isCut: code > 128 };
}

// --- which container ---

const partOf = ({ Config }: Container) => Config.Labels["com.docker.compose.service"]!;

async function containersOf({ id, app: { name } }: Found, app: App) {
  const listed = await quietly(id, app, ["docker", "ps", "--all", "--quiet", "--no-trunc", "--filter", `label=com.docker.compose.project=${id}`]);
  const ids = listed?.split("\n").filter((line) => /^[0-9a-f]{64}$/.test(line));
  const found = ids?.length === 0 ? "[]" : ids && (await quietly(id, app, ["docker", "inspect", ...ids]));
  if (found === undefined) throw new Error(`The Docker of ${name} doesn't answer. Try again in a minute; how the app is: erf apps`);
  const containers = (JSON.parse(found) as Container[]).filter(({ Config }) => Config.Labels["com.docker.compose.oneoff"] !== "True");
  if (containers.length === 0) throw new Error(`There is nothing of ${name} to get into yet. How it is: erf apps`);
  return containers;
}

/** The only one, or the one with the app's page. */
export function mainOf(containers: Container[], port?: number) {
  const pages = containers.filter(({ HostConfig }) => Object.values(HostConfig.PortBindings ?? {}).some((all) => all?.some(({ HostPort }) => HostPort === String(port))));
  return [containers, pages].find(({ length }) => length === 1)?.[0];
}

async function choose(app: Found, containers: Container[], port?: number, asked?: string): Promise<Container> {
  const { id, app: { name } } = app;
  const parts = containers.map(partOf).toSorted().join(", ");
  const found = asked === undefined ? mainOf(containers, port) : containers.find((one) => partOf(one) === asked);
  if (found) return found;
  if (asked !== undefined) throw new Error(`${name} has no part ${asked}. Its parts: ${parts}`);
  if (!isTerminal()) throw new WrongUse(`${name} has more than one part. Say which, as in erf apps shell ${id} <part>: ${parts}`);
  return choose(app, containers, port, (await ask(plain(`Which part of ${name}: ${parts}? `))).trim());
}

const isSteady = ({ State, RestartCount }: Container) => State.Running && !State.Restarting && (RestartCount === 0 || Date.now() - Date.parse(State.StartedAt) > SETTLES);

// --- getting in ---

/** So that a command which isn't there ends with 127, as in any shell. */
const inShell = (shell: string, command?: string[]) => [shell, "-c", command ? 'exec "$@"' : "command -v bash > /dev/null && exec bash; exec sh", "sh", ...(command ?? [])];

/**
 * A container of our own beside it, of the same image and with all that it was given; for one that runs, also with its processes and
 * network. Through the API: in a command, everyone on the box could read the secrets.
 */
function beside(container: Container, command: string[], user = container.Config.User) {
  const { Id, Image, Config, HostConfig } = container;
  const env = Config.Env ?? [];
  const path = env.find((line) => line.startsWith("PATH=")) ?? PATH;
  const isJoined = isSteady(container);
  // Those that only the image names. Not VolumesFrom, which fails when one of them is a tmpfs.
  const unnamed = container.Mounts.flatMap(({ Type, Name, Destination }) => (Type === "volume" && /^[0-9a-f]{64}$/.test(Name!) ? [`${Name}:${Destination}`] : []));
  return {
    Image,
    User: user,
    WorkingDir: Config.WorkingDir,
    Env: [...env.filter((line) => line !== path), `${path}:${TOOLS}/bin`],
    Entrypoint: command,
    Cmd: [],
    Healthcheck: { Test: ["NONE"] },
    Tty: isTerminal(),
    OpenStdin: true,
    StdinOnce: true,
    HostConfig: {
      ...HostConfig,
      Binds: [...(HostConfig.Binds ?? []), ...unnamed, `${process.env.ERF_BUSYBOX}:${TOOLS}:ro`],
      PortBindings: {},
      RestartPolicy: { Name: "no" },
      AutoRemove: true,
      // Or all that is on the screen would be in the app's log.
      LogConfig: { Type: "none" },
      // The first process of a container doesn't hear Ctrl+C.
      Init: !isJoined,
      ...(isJoined && { PidMode: `container:${Id}`, NetworkMode: `container:${Id}`, ExtraHosts: null, Dns: null, DnsOptions: null, DnsSearch: null, Links: null }),
    },
  };
}

async function getInside(found: Found, app: App, container: Container, isRoot: boolean, command?: string[]) {
  const { id } = found;
  const user = isRoot ? "0:0" : undefined;
  const as = user ? ["--user", user] : [];
  const mark = `erf-shell-${randomBytes(6).toString("hex")}`;
  const isInside = isSteady(container) && (await quietly(id, app, ["docker", "exec", ...as, container.Id, "sh", "-c", ":"])) !== undefined;
  if (!command) tell(plain(await welcome(found, container, isInside)));
  if (isInside) {
    const typed = isTerminal() ? ["--tty"] : [];
    const { code, isCut } = await here(id, app, ["docker", "exec", "--interactive", ...typed, ...KEYS, "--env", `ERF_SHELL=${mark}`, ...as, container.Id, ...inShell("sh", command)]);
    const hangUp = `for one in /proc/[0-9]*; do case $(cat $one/environ 2> /dev/null) in *ERF_SHELL=${mark}*) kill -HUP \${one#/proc/} ;; esac; done`;
    if (isCut) await quietly(id, app, ["docker", "exec", ...as, container.Id, "sh", "-c", hangUp]);
    return code;
  }
  const body = JSON.stringify(beside(container, inShell(`${TOOLS}/bin/sh`, command), user));
  // -q: without what the app may have put in .curlrc. Only as the first.
  const made = await quietly(id, app, ["curl", "-q", "-s", "--unix-socket", `/run/user/${app.uid}/docker.sock`, "-H", "Content-Type: application/json", "--data-binary", "@-", `http://docker/containers/create?name=${mark}`], body);
  const { Id, message = "its Docker doesn't answer" } = JSON.parse(made || "{}") as { Id?: string; message?: string };
  if (!Id) throw new Error(`There can't be a shell beside ${found.app.name}: ${message}`);
  const { code } = await here(id, app, ["docker", "start", "--attach", "--interactive", ...KEYS, mark]);
  await quietly(id, app, ["docker", "rm", "--force", mark]);
  return code;
}

/** What lasts of what someone does in there. */
async function welcome(found: Found, container: Container, isInside: boolean) {
  const { id, app } = found;
  const { inputs } = await detailOf(found);
  const folders = container.Mounts.filter(({ Type, Name, RW }) => RW && (Type === "bind" || Name?.startsWith(`${id}_`))).map(({ Destination }) => Destination).toSorted();
  const own = isInside ? [] : isSteady(container) ? ["It has no shell itself: this one is beside it, with its folders, processes and network."] : ["It doesn't run, or not for long: this has its folders and settings, without its program."];
  const rest = isInside ? "goes with its next update, or sooner" : "is gone when you leave";
  return [
    `A shell in ${app.name}, part ${partOf(container)}. To leave: exit`,
    ...own,
    folders.length > 0 ? `What you change in ${folders.join(", ")} stays. The rest ${rest}.` : `It has no folders of its own: what you change ${rest}.`,
    `To change the rest for good: ${app.isOwn ? "its compose.yml or Dockerfile, where you made it" : `${inputs ? `erf inputs ${id}, or ` : ""}an app of your own with the id ${id} in your fleet`}.`,
    "",
  ].join("\n");
}

async function openConsole({ id, app: { name } }: Found, app: App) {
  tell(`The console of ${name}, a virtual machine. Press Enter to see where it is. To leave: Ctrl+Q\nWhat you change on its disk stays. What is on this screen is in its log as well.\n`);
  const { code } = await here(id, app, ["socat", "-,raw,echo=0,escape=0x11", `UNIX-CONNECT:/run/erf-vm/${id}/console`]);
  tell("");
  if (code !== 0) throw new Error(`The console of ${name} doesn't answer. How it is: erf apps`);
  return code;
}

async function shell({ flags, behind }: Call, asked: string, part?: string): Promise<never> {
  if (flags.json) throw new WrongUse("This has no --json: what comes out is the app's own");
  const found = await findApp(asked);
  const { id, app } = found;
  if (!app.enabled) throw new Error(`${app.name} is not installed.`);
  if (!app.running) throw new Error(`${app.name} is stopped. To start it: erf apps start ${id}`);
  const own = readJson<{ apps: Record<string, App> }>("/etc/erf/apply.json").apps[id]!;
  if (own.vm && (behind || part || flags.root)) throw new WrongUse(`${app.name} is a virtual machine, which only has a console: erf apps shell ${id}`);
  if (!behind && !isTerminal()) throw new WrongUse(`A shell needs a terminal. For one command: erf apps shell ${id} -- <command>`);
  if (own.vm) process.exit(await openConsole(found, own));
  const container = await choose(found, await containersOf(found, own), own.port, part);
  process.exit(await getInside(found, own, container, flags.root === true, behind));
}

export const SHELL: Command[] = [
  {
    name: "apps shell",
    args: ["<app>", "[part]"],
    options: { root: "as root of its container, not as who the app runs as" },
    behind: "<command>",
    does: "open a shell in an app, or run one command in it; for a virtual machine, open its console",
    more: "Also for an app that has no shell or keeps crashing. Without a part, the one with its page. A command's output and exit code are its own, so there is no --json.",
    examples: ["erf apps shell immich", "erf apps shell immich database", "erf apps shell immich -- ls -l /data"],
    asks: "which part, when that isn't clear",
    needsRoot: true,
    // No route: what the dashboard can't do either.
    routes: [],
    run: shell,
  },
];
