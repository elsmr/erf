// bun checks/34-journal.ts   Lines of the journal for the dashboard: packages/server/journal.ts, without a journal.
import assert from "node:assert/strict";
import { argumentsFor, lineOf } from "@erf/server/journal.ts";

const entry = (more: object) => JSON.stringify({ __CURSOR: "s=1;i=2", __REALTIME_TIMESTAMP: "1798064875784645", MESSAGE: "hello", CONTAINER_NAME: "skoop", ...more });
const [line] = lineOf("skoop", entry({}));
assert.deepEqual(line, { id: "s=1;i=2", time: 1798064875.784645, part: "skoop", text: "hello" });
assert.equal(lineOf("immich", entry({ CONTAINER_NAME: "immich-machine-learning-1" }))[0]!.part, "machine-learning");
assert.equal(lineOf("a", entry({ MESSAGE: [...Buffer.from("\u001b[31mred\u001b[0m é")] }))[0]!.text, "red é", "bytes, without their colours");
assert.equal(lineOf("a", entry({ MESSAGE: "x".repeat(9000) }))[0]!.text.length, 4001);
assert.deepEqual(lineOf("a", entry({ MESSAGE: null })), []);

const args = (query: Record<string, string>) => argumentsFor("skoop", "erf-app-skoop.slice", new URLSearchParams(query));
assert(args({}).includes("--reverse") && args({}).includes("_SYSTEMD_SLICE=erf-app-skoop.slice"));
assert(args({ after: "s=1;i=2" }).includes("--lines=+200"));
assert(args({ search: "a.*b [x] -é" }).includes("--grep=a\\.\\*b \\[x\\] \\-é"), "plain text, not a pattern");
assert.throws(() => args({ before: "x --file=/etc/shadow" }));
assert.throws(() => args({ part: "a b" }));
assert(args({ search: "--file=/etc/shadow" }).every((one) => !one.startsWith("--file")));
console.log("ok");
