// How busy the box and its apps are, now and over the last week. Everything comes from files that the kernel keeps, so
// this costs next to nothing; what one can't read (on a Mac, in a check) is null.

import * as fs from "node:fs";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { emptyHistory, listsOf, metricsOf, type Numbers, numbersNow, pack, pointOf, record, STEP, unpack } from "./history.ts";
import { type BoxInfo, type Metrics, METRICS_KINDS, type MetricsKind, type MetricsRange, type Point } from "@erf/contract/request.ts";

/** Counters since some start, of which only the difference says something, and memory in bytes. */
export type Reading = { cpu: number | null } & Omit<Numbers, "cpu">;

const NOTHING: Reading = { cpu: null, memory: null, received: null, sent: null, read: null, written: null };

const readText = (path: string) => {
  try {
    return fs.readFileSync(path, "utf8");
  } catch {
    return null;
  }
};
/** "key 12" or "key: 12 kB" per line. */
const valueIn = (text: string | null, key: string) => {
  const found = text?.match(new RegExp(`^${key}:? +(\\d+)`, "m"));
  return found ? Number(found[1]) : null;
};
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

/** Not loop devices, bridges and the like, which carry again what a real one does. */
const isReal = (kind: "block" | "net", name: string) => fs.existsSync(`/sys/class/${kind}/${name}/device`);

/** Per name: number, sectors read and written. */
const disks = () =>
  (readText("/proc/diskstats") ?? "")
    .split("\n")
    .map((line) => line.trim().split(/ +/))
    .filter(([, , name]) => name !== undefined && isReal("block", name))
    .map((fields) => ({ number: `${fields[0]}:${fields[1]}`, read: Number(fields[5]) * 512, written: Number(fields[9]) * 512 }));

const cores = availableParallelism();

/** `cpu`: seconds that all cores together worked. */
export function readBoxNumbers(): Reading {
  const stat = readText("/proc/stat");
  // user nice system idle iowait irq softirq steal, in 1/100 s. What guests use is part of user.
  const times = stat?.match(/^cpu +(.*)$/m)?.[1]?.split(" ").map(Number);
  const memory = readText("/proc/meminfo");
  const [total, available] = [valueIn(memory, "MemTotal"), valueIn(memory, "MemAvailable")];
  const net = (readText("/proc/net/dev") ?? "").split("\n").flatMap((line) => {
    const [name, rest] = line.trim().split(/: */);
    return rest && isReal("net", name!) ? [rest.split(/ +/).map(Number)] : [];
  });
  const all = disks();
  return {
    cpu: times ? sum([0, 1, 2, 5, 6, 7].map((i) => times[i] ?? 0)) / 100 : null,
    memory: total === null || available === null ? null : (total - available) * 1024,
    received: net.length > 0 ? sum(net.map((fields) => fields[0]!)) : null,
    sent: net.length > 0 ? sum(net.map((fields) => fields[8]!)) : null,
    read: all.length > 0 ? sum(all.map((disk) => disk.read)) : null,
    written: all.length > 0 ? sum(all.map((disk) => disk.written)) : null,
  };
}

/** "a-b.slice" is in "a.slice": systemd nests them by name. */
export const pathOfSlice = (slice: string) => {
  const parts = slice.replace(/\.slice$/, "").split("-");
  return join("/sys/fs/cgroup", ...parts.map((_, i) => `${parts.slice(0, i + 1).join("-")}.slice`));
};

/** Whether anything in a slice does: systemd calls an app stopped while its containers still take their time. */
export const runs = (slice: string) => /^populated 1$/m.test(readText(join(pathOfSlice(slice), "cgroup.events")) ?? "");

/** Of everything in a slice; nulls when nothing runs in it. */
export function readSlice(slice: string): Reading {
  const read = (file: string) => readText(join(pathOfSlice(slice), file));
  const worked = valueIn(read("cpu.stat"), "usage_usec");
  const current = read("memory.current");
  // The kernel gives this back as soon as anyone needs memory.
  const cache = valueIn(read("memory.stat"), "inactive_file") ?? 0;
  const real = new Set(disks().map(({ number }) => number));
  const io = (read("io.stat") ?? "").split("\n").filter((line) => real.has(line.split(" ")[0]!));
  const bytes = (key: string) => sum(io.map((line) => Number(line.match(new RegExp(`\\b${key}=(\\d+)`))?.[1] ?? 0)));
  if (worked === null) return NOTHING;
  return {
    ...NOTHING,
    cpu: worked / 1e6,
    memory: current === null ? null : Math.max(0, Number(current) - cache),
    read: bytes("rbytes"),
    written: bytes("wbytes"),
  };
}

/** Of each app, written by erf-traffic every 10 s, half a second before it is read here. */
export function readTraffic(file = "/run/erf/traffic.csv") {
  const rows = (readText(file) ?? "").trim().split("\n").map((line) => line.split(","));
  return new Map(rows.flatMap(([app, received, sent]) => (app && sent ? [[app, { received: Number(received), sent: Number(sent) }]] : [])));
}

