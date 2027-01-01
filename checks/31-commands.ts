// bun checks/31-commands.ts   What `erf` makes of what someone types, and its help. Without a box, so not what the commands do.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { timeOf } from "@erf/box/commands/apps-log.ts";
import { type Container, mainOf } from "@erf/box/commands/apps-shell.ts";
import { forAdmin, isSame } from "@erf/box/commands/command.ts";
import { findOne } from "@erf/box/commands/people.ts";
import { commandsFor } from "@erf/box/commands/status.ts";
import { nameIn } from "@erf/box/commands/wifi.ts";
import { COMMANDS } from "@erf/box/erf.ts";
import { COMMANDS as ON_A_COMPUTER } from "@erf/cli/erf.ts";
import { asJson, complete, find, fromJson, helpOf, overview, parse, renamed, WrongUse } from "@erf/common/commands.ts";
import { OF_A_BOX, OF_A_COMPUTER } from "@erf/common/renamed.ts";
import { type Notice, NOTICE_NEEDS } from "@erf/contract/request.ts";
import { en } from "@erf/contract/strings.ts";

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
const kinds = COMMANDS.flatMap(({ options = {} }) => Object.keys(options)).map((option) => option.split(" <"));
for (const [option, value] of kinds) assert(kinds.every(([other, its]) => other !== option || (its === undefined) === (value === undefined)), `--${option} has a value in one command and not in another`);
for (const { name, examples, isFinal, options = {} } of COMMANDS) {
  const [subject, , ...rest] = name.split(" ");
  assert.equal(rest.length, 0, `${name}: a subject and a verb, no more`);
  assert(COMMANDS.some((command) => command.name === subject), `erf ${subject} alone shows how things are`);
  assert(!["json", "help"].some((option) => option in options), `${name}: all commands have that option`);
  assert(examples.length > 0, `${name} has an example`);
  for (const example of examples) {
    const argv = [...example.replace(/ < .*/, "").matchAll(/"([^"]*)"|(\S+)/g)].map(([, quoted, plain]) => quoted ?? plain!).slice(1);
    assert.equal(find(COMMANDS, argv).name, name, `the example is of this command: ${example}`);
    assert.equal(wrong(argv), undefined, example);
  }
  if (isFinal) assert("yes" in options, `${name} can't be undone, so it asks first: see confirm`);
  if (isFinal) assert(helpOf(COMMANDS, find(COMMANDS, name.split(" "))).includes("can't be undone"), name);
}
// The rule: erf <subject> <verb> [name] [--options]. What it is about is the only bare word; all else is an option with a name.
// Two exceptions: `help` takes a subject and a verb, as those are what it is about, and behind -- in `apps shell` everything is the app's.
for (const { name, args = [], needs = [], options = {} } of [...COMMANDS, ...ON_A_COMPUTER]) {
  assert(args.length <= (name === "help" ? 2 : 1), `erf ${name} takes more than one bare word: ${args.join(" ")}`);
  assert(name.includes(" ") || ["help", "complete"].includes(name) || args.length === 0, `erf ${name}: a subject alone shows, and takes no name`);
  assert(needs.every((option) => Object.keys(options).some((key) => key.startsWith(`${option} <`))), `${name}: what it needs is one of its options`);
}
assert.deepEqual(COMMANDS.filter(({ behind }) => behind).map(({ name }) => name), ["apps shell"]);

for (const command of shown) assert(helpOf(COMMANDS, command).includes(`erf ${command.name}`) && asJson(COMMANDS).commands.some(({ name }) => name === `erf ${command.name}`), command.name);
for (const { name, does } of [...shown, ...ON_A_COMPUTER.filter(({ isHidden }) => !isHidden)]) assert(/^(?:[a-z]+|ERASE) /.test(does) && !/^(?:a|an|the|their|from|for|how|what|who|whether|by|of|with) /.test(does), `${name} begins with what it does: ${does}`);
assert(!overview(COMMANDS).includes("deployed") && !overview(COMMANDS).includes("people add"), "only the subjects");

