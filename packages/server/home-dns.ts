// What the dashboard knows of DNS for the home: see box/home-dns.ts.
import { homeNow, NOW, type Now } from "@erf/common/home-dns.ts";
import { readIfThere } from "@erf/common/lib.ts";
import type { AppPatch, ApplyStatus, HomeDnsInfo, HomeDnsSetting, Notice } from "@erf/contract/request.ts";

/** `asked`: what is not done yet. `last`: how the last change went. */
export async function homeDnsInfo(setting: HomeDnsSetting | null = null, asked: AppPatch[], last?: ApplyStatus): Promise<HomeDnsInfo> {
  const [home, now] = [await homeNow().catch(() => null), readIfThere<Now>(NOW)];
  const next = asked.at(-1);
  return {
    isOn: setting !== null,
    ip: home?.ip ?? null,
    devices: now?.devices ?? null,
    problem: now?.problem ?? null,
    busy: next ? (next.homeDns ? "on" : "off") : null,
    failure: !next && (last?.state === "failed" || last?.state === "reverted") ? (last.reason ?? "unknown reason") : null,
  };
}

export async function homeDnsNotices(setting: HomeDnsSetting | null = null): Promise<Notice[]> {
  if (!setting) return [];
  const { ip, problem } = await homeDnsInfo(setting, []);
  const about = { kind: "home-dns", level: "warn", since: null } as const;
  return [
    ...(ip !== null && ip !== setting.ip ? [{ ...about, id: `home-dns-moved-${ip}`, problem: "moved", ip, canDismiss: true } as const] : []),
    ...(problem ? [{ ...about, id: "home-dns-circle", problem, canDismiss: false } as const] : []),
  ];
}
