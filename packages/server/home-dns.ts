// What the dashboard knows of DNS for the home: see box/home-dns.ts.
import { homeNow, NOW, type Now } from "@erf/common/home-dns.ts";
import { readIfThere } from "@erf/common/lib.ts";
import type { AppPatch, ApplyStatus, HomeDnsInfo, Notice } from "@erf/contract/request.ts";

type Setting = { ip: string | null; app: string | null } | null | undefined;
/** Seconds: about as long as an app takes to start again, which is nothing to tell. */
const SHORTLY = 90;

const isAway = (now: Now | null) => now?.app?.answers === false && Date.now() / 1000 - now.app.since > SHORTLY;

/** `apps`: that could answer. `asked`: what is not done yet. `last`: how the last change went. */
export async function homeDnsInfo(setting: Setting, apps: HomeDnsInfo["apps"], asked: AppPatch[], last?: ApplyStatus): Promise<HomeDnsInfo> {
  const [home, now] = [await homeNow().catch(() => null), readIfThere<Now>(NOW)];
  const next = asked.at(-1);
  return {
    isOn: Boolean(setting),
    ip: home?.ip ?? null,
    devices: now?.devices ?? null,
    app: setting?.app ?? null,
    apps,
    isAway: isAway(now),
    problem: now?.problem ?? null,
    busy: next ? (next.homeDns ? "on" : "off") : null,
    failure: !next && (last?.state === "failed" || last?.state === "reverted") ? (last.reason ?? "unknown reason") : null,
  };
}

export async function homeDnsNotices(setting: Setting): Promise<Notice[]> {
  if (!setting) return [];
  const { ip, problem, app, isAway } = await homeDnsInfo(setting, [], []);
  const about = { kind: "home-dns", level: "warn", since: null } as const;
  return [
    ...(ip !== null && ip !== setting.ip ? [{ ...about, id: `home-dns-moved-${ip}`, problem: "moved", ip, canDismiss: true } as const] : []),
    ...(problem ? [{ ...about, id: `home-dns-${problem}`, problem, canDismiss: false } as const] : []),
    ...(app && isAway ? [{ ...about, id: `home-dns-away-${app}`, problem: "away", app, canDismiss: false } as const] : []),
  ];
}
