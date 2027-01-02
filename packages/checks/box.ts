// What a test does to the box, from outside. Which box that is, and how to get there, checks/target.sh still says.
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "../..");
/** With the functions of target.sh. */
const command = (script: string) => ["bash", "-euo", "pipefail", "-c", `. checks/target.sh; ${script}`];

async function run(script: string, input = ""): Promise<string> {
  const child = Bun.spawn(command(script), { cwd: ROOT, stdin: new Blob([input]), stdout: "pipe", stderr: "pipe" });
  const [out, errors, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(`${out}${errors}`.trim().slice(-4000) || `ended with ${code}`);
  return out.trim();
}

/** Asking Nix where they are takes half a second, so only once. */
const tools = Promise.withResolvers<string>();
run(`on_box bash -c "$realm_lib"'echo "$PATH"'`).then(tools.resolve, tools.reject);
/** The functions of target.sh for scripts on the box, and what comes in. */
const script = async () => `on_box bash -c "PATH=${await tools.promise}"$'\n'"$(grep -v ^PATH= <<< "$realm_lib")$story_lib$names_lib$(cat)"`;

/** As root on the box; resolves to what it prints. sudo writes all of `text` to the journal, so no real secrets in it. */
export const onBox = async (text: string) => run(await script(), text);

/** The same while the box restarts by itself: a connection from then would otherwise hang for two minutes. */
export const onBoxSoon = async (text: string) => run(`target_ssh+=(-o ConnectTimeout=3 -o ServerAliveInterval=1 -o ServerAliveCountMax=3); ${await script()}`, text);

/** As it is: nothing in it is for the shell. */
export const putFile = (path: string, text: string) => onBox(`mkdir -p "$(dirname ${path})"; cat > ${path} <<'END_OF_FILE'\n${text}\nEND_OF_FILE`);

/** A file of this computer, whatever is in it. */
export const sendFile = (from: string, to: string) => run(`on_box bash -c 'cat > ${to}' < '${from}'`);

/** For a browser: where dev/lab-vm.sh forwards what is after the port of SSH, on the machine that the VM runs on. */
export const boxPort = async (after: number) => Number(await run('echo "$target_port"')) + after;

/** `look` may fail meanwhile, as when the box is starting; the last time is in the error. */
export async function until<T>(what: string, look: () => Promise<T | false | null | undefined>, seconds = 180): Promise<T> {
  const last: { error?: unknown } = {};
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await Bun.sleep(200)) {
    const found = await look().catch((error: unknown) => void (last.error = error));
    if (found) return found;
  }
  throw new Error(`never: ${what}`, { cause: last.error });
}

// --- the dashboard ---

const PORT = 30_000 + (process.pid % 10_000);
const way: { tunnel?: Bun.Subprocess } = {};
const close = () => way.tunnel?.kill();
process.on("exit", close);

/** The address of the dashboard on this computer. As if someone asks at the box itself. */
export async function dashboard(): Promise<string> {
  const url = `http://127.0.0.1:${PORT}`;
  if (way.tunnel?.exitCode === null) return url;
  way.tunnel = Bun.spawn(command(`tunnel ${PORT} 80`), { cwd: ROOT, stdout: "ignore", stderr: "ignore" });
  await until("the dashboard can be reached", () => fetch(`${url}/api/session`).then(({ ok }) => ok, () => false));
  return url;
}

// --- power ---

/** `how`: for the shell of this computer, with the functions of target.sh. */
export async function goesAway(how: string, input?: string) {
  close();
  const said = await run(how, input);
  way.tunnel = undefined;
  return said;
}
/** When to cut it, such as in seconds after something begins. With ERF_SHORT, as before a release, only at those in `short`. */
export const moments = <T>(all: T[], short: T[]) => (process.env.ERF_SHORT ? short : all);
export const restart = () => goesAway("reboot_box");
/** Runs that on the box, and cuts the power when it prints "cue". */
export const cutPowerDuring = async (text: string) => goesAway(`{ ${await script()} || true; } | cut_power_on_cue`, text);
