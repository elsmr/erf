// A change to an app is finished whatever happens during it: its process is killed, or the power goes off. Needs a box that
// checks/01 just was on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { cutPowerDuring, moments, onBox } from "../box.ts";
import { agrees, answers, asks, ends, IN_SWITCH, JACKETT } from "./begin.ts";

setDefaultTimeout(400_000);
const resumed = async () => Number(await onBox('journalctl -b -u erf-apply -o cat | grep -c "resuming an interrupted apply" || true'));

test("erf-apply is killed during an install", async () => {
  const state = await onBox(`${asks("killed", '{"app":"jackett","enabled":true}')}; ${IN_SWITCH}
    systemctl kill -s KILL erf-apply.service; jq -r .state /var/lib/erf/apply/killed.json`);
  expect(state).toBe("applying");
  expect((await ends("killed")).state).toBe("applied");
  expect(await resumed(), "control: the kill did interrupt it").toBeGreaterThan(0);
  await answers(JACKETT);
  await agrees();
});

const seconds = (count: number) => ({ when: `${count} s after it began`, wait: `sleep ${count}` });
const switching = { when: "while the box switches", wait: IN_SWITCH };
const applied = { when: "right after it was done", wait: 'until [ "$(state)" = applied ]; do sleep 0.1; done' };
// The last one twice: only from a version that has started, the next one's line in the start menu gets no count.
const all = [switching, ...[0, 1, 2, 3, 4, 5, 6].map(seconds), switching, applied, applied];

// A cut drops whatever the box had not written out yet.
for (const [index, { when, wait }] of moments(all, [switching, applied]).entries()) {
  const running = index % 2 === 1;
  test(`the power goes off ${when}, as the app is ${running ? "started" : "stopped"} (${index + 1})`, async () => {
    const id = `cut-${index}`;
    // Without the choice for backups there would be no new system.
    await cutPowerDuring(`state() { jq -r .state /var/lib/erf/apply/${id}.json 2> /dev/null || true; }
      ${asks(id, JSON.stringify({ app: "jackett", running, backup: { ".": running } }))}
      until [ -n "$(state)" ]; do sleep 0.1; done
      ${wait}; echo cue; sleep 60`);
    expect((await ends(id)).state).toBe("applied");
    const interrupted = await resumed();
    if (wait === IN_SWITCH) expect(interrupted, "control: the power cut did interrupt it").toBe(1);
    await onBox(`git -C /etc/nixos fsck --no-dangling
      nix store verify --no-trust --recursive /run/current-system`);
    if (running) await answers(JACKETT);
    else expect(await onBox("systemctl is-active erf-app-jackett.target || true")).toBe("inactive");
    await agrees();
    console.log(`interrupted: ${interrupted}`);
  });
}
