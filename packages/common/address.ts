// The box's own address with HTTPS, as far as both root (box/address.ts) and the dashboard (packages/box/address.ts) know it.
import type { AppNetwork } from "@erf/contract/request.ts";
import { readJson } from "./lib.ts";

/** How it goes, for the dashboard. Also right after a start, before anything was looked at. */
export const NOW = "/var/lib/erf/address-now.json";
/** There while the tunnel runs; see modules/address.nix. */
export const TUNNEL_UP = "/run/erf/tunnel-up";

export type Asked = { action: string; by: unknown; domain?: string; key?: string; goOn?: boolean; app?: string };

export const addressNow = () => readJson<{ address?: string | null }>("/etc/erf/apps.json").address ?? null;
export const openNow = () =>
  Object.values(readJson<{ apps: Record<string, { enabled: boolean; network: AppNetwork }> }>("/etc/erf/apps.json").apps).flatMap(({ enabled, network: { ingress } }) =>
    enabled && ingress.from === "public" && ingress.name ? [ingress.name] : [],
  );
