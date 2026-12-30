// An app without a page: the box goes by its health checks, from its install to a restore that doesn't work. Needs a box that
// checks/01 just was on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { onBox, putFile, restart, until } from "../box.ts";
import { claims } from "../person.ts";
import { choosesPlace } from "../stories/place.ts";
import { answers, CATALOG } from "./begin.ts";

setDefaultTimeout(400_000);
const PORT = 9971;
const BUSYBOX = await onBox("image busybox");
const app = async (id: string, port: number, settings: string, more: string, command: string) => {
  await putFile(`${CATALOG}/${id}/app.toml`, `manifestVersion = 2\nversion = "1.0-1"\nuid = ${40_000 + port}\nname = "${id}"\nstartTimeout = 60\n${settings}`);
  await putFile(`${CATALOG}/${id}/compose.yml`, `name: ${id}
services:
  web:
    image: ${BUSYBOX}
    restart: unless-stopped
    stop_grace_period: 1s
    ports: ["${port}:${port}${settings.includes("udp") ? "/udp" : ""}"]
    command: ["sh", "-c", "${command}"]
${more}`);
};
await app("engine", PORT, `ports.api = { port = ${PORT}, type = "api", name = "For programs" }`, `    volumes: ["./data:/data"]
    healthcheck: { test: ["CMD", "grep", "-q", "good", "/data/state"], interval: 2s, retries: 2 }`, `[ -e /data/state ] || echo good > /data/state; exec httpd -f -p ${PORT} -h /data`);
await app("asker", 9972, "ports.web.port = 9972\negress.apps.engine = {}", "", "exec httpd -f -p 9972 -h /etc");
await app("crasher", 9973, 'ports.game = { port = 9973, protocol = "udp", name = "The game" }', "", "sleep 2; exit 1");
await onBox("settled; nix flake update erf --flake /etc/nixos 2> /dev/null; switch");
const ann = await claims("Ann");

const engine = async () => (await ann.seesBox()).apps.engine!;
const isHealthy = (wanted: boolean) => until(`healthy is ${wanted}`, async () => (await engine()).healthy === wanted, 90);
const says = () => onBox(`curl -s localhost:${PORT}/state`);
const write = (state: string) => onBox(`d engine exec engine-web-1 sh -c 'echo ${state} > /data/state'`);

test("Ann installs it, and sees its address instead of a page", async () => {
  await ann.installs("engine");
  const { port, url, ports } = await engine();
  expect({ port, url, ports }).toEqual({ port: undefined, url: undefined, ports: [{ name: "For programs", port: PORT, type: "api" }] });
  await isHealthy(true);
  await answers(PORT, "state");
});

test("another app finds it by its name, at its port and not at that of a page", async () => {
  await ann.installs("asker");
  expect(await onBox(`in_app asker wget -T 5 -qO- http://engine:${PORT}/state`)).toBe("good");
  expect(await onBox("in_app asker wget -T 5 -qO- http://engine/state 2> /dev/null || echo no")).toBe("no");
  expect((await ann.sees("apps/engine")).network.forApps).toEqual([`http://engine:${PORT}`]);
  expect((await ann.sees("apps/asker")).network.forApps).toBeUndefined();
});

test("it is not healthy while its health check fails", async () => {
  await write("bad");
  await isHealthy(false);
  expect((await engine()).failing).toEqual(["web"]);
  await write("good");
  await isHealthy(true);
});

test("one that crashes right after its start is not installed", async () => {
  await ann.does("apps/crasher/install");
  expect((await ann.app("crasher")).failure).toMatchObject({ reverted: true, reason: "the app keeps crashing" });
});

test("Ann restarts it, stops it and starts it", async () => {
  for (const action of ["restart", "stop", "start"]) {
    await ann.does(`apps/engine/${action}`);
    const { failure, running } = await ann.app("engine");
    expect({ failure, running }, action).toEqual({ failure: null, running: action !== "stop" });
  }
  await isHealthy(true);
  await answers(PORT, "state");
});

test("Ann restarts the box, and it is back", async () => {
  await restart();
  await isHealthy(true);
  await answers(PORT, "state");
});

const backsUp = async () => {
  await onBox("settled");
  await until("no backup runs", async () => !(await ann.seesBackups()).running);
  const before = (await ann.seesBackups()).apps.engine!.backups.length;
  await ann.does("backups");
  return until("there is a new one", async () => {
    const { running, apps } = await ann.seesBackups();
    return !running && apps.engine!.backups.length > before && apps.engine!.backups[0]!;
  });
};
const restores = async ({ place, id }: { place: string; id: string }) => {
  await ann.confirms();
  await ann.does("backups/apps/engine/restore", { place, backup: id });
  return until("the restore is over", async () => {
    const { restore } = (await ann.seesBackups()).apps.engine!;
    return ["done", "failed"].includes(restore!.state) && restore!;
  }, 300);
};

test("Ann gets back what it had from a backup", async () => {
  await choosesPlace(ann);
  await write("good 1");
  const backup = await backsUp();
  await write("good 2");
  expect((await restores(backup)).state).toBe("done");
  expect(await says()).toBe("good 1");
  await isHealthy(true);
});

test("a backup with which it doesn't work is undone", async () => {
  await write("bad");
  const backup = await backsUp();
  await write("good 3");
  await onBox("impatient");
  expect(await restores(backup)).toMatchObject({ state: "failed", warning: { code: "app-down" } });
  await onBox("patient");
  await until("it has its data again", async () => (await says()) === "good 3");
  await isHealthy(true);
});

test("Ann removes it", async () => {
  await ann.does("apps/engine/remove");
  expect((await ann.app("engine")).failure).toBeNull();
  expect(await onBox(`curl -s -m 3 localhost:${PORT}/state || echo no`)).toBe("no");
});