// On someone's own computer. What goes to a box from there: 13-box-first.sh.
for (const { name, examples } of ON_A_COMPUTER) {
  assert(["help", "complete"].includes(name) || !COMMANDS.some((command) => command.name === name), `erf ${name} is there twice, on a computer and on a box`);
  for (const example of examples) {
    const argv = [...example.matchAll(/"([^"]*)"|(\S+)/g)].map(([, quoted, plain]) => quoted ?? plain!).slice(1);
    assert.equal(find(ON_A_COMPUTER, argv).name, name, `the example is of this command: ${example}`);
    assert.equal(wrong(argv, ON_A_COMPUTER), undefined, example);
  }
}

// What a computer knows of a box's commands says the same as on the box.
assert.deepEqual(asJson(fromJson(asJson(COMMANDS).commands)), asJson(COMMANDS));

// Old forms: each is wrong use now, and the new one that it gives is right, filled in.
const withBox = COMMANDS.map((command) => ({ ...command, options: { ...command.options, "box <box>": "" } }));
for (const [all, olds] of [[COMMANDS, OF_A_BOX], [[...ON_A_COMPUTER, ...withBox], OF_A_COMPUTER]] as const) {
  const values: Record<string, string> = { "<role>": "admin", "<on|off>": "on", "<fit>": "fills", "<hours>": "3" };
  const typed = (form: string) => form.replace(/<[^>]*>/g, (name) => values[name] ?? "x").split(" ");
  for (const [was, now] of olds) {
    assert(wrong(typed(was), [...all]) !== undefined, `erf ${was} still works`);
    assert.equal(wrong(typed(now), [...all]), undefined, `what it says for erf ${was}: erf ${now}`);
  }
}
const now = (...argv: string[]) => renamed(OF_A_BOX, COMMANDS, argv);
assert.equal(now("people", "role", "Ann", "admin", "--yes"), "erf people change Ann --role admin --yes");
assert.equal(now("folder", "give", "jellyfin", "media", "Our films", "read"), "erf folders share 'Our films' --app jellyfin --as media --read-only");
assert.equal(now("name", "--reset"), "erf name reset");
assert.equal(now("backup", "restore", "photos", "2027-01-31", "--from", "my place"), "erf backup restore photos --at 2027-01-31 --from 'my place'");
assert.equal(now("help", "devices"), "erf help people");
assert.equal(now("apps", "shell", "photos", "web", "--", "ls", "-l"), "erf apps shell photos --part web -- ls -l");
assert.equal(now("apps", "shell", "photos", "--", "ls"), undefined);
assert.equal(now("people", "role", "Ann"), "erf people change Ann --role <role>", "what is missing stays to be filled in");
assert.equal(now("help", "folder", "add"), "erf help folders add");
assert.equal(now("inputs", "photos", "KEY", "--value=hunter2"), "erf apps settings photos --set KEY --value", "it could be a password");
assert.equal(renamed(OF_A_BOX, COMMANDS, ["apps", "shell", "photos", "web", "--", "rm", "x"], ["--box home"]), "erf apps shell photos --part web --box home -- rm x", "behind -- it would be the app's");
assert.equal(renamed(OF_A_COMPUTER, ON_A_COMPUTER, ["app", "push"], ["--box home"]), "erf apps push --box home");
assert.equal(now("poeple"), undefined);
for (const argv of [["people", "add"], ["ssh-keys", "add", "ssh-ed25519 AAAA"], ["backup", "restore", "photos"], ["traffic", "--to", "x"]]) assert.equal(now(...argv), undefined, `${argv}: that is no old form`);
const old = erf(["inputs", "photos", "API_KEY"]);
assert.deepEqual([old.code, old.error], [2, "That is now: erf apps settings photos --set API_KEY"]);

