import type { Session } from "@erf/contract/request.ts";
import { type Call, call, type Command, WrongUse } from "./command.ts";

async function name({ flags }: Call, wanted?: string) {
  if (flags.reset && wanted !== undefined) throw new WrongUse("Give a name or --reset, not both");
  if (flags.reset || wanted !== undefined) await call("look", { name: wanted ?? null });
  const { hostName, name = null } = await call<Session>("session");
  const back = name === null ? "" : `\nTo go back to ${hostName}: erf name --reset`;
  return { text: `${name ?? hostName}\n\nIts address is http://${hostName}.local\nTo change the name: erf name <name>${back}`, json: { name } };
}

export const NAME: Command[] = [
  {
    name: "name",
    args: ["[name]"],
    options: { reset: "back to its host name" },
    does: "show what the box is called on screen, or call it something else; its address stays",
    more: "A name with a space in it goes between quotes.",
    examples: ["erf name", 'erf name "Living room"', "erf name --reset"],
    routes: ["POST look"],
    run: name,
  },
];
