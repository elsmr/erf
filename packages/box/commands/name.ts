import type { Session } from "@erf/contract/request.ts";
import { call, type Command } from "./command.ts";

async function show() {
  const { hostName, name = null } = await call<Session>("session");
  const back = name === null ? "" : `\nTo go back to ${hostName}: erf name reset`;
  return { text: `${name ?? hostName}\n\nIts address is http://${hostName}.local\nTo change the name: erf name set <name>${back}`, json: { name } };
}

async function set(name: string | null) {
  await call("look", { name });
  return show();
}

export const NAME: Command[] = [
  { name: "name", does: "show what the box is called on screen", examples: ["erf name"], routes: [], run: show },
  {
    name: "name set",
    args: ["<name>"],
    does: "call the box something else on screen; its address stays",
    more: "A name with a space in it goes between quotes.",
    examples: ["erf name set Maple", 'erf name set "Living room"'],
    routes: ["POST look"],
    run: (_, name: string) => set(name),
  },
  { name: "name reset", does: "call the box by its host name again", examples: ["erf name reset"], routes: ["POST look"], run: () => set(null) },
];
