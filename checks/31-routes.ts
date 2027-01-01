// bun checks/31-routes.ts   What the dashboard can do, `erf` on the box can do: each route of packages/server/api.ts has a command that
// names it, or is on one of these lists. Take a route off the list when its command is there.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { COMMANDS } from "@erf/box/erf.ts";

const STILL_TO_DO: Record<string, string[]> = {
  "ERF-31.3": [
    "GET apps",
    "GET apps/:id",
    "GET apps/:id/log",
    "POST apps/:id/restart",
    "POST apps/:id/start",
    "POST apps/:id/stop",
    "POST apps/:id/install",
    "POST apps/:id/network",
    "POST apps/:id/update",
    "POST apps/:id/tile",
    "GET apps/:id/devices",
    "POST apps/:id/devices",
    "POST apps/:id/account",
    "POST apps/:id/remove",
    "POST apps/:id/delete-data",
  ],
  "ERF-31.4": [
    "GET metrics",
    "GET apps/:id/metrics",
    "GET live",
    "GET apps/:id/destinations",
    "GET apps/:id/connections",
    "GET apps/:id/traffic",
    "GET traffic",
    "POST notices/:id/dismiss",
    "GET history",
  ],
  "ERF-31.5": [
    "GET backups",
    "GET backups/disks",
    "POST backups",
    "POST backups/apps/:id/on",
    "POST backups/apps/:id/off",
    "POST backups/apps/:id/restore",
    "POST backups/apps/:id/put-back",
    "POST backups/folders/:id/restore",
    "POST backups/folders/:id/put-back",
    "POST backups/folders/:id/start-empty",
    "POST backups/places/:id/save",
    "POST backups/places/:id/remove",
    "POST backup-code/show",
    "POST backup-code/replace",
  ],
  "ERF-31.6": [
    "GET remote",
    "POST remote/connect",
    "POST remote/wireguard",
    "POST remote/address",
    "POST remote/devices/add",
    "POST remote/devices/:id/remove",
    "POST remote/off",
    "GET address",
    "POST address/on",
    "POST address/again",
    "POST address/off",
    "POST address/tunnel",
    "GET home-dns",
    "POST home-dns/on",
    "POST home-dns/off",
    "POST home-dns/app",
  ],
  "ERF-31.7": ["POST people/:id/ssh-key", "GET ssh-keys", "POST ssh-keys/:id/remove", "GET connections", "POST connections/:id/remove", "GET devices", "POST devices/:id/rename"],
};

const NOT_FOR_A_COMMAND: Record<string, string[]> = {
  "a passkey belongs to a browser, and root has none": [
    "GET passkeys",
    "POST passkeys/start",
    "POST passkeys/add",
    "POST passkeys/confirm",
    "POST passkeys/:id/rename",
    "POST passkeys/:id/remove",
    "POST passkeys/ask",
    "POST passkeys/sign-in",
  ],
  "it signs a browser in to an app": ["POST apps/:id/open", "POST continue", "POST consent"],
  "it signs a browser in or out; root is always in": ["GET session", "POST sign-in", "POST sign-out", "POST codes/look", "POST codes/use", "POST password/confirm"],
  "someone's own, and root is nobody; `erf people` has rename and reset": ["POST me/name", "POST password"],
  "the order of the tiles on someone's own page": ["POST me/app-order"],
};

// Those in ROUTES, and with /api/ what is answered apart from them, such as for root.
const source = readFileSync(join(import.meta.dirname, "../packages/server/api.ts"), "utf8");
const routes = new Set([...source.matchAll(/"(GET|POST) (?:\/api\/)?([^" ]+)"/g)].map(([, method, path]) => `${method} ${path}`));
assert(routes.size > 100 && routes.has("GET apps") && routes.has("POST claim-code"), "control: it finds the routes");

const named = new Set(COMMANDS.flatMap((command) => command.routes));
const lists = Object.entries({ ...STILL_TO_DO, ...NOT_FOR_A_COMMAND }).flatMap(([list, all]) => all.map((route) => ({ route, list })));
const problems = [
  ...[...routes].filter((route) => !named.has(route) && !lists.some((one) => one.route === route)).map((route) => `${route}: no command names it, and it is on no list here`),
  ...[...named].filter((route) => !routes.has(route)).map((route) => `${route}: a command names it, but it is not there`),
  ...lists.filter(({ route }) => !routes.has(route)).map(({ route, list }) => `${route}: on the list "${list}", but it is not there`),
  ...lists.filter(({ route }) => named.has(route)).map(({ route, list }) => `${route}: a command names it, so it can go from the list "${list}"`),
  ...lists.filter(({ route }, i) => lists.findIndex((one) => one.route === route) !== i).map(({ route }) => `${route}: on two lists`),
];
assert.deepEqual(problems, []);
console.log(`ok: ${named.size} routes have a command, ${Object.values(STILL_TO_DO).flat().length} still to do`);