// Nothing here still says one of them: no text of the box, no page, no check.
const literal = (form: string) => form.replace(/ ?<.*$/, "");
const isNew = (start: string) => [...COMMANDS, ...ON_A_COMPUTER].some(({ name }) => `${name} `.startsWith(`${start} `));
const gone = [...new Set([...OF_A_BOX, ...OF_A_COMPUTER].map(([was]) => literal(was)))].filter((start) => !isNew(start) && !start.includes("--"));
const REPO = join(import.meta.dirname, "..");
const files = spawnSync("git", ["ls-files", "-z", "-co", "--exclude-standard"], { encoding: "utf8", cwd: REPO }).stdout.split("\0").filter((file) => file && !/^(packages\/common\/renamed\.ts|checks\/31-commands\.ts)$|\.(png|svg|lock|woff2)$/.test(file) && existsSync(join(REPO, file)));
const saying = (words: string[]) => files.flatMap((file) => readFileSync(join(REPO, file), "utf8").split("\n").flatMap((line, i) => (new RegExp(`\\berf(?:\\.ts)? (${words.join("|")})(?![\\w-])`).test(line) ? [`${file}:${i + 1}: ${line.trim().slice(0, 160)}`] : [])));
assert(saying(["claim-code"]).length > 5, "control: it finds what is there");
assert.deepEqual(saying(gone), [], "an old form is still named there");

// What is wrong, and what someone may have meant.
assert.equal(wrong(["poeple"]), "There is no erf poeple. Did you mean erf people?");
assert.equal(wrong(["zzz"]), "There is no erf zzz.");
assert.equal(wrong(["wifi", "ad", "Home"]), "There is no erf wifi ad. Did you mean erf wifi add?");
assert.equal(wrong(["folders", "remove", "Films", "--yse"]), "There is no --yse here. Did you mean --yes?");
assert.equal(wrong(["people", "--yes"]), "There is no --yes here.");
assert.equal(wrong(["people", "add"]), "What is missing: <name>");
assert.equal(wrong(["people", "add", ""]), "What is missing: <name>");
assert.equal(wrong(["people", "add", "Ann", "--role", "boss"]), "--role is one of admin, member, not boss");
assert.equal(wrong(["remote", "on", "vpn"]), "Not one of tailscale, wireguard: vpn");
assert.equal(wrong(["folders", "share", "Films", "--app", "jellyfin"]), "What is missing: --as <its folder>");
assert.match(wrong(["apps", "network", "photos", "--internet"])!, /^What is missing: --internet <sites>, which websites/);
assert.match(wrong(["apps", "network", "photos", "--internet", "--yes"])!, /^What is missing: --internet <sites>, which websites/);
assert.equal(wrong(["apps", "network", "photos", "--open", "home", "--open", "everyone"]), "--open is there more than once");
assert.equal(wrong(["name", "set", "Living", "room"]), "That is 1 too many: only <name> goes behind erf name set. A name with a space in it goes between quotes");
assert.equal(wrong(["status", "photos"]), "Nothing goes behind erf status: 1 too many");
assert.equal(wrong(["wifi", "add", "Home", "--password=hunter2"]), "There is no --password here.", "it may be a secret");
assert.equal(wrong(["--nope"]), "There is no erf --nope.");
assert.equal(wrong(["people", "add", "--", "-x"]), undefined, "a name that begins with a dash");
assert.equal(wrong(["--json", "wifi", "--yes", "remove", "Home"]), undefined, "options can be anywhere");

// Names as people type them: a phone makes another ' than a keyboard.
assert(isSame("Mum’s phone", "mum's phone") && isSame("Zoe\u0308", "Zoë") && !isSame("Mum", "Mums"));
const phones = ["Mum’s phone", "Mum's phone"].map((name, i) => ({ id: `${i}2345678-long`, name }));
assert.equal(findOne(phones.slice(0, 1), "Mum's phone", ({ name }) => name, "none").id, "02345678-long");
assert.throws(() => findOne(phones, "Mum's phone", ({ name }) => name, "none"), /There are 2/, "never just one of two");
const wifi = (...names: string[]) => ({ cable: true, connected: null, networks: names.map((name) => ({ name, known: false, secured: true, refused: false, signal: 3 })) });
assert.deepEqual([nameIn(wifi("Ann’s iPhone"), "Ann's iPhone"), nameIn(wifi("home"), "Home"), nameIn(wifi("Ann’s", "Ann‘s"), "Ann's")], ["Ann’s iPhone", "Home", "Ann's"]);

