// bun checks/31-commands.ts   What `erf` on the box makes of what someone types, and its help. Without a box, so not what the commands do.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { type Command, WrongUse } from "@erf/box/commands/command.ts";
import { asJson, complete, find, helpOf, overview, parse } from "@erf/box/commands/help.ts";
import { COMMANDS } from "@erf/box/erf.ts";

const ERF = join(import.meta.dirname, "../packages/box/erf.ts");
const erf = (args: string[]) => {
  const { status, stdout, stderr } = spawnSync("bun", ["--no-install", ERF, ...args], { encoding: "utf8", input: "" });
  return { code: status, out: stdout.trimEnd(), error: stderr.trimEnd() };
};
const wrong = (argv: string[], commands = COMMANDS) => {
  try {
    parse(find(commands, argv), argv).check();
  } catch (error) {
    assert(error instanceof WrongUse, `${argv}: ${error}`);
    return error.message.split("\n")[0];
  }
  return undefined;
};

// The table itself.
const shown = COMMANDS.filter(({ isHidden }) => !isHidden);
assert.equal(new Set(COMMANDS.map(({ name }) => name)).size, COMMANDS.length, "a name is there once");
for (const { name, examples, isFinal, options = {} } of COMMANDS) {
  const [subject] = name.split(" ");
  assert(COMMANDS.some((command) => command.name === subject), `erf ${subject} alone shows how things are`);
  assert(!["json", "help"].some((option) => option in options), `${name}: all commands have that option`);
  assert(examples.length > 0, `${name} has an example`);
  for (const example of examples) {
    const argv = [...example.replace(/ < .*/, "").matchAll(/"([^"]*)"|(\S+)/g)].map(([, quoted, plain]) => quoted ?? plain!).slice(1);
    assert.equal(find(COMMANDS, argv).name, name, `the example is of this command: ${example}`);
    assert.equal(wrong(argv), undefined, example);
  }
  if (isFinal) assert(helpOf(COMMANDS, find(COMMANDS, name.split(" "))).includes("can't be undone"), name);
}
for (const command of shown) assert(helpOf(COMMANDS, command).includes(`erf ${command.name}`) && asJson(COMMANDS).commands.some(({ name }) => name === `erf ${command.name}`), command.name);
assert(!overview(COMMANDS).includes("deployed") && !overview(COMMANDS).includes("people add"), "only the subjects");

// What is wrong, and what someone may have meant.
assert.equal(wrong(["poeple"]), "There is no erf poeple. Did you mean erf people?");
assert.equal(wrong(["zzz"]), "There is no erf zzz.");
assert.equal(wrong(["wifi", "ad", "Home"]), "There is no erf wifi ad. Did you mean erf wifi add?");
assert.equal(wrong(["folder", "remove", "Films", "--yse"]), "There is no --yse here. Did you mean --yes?");
assert.equal(wrong(["people", "--yes"]), "There is no --yes here.");
assert.equal(wrong(["people", "add"]), "What is missing: <name>");
assert.equal(wrong(["people", "add", ""]), "What is missing: <name>");
assert.equal(wrong(["people", "add", "Ann", "boss"]), "Not one of admin, member: boss");
assert.equal(wrong(["folder", "backup", "Films", "maybe"]), "Not one of on, off: maybe");
assert.equal(wrong(["name", "Living", "room"]), "That is too much: room. A name with a space in it goes between quotes");
assert.equal(wrong(["inputs", "photos", "KEY"]), undefined, "a subject that takes words of its own");
assert.equal(wrong(["--json", "wifi", "--yes", "forget", "Home"]), undefined, "options can be anywhere");

// Options with a value, which none of the commands has yet.
const LOG: Command = { name: "log", args: ["<app>"], options: { "since <day>": "from then on" }, does: "", examples: [], routes: [], run: async () => ({ text: "", json: null }) };
assert.deepEqual(parse(LOG, ["log", "photos", "--since", "2027-01-01", "--json"]).values, { since: "2027-01-01" });
assert.deepEqual(parse(LOG, ["log", "photos", "--since", "2027-01-01", "--json"]).flags, { json: true });
assert.match(wrong(["log", "photos", "--since"], [LOG])!, /since/);

// Tab.
assert.deepEqual(complete(COMMANDS, "erf wi"), ["wifi"]);
assert.deepEqual(complete(COMMANDS, "erf wifi "), ["add", "forget"]);
assert.deepEqual(complete(COMMANDS, "erf folder backup Films o"), ["on", "off"]);
assert.deepEqual(complete(COMMANDS, "erf wifi forget Home --y"), ["--yes"]);
assert.deepEqual(complete(COMMANDS, "erf dep"), [], "not what is only for our own programs");

// As it is started. Nothing here reaches a box.
for (const args of [[], ["--help"], ["help"], ["-h"]]) assert.deepEqual(erf(args), { code: 0, out: overview(COMMANDS), error: "" }, `erf ${args}`);
assert.deepEqual(JSON.parse(erf(["help", "--json"]).out), JSON.parse(JSON.stringify(asJson(COMMANDS))));
assert.deepEqual(JSON.parse(erf(["--json"]).out), JSON.parse(JSON.stringify(asJson(COMMANDS))));
assert.equal(erf(["wifi", "add", "--help"]).out, erf(["help", "wifi", "add"]).out);
for (const args of [["poeple"], ["wifi", "ad", "x"], ["people", "add"], ["name", "--nope"], ["help", "poeple"]]) {
  const { code, out, error } = erf(args);
  assert.deepEqual([code, out], [2, ""], `erf ${args}`);
  assert(error.includes("There is no") || error.includes("Usage: erf people add <name>"), error);
}
const { code, out, error } = erf(["people", "--json"]);
assert.deepEqual([code, out], [1, ""], "no dashboard here");
assert(!error.includes("Usage"), error);
console.log("ok: what erf makes of what someone types");
