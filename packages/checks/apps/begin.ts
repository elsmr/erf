// What the checks of changes to apps look at: what came of a request, and whether the box still agrees with itself.
import { expect } from "bun:test";
import type { ApplyStatus } from "@erf/contract/request.ts";
import { onBox, until } from "../box.ts";

/** Where the box has its catalog from. */
export const CATALOG = "/var/lib/erf-src/apps";
export const JACKETT = 9117;

/** For the shell: asks erf-apply as the dashboard's user, for what the dashboard never asks or while it is away. Doesn't wait. */
export const asks = (id: string, request: string) =>
  `runuser -u erf -- sh -c 'printf %s "$2" > /run/erf/requests/.$1.tmp && mv /run/erf/requests/.$1.tmp /run/erf/requests/$1.json' - "${id}" '${request}'`;
export const statusOf = async (id: string) => JSON.parse(await onBox(`cat /var/lib/erf/apply/${id}.json`)) as ApplyStatus;
/** How that went, once it is over. */
export const ends = (id: string) =>
  until(`${id} is over`, async () => {
    const status = await statusOf(id);
    return status.state !== "applying" && status;
  }, 300);
/** For the shell. */
export const IN_SWITCH = "until systemctl is-active -q erf-switch; do sleep 0.05; done";

/** Right now: an app that is installed or started has to answer by then. */
export const answers = (port: number, path = "") => onBox(`curl -sSf -m 10 -o /dev/null localhost:${port}/${path}`);
export const asDashboard = (command: string) => onBox(`runuser -u erf -- ${command}`);
export const head = () => onBox("git -C /etc/nixos rev-parse HEAD");
export const systemNow = () => onBox("readlink -f /run/current-system");
export const unitsOf = (app: string) => onBox(`systemctl list-unit-files --no-legend 'erf-app-${app}.*' || true`);

/** state.json, the newest commit, the system that runs and the one that boots are all the same. */
export async function agrees() {
  const [state, made, ...systems] = (await onBox(`settled; cd /etc/nixos
    git diff --quiet HEAD -- state.json && echo committed || echo "not committed"
    nix build --no-link --print-out-paths "git+file:///etc/nixos?rev=$(git rev-parse HEAD)#nixosConfigurations.box.config.system.build.toplevel"
    readlink -f /run/current-system /nix/var/nix/profiles/system`)).split("\n");
  expect(state, "state.json").toBe("committed");
  expect(systems, "what runs, and what boots").toEqual([made!, made!]);
}
