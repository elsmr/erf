// `erf apps shell`: in a part with a shell, one without, and one that crashes. Needs a box that checks/01 just was on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { onBox, putFile, until } from "../box.ts";
import { claims } from "../person.ts";
import { CATALOG } from "./begin.ts";

setDefaultTimeout(300_000);
const PORT = 9951;
const BUSYBOX = await onBox("image busybox");
/** Nothing in it but what it runs. */
const BARE = `localhost:5999/check/bare@${await onBox(`dir=$(mktemp -d); cd $dir; mkdir -p root/bin; arch=$([ $(uname -m) = x86_64 ] && echo amd64 || echo arm64)
  cp $(nix build --no-link --print-out-paths nixpkgs#pkgsStatic.busybox)/bin/busybox root/bin/sleep
  tar -C root --owner=0 --group=0 -cf layer.tar bin
  echo '{"architecture":"'$arch'","os":"linux","config":{},"rootfs":{"type":"layers","diff_ids":["sha256:'$(sha256sum < layer.tar | cut -d' ' -f1)'"]}}' > config.json
  echo '[{"Config":"config.json","RepoTags":["bare:1"],"Layers":["layer.tar"]}]' > manifest.json; tar -cf bare.tar manifest.json config.json layer.tar
  skopeo=$(nix build --no-link --print-out-paths nixpkgs#skopeo.out)/bin/skopeo
  $skopeo --insecure-policy copy -q --dest-tls-verify=false docker-archive:bare.tar docker://localhost:5999/check/bare:1 >&2
  $skopeo inspect --raw --tls-verify=false docker://localhost:5999/check/bare:1 | sha256sum | sed 's/^/sha256:/; s/ .*//'`)}`;

const part = (image: string, more: string) => `    image: ${image}\n    stop_grace_period: 1s\n    restart: unless-stopped\n    ${more}`;
await putFile(`${CATALOG}/rooms/app.toml`, `manifestVersion = 2\nversion = "1.0-1"\nuid = ${40_000 + PORT}\nname = "Rooms"\nports.web.port = ${PORT}\nstartTimeout = 60\nsecrets.KEY = "\${password:16}"`);
await putFile(`${CATALOG}/rooms/compose.yml`, `name: rooms
services:
  web:
${part(BUSYBOX, `command: [httpd, -f, -p, "${PORT}", -h, /etc]
    ports: ["${PORT}:${PORT}"]
    volumes: ["./data:/data"]`)}
  bare:
${part(BARE, `command: [/bin/sleep, infinity]
    user: "1000:1000"
    environment: { KEY: "\${KEY}", TEXT: "two  words $$HOME" }
    volumes: ["./notes:/notes", { type: tmpfs, target: /scratch }]`)}
  broken:
${part(BUSYBOX, `command: [sh, -c, "[ ! -e /state/stop ] || exit 1; exec sleep infinity"]
    environment: { TEXT: here }
    volumes: ["./state:/state"]`)}`);
await onBox("settled; nix flake update erf --flake /etc/nixos 2> /dev/null; switch");
const ann = await claims("Ann");
await ann.installs("rooms");

/** What it prints and ends with, without a terminal. */
async function shell(behind: string, input = "") {
  const [code, out, error] = (await onBox(`code=0; printf '${input}' | erf apps shell ${behind} > /tmp/out 2> /tmp/error || code=$?
    echo $code; base64 -w0 /tmp/out; echo; base64 -w0 /tmp/error`)).split("\n");
  const text = (base64 = "") => Buffer.from(base64, "base64").toString();
  return { out: text(out), error: text(error), code: Number(code) };
}
/** At a terminal: `typed` is what someone types there, in the shell of this test. */
const atTerminal = (behind: string, typed: string) => onBox(`code=0; (${typed}) | script -qec "erf apps shell ${behind}" /dev/null || code=$?; echo "code $code"`);
const containers = () => onBox("d rooms ps --all --quiet | sort");
const before = await containers();

test("a command in its main part: what it prints, reads and ends with is as it is", async () => {
  expect(await shell(`rooms -- sh -c 'cat; echo wrong >&2; exit 7'`, "one\\ntwo\\n")).toEqual({ out: "one\ntwo\n", error: "wrong\n", code: 7 });
  expect(await shell(`Rooms --part web -- echo 'two  words $HOME' --json -- --help`)).toEqual({ out: "two  words $HOME --json -- --help\n", error: "", code: 0 });
  expect(await onBox("erf apps shell rooms -- cat /etc/passwd | grep -c ^root")).toBe("1");
  expect((await shell("rooms -- nothing-like-it")).code).toBe(127);
  for (const name of ["web", "bare"]) {
    expect(await onBox(`{ erf apps shell rooms --part ${name} -- yes || true; } | head -n 1`)).toBe("y");
    await until(`${name}: it stops when nobody reads on`, async () => (await onBox("pgrep -xc yes || true")) === "0", 20);
  }
});

test("a part without a shell, as who it runs, with its folders, settings and processes", async () => {
  expect(await onBox("d rooms exec rooms-bare-1 sh 2>&1 || true"), "control").toContain("not found");
  expect(await shell(`rooms --part bare -- sh -c 'id -u; echo "$TEXT"; echo \${#KEY}; cat /proc/1/cmdline | tr "\\0" " "; echo; echo hush > /notes/note; exit 5'`)).toEqual({
    out: "1000\ntwo  words $HOME\n16\n/bin/sleep infinity \n",
    error: "",
    code: 5,
  });
  expect(await onBox("cat /data/apps/rooms/notes/note")).toBe("hush");
  expect((await shell("rooms --part bare --root -- id -u")).out).toBe("0\n");
  expect(await containers(), "nothing is left").toBe(before);
  expect(await onBox("journalctl --namespace=erf-apps --sync; journalctl --namespace=erf-apps -a -o cat --no-pager | grep -c 'two  words' || true"), "nor in its log").toBe("0");
});

test("a part that crashes again and again", async () => {
  await onBox("d rooms exec rooms-broken-1 touch /state/stop; d rooms restart -t 0 rooms-broken-1");
  await until("control: it crashes", async () => Number(await onBox("d rooms inspect -f '{{.RestartCount}}' rooms-broken-1")) > 2);
  expect(await shell(`rooms --part broken -- sh -c 'sleep 15; echo $TEXT; ls /state; rm /state/stop'`)).toEqual({ out: "here\nstop\n", error: "", code: 0 });
  await until("it runs again", async () => (await onBox("d rooms inspect -f '{{.State.Restarting}}' rooms-broken-1")) === "false");
  expect(await containers()).toBe(before);
});

test("at a terminal it says what lasts, and nothing of the app gets that terminal", async () => {
  const said = await atTerminal("rooms", `sleep 3; echo 'echo it is $((40 + 2)); tty'; ps -eo user:20,tty,comm | awk '$3 == "docker" { print $1, $2 }' > /tmp/docker; ps -eo tty,args | awk '/[e]rf.ts apps shell/ { print $1; exit }' > /tmp/own; sleep 1; echo 'exit 3'; sleep 2`);
  expect(said).toContain("What you change in /data stays.");
  expect(said).toContain("it is 42");
  expect(said).toContain("/dev/pts/");
  expect(said).toEndWith("code 3");
  const [user, tty] = (await onBox("cat /tmp/docker")).split(" ");
  expect(user).toBe("erf-rooms");
  expect(tty).toStartWith("pts/");
  expect(tty).not.toBe(await onBox("cat /tmp/own"));
  const beside = await atTerminal("rooms --part bare", "sleep 3; echo 'echo it is $((40 + 2))'; sleep 1; echo exit; sleep 2");
  expect(beside).toContain("it is 42");
  expect(beside).toContain("What you change in /notes stays. The rest is gone when you leave.");
});

test("nor does it with its output in a file", async () => {
  await onBox(`(sleep 3; echo from here; ps -eo user:20,tty,comm | awk '$3 == "docker" { print $1, $2, $3 }' > /tmp/docker; for fd in $(ls /proc/$(pgrep -x docker)/fd); do readlink /proc/$(pgrep -x docker)/fd/$fd; done > /tmp/open; printf '\\004'; sleep 2) |
    script -qec "erf apps shell rooms -- cat > /tmp/out" /dev/null`);
  expect(await onBox("cat /tmp/out")).toBe("from here");
  expect(await onBox("cat /tmp/docker"), "without any terminal").toBe("erf-rooms ? docker");
  expect(await onBox("grep -c /dev/pts /tmp/open || true")).toBe("0");
});

test("when the connection breaks off, nothing stays behind", async () => {
  const sleeping = () => onBox("pgrep -fxc 'sleep 4321' || true");
  for (const name of ["web", "bare"]) {
    await onBox(`systemd-run -q --unit=check-terminal-${name} $(command -v bash) -c "export PATH=$PATH; (sleep 3; echo sleep 4321; sleep 600) | script -qec 'erf apps shell rooms --part ${name}' /dev/null"`);
    await until("control: it is in there", async () => (await sleeping()) !== "0");
    await onBox("pkill -KILL -x script");
    await until(`${name}: it is gone`, async () => (await sleeping()) === "0", 30);
    await onBox(`systemctl stop check-terminal-${name} 2> /dev/null || true`);
  }
  expect(await containers()).toBe(before);
});

test("what it can't do, it says", async () => {
  expect(await shell("rooms")).toMatchObject({ out: "", code: 2, error: expect.stringContaining("erf apps shell rooms -- <command>") });
  expect(await shell("rooms --part kitchen -- true")).toMatchObject({ out: "", code: 1, error: expect.stringContaining("bare, broken, web") });
  expect(await shell("rooms --json -- true")).toMatchObject({ out: "", code: 2 });
  await ann.does("apps/rooms/stop");
  await ann.app("rooms");
  expect(await shell("rooms -- true")).toMatchObject({ out: "", code: 1, error: expect.stringContaining("erf apps start rooms") });
  await ann.does("apps/rooms/start");
  await ann.app("rooms");
});

test("what an app puts in its home is not for the programs that ask its Docker", async () => {
  await onBox("cd /data/realms/rooms; echo 'trace = /data/realms/rooms/read' > .curlrc; chown erf-rooms: .curlrc; runuser -u erf-rooms -- curl -s localhost > /dev/null || true; rm read");
  expect((await shell("rooms --part bare -- true")).code).toBe(0);
  expect(await onBox("ls /data/realms/rooms")).not.toContain("read");
});

test("its Docker is asked as the app: one that an app puts in the place of it gets nothing that root may", async () => {
  await onBox("cd /run/user/$(id -u erf-rooms); mv docker.sock docker.was; ln -s /run/erf-dashboard/admin.sock docker.sock; chown -h erf-rooms: docker.sock");
  expect(await shell("rooms -- true")).toMatchObject({ out: "", code: 1, error: expect.stringContaining("doesn't answer") });
  await onBox("cd /run/user/$(id -u erf-rooms); mv docker.was docker.sock");
  expect((await shell("rooms -- echo again")).out).toBe("again\n");
});
