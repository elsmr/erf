// Looks for a new version of erf and of its apps, as root: once a day, and when the dashboard asks (erf-updates in modules/apply.nix). Which one is
// the newest is up to versions.ts. The dashboard can't choose one: it only says which one it showed.
import * as fs from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { NEWEST } from "@erf/common/app-file.ts";
import { withBy } from "@erf/common/changes.ts";
import { APPS_FOUND, FOUND, INSTALL_ASKED, LOOK_ASKED, readJson, readSpooled, write } from "@erf/common/lib.ts";
import { OldList, Refused } from "@erf/common/release.ts";
import { type AppsFound, currentVersion, findApps, findVersions, type Found, install, isPushWaiting, isUpdating, newest, WrongClock } from "@erf/common/versions.ts";

const now = () => Math.floor(Date.now() / 1000);
const DAY = 86_400;

function before(): Found {
  try {
    return readJson<Found>(FOUND);
  } catch {
    return { checked: null, problem: null, available: null };
  }
}

function problemOf(error: unknown) {
  if (error instanceof OldList) return "old-list";
  if (error instanceof Refused) return "refused";
  return error instanceof WrongClock ? "clock-wrong" : "unreachable";
}

/** Not what is in it: the dashboard can make a folder of that name, and swap things in there while root deletes them. */
function clear(path: string) {
  if (fs.lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) fs.renameSync(path, `${path}.${now()}`);
  else fs.rmSync(path, { force: true });
}

/** The version that they saw, and who it was. */
function asked() {
  try {
    return withBy(readSpooled(INSTALL_ASKED, 1024).text);
  } catch {
    return [null, null] as const;
  }
}

/** Only the journal says when it doesn't work: these come in the background, and the next look tries again. */
async function lookForApps() {
  try {
    const apps = await findApps();
    // Those that need a newer erf are left out, and a look after its update finds them.
    if (apps) write(APPS_FOUND, { checked: now(), apps: apps.filter(({ manifestVersion }) => manifestVersion <= NEWEST) } satisfies AppsFound);
  } catch (error) {
    console.error("apps:", error instanceof Error ? error.message : error);
  }
}

async function look() {
  // erf-apply takes that in a moment. Without this, what someone asked for would be gone.
  while (fs.existsSync(INSTALL_ASKED) && isPushWaiting()) await sleep(1000);
  const { checked } = before();
  const ago = checked === null ? Infinity : now() - checked;
  // The timer comes every hour, so that a day without internet doesn't cost another day.
  const isDue = fs.existsSync(INSTALL_ASKED) || ago < 0 || ago > (fs.existsSync(LOOK_ASKED) ? 60 : DAY);
  if (!isDue || isUpdating()) return;
  try {
    const index = await findVersions();
    const available = newest(index.erf, currentVersion());
    const isAsked = available !== null && fs.existsSync(INSTALL_ASKED);
    // Nobody should get what they did not read about.
    const [shown, by] = asked();
    const isShown = isAsked && shown === available.version;
    write(FOUND, { checked: now(), problem: isAsked && !isShown ? "newer" : null, available } satisfies Found);
    if (isShown) install(index, available.version, by);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    write(FOUND, { ...before(), problem: problemOf(error) } satisfies Found);
  }
  await lookForApps();
}

try {
  await look();
} finally {
  // Not before: as long as they are there, the dashboard says that it is being done. Left behind, they would start this again.
  for (const path of [LOOK_ASKED, INSTALL_ASKED]) clear(path);
}
