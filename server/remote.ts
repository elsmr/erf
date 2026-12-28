// Access from outside through Tailscale, see modules/remote.nix. As root: `remote.ts ask` does what the dashboard asks for,
// and `remote.ts watch` signs the box in and writes down how that goes, while it is on. The dashboard only reads.
import { execFile } from "node:child_process";
import * as fs from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { record, withBy } from "./changes.ts";
import { askOver, readJson, write } from "./lib.ts";
import type { By, Notice, RemoteInfo } from "./request.ts";

/** Only there while it is on. */
const ON = "/var/lib/erf/remote.json";
const STATE = "/var/lib/erf/remote";
const NOW = "/run/erf/remote.json";
const SOCKET = "/run/erf-remote/socket";
const DAY = 86_400;
const EVERY = 2000;
/**
 * Milliseconds without a link before asking for one, as when the sign-in has ended. Right after someone used it there is none
 * either, for about a second: asking then would undo that.
 */
const PATIENCE = 10_000;

/** What it knew last, for when it can't connect. `by`: who asked for it last. */
type Kept = { by: By; account?: string; address?: string; ends?: number | null };
/** Of Tailscale's own, what is used here. */
type Status = {
  BackendState: string;
  AuthURL: string;
  Self?: { UserID: number; DNSName: string; Online: boolean; KeyExpiry?: string; TailscaleIPs?: string[] };
  User?: Record<string, { LoginName: string }>;
  CurrentTailnet?: { MagicDNSEnabled: boolean };
};

const run = promisify(execFile);
const tailscale = (...args: string[]) => run("tailscale", [`--socket=${SOCKET}`, ...args], { timeout: 20_000 });

function readIfThere<T>(path: string): T | null {
  try {
    return readJson<T>(path);
  } catch {
    return null;
  }
}

/** Ends without waiting for someone to open the link: tailscaled does that. */
const signIn = (...more: string[]) =>
  // --reset: everything that is not here is off, such as routes and an exit node.
  tailscale("up", "--reset", "--netfilter-mode=off", "--accept-dns=false", "--accept-routes=false", "--timeout=5s", `--hostname=${process.env.ERF_NAME}`, `--login-server=${process.env.ERF_SERVER}`, ...more).catch(() => {});

export function infoOf({ BackendState, AuthURL, Self, User, CurrentTailnet }: Status, kept: Kept): { info: RemoteInfo; kept: Kept } {
  const link = AuthURL.startsWith("https://") ? AuthURL : null;
  if (BackendState === "NeedsLogin") return { info: { state: "waiting", link }, kept };
  // Someone with that setting in their account has to let each new device in.
  if (BackendState === "NeedsMachineAuth") return { info: { state: "waiting", link: "https://console.tailscale.com/admin/machines" }, kept };
  const account = Self && User?.[Self.UserID]?.LoginName;
  const isKnown = BackendState === "Running" && account !== undefined;
  const now: Kept = isKnown
    ? {
        ...kept,
        account,
        address: (CurrentTailnet?.MagicDNSEnabled && Self!.DNSName.replace(/\.$/, "")) || Self!.TailscaleIPs?.[0] || "",
        ends: Self!.KeyExpiry ? Math.floor(Date.parse(Self!.KeyExpiry) / 1000) : null,
      }
    : kept;
  if (!now.account || !now.address) return { info: { state: "waiting", link }, kept: now };
  return {
    info: { state: "on", account: now.account, address: now.address, isConnected: isKnown && Self!.Online, ends: now.ends ?? null, link },
    kept: now,
  };
}

async function look(before: string, asked: { at: number }): Promise<string> {
  const answer = await fetch("http://local-tailscaled.sock/localapi/v0/status", { unix: SOCKET, signal: AbortSignal.timeout(5000) });
  const status = (await answer.json()) as Status;
  if (status.BackendState !== "NeedsLogin" || status.AuthURL) asked.at = performance.now();
  else if (performance.now() - asked.at > PATIENCE) {
    await signIn();
    asked.at = performance.now();
  }
  // Only now: someone may have asked to sign in again in the meantime.
  const kept = readIfThere<Kept>(ON);
  if (!kept) return before;
  const { info, kept: now } = infoOf(status, kept);
  if (JSON.stringify(now) !== JSON.stringify(kept)) write(ON, now);
  if (now.account !== kept.account) record({ what: "remote-on", account: now.account!, by: now.by });
  const after = JSON.stringify(info);
  if (after !== before) write(NOW, info);
  return after;
}

async function watch() {
  const asked = { at: performance.now() };
  for (let last = ""; ; await sleep(EVERY)) {
    last = await look(last, asked).catch((error: unknown) => {
      console.error("asking tailscaled:", error);
      return last;
    });
  }
}

const forget = () => {
  for (const path of [STATE, NOW]) fs.rmSync(path, { recursive: true, force: true });
};

async function answer(line: string) {
  const [asked, by] = withBy(line);
  const kept = readIfThere<Kept>(ON);
  if (asked === "connect" && kept) {
    write(ON, { ...kept, by } satisfies Kept);
    await signIn("--force-reauth");
  } else if (asked === "connect") {
    // Of one that a power cut kept from being removed.
    forget();
    write(ON, { by } satisfies Kept);
    await run("systemctl", ["start", "erf-remote.service"]);
    await signIn();
  } else if (asked === "off") {
    await run("systemctl", ["stop", "erf-remote-watch.service"]);
    // First, or it would start again after a power cut.
    fs.rmSync(ON, { force: true });
    // Without internet it stays in the account, but nothing has its key any more.
    await tailscale("logout").catch(() => {});
    await run("systemctl", ["stop", "erf-remote.service"]);
    forget();
    if (kept) record({ what: "remote-off", by });
  } else return;
  console.log("done");
}

// --- for the dashboard ---

export const remoteInfo = (): RemoteInfo => readIfThere<RemoteInfo>(NOW) ?? (fs.existsSync(ON) ? { state: "waiting", link: null } : { state: "off" });

/** Tailscale lets a device in for half a year, unless someone turned that off there. */
export function remoteNotices(): Notice[] {
  const [info, kept] = [remoteInfo(), readIfThere<Kept>(ON)];
  const isOver = info.state === "waiting" && kept?.account !== undefined;
  const isSoon = info.state === "on" && info.ends !== null && info.ends < Date.now() / 1000 + 14 * DAY;
  return isOver || isSoon ? [{ kind: "remote-ends", id: "remote-ends", level: "warn", since: null, canDismiss: false }] : [];
}

export const askRemote = (asked: "connect" | "off", by: By) => askOver("/run/erf-remote-ask.sock", `${asked} ${JSON.stringify(by)}`);

// Not import.meta.main: this is also in the dashboard's one file.
if (process.argv[2] === "watch") await watch();
if (process.argv[2] === "ask") await answer(process.argv[3] ?? "");
