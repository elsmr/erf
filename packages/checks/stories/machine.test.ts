// Someone installs an app that is a virtual machine, opens it from another device at home, closes the internet for it, and
// finds it back after a restart. Needs a box that checks/01 has been on. It is Home Assistant as the catalog has it, but for
// its disk: that is half a gigabyte, and then downloads the rest. This one is made here, of the box's own kernel.
import { expect, setDefaultTimeout, test } from "bun:test";
import { onBox, putFile, restart, until } from "../box.ts";
import { claims } from "../person.ts";

setDefaultTimeout(240_000);
const APP = "homeassistant";
const BUSYBOX = "$(nix build --no-link --print-out-paths nixpkgs#pkgsStatic.busybox)/bin/busybox";
/** Her television. */
const TV = "10.0.2.50";
/** Whose disk it is: somewhere on the internet, as far as the box knows. */
const MAKER = { name: "images.example.org", address: "203.0.113.10" };
const DIR = "/tmp/machine";

// --- the system on that disk ---

// It hears that it has to shut down as Home Assistant's does: only from QEMU's agent. Its page is on one of the ports of
// app.toml, as a new Home Assistant's, so the box has to find it: `follow` in modules/vm.nix.
await putFile(`${DIR}/root/init`, `#!/bin/sh
/bin/busybox --install -s /bin
mount -t devtmpfs dev /dev; mount -t proc proc /proc; mount -t sysfs sys /sys
for module in /modules/*; do insmod $module; done
ip link set lo up
for card in eth0 eth1; do ip link set $card up; udhcpc -i $card -s /address; done
httpd -p 80 -h /www
while sleep 1; do setsid sh -c 'exec sh -i < /dev/ttyS0 > /dev/ttyS0 2>&1'; done &
exec 3< /dev/$(basename $(dirname $(grep -l org.qemu.guest_agent.0 /sys/class/virtio-ports/*/name)))
while sleep 1; do read -r asked <&3; case $asked in *guest-shutdown*) sync; poweroff -f ;; esac; done`);
await putFile(`${DIR}/root/address`, `#!/bin/sh
[ "$1" = bound ] || exit 0
ip addr add $ip/$mask dev $interface
[ -z "$router" ] || ip route add default via $router
[ -z "$dns" ] || echo "nameserver $dns" > /etc/resolv.conf`);
const page = (name: string, script: string) => putFile(`${DIR}/root/www/cgi-bin/${name}`, `#!/bin/sh\nprintf 'Content-Type: text/plain\\r\\n\\r\\n'\n${script}`);
await page("start", "cat /proc/sys/kernel/random/boot_id");
await page("reaches", "nc -w 3 ${QUERY_STRING%:*} ${QUERY_STRING#*:} < /dev/null > /dev/null 2>&1 && echo yes || echo no");
// Over mDNS: a question, or an answer.
await page("says", `case $QUERY_STRING in query) head='\\0\\0\\0\\0\\0\\1\\0\\0\\0\\0\\0\\0' ;; *) head='\\0\\0\\204\\0\\0\\0\\0\\1\\0\\0\\0\\0' ;; esac
printf "$head$QUERY_STRING" | nc -u -w 1 224.0.0.251 5353`);
await page("hears", "timeout 5 nc -u -l -p 5353 | head -c 3");
await page("address", "ip -4 -o addr show dev eth0 | sed 's|.* inet ||; s|/.*||'");
// Far behind what was downloaded.
await page("note", `[ -z "$QUERY_STRING" ] || echo "$QUERY_STRING" | dd of=/dev/vda bs=1M seek=1000 conv=fsync 2> /dev/null
dd if=/dev/vda bs=1M skip=1000 count=1 2> /dev/null | head -n 1 | tr -d '\\0'`);

await onBox(`cd ${DIR}; mkdir -p root/{bin,dev,etc,modules,proc,sys} esp; chmod +x root/init root/address root/www/cgi-bin/*
  cp ${BUSYBOX} root/bin/; ln -s busybox root/bin/sh; echo "A small system" > root/www/index.html
  number=100
  for module in $(for name in virtio_pci virtio_blk virtio_net virtio_console af_packet; do $(cat /proc/sys/kernel/modprobe) --show-depends $name; done | awk '$1 == "insmod" && !seen[$2]++ { print $2 }'); do
    number=$((number + 1)); xz -dc $module > root/modules/$number.ko
  done
  truncate -s 64M disk.raw; mkfs.vfat --mbr=n disk.raw > /dev/null; mount -o loop disk.raw esp
  mkdir -p esp/EFI/BOOT esp/loader/entries
  cp /run/booted-system/systemd/lib/systemd/boot/efi/systemd-bootx64.efi esp/EFI/BOOT/BOOTX64.EFI; cp -L /run/booted-system/kernel esp/linux
  (cd root; find . | ${BUSYBOX} cpio -o -H newc) > esp/initrd
  echo "timeout 0" > esp/loader/loader.conf
  printf "%s\\n" "title Small" "linux /linux" "initrd /initrd" "options console=ttyS0 quiet panic=1" > esp/loader/entries/small.conf
  umount esp
  $(nix build --no-link --print-out-paths nixpkgs#qemu_kvm)/bin/qemu-img convert -O qcow2 -f raw disk.raw disk.qcow2; xz -1 -T0 disk.qcow2`);

