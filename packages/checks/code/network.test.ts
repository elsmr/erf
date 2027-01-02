// Who can open an app after each change of that, and what the history says of it. No box: that the firewall does the same is in
// stories/apart.test.ts.
import { expect, test } from "bun:test";
import { reachChanged } from "@erf/common/changes.ts";
import { type AppNetwork, closedAgain, type Exposure, isAway, type NetworkChange, networkAfter, opennessOf, openTo, type PortExposure, publicName, withoutPublic, withPorts } from "@erf/contract/request.ts";

const NOTHING: AppNetwork["egress"] = { internet: { mode: "none", names: [] }, lan: { mode: "none", devices: [] }, apps: [] };
/** As the app came: its page for home, two other ports only for other apps. */
const STANDARD: AppNetwork = { ingress: { from: "lan", ports: { telemetry: "apps", voice: "apps" } }, egress: NOTHING };
const after = (now: AppNetwork, change: NetworkChange) => networkAfter(now, STANDARD, change);
const seen = ({ ingress }: AppNetwork) => [ingress.from, openTo(ingress, "telemetry"), openTo(ingress, "voice")];

test("one port is opened and closed, and stays as it is when the app itself changes", () => {
  const steps: [ingress: NetworkChange["ingress"], page: Exposure, telemetry: PortExposure, voice: PortExposure][] = [
    [{ from: "lan", ports: { telemetry: "lan", voice: "lan" } }, "lan", "lan", "lan"],
    [{ from: "lan", ports: { telemetry: "apps", voice: "apps" } }, "lan", "apps", "apps"],
    [{ from: "private" }, "private", "apps", "apps"],
    [{ from: "private", ports: { telemetry: "private", voice: "apps" } }, "private", "private", "apps"],
    // Closed away from home: all of it.
    [{ from: "lan" }, "lan", "lan", "apps"],
    [{ from: "apps" }, "apps", "lan", "apps"],
    [null, "lan", "apps", "apps"],
  ];
  steps.reduce((now, [ingress, ...expected]) => {
    const next = after(now, { ingress });
    expect(seen(next), JSON.stringify(ingress)).toEqual(expected);
    return next;
  }, STANDARD);
});

test("what a change doesn't say of ports stays, but nothing stays open away from home", () => {
  type Ingress = AppNetwork["ingress"];
  const had: Partial<Ingress> = { ports: { a: "private", b: "apps", c: "lan" } };
  const then = (now: Partial<Ingress> | null | undefined, ingress: Ingress) => withPorts(now, ingress);
  for (const from of ["apps", "lan"] as const) expect(then(had, { from }), from).toEqual({ from, ports: { a: "lan", b: "apps", c: "lan" } });
  for (const from of ["private", "public"] as const) expect(then(had, { from }), from).toEqual({ from, ports: had.ports! });
  expect(then(had, { from: "lan", ports: { b: "lan" } }), "what it does say counts as a whole").toEqual({ from: "lan", ports: { b: "lan" } });
  for (const now of [undefined, null, {}, { ports: "all" as never }]) expect(then(now, { from: "lan" }), JSON.stringify(now)).toEqual({ from: "lan" });
});

test("a change is only of what it names; null is as the app came", () => {
  const chosen: AppNetwork = { ingress: { from: "private" }, egress: { internet: { mode: "open", names: [] }, lan: { mode: "all", devices: [] }, apps: ["jackett"] } };
  expect(after(chosen, {})).toEqual(chosen);
  expect(after(chosen, { egress: { lan: null } })).toEqual({ ...chosen, egress: { ...chosen.egress, lan: NOTHING.lan } });
  expect(after(chosen, { egress: { internet: null, apps: [] } })).toEqual({ ...chosen, egress: { ...chosen.egress, internet: NOTHING.internet, apps: [] } });
  expect(after(chosen, { ingress: null, egress: { internet: null, lan: null, apps: null } })).toEqual(STANDARD);
});