// Who reads it here is that person, or asked them already.
const words = Object.values(en).flatMap((one) => (typeof one === "string" ? [one] : Object.values(one))).filter((text) => /ask the person who set/i.test(text) && !text.includes("for the sheet"));
assert(words.length > 5, "control: it finds them");
for (const text of words) assert(!/the person who set|^$|  | $/.test(forAdmin(text.replaceAll("{box}", "Maple"))), forAdmin(text));

// What `erf status` says to do about each message.
const advice = Object.keys(NOTICE_NEEDS).flatMap((kind) => commandsFor({ kind, app: "photos", apps: ["photos"], action: "start" } as unknown as Notice));
for (const command of advice.filter((one) => one.startsWith("erf "))) assert.equal(wrong(command.split(" ").slice(1)), undefined, command);

// Options with a value.
const LOG = find(COMMANDS, ["apps", "log"]);
assert.deepEqual(parse(LOG, ["apps", "log", "photos", "--since", "2027-01-01", "--json"]).values, { since: "2027-01-01" });
assert.deepEqual(parse(LOG, ["apps", "log", "photos", "--since", "2027-01-01", "--json"]).flags, { json: true });
for (const argv of [["--since", "x", "apps", "log", "photos"], ["apps", "log", "--since", "x", "photos"]]) assert.equal(wrong(argv), undefined, "its value is not a word");
assert.match(wrong(["apps", "log", "photos", "--since"])!, /since/);

const ago = (when: string) => Math.round(Date.now() / 1000 - timeOf(when));
assert.deepEqual(["30s", "5m", "10 minutes ago", "1 hour ago", "2h", "3 days"].map(ago), [30, 300, 600, 3600, 7200, 259_200]);
for (const when of ["5 months ago", "5", "2h ours", "soon", "2027-02-31"]) assert.throws(() => timeOf(when), WrongUse, when);

// What is behind -- is for the app.
const SHELL = find(COMMANDS, ["apps", "shell"]);
const typed = ["apps", "shell", "photos", "--root", "--", "ls", "--json", "--", "-h"];
assert.deepEqual([parse(SHELL, typed).args, parse(SHELL, typed).flags, parse(SHELL, typed).behind], [["photos"], { root: true }, ["ls", "--json", "--", "-h"]]);
assert.equal(wrong(typed), undefined);
assert.equal(wrong(["apps", "shell", "photos", "--"]), "What is missing: <command>, after --");
assert.equal(wrong(["apps", "shell", "--", "ls"]), "What is missing: <app>");

// Which part of an app that is.
const part = (service: string, ...ports: string[]) => ({ Config: { Labels: { "com.docker.compose.service": service } }, HostConfig: { PortBindings: { "80/tcp": ports.map((HostPort) => ({ HostPort })) } } }) as unknown as Container;
const [web, database, other] = [part("web", "8080"), part("database"), part("other", "53")];
assert.equal(mainOf([database, web, other], 8080), web);
assert.equal(mainOf([database]), database);
assert.equal(mainOf([database, other]), undefined, "an app without a page");
assert.equal(mainOf([database, other], 8080), undefined, "its page is on the box's own network");

// Tab.
assert.deepEqual(complete(COMMANDS, "erf wi"), ["wifi"]);
assert.deepEqual(complete(COMMANDS, "erf wifi "), ["add", "remove"]);
assert.deepEqual(complete(COMMANDS, "erf people add Ann --role "), ["admin", "member"]);
assert.deepEqual(complete(COMMANDS, "erf wifi remove Home --y"), ["--yes"]);
assert.deepEqual(complete(COMMANDS, "erf apps --box p", {}), [], "an option that is not there");
assert.deepEqual(complete(ON_A_COMPUTER, "erf boxes deploy ", { box: ["home", "parents"] }), ["home", "parents"]);
assert.deepEqual(complete(ON_A_COMPUTER, "erf apps push --box p", { box: ["home", "parents"] }), ["parents"]);
assert.deepEqual(complete(COMMANDS, "erf dep"), [], "not what is only for our own programs");

