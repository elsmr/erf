// The power goes off while an app starts, at any moment of it, and an app needs long to start after that. Needs a new box
// that checks/01 has been on.
import { expect, setDefaultTimeout, test } from "bun:test";
import { cutPowerDuring, onBox, until } from "../box.ts";
import { claims } from "../person.ts";
import { BUSYBOX, isUp, put, putClosed, putGuest, switches } from "./begin.ts";

setDefaultTimeout(300_000);
// The guest may talk to it, so it has to be there.
await putClosed();
await putGuest();
// When told to, it needs longer than the 60 seconds that it gets.
await put("slow", `  web:
    image: ${BUSYBOX}
    restart: unless-stopped
    command: ["sh", "-c", "[ ! -e /data/slow ] || sleep 80; exec httpd -f -p 9997 -h /etc"]
    stop_grace_period: 1s
    ports: ["9997:9997"]
    volumes: ["./data:/data"]
    healthcheck: { test: ["CMD", "nc", "-z", "127.0.0.1", "9997"], interval: 2s, start_period: 10m }`);
await switches();
const ann = await claims("Ann");
for (const app of ["guest", "slow"]) await ann.installs(app);

/**
 * Docker saves its networks and ports in many steps while it starts and starts an app. Killed after each of them, what it saved
 * is what a power cut leaves; `boot` is how erf-dockerd knows that there was one. The delay is to be in time. Resolves to how
 * many it saved.
 */
const cutOffAfter = async (writes: number) => Number(await onBox(`strace=$(nix build --no-link --print-out-paths nixpkgs#strace.out)/bin/strace log=/tmp/check-saved
  engine() { runuser -u erf-guest -- env XDG_RUNTIME_DIR=/run/user/$(id -u erf-guest) systemctl --user "$@" erf-engine; }
  saved() { grep -c "fdatasync(.*= 0" $log || true; }
  engine stop; : > $log; engine start --no-block
  until docker=$(pgrep -u erf-guest -x dockerd); do :; done
  kill -STOP $docker
  $strace -f -p $docker -e trace=fdatasync -e inject=fdatasync:delay_exit=100000 -o $log > /dev/null 2>&1 &
  until grep -q TracerPid:.[1-9] /proc/$docker/status; do sleep 0.02; done
  kill -CONT $docker
  isFar() { [ $(saved) -ge ${writes} ] || curl -s -m 5 -o /dev/null localhost:9993; }
  for _ in $(seq 3000); do ! isFar || break; sleep 0.01; done; isFar || fail "it saved $(saved) times, and doesn't answer either"
  saved; before=$(engine show -P MainPID); kill -KILL $docker; echo cut > /data/realms/guest/boot; wait
  isBack() { [ "$(engine show -P MainPID)" != $before ] && engine is-active -q; }; until_true isBack
  systemctl restart erf-app-guest > /dev/null 2>&1 || true`));

test("cut off anywhere in starting, the app comes back", async () => {
  // Two at a time: a step is two writes.
  for (const writes of Array.from({ length: 50 }, (_, index) => 2 * (index + 1))) {
    const saved = await cutOffAfter(writes);
    await until(`the app is back, cut off after ${writes} writes`, () => isUp("guest"), 10);
    if (saved >= writes) continue;
    console.log(`all of ${saved} writes`);
    expect(writes, "control: it saves something, and there is an end to it").toBeWithin(21, 100);
    return;
  }
  throw new Error("control: there is no end to it");
}, 900_000);

test("an app that needs longer to start than it gets, as a database that repairs itself, is not made anew at each try", async () => {
  await cutPowerDuring("touch /data/apps/slow/data/slow; sync -f /data/apps/slow; echo cue; sleep 60");
  await until("the app is up", () => isUp("slow"), 280);
  expect(Number(await onBox("systemctl show -P NRestarts erf-app-slow")), "control: it was not there at the first try").toBeGreaterThan(0);
  await onBox("rm /data/apps/slow/data/slow");
}, 400_000);