/** From two readings, `seconds` apart. A smaller counter is one that started again. */
export function numbersOf(before: Reading | undefined, now: Reading, seconds: number): Numbers {
  const rate = (key: keyof Reading) => {
    const [from, to] = [before?.[key] ?? null, now[key]];
    return from === null || to === null || to < from || seconds <= 0 ? null : (to - from) / seconds;
  };
  const cpu = rate("cpu");
  return {
    cpu: cpu === null ? null : Math.min(1, cpu / cores),
    memory: now.memory,
    received: rate("received"),
    sent: rate("sent"),
    read: rate("read"),
    written: rate("written"),
  };
}

// --- what is there ---

/** Of the processor: by the name of its sensor, as others are of the disk or the Wi-Fi. */
function temperature() {
  const dir = "/sys/class/hwmon";
  const sensor = (fs.existsSync(dir) ? fs.readdirSync(dir) : []).find((name) =>
    /^(coretemp|k10temp|zenpower|cpu_thermal)$/.test(readText(join(dir, name, "name"))?.trim() ?? ""),
  );
  const value = sensor === undefined ? null : readText(join(dir, sensor, "temp1_input"));
  return value === null ? null : Number(value) / 1000;
}

export function healthOfBox(): BoxInfo["health"] {
  const bootedAt = valueIn(readText("/proc/stat"), "btime");
  return bootedAt === null ? undefined : { bootedAt, temperature: temperature() };
}

export function capacityOf(dataDir: string | undefined): BoxInfo["capacity"] {
  const memory = readText("/proc/meminfo");
  const [total, available] = [valueIn(memory, "MemTotal"), valueIn(memory, "MemAvailable")];
  if (dataDir === undefined || total === null || available === null) return undefined;
  const { blocks, bavail, bsize } = fs.statfsSync(dataDir);
  return { disk: blocks * bsize, diskFree: bavail * bsize, memory: total * 1024, memoryFree: available * 1024 };
}

// --- history ---

const BOX = "box:";
const SAVE_EVERY = 15 * 60_000;

/** What someone wants of each app, from an address with `each=cpu,memory`. undefined: one of them is no such thing. */
export function kindsIn(query: URLSearchParams): MetricsKind[] | undefined {
  const asked = query.get("each")?.split(",") ?? [];
  const kinds = METRICS_KINDS.filter((kind) => asked.includes(kind));
  return asked.every((one) => (kinds as string[]).includes(one)) ? kinds : undefined;
}

/** The numbers over time, wherever they are kept. `app`: null for the box itself, with those `kinds` of each app. */
export type Metering = {
  of: (app: string | null, range: MetricsRange, kinds?: MetricsKind[]) => Metrics;
  newest: (app: string | null, range: MetricsRange, kinds?: MetricsKind[]) => Point;
  /** Calls it after every measurement, until the function it returns is called. */
  listen: (listener: () => void) => () => void;
  /** Before the server stops. */
  save: () => void;
};

/** `slicesOf`: of the apps that are supposed to run now. `dir`: where to keep it when the server stops. */
export function startMetrics(dir: string, slicesOf: () => Map<string, string>): Metering {
  const file = join(dir, "metrics.json");
  const restored = () => {
    try {
      return unpack(JSON.parse(fs.readFileSync(file, "utf8")));
    } catch (error) {
      if (fs.existsSync(file)) console.warn("starting without the history of before:", error);
      return emptyHistory();
    }
  };
  const history = restored();
  const readAll = () => {
    const traffic = readTraffic();
    const ofApps = [...slicesOf()].map(([id, slice]) => [id, { ...readSlice(slice), ...traffic.get(id) }] as const);
    return { at: performance.now(), readings: new Map([[BOX, readBoxNumbers()], ...ofApps]) };
  };
  const last = { ...readAll() };

  const listeners = new Set<() => void>();
  const sample = () => {
    const now = readAll();
    const seconds = (now.at - last.at) / 1000;
    const numbers = [...now.readings].map(([id, reading]) => [id, numbersOf(last.readings.get(id), reading, seconds)] as const);
    record(history, Date.now() / 1000, new Map(numbers));
    Object.assign(last, now);
    for (const listener of listeners) listener();
  };
  // Just after a step ends, or now and then one would get two and the next none.
  const next = () => {
    const step = STEP * 1000;
    setTimeout(() => {
      try {
        sample();
      } catch (error) {
        console.error("measuring:", error);
      }
      next();
    }, step - (Date.now() % step) + 50);
  };
  next();

  const save = () => {
    try {
      fs.writeFileSync(`${file}.tmp`, JSON.stringify(pack(history)));
      fs.renameSync(`${file}.tmp`, file);
    } catch (error) {
      console.error("keeping the history:", error);
    }
  };
  setInterval(save, SAVE_EVERY);
  const ofEach = <T>(app: string | null, kinds: MetricsKind[], numbers: (id: string) => T) =>
    app === null && kinds.length > 0 && { apps: Object.fromEntries([...history.subjects.keys()].filter((id) => id !== BOX).map((id) => [id, numbers(id)])) };
  return {
    of: (app, range, kinds = []) => ({ ...metricsOf(history, app ?? BOX, range), ...ofEach(app, kinds, (id) => listsOf(history, id, range, kinds)) }),
    newest: (app, range, kinds = []) => ({ ...pointOf(history, app ?? BOX, range), ...ofEach(app, kinds, (id) => numbersNow(history, id, range, kinds)) }),
    listen: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    save,
  };
}
