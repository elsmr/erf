import type { BoxInfo } from "@erf/contract/request.ts";
import { type Call, call, type Command } from "./command.ts";

async function timeZone(_: Call, wanted?: string) {
  if (wanted !== undefined) await call("time-zone", { timeZone: wanted });
  const { name, isFixed } = (await call<BoxInfo>("apps")).timeZone!;
  const zone = name ?? "UTC";
  const time = new Date().toLocaleTimeString("en-GB", { timeZone: zone, timeStyle: "short" });
  const how = isFixed ? "It is set in host.nix, and can only be changed there." : "To change it: erf time-zone set <zone>";
  const later = wanted === undefined ? "" : "\nAn app that uses it gets it when it next starts.";
  return { text: `${zone}, where it is ${time} now${later}\n\n${how}`, json: { name, isFixed } };
}

export const TIME_ZONES: Command[] = [
  { name: "time-zone", does: "show the time zone of the box, for nightly backups and the times here", examples: ["erf time-zone"], routes: [], run: timeZone },
  {
    name: "time-zone set",
    args: ["<zone>"],
    does: "give the box another time zone; an app that uses it gets it when it next starts",
    more: "All there are: timedatectl list-timezones",
    examples: ["erf time-zone set Europe/Vienna"],
    routes: ["POST time-zone"],
    run: timeZone,
  },
];
