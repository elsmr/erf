// What a page shows of now, as it happens: numbers and log lines, sent as server-sent events. See LiveEvents in request.ts.
// Measuring and reading the journal happens once, whoever looks.

import { Refused } from "@erf/common/codes.ts";
import { fits, follow, logOf, PAGE } from "./journal.ts";
import { kindsIn, type Metering } from "./metrics.ts";
import { type Caller, mayDo, stillThere } from "./people.ts";
import { type LiveEvents, type LogLine, type LogPage, type MetricsKind, type MetricsRange, RANGES } from "@erf/contract/request.ts";

const ALIVE_EVERY = 15_000;
// A browser opens six connections to the box; the others are for what people do.
const MAX_PER_DEVICE = 4;
const MAX_VIEWERS = 60;
/** Bytes that wait for a slow one. */
const MAX_BEHIND = 2 ** 20;

type Viewer = { device: string; send: Send; end: () => void };
type WhenDone = (stop: () => void) => void;
type Send = <E extends keyof LiveEvents>(event: E, data: LiveEvents[E], id?: string) => void;
/** Oldest first. */
const viewers = new Set<Viewer>();
setInterval(() => {
  for (const viewer of viewers) viewer.send("alive", {});
}, ALIVE_EVERY);

const encoder = new TextEncoder();

type Ask = { caller: Caller; query: URLSearchParams; request: Request; metering: Metering; sliceOf: (app: string) => string | undefined };

export function openLive({ caller, query, request, metering, sliceOf }: Ask): Response {
  const [app, wantsLog] = [query.get("app"), query.has("log")];
  const range = query.has("range") ? RANGES.find((one) => one === query.get("range")) : null;
  const kinds = kindsIn(query);
  const slice = app === null ? undefined : sliceOf(app);
  if (app !== null && slice === undefined) throw new Refused(404, "unknown app");
  if (range === undefined) throw new Refused(400, "unknown range");
  if (kinds === undefined) throw new Refused(400, "unknown numbers");
  const isAllowed = (who: Caller) => mayDo(who, "status.read") && (!wantsLog || mayDo(who, "apps.logs"));
  if (!isAllowed(caller)) throw new Refused(403, "You can’t do that here. Ask an Admin");
  if (viewers.size >= MAX_VIEWERS) throw new Refused(503, "Too many people are looking. Try again in a moment");

  const device = caller === "root" ? "root" : caller.device.id;
  const others = [...viewers].filter((viewer) => viewer.device === device);
  for (const viewer of others.slice(0, Math.max(0, others.length - MAX_PER_DEVICE + 1))) {
    viewer.send("elsewhere", {});
    viewer.end();
  }

  const own: { end?: () => void } = {};
  const body = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        const stops = new Set<() => void>();
        const gone = new AbortController();
        const end = () => {
          if (!viewers.delete(viewer)) return;
          gone.abort();
          for (const stop of stops) stop();
          try {
            controller.close();
          } catch {
            // The other side closed it.
          }
        };
        const send: Send = (event, data, id) => {
          if (!viewers.has(viewer)) return;
          const now = caller === "root" ? caller : stillThere(caller);
          if (!now || !isAllowed(now) || (controller.desiredSize ?? 0) < 0) return end();
          controller.enqueue(encoder.encode(`event: ${event}\n${id === undefined ? "" : `id: ${id}\n`}data: ${JSON.stringify(data)}\n\n`));
        };
        const viewer: Viewer = { device, send, end };
        /** At once when it ended while something was being started. */
        const whenDone: WhenDone = (stop) => void (viewers.has(viewer) ? stops.add(stop) : stop());
        viewers.add(viewer);
        own.end = end;
        request.signal.addEventListener("abort", end);

        if (range) sendNumbers(send, whenDone, metering, app, range, kinds);
        if (wantsLog && app !== null && slice !== undefined) {
          sendLog(send, whenDone, app, slice, query, gone.signal, end).catch((error: unknown) => {
            // It connects again by itself, and goes on after its last line.
            if (!(error instanceof Refused)) console.error(`the log of ${app}:`, error);
            end();
          });
        }
      },
      cancel: () => own.end?.(),
    },
    { highWaterMark: MAX_BEHIND, size: (chunk) => chunk?.byteLength ?? 0 },
  );
  return new Response(body, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-store", "x-content-type-options": "nosniff" },
  });
}

function sendNumbers(send: Send, whenDone: WhenDone, metering: Metering, app: string | null, range: MetricsRange, kinds: MetricsKind[]) {
  send("metrics", metering.of(app, range, kinds));
  whenDone(metering.listen(() => send("point", metering.newest(app, range, kinds))));
}

async function sendLog(
  send: Send,
  whenDone: WhenDone,
  app: string,
  slice: string,
  query: URLSearchParams,
  signal: AbortSignal,
  end: () => void,
) {
  // What comes in while the page before it is being read.
  const early: LogLine[] = [];
  const pass = ({ lines, ...page }: LogPage, isStart = false) => {
    const wanted = isStart ? lines : lines.filter((line) => fits(line, query));
    if (wanted.length > 0 || isStart) send("log", { ...page, lines: wanted, isStart }, wanted.at(-1)?.id);
  };
  // Of that page, once it is there: they can still come in after it, as following looks only now and then.
  const known = new Set<string | null>();
  const add = (lines: LogLine[]) => pass({ lines: lines.filter(({ id }) => !known.has(id)), hasOlder: false });
  whenDone(await follow(app, slice, { lines: (lines) => (known.size === 0 ? void early.push(...lines) : add(lines)), ended: end }));

  const only = Object.fromEntries(["part", "search"].flatMap((key) => (query.get(key) ? [[key, query.get(key)!]] : [])));
  const after = query.get("after");
  const missed = after ? await logOf(app, slice, new URLSearchParams({ ...only, after }), signal) : null;
  // More than a page behind: what is new now matters more.
  const isStart = missed === null || missed.lines.length >= PAGE;
  const page = isStart ? await logOf(app, slice, new URLSearchParams(only), signal) : missed;
  pass(page, isStart);
  // With `after`, also when that is null: from here on, new lines go straight through.
  for (const id of [after, ...page.lines.map(({ id }) => id)]) known.add(id);
  // They are in order, so what comes before one of those is older still.
  add(early.slice(early.findLastIndex(({ id }) => known.has(id)) + 1));
}