// As it is started. Nothing here reaches a box.
for (const args of [[], ["--help"], ["help"], ["-h"]]) assert.deepEqual(erf(args), { code: 0, out: overview(COMMANDS), error: "" }, `erf ${args}`);
assert.deepEqual(JSON.parse(erf(["help", "--json"]).out), JSON.parse(JSON.stringify(asJson(COMMANDS))));
assert.deepEqual(JSON.parse(erf(["--json"]).out), JSON.parse(JSON.stringify(asJson(COMMANDS))));
assert.deepEqual(JSON.parse(erf(["wifi", "--help", "--json"]).out).commands.length, 3);
assert.equal(erf(["wifi", "add", "--help"]).out, erf(["help", "wifi", "add"]).out);
for (const args of [["poeple"], ["wifi", "ad", "x"], ["people", "add"], ["name", "--nope"], ["help", "poeple"]]) {
  const { code, out, error } = erf(args);
  assert.deepEqual([code, out], [2, ""], `erf ${args}`);
  assert(error.includes("There is no") || error.includes("Usage: erf people add <name>"), error);
}

// With a stand-in for the dashboard, which says what it was asked. Nothing is typed: `input` comes from a pipe.
const FAKE = `
process.getuid = () => 0;
const app = { name: "Photos", enabled: process.argv.includes("settings") || process.argv.includes("folders"), busy: null, failure: null, running: false, healthy: null };
const shelf = { ...app, name: "Shelf", enabled: true, waitsForDrives: [{ id: "ab12", name: "Arjan extra" }] };
const chosen = { now: null };
const input = { id: "KEY", name: "Key", kind: "secret", required: false, default: null, options: {}, isSet: true };
globalThis.fetch = async (url, { body } = {}) => {
  const path = new URL(url).pathname.slice(5);
  if (body) console.error("ASKED", path, body);
  if (body && path.endsWith("/folders")) chosen.now = JSON.parse(body).media;
  if (path === "folders") return Response.json([{ id: "k3f9", name: "Films", uses: [{ app: "photos", folder: "media", folderName: "Films and series", inside: null, can: "change" }] }]);
  if (path === "apps") return Response.json({ hostName: "maple", apps: { photos: app, shelf, frame: { ...shelf, name: "Frame", waitsForDrives: [] } } });
  if (path === "apps/shelf") return Response.json({ update: { version: "2.0-1", date: "2027-01-11", asks: [] } });
  return Response.json({ inputs: [input, { ...input, id: "SIZE", name: "Size" }], sharing: { folders: [{ path: "media", name: "Films and series", now: chosen.now }] } });
};
const { execute } = await import("@erf/common/commands.ts");
const { COMMANDS } = await import("@erf/box/erf.ts");
await execute(COMMANDS, process.argv.slice(1)).catch((error) => { console.error(error.message); process.exit(error.constructor.name === "WrongUse" ? 2 : 1); });
`;
const fake = (argv: string[], input = "") => {
  const { status, stdout, stderr } = spawnSync("bun", ["--no-install", "-e", FAKE, "--", ...argv], { encoding: "utf8", input, cwd: import.meta.dirname });
  return { code: status, out: stdout.trimEnd().split("\n").at(-1), all: stdout + stderr, error: stderr, asked: [...stderr.matchAll(/^ASKED (.*)$/gm)].map(([, asked]) => asked) };
};
// A variable that is not there sends an empty line: that must not take away a password.
for (const nothing of ["", "\n"]) {
  const { code, error, asked } = fake(["apps", "settings", "photos", "--set", "KEY"], nothing);
  assert.deepEqual([code, asked], [2, []], error);
  assert(error.includes("--clear"), error);
}
assert.deepEqual(fake(["apps", "settings", "photos", "--set", "KEY"], "abc\n").asked, ['apps/photos/inputs {"KEY":"abc"}']);
assert.deepEqual(fake(["apps", "settings", "photos", "--clear", "KEY"]).asked, ['apps/photos/inputs {"KEY":null}']);
assert.deepEqual([fake(["apps", "settings", "photos", "--set", "KEY", "--clear", "KEY"]).code, fake(["apps", "install", "photos", "--yes", "--inputs"]).code], [2, 2]);
assert.deepEqual(fake(["apps", "install", "photos", "--yes", "--inputs"], "KEY=abc\n").asked[0], 'apps/photos/install {"inputs":{"KEY":"abc"}}');
const asValue = fake(["apps", "settings", "photos", "--set", "KEY=hunter2"]);
assert(asValue.code === 2 && !asValue.error.includes("hunter2"), asValue.error);
const SET_ALL = ["apps", "settings", "photos", "--set-all"];
assert.deepEqual(fake(SET_ALL, "KEY=a=b\n\nSIZE=l\n").asked, ['apps/photos/inputs {"KEY":"a=b","SIZE":"l"}']);
for (const input of ["", "KEY\n", "KEY=\nSIZE=l\n"]) assert.deepEqual([fake(SET_ALL, input).code, fake(SET_ALL, input).asked], [2, []], JSON.stringify(input));
assert.deepEqual([fake(SET_ALL, "KEY=a\nNOPE=b\n").code, fake(SET_ALL, "KEY=a\nNOPE=b\n").asked], [1, []], "all or nothing");
assert.equal(fake(["folders", "share", "films/Kids", "--app", "photos", "--as", "media", "--read-only"]).out, "Photos can read Films/Kids, as its Films and series.");
assert.equal(fake(["folders", "share", "Films", "--app", "photos", "--as", "films and series"]).out, "Photos can read and change Films, as its Films and series.");
assert.equal(fake(["folders", "unshare", "films", "--app", "Photos", "--as", "media"]).out, "Photos doesn't use Films as its Films and series any more, and has its own again.");
assert(fake(["folders", "unshare", "Films", "--app", "photos", "--as", "other"]).error.includes("doesn't use Films as its other"));
// It starts by itself, so nobody has to, and it doesn't run after someone did.
const WAITS = "Shelf waits for the drive Arjan extra. Shelf starts by itself once it is back.";
for (const [argv, wanted] of [
  [["apps"], "Shelf  Waits for Arjan extra"],
  [["apps", "start", "shelf"], WAITS],
  [["apps", "restart", "shelf"], WAITS],
  // For who doesn't get to see drives.
  [["apps", "restart", "frame"], "Frame waits for a drive that is not there. Frame starts by itself once it is back."],
  [["apps", "shell", "shelf", "--", "ls"], WAITS],
  [["apps", "update", "shelf"], `Shelf is updated, to version 2.0. ${WAITS}`],
] as const) {
  const { all } = fake([...argv]);
  assert(all.includes(wanted), `erf ${argv.join(" ")}: ${all}`);
}

// What cosign says is only for when it says no.
const bin = mkdtempSync(join(tmpdir(), "erf-31-"));
const cosignSays = (words: string, status: number) => {
  writeFileSync(join(bin, "cosign"), `#!/bin/sh\necho "${words}" >&2\nexit ${status}\n`, { mode: 0o755 });
  const open = `import { openIndex } from "@erf/common/release.ts"; openIndex(JSON.stringify({ index: '{"serial":1}', bundle: {} }), 0, { workflow: "x", ref: "y" });`;
  return spawnSync(process.execPath, ["--no-install", "-e", open], { encoding: "utf8", cwd: import.meta.dirname, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } }).stderr;
};
const [yes, no] = [cosignSays("Verified OK", 0), cosignSays("no such key", 1)];
rmSync(bin, { recursive: true });
assert.equal(yes, "");
assert(no.includes("no such key"), no);

const { code, out, error } = erf(["people", "--json"]);
assert.deepEqual([code, out], [1, ""], "no dashboard here");
assert(!error.includes("Usage"), error);
console.log("ok: what erf makes of what someone types");
