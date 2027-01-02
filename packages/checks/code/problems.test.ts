// What the box can't do for an app, and how it says so; the dashboard asks the same as root. And what an app loses of shared
// folders, which decides whether it is stopped. No box.
import { expect, test } from "bun:test";
import { type Access, accessProblem, foldersAsNow, ingressProblem, type InputSpec, inputProblem, MOST, takenAway, variablesProblem } from "@erf/contract/request.ts";

/** Nothing of what someone entered may be in an answer. */
const SECRET = "zebra";

test("who can open it: not what the box can't close, and its page only as a whole", () => {
  const ports = { web: { type: "web" }, telemetry: { type: null }, names: { type: "dns" } };
  const why = (ingress: Parameters<typeof ingressProblem>[0], isMachine = false) => ingressProblem(ingress, { ports, isMachine });
  expect(why({ from: "lan", ports: { telemetry: "apps" } })).toBeNull();
  expect(why({ from: "apps" })).toBeNull();
  expect(why({ from: "lan", ports: { web: "apps" } })).toBe("the page of an app is as open as the app: say it in from");
  expect(why({ from: "lan", ports: { telemetry: "lan", names: "lan" } })).toBe("who asks an app for names is up to Names at home");
  expect(why({ from: "lan", ports: { telemetry: "lan", other: "apps" } })).toBe("the app has no port other");
  expect(why({ from: "lan", ports: { ["constructor" as string]: "apps" } })).toBe("the app has no port constructor");
  expect(ingressProblem({ from: "lan", ports: { web: "apps" } }, { isMachine: false }), "one of which nothing is known").toBe("the app has no port web");

  const machine = "the app is a virtual machine: it has an address of its own at home, which the box can't close";
  expect(why({ from: "apps" }, true)).toBe(machine);
  expect(why({ from: "lan", ports: { telemetry: "lan" } }, true)).toBe(machine);
  for (const from of ["lan", "private", "public"] as const) expect(why({ from }, true), from).toBeNull();
});

const input = (name: string, kind: InputSpec["kind"], more: Partial<InputSpec> = {}) => ({ name, kind, required: false, default: null, options: {}, ...more }) as InputSpec;
const ASKS = {
  PASSWORD: input("Password", "secret", { required: true }),
  KEY: input("Key", "secret"),
  LANGUAGES: input("Languages", "choices", { required: true, default: "eng nld", options: { eng: "English", nld: "Dutch", deu: "German" } }),
  SIZE: input("Size", "choice", { options: { s: "Small", l: "Large" } }),
  OPEN: input("Open", "yes-no"),
  NOTE: input("Note", "text"),
};

test("what the app asks for: all that it needs, and nothing that it can't use", () => {
  const why = (values: Parameters<typeof inputProblem>[1], had: string[] = []) => inputProblem(ASKS, values, (name) => had.includes(name));
  expect(why({ PASSWORD: SECRET, LANGUAGES: "deu nld", SIZE: "l", OPEN: "false", NOTE: "a b" })).toBeNull();
  expect(why({ PASSWORD: SECRET, OPEN: "true" })).toBeNull();
  expect(why({}), "nothing").toBe('the app needs "Password"');
  expect(why({ KEY: SECRET })).toBe('the app needs "Password"');
  expect(why({ KEY: SECRET }, ["PASSWORD"]), "it has that from before").toBeNull();
  expect(why({ PASSWORD: null }, ["PASSWORD"]), "taken away").toBe('the app needs "Password"');
  expect(why({ KEY: null, LANGUAGES: null }, ["PASSWORD", "KEY"]), "back to what it came with").toBeNull();
  for (const name of ["OTHER", "constructor"]) expect(why({ PASSWORD: SECRET, [name]: SECRET }), name).toBe("the app does not ask for that");
  for (const [name, value, called] of [["LANGUAGES", "eng fra", "Languages"], ["LANGUAGES", "eng eng", "Languages"], ["SIZE", "s l", "Size"], ["SIZE", "constructor", "Size"], ["OPEN", "maybe", "Open"], ["NOTE", "a\nb", "Note"]] as const)
    expect(why({ PASSWORD: SECRET, [name]: value }), value).toBe(`the app can't use what you entered for "${called}"`);
  for (const value of [`${SECRET} `, ` ${SECRET}`]) expect(why({ PASSWORD: value })).toBe('the app can\'t use what you entered for "Password": there is a space at its start or end');
});

