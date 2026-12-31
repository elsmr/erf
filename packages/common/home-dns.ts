// DNS for the home, as far as both root (box/home-dns.ts) and the dashboard (server/home-dns.ts) know it.
import { exec } from "./lib.ts";

/** How it goes, for the dashboard. Only there while it is on. */
export const NOW = "/run/erf/home-dns.json";
/** `app`: since when the one that people picked answers, or doesn't, in Unix seconds. `asks`: whom, for all but its own names. `devices`: how many asked today. `circle`: everyone that it could ask asks the box. `down`: Unbound doesn't come back. */
export type Now = { asks: string[]; devices: number; problem: "circle" | "down" | null; app: { answers: boolean; since: number } | null };

/** Where the box is at home, and its router. Null without a network. */
export async function homeNow(): Promise<{ ip: string; router: string } | null> {
  const { stdout } = await exec("ip", ["-4", "-json", "route", "show", "default"]);
  const route = (JSON.parse(stdout || "[]") as { gateway?: string; prefsrc?: string }[]).find(({ gateway, prefsrc }) => gateway && prefsrc);
  return route ? { ip: route.prefsrc!, router: route.gateway! } : null;
}
