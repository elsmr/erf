// How the dashboard asks root for a change of the SSH keys: see box/ssh.ts.
import { answerOver } from "@erf/common/lib.ts";
import { type Asked, NEVER, peoplesKeys } from "@erf/common/ssh.ts";

/** Whether root did it. */
export const askSsh = async (asked: Asked) => (await answerOver("/run/erf-ssh-ask.sock", JSON.stringify(asked))).trim() === "done";

/** Before someone's rights change, so that a key never outlives them. `until`: 0 for who may have none. */
export async function keepKeys(person: string, until: number | null) {
  const wanted = until === null || until === 0 ? until : Math.min(until, NEVER);
  if (!peoplesKeys().some((key) => key.person === person && key.until !== wanted)) return;
  if (!(await askSsh({ do: "until", person, until: wanted }))) throw new Error(`the box did not change the SSH keys of ${person}`);
}