// --- where the box gets it, with a connection that drops halfway ---

await onBox(`cd ${DIR}
  ip netns add check-maker; ip link add checkmaker type veth peer name eth0 netns check-maker
  ip addr add 10.66.0.1/24 dev checkmaker; ip link set checkmaker up
  for address in 10.66.0.2/24 ${MAKER.address}/32; do ip -n check-maker addr add $address dev eth0; done; ip -n check-maker link set eth0 up
  ip route add ${MAKER.address} via 10.66.0.2
  $(nix build --no-link --print-out-paths nixpkgs#openssl.bin)/bin/openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 30 -subj /CN=maker \\
    -addext "subjectAltName=DNS:${MAKER.name}" -keyout key.pem -out cert.pem 2> /dev/null
  systemd-run -q --unit=check-maker --working-directory=${DIR} $(command -v ip) netns exec check-maker $(nix build --no-link --print-out-paths nixpkgs#bun)/bin/bun -e \\
    'Bun.serve({ port: 443, tls: { cert: Bun.file("cert.pem"), key: Bun.file("key.pem") }, fetch(request) {
      const file = Bun.file("disk.qcow2.xz"), from = Number(request.headers.get("range")?.match(/[0-9]+/)[0] ?? 0);
      console.log("from " + from);
      if (from > 0) return new Response(file.slice(from), { status: 206, headers: { "content-range": "bytes " + from + "-" + (file.size - 1) + "/" + file.size } });
      return new Response(new ReadableStream({ async start(to) {
        to.enqueue(await file.slice(0, file.size / 2).bytes()); await Bun.sleep(1000); to.error(new Error("cut"));
      } }));
    } })'
  mkdir -p /run/systemd/system/erf-apply.service.d
  printf "[Service]\\nEnvironment=CURL_CA_BUNDLE=${DIR}/cert.pem\\n" > /run/systemd/system/erf-apply.service.d/check.conf; systemctl daemon-reload
  sed -i 's|^  networking.hostName|  networking.hosts."${MAKER.address}" = [ "${MAKER.name}" ];\\n&|' /etc/nixos/host.nix
  sed -i "s|^url = .*|url = \\"https://${MAKER.name}/disk.qcow2.xz\\"|; s|^sha256 = .*|sha256 = \\"$(sha256sum < disk.qcow2.xz | cut -d' ' -f1)\\"|" /var/lib/erf-src/apps/${APP}/app.toml
  nix flake update erf --flake /etc/nixos 2> /dev/null; switch`);

// --- her home ---

const me = await onBox('ip -4 route get 1.1.1.1 | grep -o "src [0-9.]*" | cut -d" " -f2');
/** On the network that the box makes for its virtual machines, so once there is one. */
const comesHome = () => onBox(`ip netns add check-home; ip link add checkhome type veth peer name eth0 netns check-home
  ip link set checkhome master lan up; ip -n check-home addr add ${TV}/24 dev eth0; ip -n check-home link set eth0 up
  ip netns exec check-home ${BUSYBOX} httpd -p 80 -h /etc`);
/** From the television, where Open in the dashboard leads. */
const opens = (path = "") => onBox(`ip netns exec check-home curl -sSf -m 30 'http://${me}:8123/${path}'`);
/** Which of these places the machine gets a connection to. */
async function reaches(places: string[]) {
  const answers = await Promise.all(places.map((place) => opens(`cgi-bin/reaches?${place}`)));
  return places.filter((_, index) => answers[index] === "yes");
}
const PLACES = ["example.com:80", "1.1.1.1:80", `${TV}:80`];

const ann = await claims("Ann");
const isHealthy = () => until("it is healthy", async () => (await ann.seesBox()).apps[APP]!.healthy);

test("Ann installs an app that is a virtual machine", async () => {
  await ann.installs(APP);
  await isHealthy();
  const asked = (await onBox("journalctl --sync; journalctl -u check-maker -o cat --no-pager | grep '^from'")).split("\n");
  expect(asked, "it goes on where the connection dropped").toEqual(["from 0", expect.stringMatching(/^from [1-9]/)]);
});

