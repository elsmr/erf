// The images of apps: from a registry that is busy, drops the connection, wants a sign-in or doesn't have them, and those that
// are gone from the box.
// Needs a box that checks/01 just was on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { onBox, putFile, restart, until } from "../box.ts";
import { claims } from "../person.ts";
import { agrees, answers, asDashboard, asks, CATALOG, ends, head } from "./begin.ts";

setDefaultTimeout(300_000);
const PORTS = { plain: 9991, busy: 9992, private: 9996 };
const SIGN_IN = "/var/lib/erf/secrets/private";
const LOGIN = 'login = { registry = "localhost:5998", username = "erf", secret = "private" }';

// Answers the first <tries> with <status>. Docker makes one try of several requests at once.
await putFile("/tmp/registry.ts", `const [status, tries] = process.argv.slice(2).map(Number);
const seen = { tries: 0, last: 0 };
Bun.serve({ hostname: "127.0.0.1", port: 5998, fetch(request) {
  if (Date.now() - seen.last > 1000) seen.tries++;
  seen.last = Date.now();
  console.log("try " + seen.tries);
  return seen.tries > tries ? Response.redirect("http://localhost:5999" + new URL(request.url).pathname, 307) : new Response(null, { status });
} });`);
// Drops the connection halfway through the layer, the first <times> that someone asks for it, and is away for a moment then.
await putFile("/tmp/dropping.ts", `import { createServer } from "node:net";
const seen = { times: 0 };
const server = createServer((socket) => {
  socket.on("error", () => {});
  socket.on("data", async (asked) => {
    // Docker tries TLS first.
    if (!String(asked).includes("HTTP/1.1")) return socket.end("HTTP/1.1 400 x\\r\\n\\r\\n");
    const [method, path] = String(asked).split(" ");
    const headers = { accept: /^accept: (.*)$/im.exec(String(asked))?.[1].trim() ?? "*/*" };
    const answer = await fetch("http://localhost:5999" + path, { method, headers });
    const body = Buffer.from(await answer.arrayBuffer());
    const size = answer.headers.get("content-length") ?? body.length;
    socket.write(["HTTP/1.1 " + answer.status, "content-type: " + answer.headers.get("content-type"), "content-length: " + size, "", ""].join("\\r\\n"));
    if (body.length < 100_000) return socket.write(body);
    console.log("try " + ++seen.times);
    if (seen.times > Number(process.argv[2])) return socket.write(body);
    socket.write(body.subarray(0, body.length / 2), () => setTimeout(() => {
      server.close();
      socket.resetAndDestroy();
      setTimeout(listen, 8000);
    }, 500));
  });
});
const listen = () => server.listen(5998, "127.0.0.1");
listen();`);
await onBox(`image=$(image busybox) digest=\${image#*@}; serve() { echo "exec httpd -f -p $1 -h /etc"; }
  write_app ${CATALOG}/plain ${PORTS.plain} $image "$(serve ${PORTS.plain})"
  write_app ${CATALOG}/busy ${PORTS.busy} localhost:5998/check/busybox@$digest "$(serve ${PORTS.busy})"
  write_app ${CATALOG}/private ${PORTS.private} localhost:5998/erf/private@$digest "$(serve ${PORTS.private})" '${LOGIN}'
  sed -i -E "s/sha256:[0-9a-f]{64}/sha256:$(printf '0%.0s' $(seq 64))/" ${CATALOG}/jackett/compose.yml
  nix flake update erf --flake /etc/nixos; switch`);
const ann = await claims("Ann");

const listens = `listens() { [ -n "$(ss -Hltn sport = 5998)" ]; }; until_true listens`;
const serves = (command: string) =>
  onBox(`systemctl stop check-registry 2> /dev/null || true
    systemd-run -q --collect --unit=check-registry $(sed -n 's/^ExecStart=\\([^ ]*\\).*/\\1/p' /etc/systemd/system/erf-dashboard.service) ${command}
    ${listens}`);
const registry = (status: number, tries: number) => serves(`/tmp/registry.ts ${status} ${tries}`);
const dropping = (times: number) => serves(`/tmp/dropping.ts ${times}`);
const tries = async () =>
  (await onBox(`journalctl --sync; journalctl -o cat "_SYSTEMD_INVOCATION_ID=$(systemctl show -P InvocationID check-registry)" | grep -x "try [0-9]*" | sort -u || true`)).split("\n");
/** Of the last change to it, for the admin. */
const logOf = (app: string) => onBox(`jq -rs 'map(select(.app == "${app}")) | max_by(.time).log' /var/lib/erf/apply/*.json`);

test("an image that does not exist: that fails at once", async () => {
  await registry(404, 99);
  await ann.does("apps/busy/install");
  expect((await ann.app("busy", 15)).failure).toMatchObject({ reverted: true });
  expect(await tries()).toEqual(["try 1"]);
});

test("a registry that is busy twice: the box tries again until it works", async () => {
  await registry(429, 2);
  await ann.installs("busy");
  await answers(PORTS.busy, "hostname");
  expect(await tries(), "control").toContain("try 3");
  await ann.does("apps/busy/remove");
  expect((await ann.app("busy")).failure).toBeNull();
});

