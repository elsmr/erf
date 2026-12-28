// For checks/103-https.sh, on the box: a Cloudflare with two domains, and a DNS server that says what is in it. It passes on
// what it doesn't know. As arguments the server to pass that on to, and where to write what is in it after each change.
import { createSocket } from "node:dgram";
import * as fs from "node:fs";
import { createServer } from "node:net";

const [upstream, file] = [process.argv[2]!, process.argv[3]!];
type One = { id: string; type: string; name: string; content: string; comment?: string; proxied?: boolean };
const ZONES = [
  { id: "z1", name: "brabo.test", status: "active", account: { id: "a1" } },
  { id: "z2", name: "other.test", status: "active", account: { id: "a1" } },
];
// Of keys that are gone: /tmp/revoked is there.
const KEYS: Record<string, { zones: string[]; canChange: boolean; canTunnel?: true }> = {
  "key-that-can-only-tunnel": { zones: [], canChange: false, canTunnel: true },
  "right-key-for-brabo-test": { zones: ["z1"], canChange: true },
  "wide-key-for-both-of-them": { zones: ["z1", "z2"], canChange: true },
  "key-that-can-only-look-on": { zones: ["z1"], canChange: false },
};
const records = new Map<string, One>([["mail", { id: "mail", type: "A", name: "used.brabo.test", content: "203.0.113.5" }], ["box", { id: "box", type: "A", name: "box2.brabo.test", content: "10.9.9.9", comment: "Made by erf 12345678" }]]);
const keep = () => fs.writeFileSync(file, JSON.stringify([...records.values()]));
keep();

Bun.serve({
  hostname: "127.0.0.1",
  port: 8053,
  async fetch(request) {
    const url = new URL(request.url);
    const answer = (status: number, result: unknown) => Response.json({ success: status === 200, errors: status === 200 ? [] : [{ code: status }], messages: [], result, result_info: { page: 1, per_page: 100, total_pages: 1, count: 1, total_count: 1 } }, { status });
    const key = fs.existsSync("/tmp/revoked") ? undefined : KEYS[request.headers.get("authorization")?.replace("Bearer ", "") ?? ""];
    if (!key) return answer(403, null);
    const name = url.searchParams.get("name");
    const [, zones, zone, , id] = url.pathname.split("/");
    if (url.pathname === "/accounts/a1/cfd_tunnel" && request.method === "POST") {
      const id = crypto.randomUUID();
      return key.canTunnel ? answer(200, { id, credentials_file: { AccountTag: "a1", TunnelID: id, TunnelSecret: "c2VjcmV0" } }) : answer(403, null);
    }
    if (zones !== "zones") return answer(404, null);
    if (!zone) return answer(200, ZONES.filter((one) => key.zones.includes(one.id) && (!name || one.name === name)));
    if (!key.zones.includes(zone) || !key.canChange) return answer(403, null);
    if (request.method === "GET") return answer(200, [...records.values()].filter((one) => !name || one.name === name));
    if (request.method === "DELETE") records.delete(id!);
    const next = request.method === "DELETE" ? { id: id! } : { ...((await request.json()) as One), id: id ?? crypto.randomUUID() };
    if (request.method !== "DELETE") records.set(next.id, next as One);
    keep();
    return answer(200, next);
  },
});

const TYPES: Record<number, string> = { 1: "A", 6: "SOA", 16: "TXT" };
const nameOf = (name: string) => Buffer.concat([...name.split(".").map((label) => Buffer.from([label.length, ...Buffer.from(label)])), Buffer.from([0])]);
const dataOf: Record<string, (content: string) => Buffer> = {
  A: (content) => Buffer.from(content.split(".").map(Number)),
  TXT: (content) => ((text) => Buffer.from([text.length, ...text]))(Buffer.from(content.replaceAll('"', ""))),
  SOA: () => Buffer.concat([nameOf("ns.brabo.test"), nameOf("me.brabo.test"), Buffer.alloc(20, 1)]),
};
const labelsOf = (packet: Buffer, at = 12): string[] => (packet[at] === 0 ? [] : [packet.toString("latin1", at + 1, at + 1 + packet[at]!), ...labelsOf(packet, at + 1 + packet[at]!)]);

function answerTo(packet: Buffer): Buffer | null {
  const name = labelsOf(packet).join(".").toLowerCase();
  if (!ZONES.some((zone) => name === zone.name || name.endsWith(`.${zone.name}`))) return null;
  const end = 12 + name.length + 2 + 4;
  const type = TYPES[packet.readUInt16BE(end - 4)];
  const of = (wanted: string) => [...records.values()].filter((one) => one.name === wanted && one.type === type).map(({ content }) => content);
  const found = type === "SOA" ? ZONES.filter((zone) => zone.name === name).map(() => "") : [of(name), of(name.replace(/^[^.]+/, "*"))].find((all) => all.length > 0) ?? [];
  const answers = found.map((content) => {
    const data = dataOf[type!]!(content);
    // The name is the one asked for; for a second.
    return Buffer.concat([Buffer.from([0xc0, 12]), packet.subarray(end - 4, end), Buffer.from([0, 0, 0, 1, data.length >> 8, data.length & 255]), data]);
  });
  const head = Buffer.from([packet[0]!, packet[1]!, 0x85, 0x80, 0, 1, 0, answers.length, 0, 0, 0, 0]);
  return Buffer.concat([head, packet.subarray(12, end), ...answers]);
}

// The second as the router of a home that allows such names.
for (const [address, port] of [["127.0.0.1", 5533], ["127.0.0.2", 53]] as const) {
  const socket = createSocket("udp4");
  socket.on("message", (packet, from) => {
    const answer = answerTo(packet);
    if (answer) return socket.send(answer, from.port, from.address);
    const other = createSocket("udp4");
    other.on("message", (back) => (socket.send(back, from.port, from.address), other.close()));
    other.send(packet, 53, upstream);
  });
  socket.bind(port, address);
}
// Pebble asks over TCP: with the length in front.
createServer((socket) =>
  socket.on("data", (data) => {
    const answer = answerTo(data.subarray(2)) ?? Buffer.alloc(0);
    socket.write(Buffer.concat([Buffer.from([answer.length >> 8, answer.length & 255]), answer]));
  }),
).listen(5533, "127.0.0.1");
