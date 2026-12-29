// What the dashboard knows of the box's own address with HTTPS, and how it asks root for a change: see box/address.ts.
import * as fs from "node:fs";
import { addressNow, type Asked, NOW, openNow, TUNNEL_UP } from "@erf/common/address.ts";
import { answerOver, readIfThere } from "@erf/common/lib.ts";
import type { AddressAnswer, AddressInfo, Notice } from "@erf/contract/request.ts";

const DAY = 86_400;

export function addressInfo(): AddressInfo {
  const domain = addressNow();
  // With an address but without the rest, as when only state.json was put back, a new key helps.
  const unknown: AddressInfo = domain ? { state: "on", domain, zone: domain, ip: "", until: null, problem: "key-wrong" } : { state: "off" };
  return readIfThere<AddressInfo>(NOW) ?? unknown;
}

/** It is renewed a month before the end. */
export function addressNotices(): Notice[] {
  const info = addressInfo();
  const isLate = info.state === "on" && info.problem !== undefined && info.until !== null && info.until < Date.now() / 1000 + 14 * DAY;
  // Or for a moment after each start.
  const isDown = info.state === "on" && process.uptime() > 600 && openNow().length > 0 && (!fs.existsSync(TUNNEL_UP) || info.problem === "name-in-use");
  return [
    ...(isLate ? [{ kind: "address-ends", id: "address-ends", level: "warn", since: null, canDismiss: false } as const] : []),
    ...(isDown ? [{ kind: "tunnel-down", id: "tunnel-down", level: "warn", since: null, canDismiss: false } as const] : []),
  ];
}

export const askAddress = async (asked: Asked): Promise<AddressAnswer> => JSON.parse(await answerOver("/run/erf-address-ask.sock", JSON.stringify(asked)));

/**
 * The proxy asks who someone is when they open something, and that can stay open for days. Loading its settings again ends all
 * of it for apps with the box's sign-in in front; whoever may be there is back in a moment.
 */
export function endStreams() {
  if (process.env.ERF_OWN_ADDRESS) askAddress({ action: "end-streams", by: "box" }).catch((error: unknown) => console.error("ending what is open in apps:", error));
}
