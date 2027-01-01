// bun checks/18-notices.ts   What people get to hear about their box, and what they are not bothered with.
import assert from "node:assert/strict";
import { aboutBackups, type Conf, type Report, type Situation } from "@erf/common/backup-api.ts";
import { type AppInfo, type Backup, noticesOf, recall, remember } from "@erf/contract/request.ts";

const app = { running: true, healthy: true, busy: null, failure: null } as AppInfo;
const failure = { action: "start", reason: "", reverted: false, time: 7 } as const;
const heardAs = (change: Partial<AppInfo>, box = {}) => noticesOf({ stuck: false, full: false, apps: { a: { ...app, ...change } }, ...box });
const heard = (change: Partial<AppInfo>, box = {}) => heardAs(change, box).map(({ level, id }) => `${level} ${id}`);

assert.deepEqual(heard({}), [], "all well");
assert.deepEqual(heard({ healthy: null }), [], "stopped on purpose");
assert.deepEqual(heard({ healthy: false }), ["bad app-down-a"]);
assert.deepEqual(heard({ healthy: false, busy: { action: "restart", queued: false } }), [], "being worked on");
assert.deepEqual(heard({ healthy: false, failure }), ["bad change-failed-a-7"], "one notice, with the cause");
assert.deepEqual(heard({ healthy: true, failure }), [], "works again");
assert.deepEqual(heard({ healthy: true, failure: { ...failure, reverted: true } }), ["info change-failed-a-7"]);
assert.deepEqual(heard({ healthy: true, failure: { ...failure, action: "folders" } }), ["info change-failed-a-7"], "a shared folder that the box refused, while the page already said yes");
assert.deepEqual(heard({ healthy: false, failure: { ...failure, reverted: true } }), ["bad app-down-a"], "down for another reason");
assert.deepEqual(heard({ healthy: false, failure: { ...failure, code: "downloading-again" } }), ["info change-failed-a-7"]);
const part = { healthy: false, failing: ["database"] };
assert.deepEqual(heardAs(part), [{ kind: "app-down", id: "app-down-a", level: "bad", since: null, canDismiss: false, app: "a", failing: ["database"] }]);
assert.deepEqual(heard({ ...part, failure }), ["bad app-down-a"], "the change that failed has worked since");
assert.deepEqual(heard({ ...part, failure: { ...failure, reverted: true } }), ["bad app-down-a", "info change-failed-a-7"], "both, as one says nothing about the other");
assert.deepEqual(heard(part, { updates: { installing: { version: null } } }), ["info updating"], "an update stops parts as well");
assert.deepEqual(heard({ healthy: false }, { stuck: true, full: true }), ["bad box-full", "bad app-down-a", "warn undo-stuck"]);

// --- updates ---

const failedUpdate = { version: "0.4.3", time: 7, failure: { reason: "", reverted: true } };
const updates = (change: object) => ({ updates: { checked: 1, problem: null, isLooking: false, available: null, installing: null, last: null, ...change } });
const newer = (version: string) => ({ available: { version, kind: "fixes", notes: [], restart: false } });
assert.deepEqual(heard({}, updates({ problem: "unreachable" })), [], "no internet is normal");
assert.deepEqual(heard({}, updates(newer("0.4.3"))), ["info update-available-0.4.3"]);
assert.deepEqual(heard({ healthy: false }, updates({ ...newer("0.4.3"), installing: { version: null } })), ["info updating"], "an update stops the apps");
assert.deepEqual(heard({ healthy: false }, { stuck: true, ...updates({ installing: { version: "0.4.3" } }) }), ["bad app-down-a", "warn undo-stuck"], "that can last");
assert.deepEqual(heard({}, updates({ ...newer("0.4.3"), last: failedUpdate })), ["info update-failed-7"], "not offered as if nothing happened");
assert.deepEqual(heard({}, updates({ ...newer("0.4.4"), last: failedUpdate })), ["info update-available-0.4.4"], "the next one may work");

// --- updates of apps ---