test("a registry that stays busy: a change to another app does not wait for the next try", async () => {
  await registry(429, 99);
  await ann.does("apps/busy/install");
  await until("it tries again", async () => (await tries()).includes("try 2"), 30);
  await ann.does("apps/plain/install");
  expect((await ann.app("busy", 5)).failure).toMatchObject({ reverted: true, reason: expect.stringContaining("try again later") });
  expect((await ann.app("plain", 120)).failure).toBeNull();
  await answers(PORTS.plain, "hostname");
});

test("a connection that drops, and a registry that is away after that: the box tries again until it works", async () => {
  await dropping(1);
  await ann.installs("busy");
  await answers(PORTS.busy, "hostname");
  expect(await tries()).toEqual(["try 1", "try 2"]);
  expect(await onBox("journalctl -u erf-apply -o cat --no-pager"), "control: it was away").toContain("connection refused");
  await ann.does("apps/busy/remove");
  expect((await ann.app("busy")).failure).toBeNull();
});

test("a connection that keeps dropping: a change to another app does not wait for the next try", async () => {
  await dropping(99);
  await ann.does("apps/busy/install");
  await until("it tries again", async () => (await tries()).includes("try 2"), 60);
  await ann.does("apps/plain/remove");
  expect((await ann.app("busy", 5)).failure).toMatchObject({ reverted: true, reason: "couldn't download the app" });
  expect((await ann.app("plain")).failure).toBeNull();
  await ann.installs("plain");
});

test("an image that is gone from the internet: noticed before anything changes", async () => {
  const before = await head();
  await ann.does("apps/jackett/install");
  expect((await ann.app("jackett")).failure).toMatchObject({ reverted: true, reason: "couldn't download the app" });
  expect(await head()).toBe(before);
  expect(await logOf("jackett")).toMatch(/not found|manifest/i);
  await agrees();
});

test("an image behind a sign-in: without one, and with a wrong one", async () => {
  await putFile("/tmp/registry/config.yml", `version: 0.1
storage: { filesystem: { rootdirectory: /tmp/registry/data } }
http: { addr: "127.0.0.1:5998" }
auth: { htpasswd: { realm: erf, path: /tmp/registry/htpasswd } }`);
  await onBox(`systemctl stop check-registry
    $(nix build --no-link --print-out-paths nixpkgs#apacheHttpd^out)/bin/htpasswd -nbB erf right > /tmp/registry/htpasswd
    systemd-run -q --collect --unit=check-registry $(nix build --no-link --print-out-paths nixpkgs#distribution)/bin/registry serve /tmp/registry/config.yml
    ${listens}
    $(nix build --no-link --print-out-paths nixpkgs#skopeo.out)/bin/skopeo --insecure-policy copy -q --all --src-tls-verify=false --dest-tls-verify=false \
      --dest-creds erf:right docker://$(image busybox) docker://localhost:5998/erf/private:1`);
  const before = await head();
  const failure = async () => {
    await ann.does("apps/private/install");
    // At once: no later try would help.
    return (await ann.app("private", 15)).failure;
  };
  expect(await failure()).toMatchObject({ reverted: true, reason: expect.stringMatching(/^this app needs a sign-in/) });
  await onBox(`echo wrong > ${SIGN_IN}`);
  expect(await failure()).toMatchObject({ reverted: true, reason: expect.stringMatching(/^the sign-in to download this app no longer works/) });
  expect(await head()).toBe(before);
});

test("with the right one it is installed, and the sign-in stays with root", async () => {
  const owners = await onBox(`echo right > ${SIGN_IN}; ${asks("private", '{"app":"private","enabled":true}')}
    until owners=$(stat -c %U:%G:%a /run/erf/auth-${40_000 + PORTS.private}{,/config.json} 2> /dev/null) && [[ $owners != *root:root* ]]; do :; done
    echo "$owners"`);
  expect((await ends("private")).state).toBe("applied");
  // In a directory of its own the app could put a link where root goes next.
  expect(owners.split("\n")).toEqual(["root:erf-private:750", "root:erf-private:640"]);
  await expect(asDashboard(`cat ${SIGN_IN}`)).rejects.toThrow("Permission denied");
  expect(await onBox("ls /run/erf"), "left behind").not.toContain("auth-");
  await agrees();
});

const LOSE = "d plain rm -f plain-web-1 > /dev/null; d plain image prune -af > /dev/null";
const isBack = () => until("plain has its image again", () => answers(PORTS.plain, "hostname").then(() => true), 300);

test("an image that is gone from the box, as after booting an older system: downloaded without anyone asking", async () => {
  await onBox(LOSE);
  await expect(answers(PORTS.plain, "hostname"), "control").rejects.toThrow(/Failed to connect|Connection reset/);
  await onBox("systemctl start erf-apply");
  await isBack();
});

test("the same when the box starts, after a power cut that damaged what Nix remembers", async () => {
  await onBox(`${LOSE}; ls /root/.cache/nix/*.sqlite
    for file in /root/.cache/nix/*.sqlite; do head -c 16384 /dev/urandom > $file; done; rm -f /root/.cache/nix/*-wal /root/.cache/nix/*-shm; sync`);
  await restart();
  await isBack();
  // Which takes Nix.
  await ann.does("apps/plain/remove");
  expect((await ann.app("plain")).failure).toBeNull();
  await agrees();
});
