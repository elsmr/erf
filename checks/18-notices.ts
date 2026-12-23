// bun checks/18-notices.ts   What people get to hear about their box: noticesOf in server/request.ts.
import assert from "node:assert/strict";
import { type AppInfo, noticesOf } from "../server/request.ts";

const app = { running: true, healthy: true, busy: null, failure: null } as AppInfo;
const failure = { action: "start", reason: "", reverted: false, time: 7 } as const;
const heard = (change: Partial<AppInfo>, box = {}) =>
  noticesOf({ stuck: false, full: false, apps: { a: { ...app, ...change } }, ...box }).map(({ level, id }) => `${level} ${id}`);

assert.deepEqual(heard({}), [], "all well");
assert.deepEqual(heard({ healthy: null }), [], "stopped on purpose");
assert.deepEqual(heard({ healthy: false }), ["bad app-down-a"]);
assert.deepEqual(heard({ healthy: false, busy: { action: "restart", queued: false } }), [], "being worked on");
assert.deepEqual(heard({ healthy: false, failure }), ["bad change-failed-a-7"], "one notice, with the cause");
assert.deepEqual(heard({ healthy: true, failure }), [], "works again");
assert.deepEqual(heard({ healthy: true, failure: { ...failure, reverted: true } }), ["info change-failed-a-7"]);
assert.deepEqual(heard({ healthy: false, failure: { ...failure, reverted: true } }), ["bad app-down-a"], "down for another reason");
assert.deepEqual(heard({ healthy: false, failure: { ...failure, code: "downloading-again" } }), ["info change-failed-a-7"]);
assert.deepEqual(heard({ healthy: false }, { stuck: true, full: true }), ["bad box-full", "bad app-down-a", "warn undo-stuck"]);
console.log("ok");
