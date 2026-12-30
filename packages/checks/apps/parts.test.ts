// An app of which one part stops working while its page still answers. Needs a box that checks/01 just was on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { onBox, putFile, until } from "../box.ts";
import { claims, visitor } from "../person.ts";
import { answers, CATALOG } from "./begin.ts";

setDefaultTimeout(300_000);
const PORT = 9996;
const BUSYBOX = await onBox("image busybox");
await onBox(`write_app ${CATALOG}/many ${PORT} ${BUSYBOX} x`);
const part = (more: string) => `    image: ${BUSYBOX}\n    stop_grace_period: 1s\n    ${more}`;
await putFile(`${CATALOG}/many/compose.yml`, `name: many
services:
  web:
${part(`command: [httpd, -f, -p, "${PORT}", -h, /etc]
    ports: ["${PORT}:${PORT}"]
    restart: unless-stopped
    depends_on: { once: { condition: service_completed_successfully } }`)}
  database:
${part(`command: [sh, -c, "touch /tmp/works; exec sleep infinity"]
    restart: unless-stopped
    healthcheck: { test: [CMD, test, -e, /tmp/works], interval: 2s, retries: 2 }`)}
  worker:
${part("command: [sleep, infinity]\n    restart: unless-stopped")}
  once:
${part('command: ["true"]')}
  debug:
${part('command: [sleep, infinity]\n    profiles: [debug]')}
  first:
${part('command: [sleep, "15"]')}`);
await onBox("settled; nix flake update erf --flake /etc/nixos 2> /dev/null; switch");
const ann = await claims("Ann");
await ann.installs("many");

const works = async (person = ann) => {
  const { healthy, failing } = (await person.seesBox()).apps.many!;
  return { healthy, failing };
};
const sees = (what: string, wanted: Awaited<ReturnType<typeof works>>, seconds = 30) => until(what, async () => Bun.deepEquals(await works(), wanted) || Promise.reject(new Error(JSON.stringify(await works()))), seconds);
const [FINE, BROKEN] = [{ healthy: true, failing: undefined }, { healthy: false, failing: ["database"] }];
const breaks = () => onBox("d many exec many-database-1 rm /tmp/works");
const mends = () => onBox("d many exec many-database-1 touch /tmp/works");
const FILE = "/run/erf-parts/failing.json";

test("parts that end by themselves and one without a health check are fine", async () => {
  await until("the first one ended", async () => (await onBox("d many inspect -f '{{.State.Status}}' many-first-1")) === "exited");
  await Bun.sleep(8000);
  await sees("it is healthy", FINE);
  expect(JSON.parse(await onBox(`cat ${FILE}`))).toMatchObject({ many: [] });
});

test("a part whose health check starts to fail is noticed, and its page still opens", async () => {
  await breaks();
  await sees("the database fails", BROKEN);
  await answers(PORT, "hostname");
  expect((await ann.seesBox()).notices).toContainEqual(expect.objectContaining({ kind: "app-down", app: "many", failing: ["database"] }));
});

test("a Member hears that a part doesn't work, not which", async () => {
  const { code } = await ann.confirms().then(() => ann.does("people/add", { name: "Ben" }));
  const ben = visitor();
  await ben.does("codes/use", { code, password: "correct horse battery", device: "phone" });
  expect(await works(ben)).toEqual({ healthy: false, failing: [] });
});

test("and it is healthy again after", async () => {
  await mends();
  await sees("it is healthy", FINE);
});

test("a part without a health check counts while it runs", async () => {
  await onBox("d many stop many-worker-1");
  await sees("the worker is gone", { healthy: false, failing: ["worker"] });
  await onBox("d many start many-worker-1");
  await sees("it is healthy", FINE);
});

test("one that is back at once is no news", async () => {
  await onBox("d many restart -t 0 many-worker-1 many-database-1");
  for (const end = Date.now() + 8000; Date.now() < end; await Bun.sleep(250)) expect(await works()).toEqual(FINE);
});

test("it is still noticed after its Docker started again", async () => {
  const docker = () => onBox("pgrep -u erf-many -x dockerd | head -n 1");
  const before = await docker();
  await onBox("pkill -KILL -u erf-many -x dockerd");
  await until("another Docker", async () => ![before, ""].includes(await docker()));
  await until("its database runs", () => onBox("d many exec many-database-1 true").then(() => true));
  await sees("it is healthy", FINE, 60);
  await breaks();
  await sees("the database fails", BROKEN);
});

test("when nothing is known of the parts, its page says how it is", async () => {
  await onBox("systemctl stop erf-parts");
  await sees("without the program", FINE, 10);
  await onBox(`[ ! -e ${FILE} ] && systemctl start erf-parts`);
  await sees("with it again", BROKEN);
  await onBox("systemctl kill -s KILL erf-parts");
  await sees("a crash takes the file along", FINE, 10);
  await sees("and it is back", BROKEN);
  await onBox(`systemctl kill -s STOP erf-parts; touch -d "10 minutes ago" ${FILE}`);
  await sees("a file that is old", FINE, 10);
  await onBox("systemctl kill -s CONT erf-parts; systemctl restart erf-parts");
  await sees("a new one", BROKEN);
});

test("an app can't write that file, nor can the dashboard", async () => {
  await onBox(`ls ${FILE}`);
  for (const user of ["erf-many", "erf"]) {
    expect(await onBox(`runuser -u ${user} -- sh -c 'echo x > ${FILE}' 2> /dev/null && echo yes || echo no`), user).toBe("no");
    expect(await onBox(`runuser -u ${user} -- sh -c 'touch /run/erf-parts/x' 2> /dev/null && echo yes || echo no`), user).toBe("no");
  }
});

test("a change to the app is not undone for a part that failed before it", async () => {
  await ann.does("apps/many/network", { egress: { internet: { mode: "listed", names: ["example.com"] } } });
  await until("it is done", async () => !(await ann.sees("apps/many")).network.isChanging);
  expect((await ann.app("many")).failure).toBeNull();
  expect(await works()).toEqual(BROKEN);
});