const notUpdated = { ...failure, action: "update", code: "newer" } as const;
assert.deepEqual(heard({ failure: notUpdated }), ["info change-failed-a-7"], "nothing else says that it was not updated");
assert.deepEqual(heard({ healthy: null, failure: notUpdated }), ["info change-failed-a-7"], "also of a stopped app");
const withUpdate = { ...app, newer: "4.0.2-1" } as AppInfo;
const heardOf = (apps: Record<string, AppInfo>) => noticesOf({ stuck: false, full: false, apps }).map(({ id }) => id);
assert.deepEqual(heardOf({ b: withUpdate, a: withUpdate, c: app }), ["app-updates-a-4.0.2-1-b-4.0.2-1"], "one for all of them");
assert.deepEqual(heardOf({ a: { ...withUpdate, newer: "4.0.3-1" } }), ["app-updates-a-4.0.3-1"], "one that was hidden comes back for the next version");
assert.deepEqual(heardOf({ a: { ...withUpdate, busy: { action: "update", queued: false } }, b: withUpdate }), ["app-updates-b-4.0.2-1"], "it is being done");
assert.deepEqual(heardOf({ a: { ...withUpdate, busy: { action: "restart", queued: false } } }), ["app-updates-a-4.0.2-1"], "one that was hidden doesn't come back because of that");

// --- backups ---

const HOUR = 3600;
const DAY = 24 * HOUR;
const now = 1_800_000_000;
const place = { repository: "sftp://a" };
const folders = { ".": { name: null, policy: "required", on: true } } as const;
const made = (...daysAgo: number[]) => daysAgo.map((days) => ({ place: "offsite", id: "", time: now - days * DAY, size: 1 }));
const report = (daysAgo: number, backups: Record<string, Backup[]>, rest = {}) =>
  ({ time: now - daysAgo * DAY, places: { offsite: { ...place, problem: null, backups, used: null } }, apps: {}, sizes: { a: { ".": 4096 }, b: { ".": 4096 } }, ...rest }) as Report;
const conf = { places: { offsite: place }, apps: { a: { folders }, b: { folders } }, folders: {} } as unknown as Conf;
const well = { conf, config: report(0.5, { config: made(0.5) }), data: report(0.5, { a: made(0.5), b: made(0.5) }), waiting: [] as string[], isSheetShown: true };
const calm = { now, uptime: 30 * DAY, isClockSet: true, runningFor: null };
const about = (known: Partial<typeof well> | { data: Report | null; config: Report | null }, situation: Partial<Situation> = {}) => {
  const { notices, lastBackup } = aboutBackups({ ...well, ...known }, { ...calm, ...situation });
  const ago = (time: number | null) => (time === null ? null : (now - time) / DAY);
  return [...notices.map(({ level, id, since }) => `${level} ${id} ${ago(since)}`), `last ${ago(lastBackup)}`];
};
const failing = (daysAgo: number, attempt = 0.5) => ({ data: report(attempt, { a: made(0.5), b: made(daysAgo, daysAgo + 1) }) });

assert.deepEqual(about({}), ["last 0.5"], "all backed up");
assert.deepEqual(about(failing(1.9)), ["last 1.9"], "one night went wrong");
assert.deepEqual(about(failing(3)), ["warn backup-late 3", "last 3"], "since the last one, also when another app is fine");
assert.deepEqual(about(failing(8)), ["bad backup-late 8", "last 8"]);
assert.deepEqual(about({ config: report(0.5, { config: made(4) }) }), ["warn backup-late 4", "last 4"], "the box itself");
const problem = { code: "unreachable", text: "" } as const;
const refused = { offsite: { ...place, problem, backups: { a: made(0.5) }, used: null } };
assert.deepEqual(about({ data: report(0.5, {}, { places: refused }) }), ["warn backup-late null", "last null"], "the first one failed");
assert.deepEqual(about({ data: report(0.5, { a: made(0.5) }, { apps: { b: problem } }) }), ["warn backup-late null", "last null"], "of one app");

const noPlace = { conf: { ...conf, places: {} }, config: report(0.5, {}, { places: {} }), data: report(0.5, {}, { places: {} }) };
assert.deepEqual(about(noPlace), ["warn backup-none null", "last null"]);
assert.deepEqual(about({ ...noPlace, data: null }), ["last null"], "the first day: no night has passed");
assert.deepEqual(about({ ...noPlace, data: report(0.5, {}, { places: {}, sizes: { a: { ".": 0 } } }) }), ["last null"], "nothing to lose yet");