test("its variables: of a part that it has, with a value, and not too many", () => {
  const why = (variables: Parameters<typeof variablesProblem>[1], before = {}, parts = ["web", "db"]) => variablesProblem(parts, variables, before);
  expect(why({ "web/A": { value: SECRET }, "db/B": { value: "", secret: false }, "gone/C": null })).toBeNull();
  expect(why({ "gone/KEY": { value: SECRET } })).toBe('the app has no part "gone". Its parts are web, db');
  expect(why({ "web/KEY": { value: SECRET } }, {}, [])).toBe('the app has no part "web". The box can\'t tell which it has');
  for (const secret of [undefined, true]) expect(why({ "web/KEY": { value: "", secret } })).toBe("KEY is secret, so it needs a value");
  for (const value of [` ${SECRET}`, `${SECRET} `]) expect(why({ "web/KEY": { value } })).toBe("the value of KEY has a space at its start or end");

  const TOO_MUCH = `an app can have ${MOST} variables, and together they can't be longer than 60 kB`;
  const before = Object.fromEntries(Array.from({ length: MOST }, (_, n) => [`web/A${n}`, "x"]));
  expect(why({ "web/A0": { value: "y", secret: false } }, before), "another value").toBeNull();
  expect(why({ "web/B": { value: "y" } }, before), "one more").toBe(TOO_MUCH);
  expect(why({ "web/B": { value: "y" }, "web/A0": null }, before), "one in the place of another").toBeNull();
  const big = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, n) => [`web/A${n}`, { value: "é".repeat(1000), secret: false }]));
  expect(why(big(29))).toBeNull();
  expect(why(big(30)), "in bytes, not in letters").toBe(TOO_MUCH);
});

// --- shared folders ---

const SHARED = { k3f9: { name: "Films" }, ab12: { name: "Photos" } };
const films = (can: Access["can"] = "read", use = "k3f9"): Access => ({ use, can });

test("a shared folder: one that is there, for a folder of the app, and never two in one place", () => {
  const why = (chosen: Record<string, Access | null>, now = {}, own: string[] | null = ["films", "config", "media"], many = ["media"]) => accessProblem(chosen, now, own, SHARED, many);
  expect(why({ films: films("change"), "media/Old films": films() })).toBeNull();
  expect(why({ films: null, other: null }), "taking away is always right").toBeNull();
  expect(why({ other: films() })).toBe('the app has no folder "other"');
  expect(why({ other: films() }, {}, null), "its folders are not known").toBeNull();
  for (const use of ["nothere", "constructor"]) expect(why({ films: films("read", use) }), use).toBe("that shared folder is not there");
  expect(why({ "films/in": films() }, { films: films() })).toBe('"films" already uses a shared folder, and one of the two is inside the other');
  expect(why({ films: films() }, { "films/in": films() })).toBe('"films/in" already uses a shared folder, and one of the two is inside the other');
  expect(why({ films: films(), "films/in": null }, { "films/in": films() }), "in the place of the other").toBeNull();
  expect(why({ "media/a/b": films() })).toBe('a shared folder can only be right inside "media"');
  expect(why({ "media/a": films() }, {}, null, ["media", "more"]), "one of two that take any number").toBeNull();
  expect(why({ "media/old": films() }, { config: films("read", "ab12"), "media/Old": films() })).toBe('there is a "media/Old" already');
  const both = '"media" can be one shared folder as a whole, or have some in it by name, but not both';
  expect(why({ media: films(), "media/Old films": films() })).toBe(both);
  expect(why({ "media/Old films": films() }, { media: films() })).toBe(both);
});

test("what an app loses: less of a folder counts, more of it does not", () => {
  const change = films("change");
  const lost: [what: string, had: object, has: object, gone: Access[]][] = [
    ["nothing", { x: change }, { x: change }, []],
    ["all of it", { x: change }, {}, [change]],
    ["only reading from now on", { x: change }, { x: films() }, [change]],
    ["also changing", { x: films() }, { x: change }, []],
    ["a part of it", { x: films() }, { x: films("read", "k3f9/Kids") }, [films()]],
    ["all of it, where it had a part", { x: films("read", "k3f9/Kids") }, { x: films() }, []],
    ["another with a name that begins the same", { x: films("read", "k3f9/Kid") }, { x: films("read", "k3f9/Kids") }, [films("read", "k3f9/Kid")]],
    ["another one", { x: films() }, { x: films("read", "ab12") }, [films()]],
    ["the same at another place in the app", { x: films() }, { y: films() }, [films()]],
    ["one of two", { x: films(), y: change }, { x: films() }, [change]],
    ["what someone wrote by hand and gives nothing", { x: "k3f9", y: null, z: { use: "k3f9", can: "all" } }, {}, []],
    ["the same, in the place of what it had", { x: films() }, { x: "k3f9" }, [films()]],
    ["a name that every object has", { constructor: films() }, {}, [films()]],
  ];
  for (const [what, had, has, gone] of lost) expect(takenAway({ ...had }, { ...has }), what).toEqual(gone);
});

test("settings from a backup of this box: the shared folders of now, and no more access than now", () => {
  const kids = films("read", "k3f9/Kids");
  const old = { apps: { a: { enabled: true, folders: { x: films("change"), y: films("change") } }, b: { enabled: true, folders: { x: films("change") } } }, folders: { k3f9: { name: "Films" }, gone: {} } };
  const now = { apps: { a: { enabled: true, folders: { x: kids } }, b: { enabled: false, folders: { x: films("change") } } }, folders: { k3f9: { name: "Films" }, made: {} } };
  const { state, leftOut } = foldersAsNow(old, now);
  expect(state).toEqual({ apps: { a: { enabled: true, folders: { x: kids } }, b: { enabled: true } }, folders: now.folders } as unknown as typeof state);
  expect(leftOut).toEqual(["a: Films", "a: Films", "b: Films"]);
});