test("how open it is, as people see it", () => {
  for (const from of ["apps", "lan", "private", "public"] as const) expect(opennessOf({ from })).toBe(from);
  expect(opennessOf({ from: "public", whole: true })).toBe("whole");
  expect(opennessOf({ from: "lan", whole: true }), "left from before").toBe("lan");
  expect([openTo({ from: "public" }, "voice"), openTo({ from: "private" }, "voice")], "only a page is for everyone").toEqual(["private", "private"]);
  expect([isAway({ from: "apps" }), isAway({ from: "lan", ports: { voice: "apps" } })]).toEqual([false, false]);
  expect([isAway({ from: "private" }), isAway({ from: "public" }), isAway({ from: "apps", ports: { voice: "private" } })]).toEqual([true, true, true]);
});

test("where it is for everyone: one level below the domain", () => {
  expect(publicName("immich", { domain: "lab.example.com", zone: "example.com" })).toBe("immich-lab.example.com");
  expect(publicName("immich", { domain: "my.lab.example.com", zone: "example.com" })).toBe("immich-my-lab.example.com");
  expect(publicName("immich", { domain: "example.com", zone: "example.com" })).toBe("immich-public.example.com");
});

test("without an address nothing stays open to everyone, and a port that someone closed stays closed", () => {
  const ports = { telemetry: "apps" };
  expect([closedAgain({}), closedAgain({ ports })]).toEqual([null, { ports }] as unknown as ReturnType<typeof closedAgain>[]);
  const egress = { apps: [] };
  const apps: Record<string, object> = {
    open: { enabled: true, ingress: { from: "public", name: "open-lab.example.com", whole: true }, egress },
    half: { enabled: true, ingress: { from: "public", ports } },
    away: { enabled: true, ingress: { from: "private", ports } },
    none: { enabled: false },
  };
  expect(withoutPublic(apps)).toEqual({ open: { enabled: true, egress }, half: { enabled: true, ingress: { ports } }, away: apps.away!, none: apps.none! });
});

test("the history says what opened or closed, and what the app reaches more or less", () => {
  const says = (before: AppNetwork, change: NetworkChange) =>
    reachChanged(before, after(before, change), (app) => app.toUpperCase(), (port) => ({ telemetry: "What apps send", voice: "Voice" })[port] ?? port);
  expect(says(STANDARD, { ingress: { from: "lan", ports: { telemetry: "lan", voice: "lan" } } })).toEqual({ ports: [{ name: "What apps send", from: "lan" }, { name: "Voice", from: "lan" }] });
  expect(says(STANDARD, { ingress: { from: "private" } }), "the ports stay").toEqual({ from: "private" });
  expect(says(STANDARD, { ingress: { from: "lan", ports: {} } }), "as the page from now on").toEqual({ ports: [{ name: "What apps send", from: "lan" }, { name: "Voice", from: "lan" }] });
  expect(says({ ...STANDARD, ingress: { from: "public" } }, { ingress: { from: "public", whole: true } })).toEqual({ from: "whole" });
  expect(says(STANDARD, { ingress: null, egress: { apps: [] } }), "nothing").toEqual({});

  const tv = { id: "192.168.1.20", name: "TV" };
  const listed = after(STANDARD, { egress: { internet: { mode: "listed", names: ["example.com"] }, lan: { mode: "listed", devices: [tv, { id: "192.168.1.21", name: "" }] }, apps: ["jackett"] } });
  const places = [{ to: "internet", id: "example.com", name: "example.com" }, { to: "lan", ...tv }, { to: "lan", id: "192.168.1.21", name: "192.168.1.21" }, { to: "app", id: "jackett", name: "JACKETT" }];
  expect(says(STANDARD, { egress: listed.egress }) as object).toEqual({ more: places });
  expect(says(listed, { egress: { internet: null, lan: null, apps: null } }) as object).toEqual({ less: places });
  expect(says(listed, { egress: { internet: { mode: "open", names: [] }, lan: { mode: "all", devices: [] } } }) as object, "all of it is not less than one").toEqual({ more: [{ to: "internet", id: "*", name: "" }, { to: "lan", id: "*", name: "" }] });
});
