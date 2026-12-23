// bun checks/18-permissions.ts   What someone with an end date can't do, by permissionsOf in server/request.ts.
import assert from "node:assert/strict";
import { PERMISSIONS, permissionsOf } from "../server/request.ts";

const missing = (role: string, expiresAt: number | null) => PERMISSIONS.filter((one) => !permissionsOf({ role, expiresAt }).includes(one));
assert.deepEqual(missing("admin", null), []);
assert.deepEqual(missing("admin", 1), ["network.public", "backups.code", "people.manage"]);
assert(!permissionsOf({ role: "member", expiresAt: null }).includes("network.public"));
assert.deepEqual(permissionsOf({ role: "nobody", expiresAt: null }), []);
console.log("ok");
