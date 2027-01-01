// The words of strings.ts, filled in, and times and sizes as people read them: for the pages, and for `erf` on the box.
import type { BackupDisk, BackupPlace } from "./request.ts";
import { en } from "./strings.ts";

type Texts = typeof en;
export type Key = keyof Texts;
type Forms<T> = T extends string ? T : T[keyof T];
type Names<T> = T extends `${string}{${infer Name}}${infer Rest}` ? Name | Names<Rest> : never;
/** A pair is chosen by {count}, also when it isn't in the text. */
type Needed<T> = Names<Forms<T>> | (T extends string ? never : "count");
export type Values<K extends Key, V> = [Needed<Texts[K]>] extends [never] ? [] : [Record<Needed<Texts[K]>, V>];

/** Without anything to fill in. */
export type PlainKey = { [K in Key]: [Needed<Texts[K]>] extends [never] ? K : never }[Key];

const plural = new Intl.PluralRules("en");
// Bun has none.
const { languages = [] }: { languages?: readonly string[] } = navigator;
// Dates as this person is used to, if that goes with the language of the texts.
const locale = languages.find((language) => language.startsWith("en")) ?? "en-GB";

export const template = (key: Key, values: Record<string, unknown>): string => {
  const text: string | { one: string; other: string } = en[key];
  if (typeof text === "string") return text;
  return plural.select(Number(values.count)) === "one" ? text.one : text.other;
};

export const t = <K extends Key>(key: K, ...[values]: Values<K, string | number>) => {
  const known: Record<string, unknown> = values ?? {};
  return template(key, known).replace(/\{(\w+)\}/g, (_, name: string) => String(known[name]));
};

/** What the box is called on screen. */
export const boxNameOf = ({ hostName, name }: { hostName: string; name?: string | null }) =>
  name ?? hostName.replace(/^./, (first) => first.toUpperCase());

/** The server's own words, for what has no code yet: "it broke" → "It broke." */
export const sentence = (text: string) => text.replace(/^./, (first) => first.toUpperCase()).replace(/[^.!?]$/, "$&.");

export const formatDate = (seconds: number) =>
  new Date(seconds * 1000).toLocaleDateString(locale, { dateStyle: "medium" });

export const formatTime = (seconds: number) =>
  new Date(seconds * 1000).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short" });

const NEAR = [
  { offset: 0, key: "when.today" },
  { offset: -1, key: "when.yesterday" },
  { offset: 1, key: "when.tomorrow" },
] as const;

/** "today at 03:12"; what is further away gets its date. */
export const formatWhen = (seconds: number) => {
  const [date, now] = [new Date(seconds * 1000), new Date()];
  const near = NEAR.find(
    ({ offset }) =>
      new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset).toDateString() === date.toDateString(),
  );
  return near ? t(near.key, { time: date.toLocaleTimeString(locale, { timeStyle: "short" }) }) : formatTime(seconds);
};

export const formatClock = (seconds: number, withSeconds = false) =>
  new Date(seconds * 1000).toLocaleTimeString(locale, { timeStyle: withSeconds ? "medium" : "short" });

export const formatWeekday = (seconds: number) => new Date(seconds * 1000).toLocaleDateString(locale, { weekday: "short" });

export const formatDayMonth = (seconds: number) =>
  new Date(seconds * 1000).toLocaleDateString(locale, { day: "numeric", month: "short" });

/** How long ago something started: "12 days", "5 hours". */
export const formatSpan = (since: number) => {
  const minutes = Math.max(0, Math.floor((Date.now() / 1000 - since) / 60));
  if (minutes >= 2 * 24 * 60) return t("span.days", { count: Math.floor(minutes / (24 * 60)) });
  if (minutes >= 60) return t("span.hours", { count: Math.floor(minutes / 60) });
  return t("span.minutes", { count: minutes });
};

export const formatWait = (seconds: number) =>
  seconds > 90 ? t("span.minutes", { count: Math.ceil(seconds / 60) }) : t("span.seconds", { count: seconds });

export const formatRate = (bytes: number) => t("rate", { size: formatBytes(bytes) });

export const formatShare = (share: number) => `${Math.round(share * 100)}%`;
/** For what can be very little, but is something. */
export const formatPart = (share: number) => (share > 0 && share < 0.01 ? "< 1%" : formatShare(share));

/** For what is known to the day: "today", "on Dec 3, 2026". */
export const formatDay = (seconds: number) =>
  formatDate(seconds) === formatDate(Date.now() / 1000) ? t("day.today") : t("day.on", { date: formatDate(seconds) });

export const isOlderThan = (seconds: number, hours: number) => Date.now() / 1000 - seconds > hours * 3600;

export const formatBytes = (bytes: number) => {
  const units = ["KB", "MB", "GB", "TB"];
  const exponent = Math.min(units.length, Math.max(1, Math.floor(Math.log(Math.max(bytes, 1)) / Math.log(1024))));
  const value = bytes / 1024 ** exponent;
  return `${exponent > 2 && value < 10 ? Number(value.toFixed(1)) : value.toFixed(0)} ${units[exponent - 1]}`;
};

/** Seconds, as in dropOldWork in packages/box/backup.ts. */
const KEPT = 7 * 86_400;
/** Of an app that has the data from before an update again. `time`: when that was undone. */
export const oldDataText = (app: string, dataFrom: number, time: number, box: string) =>
  t("updates.back.data", { app, when: formatWhen(dataFrom), box, until: formatDate(time + KEPT) });

export const textOf = (key: string, other: string) => (key in en ? t(key as PlainKey) : other);
/** A role that we have no words for goes by the name it has on the box. */
export const roleName = (role: string) => textOf(`role.${role}`, role);

/** What its maker calls it, without our own number: "4.0.1-3" → "4.0.1". */
export const makersVersion = (version: string) => version.replace(/-\d+$/, "");

export const diskName = ({ label, model }: Partial<BackupDisk>) =>
  [label, model].filter(Boolean).join(", ") || t("place.usb");

/** What people know it by. `name` is what the box calls it. */
export const placeName = (place: BackupPlace | null, name: string) => {
  if (!place) return name;
  if (place.kind === "ssh") return place.host;
  return place.kind === "s3" ? place.bucket : diskName(place);
};
