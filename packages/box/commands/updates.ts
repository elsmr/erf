import { hostname } from "node:os";
import { record } from "@erf/common/changes.ts";
import { currentVersion, findVersions, install, isNewer, isOld } from "@erf/common/versions.ts";
import type { Session } from "@erf/contract/request.ts";
import { type Call, call, type Command } from "./command.ts";

async function list() {
  // Also without the dashboard.
  const box = (await call<Session>("session").catch(() => undefined))?.name ?? hostname();
  const index = await findVersions();
  const { channels, versions } = index.erf;
  const current = currentVersion();
  const isWithdrawn = versions.some(({ version, withdrawn }) => version === current && withdrawn);
  const newer = versions
    .filter(({ version, withdrawn }) => !withdrawn && isNewer(version, current))
    .map((one) => ({ ...one, notes: one.notes.map((note) => note.replaceAll("{box}", () => box)) }));
  const blocks = newer.map(({ version, date, kind, notes, restart }) => {
    const about = [date, kind, ...(isNewer(version, channels.stable) ? ["beta"] : []), ...(restart ? ["needs a restart"] : [])];
    return [`${version}  (${about.join(", ")})`, ...notes.map((note) => `  - ${note}`)].join("\n");
  });
  const runs = current ? `version ${current}${isWithdrawn ? ", which was withdrawn" : ""}` : "a version without a number";
  const old = `This list is from ${index.signed.slice(0, 10)}. Maybe nothing came out since; if you know of something newer, this box is kept from seeing it.`;
  const text = [`This box runs ${runs}.`, ...blocks, newer.length > 0 ? "To install one: erf updates install <version>" : "There is nothing newer.", ...(isOld(index) ? [old] : [])].join("\n\n");
  return { text, json: { version: current, signed: index.signed, channels, newer } };
}

async function update({ say }: Call, version: string) {
  const ended = install(await findVersions(), version, "root");
  say(`Installing version ${version}. It goes on when you leave, and when the box restarts for it; journalctl -fu erf-apply shows what it does.`);
  const result = await ended();
  if (result?.state !== "applied") throw new Error(`Version ${version} is not installed: ${result?.reason ?? "see journalctl -u erf-apply"}`);
  return { text: `This box runs version ${version}.`, json: { version } };
}

export const UPDATES: Command[] = [
  {
    name: "updates",
    does: "show the newer versions of erf, and what changes in them",
    examples: ["erf updates"],
    needsRoot: true,
    routes: ["POST updates/look"],
    run: list,
  },
  {
    name: "updates install",
    args: ["<version>"],
    does: "install a newer version of erf; it is undone if the box or an app doesn't work with it",
    examples: ["erf updates install 0.6.0"],
    needsRoot: true,
    routes: ["POST updates/install"],
    run: update,
  },
  {
    name: "deployed",
    does: "for `erf boxes deploy`, which works on the box from a computer",
    examples: ["erf deployed"],
    isHidden: true,
    routes: [],
    run: async () => {
      record({ what: "deploy", by: "root" });
      return { text: "It is in the history.", json: {} };
    },
  },
];