test("Ann opens it from another device, and leaves a note in it", async () => {
  await comesHome();
  expect(await opens()).toBe("A small system");
  expect(await opens("cgi-bin/note?buy-milk")).toBe("buy-milk");
});

test("its console is there for root, and stays in its log", async () => {
  const said = await onBox(`code=0; (sleep 3; printf '\\r'; sleep 1; printf 'echo it is $((40 + 2))\\r'; sleep 2; printf '\\021'; sleep 2) | script -qec "erf apps shell ${APP}" /dev/null || code=$?; echo "code $code"`);
  expect(said).toContain("Ctrl+Q");
  expect(said).toContain("it is 42");
  expect(said).toEndWith("code 0");
  expect(await onBox("journalctl --namespace=erf-apps --sync; journalctl --namespace=erf-apps -a CONTAINER_NAME=system -o cat --no-pager -n 20")).toContain("it is 42");
});

test("Ann closes the internet for it, while it runs", async () => {
  expect(await reaches(PLACES)).toEqual(PLACES);
  const start = await opens("cgi-bin/start");
  await ann.does(`apps/${APP}/network`, { egress: { internet: { mode: "none", names: [] } } });
  await onBox("settled");
  expect((await ann.app(APP)).failure).toBeNull();
  expect(await reaches(PLACES)).toEqual([`${TV}:80`]);
  expect(await opens("cgi-bin/start")).toBe(start);
  expect(await ann.sees(`apps/${APP}/destinations`)).toContainEqual(expect.objectContaining({ to: "internet", id: "1.1.1.1", isAllowed: false }));
});

test("it finds devices at home, and they find it only when Ann lets it announce itself", async () => {
  await onBox(`systemd-run -q --unit=check-mdns $(command -v ip) netns exec check-home $(nix build --no-link --print-out-paths nixpkgs#bun)/bin/bun -e \\
    'const socket = require("dgram").createSocket("udp4"); socket.on("message", (said) => require("fs").appendFileSync("/tmp/heard", said.subarray(12) + "\\n")); socket.bind(5353, () => socket.addMembership("224.0.0.251", "${TV}"))'; sleep 2`);
  const heard = async () => {
    await onBox(": > /tmp/heard");
    for (const what of ["query", "response"]) await opens(`cgi-bin/says?${what}`);
    return (await onBox("sleep 1; sort -u /tmp/heard")).split("\n");
  };
  expect(await heard()).toEqual(["query"]);
  expect(await onBox(`erf apps network ${APP} --announce yes`)).toContain("Announce itself: yes");
  expect(await heard()).toEqual(["query", "response"]);
  await ann.does(`apps/${APP}/network`, { egress: { lan: { mode: "none", devices: [] } }, mdns: null });
  await onBox("settled");
  expect(await reaches([`${TV}:80`])).toEqual([]);
  expect(await heard(), "without the rest of the home network").toEqual(["query"]);
  const address = await opens("cgi-bin/address");
  const [answer] = await Promise.all([opens("cgi-bin/hears"), onBox(`sleep 2; echo hey | ip netns exec check-home ${BUSYBOX} nc -u -w 1 ${address} 5353`)]);
  expect(answer, "a device that answers only it").toBe("hey");
  await ann.does(`apps/${APP}/network`, { egress: { lan: null } });
  await onBox("settled");
});

test("Ann lets it use an app that is only for other apps, and her television can't", async () => {
  await ann.does("apps/jackett/install", { network: { ingress: { from: "apps" } } });
  expect((await ann.app("jackett", 300)).failure).toBeNull();
  const places = [`${me}:9117`, "jackett:80", "jackett:9117"];
  expect(await reaches(places)).toEqual([]);
  await ann.does(`apps/${APP}/network`, { egress: { apps: ["jackett"] } });
  await onBox("settled");
  expect(await reaches(places)).toEqual(places);
  expect(await onBox(`ip netns exec check-home curl -s -m 4 -o /dev/null http://${me}:9117/ && echo yes || echo no`)).toBe("no");
  await ann.does("apps/jackett/remove");
  await onBox("settled");
});

test("Ann restarts the box, and finds it as she left it", async () => {
  const start = await opens("cgi-bin/start");
  await restart();
  await isHealthy();
  await comesHome();
  expect(await opens("cgi-bin/start"), "control: it started again").not.toBe(start);
  expect(await opens("cgi-bin/note")).toBe("buy-milk");
  expect(await reaches(PLACES)).toEqual([`${TV}:80`]);
});
