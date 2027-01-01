import { type BoxInfo, type Metrics, METRICS_KINDS, type MetricsKind, type MetricsRange, RANGES, type SharedFolder } from "@erf/contract/request.ts";
import { formatBytes, formatPart, formatRate, formatWait, formatWhen, t } from "@erf/contract/text.ts";
import { findApp, TIME_ZONE } from "./app.ts";
import { type Call, call, type Command, WrongUse } from "./command.ts";
import { healthOf, showFacts, spaceIn } from "./status.ts";
import { columns } from "./traffic.ts";

type Values = (number | null)[];
const KINDS: [kind: MetricsKind, name: string, format: (value: number) => string][] = [
  ["cpu", t("use.processor"), formatPart],
  ["memory", t("use.memory"), formatBytes],
  ["received", `${t("chart.network")}, ${t("chart.received")}`, formatRate],
  ["sent", `${t("chart.network")}, ${t("chart.sent")}`, formatRate],
  ["read", `${t("chart.disk")}, ${t("chart.read")}`, formatRate],
  ["written", `${t("chart.disk")}, ${t("chart.written")}`, formatRate],
];

const average = (values: Values) => {
  const known = values.filter((value) => value !== null);
  return known.length === 0 ? null : known.reduce((sum, value) => sum + value, 0) / known.length;
};
const shown = (value: number | null | undefined, format: (value: number) => string) => (value == null ? "–" : format(value));

function summaryOf(metrics: Metrics) {
  const of = (values: Values) => {
    const highest = values.reduce((most, value) => (value !== null && (most === null || value > most) ? value : most), null);
    return { now: values.at(-1) ?? null, average: average(values), highest, highestAt: highest === null ? null : metrics.from + values.indexOf(highest) * metrics.step };
  };
  return Object.fromEntries(METRICS_KINDS.map((kind) => [kind, of(metrics[kind])])) as Record<MetricsKind, ReturnType<typeof of>>;
}

function graphs(metrics: Metrics) {
  const summary = summaryOf(metrics);
  const rows = KINDS.map(([kind, name, format]) => {
    const { now, average, highest, highestAt } = summary[kind];
    return [name, shown(now, format), shown(average, format), shown(highest, format), highestAt === null ? "" : formatWhen(highestAt)];
  });
  return columns([["", t("chart.now"), "average", "highest", ""], ...rows]);
}

/** Of another range the highest differs, as it is of longer steps. */
const heading = (range: MetricsRange, { step }: Pick<Metrics, "step">) => `The last ${t(`range.${range}`)}, in averages of ${formatWait(step)}:`;

async function ofBox(range: MetricsRange) {
  const [box, folders, { apps = {}, ...metrics }] = await Promise.all([
    call<BoxInfo>("apps"),
    call<SharedFolder[]>("folders"),
    call<Metrics>(`metrics?range=${range}&each=cpu,memory`),
  ]);
  const { capacity, health } = box;
  const uses = [
    ...Object.entries(box.apps)
      .filter(([, { enabled, disk }]) => enabled || disk !== null)
      .map(([id, { name, enabled, disk }]) => ({ app: id, name: enabled ? name : `${name} (removed, its data is still there)`, cpu: apps[id]?.cpu?.at(-1) ?? null, cpuAverage: average(apps[id]?.cpu ?? []), memory: apps[id]?.memory?.at(-1) ?? null, disk })),
    ...folders.map(({ name, used }) => ({ folder: name, name: `${name} (shared folder)`, cpu: null, cpuAverage: null, memory: null, disk: used })),
  ].toSorted((a, b) => (b.disk ?? 0) - (a.disk ?? 0));
  const rows = uses.map(({ name, cpu, cpuAverage, memory, disk }) => [name, shown(disk, formatBytes), shown(memory, formatBytes), shown(cpu, formatPart), shown(cpuAverage, formatPart)]);
  const table = columns([["", t("use.disk"), t("use.memory"), t("use.processor"), "average"], ...rows]);
  const text = [showFacts([...spaceIn(box), ...healthOf(box)]), `${heading(range, metrics)}\n${graphs(metrics)}`, ...(uses.length > 0 ? [`${t("usage.apps")}:\n${table}`, "More of one app: erf usage <app>"] : []), TIME_ZONE].join("\n\n");
  return { text, json: { range, capacity, health, uses, summary: summaryOf(metrics), metrics } };
}

async function ofApp(asked: string, range: MetricsRange) {
  const { id, app } = await findApp(asked);
  const metrics = await call<Metrics>(`apps/${id}/metrics?range=${range}`);
  const text = [`${app.name}, ${heading(range, metrics).replace(/^T/, "t")}\n${graphs(metrics)}`, ...(app.disk === null ? [] : [`${t("use.disk")}: ${formatBytes(app.disk)}`]), TIME_ZONE].join("\n\n");
  return { text, json: { app: id, range, disk: app.disk, summary: summaryOf(metrics), metrics } };
}

async function usage({ values }: Call, app?: string) {
  const range = RANGES.find((one) => one === (values.range ?? "day"));
  if (!range) throw new WrongUse(`--range is one of ${RANGES.join(", ")}`);
  return app === undefined ? ofBox(range) : ofApp(app, range);
}

export const USAGE: Command[] = [
  {
    name: "usage",
    args: ["[app]"],
    options: { [`range <${RANGES.join("|")}>`]: "how far back; a day without it" },
    does: "show how busy and how full the box is, and what each app uses",
    examples: ["erf usage", "erf usage immich --range week"],
    routes: ["GET apps", "GET folders", "GET metrics", "GET apps/:id/metrics"],
    run: usage,
  },
];