// Off for a week: the last attempt is as old as the last backup.
assert.deepEqual(about(failing(7.5, 7.5), { uptime: 600 }), ["last 7.5"], "just back on");
assert.deepEqual(about(failing(7.5, 7.5), { uptime: 3 * HOUR }), ["bad backup-late 7.5", "last 7.5"], "on again, and still nothing");
assert.deepEqual(about(failing(7.5), { uptime: 600 }), ["bad backup-late 7.5", "last 7.5"], "a restart hides nothing that went wrong before it");
assert.deepEqual(about(failing(7.5), { runningFor: 600 }), ["last 7.5"], "being made right now");
assert.deepEqual(about(failing(7.5), { runningFor: 3 * DAY }), ["bad backup-late 7.5", "last 7.5"], "hangs");

const notSet = { isClockSet: false, uptime: 3 * HOUR };
assert.deepEqual(about({}, { ...notSet, now: now + 900 * DAY }), ["last 0.5"], "a clock that is ahead");
assert.deepEqual(about({}, { ...notSet, now: now - 900 * DAY }), ["last 0.5"], "a clock that is behind");
assert.deepEqual(about(failing(5), { ...notSet, uptime: 4 * DAY }), ["warn backup-late 5", "last 5"], "never set, but on for days");
assert.deepEqual(about({ data: report(0.5, { a: made(0.5), b: made(-400, 3) }) }), ["warn backup-late 3", "last 3"], "one from when the clock was ahead");

assert.deepEqual(about({ data: report(0.5, { a: made(0.5) }, { sizes: { a: { ".": 1 } } }) }).slice(0, -1), [], "installed today");
assert.deepEqual(about({ data: report(0.5, { a: made(0.5), b: made(9) }, { sizes: { a: { ".": 1 }, b: { ".": 0 } } }) }), ["last 0.5"], "an app without data");
assert.deepEqual(about({ data: report(0.5, {}, { places: {} }) }), ["last null"], "a place that was added just now");
assert.deepEqual(about({ config: report(0, {}), data: report(0, {}) }), ["last null"], "its first backup is on its way");
assert.deepEqual(about({ ...failing(9), waiting: ["b"] }), ["last 0.5"], "waits for its data to be restored");
const off = { folders: { ".": { ...folders["."], on: false } } };
assert.deepEqual(about({ ...failing(9), conf: { ...conf, apps: { ...conf.apps, b: off } } as Conf }), ["last 0.5"], "switched off by someone");

assert.deepEqual(about({ isSheetShown: false }), ["warn backup-code-unseen null", "last 0.5"], "backups that nobody can open without the box");
assert.deepEqual(about({ ...noPlace, isSheetShown: false }), ["warn backup-none null", "last null"], "one thing at a time");
assert.deepEqual(about({ config: report(0, {}), data: report(0, {}), isSheetShown: false }), ["last null"], "no code before the first backup");
assert.deepEqual(about({ ...failing(8), isSheetShown: false }), ["warn backup-code-unseen null", "bad backup-late 8", "last 8"]);

// --- since when, and what was put away ---

const down = heardAs({ healthy: false });
const none = { kind: "backup-none", id: "backup-none", level: "warn", since: null, canDismiss: true } as const;
const never = { kind: "backup-late", id: "backup-late", level: "warn", since: null, canDismiss: false } as const;
const first = remember({}, [...down, none], 100);
assert.deepEqual(recall(first, [...down, none]).map(({ since }) => since), [100, 100]);
assert.deepEqual(remember(first, [...down, none], 160), first, "the same a minute later");
assert.deepEqual(recall(remember({}, [never], 100), [never]), [never], "null there means that there never was one");
const away = { ...first, "backup-none": { since: 100, isAway: true } } as const;
assert.deepEqual(recall(remember(away, [...down, none], 160), [...down, none]).map(({ id }) => id), ["app-down-a"], "put away");
assert.deepEqual(recall({ "app-down-a": { since: 1, isAway: true } }, down).length, 1, "only what may be put away");
assert.deepEqual(remember(remember(away, down, 160), [none], 200), { "backup-none": { since: 200 } }, "solved, and there again later");
assert.deepEqual(remember(remember({}, [none], null), [none], 200), { "backup-none": { since: 200 } }, "once the clock is set");
console.log("ok");
