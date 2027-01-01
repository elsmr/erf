import { type BoxInfo, type ConnectionPage, type Destination, SOME_PLACES, type Traffic, type TrafficLine, type TrafficPage } from "@erf/contract/request.ts";
import { formatClock, formatDayMonth, formatWhen, t } from "@erf/contract/text.ts";
import { findApp, TIME_ZONE } from "./app.ts";
import { type Call, call, type Command, WrongUse } from "./command.ts";
import { MOST, newest } from "./history.ts";

const placeName = ({ id, name }: Destination) => (id === SOME_PLACES.discovery ? t("traffic.discovery") : id === SOME_PLACES.others ? t("traffic.others") : name);
const isAsked = (place: Destination, asked: string) => [place.id, placeName(place)].some((one) => one.toLowerCase() === asked.toLowerCase());

const portOf = (port: number | null) => (port === null ? [] : [t("traffic.connection", { port }).toLowerCase()]);
const blocked = ({ isAllowed, port }: TrafficLine) => (isAllowed ? "" : [t("traffic.isBlocked"), ...portOf(port)].join(", "));
const times = ({ times }: { times: number }) => t("traffic.times", { count: times });

export const columns = (rows: string[][]) => {
  const widths = rows.reduce<number[]>((widths, row) => row.map((cell, i) => Math.max(widths[i] ?? 0, cell.length)), []);
  return rows.map((row) => `  ${row.map((cell, i) => cell.padEnd(widths[i]!)).join("  ").trimEnd()}`).join("\n");
};

const pagesOf = (path: string, query: Record<string, string>, most: number) =>
  newest<TrafficLine>(most, (before) => call<TrafficPage>(`${path}?${new URLSearchParams({ ...query, ...(before !== undefined && { before: String(before) }) })}`), ({ last }) => last);

const nothing = ({ flags, values }: Call) => t(values.search ? "traffic.nothingFound" : flags.blocked ? "traffic.noneBlocked" : "traffic.none");
const WITH_ALL = "with --all you see all of the last 30 days";

async function ofAll(given: Call) {
  const { flags, values } = given;
  const { apps } = await call<BoxInfo>("apps");
  const { lines, older } = await pagesOf("traffic", { ...(flags.blocked && { refused: "1" }), ...(values.search && { search: values.search }) }, flags.all ? Infinity : MOST);
  const rows = lines.map((line) => [formatWhen(line.last), apps[line.app]?.name ?? line.app, placeName(line), times(line), blocked(line)]);
  const more = older === null ? [] : [`These are the newest ${lines.length}; ${WITH_ALL}.`];
  return { text: [rows.length > 0 ? columns(rows) : nothing(given), ...more, `Of one app: erf traffic --app <app>. To change what it can reach: erf apps network <app>. ${TIME_ZONE}`].join("\n\n"), json: { lines, older } };
}

/** All lines of an app, the newest first. */
const linesOf = async (id: string, { flags }: Call) => (await pagesOf(`apps/${id}/traffic`, { ...(flags.blocked && { refused: "1" }) }, Infinity)).lines;

/** All days of a place together, in the order of its last time. */
const addedUp = (lines: TrafficLine[]): Traffic[] =>
  [...Map.groupBy(lines, ({ to, id, isAllowed }) => `${to}/${id}/${isAllowed}`).values()].map((same) => {
    const { to, id, name, isAllowed, last } = same[0]!;
    return { to, id, name, isAllowed, times: same.reduce((sum, { times }) => sum + times, 0), last };
  });

async function ofApp(given: Call, asked: string) {
  const { flags, values } = given;
  const { id, app } = await findApp(asked);
  const search = values.search?.toLowerCase() ?? "";
  const places = addedUp(await linesOf(id, given)).filter((place) => [place.id, placeName(place)].some((one) => one.toLowerCase().includes(search)));
  const part = (title: string, isAllowed: boolean, next: string[]) => {
    const found = places.filter((place) => place.isAllowed === isAllowed);
    const shown = flags.all ? found : found.slice(0, MOST);
    const left = found.length - shown.length;
    const rows = columns(shown.map((place) => [placeName(place), times(place), formatWhen(place.last)]));
    return found.length === 0 ? [] : [[title, rows, ...(left > 0 ? [`  and ${left} more; ${WITH_ALL}`] : []), ...next].join("\n")];
  };
  const parts = [
    ...part(`What ${app.name} tried to reach in the last 30 days, and was blocked:`, false, [`To allow more: erf apps network ${id}`]),
    ...part(`What ${app.name} reached in the last 30 days:`, true, []),
  ];
  // Without a name of one: an app chooses what it looks up, and people copy what they see here.
  const text = parts.length === 0 ? [nothing(given)] : [...parts, `Each time of one: erf traffic --app ${id} --to <place>`, `${t("traffic.text")} ${TIME_ZONE}`];
  return { text: text.join("\n\n"), json: places };
}

/** Of one place, without --all. */
const DAYS = 3;

async function ofPlace(given: Call, asked: string, wanted: string) {
  const { id, app } = await findApp(asked);
  const all = await linesOf(id, given);
  const place = all.find((line) => isAsked(line, wanted));
  if (!place) throw new Error(`${app.name} ${given.flags.blocked ? "was not kept from that" : "did not try to reach that"} in the last 30 days. What it did: erf traffic --app ${id}`);
  const ofIt = all.filter((line) => line.to === place.to && line.id === place.id);
  // One after another: the box reads only a few logs at a time.
  const lines = await Array.fromAsync(given.flags.all ? ofIt : ofIt.slice(0, DAYS), async (line) => {
    const which = new URLSearchParams({ to: line.to, id: line.id, day: String(line.day), isAllowed: String(line.isAllowed) });
    return { ...line, ...(await call<ConnectionPage>(`apps/${id}/connections?${which}`)) };
  });
  const blocks = lines.map(({ connections, hasOlder, ...line }) => {
    const clocks = connections.map(({ time, port }) => [formatClock(time, true), ...(port === line.port ? [] : portOf(port))].join(" "));
    const about = [formatDayMonth(line.last), times(line), blocked(line)].filter(Boolean).join(", ");
    return `${about}\n  ${clocks.join("  ") || t("traffic.gone")}${hasOlder ? `  (only the newest ${clocks.length})` : ""}`;
  });
  const hasOlder = ofIt.length > lines.length;
  const more = hasOlder ? [`There is more; ${WITH_ALL}.`] : [];
  return { text: [`${app.name} and ${placeName(place)}:`, ...blocks, ...more, TIME_ZONE].join("\n\n"), json: { lines, hasOlder } };
}

export const TRAFFIC: Command[] = [
  {
    name: "traffic",
    options: { "app <app>": "only this app, with all its places", "to <place>": "each time that the app connected to this place", blocked: "only what was blocked", "search <text>": "only places with this in their name", all: "all of the last 30 days, not only the newest" },
    does: "show what apps connect to, and what the box blocked; of all apps or of one",
    more: "To change what an app can reach: erf apps network <app>",
    examples: ["erf traffic", "erf traffic --app immich --blocked", "erf traffic --app immich --to github.com", "erf traffic --search github"],
    routes: ["GET traffic", "GET apps/:id/traffic", "GET apps/:id/connections"],
    run: async (call) => {
      const { app, to: place, search } = call.values;
      if (place !== undefined && app === undefined) throw new WrongUse("--to goes with --app");
      if (place !== undefined && search) throw new WrongUse("--search goes without --to");
      return app === undefined ? ofAll(call) : place === undefined ? ofApp(call, app) : ofPlace(call, app, place);
    },
  },
];
