// What is said about backups, for the pages and for `erf` on the box.
import type { BackupInfo, BackupPlace, BackupWarning, RestoreInfo } from "./request.ts";
import { type PlainKey, t } from "./text.ts";

/** Some kilobytes, such as of the folders themselves. */
export const isTrace = (size: number) => size < 100_000;
export const isRestoring = (restore?: RestoreInfo) => restore?.state === "fetching" || restore?.state === "placing";

export type AppBackup = BackupInfo["apps"][string];
export type Folder = AppBackup["folders"][string];
export type FolderBackup = BackupInfo["folders"][string];

export const folderName = (path: string, folder: Folder) => folder.name ?? (path === "." ? t("use.data") : path);
/** Without what is next to the folders with a name, if that is nothing real. Never hidden while it is not backed up. */
export const shownFolders = (folders: AppBackup["folders"]) =>
  Object.entries(folders).filter(([path, { on, size }], _, all) => path !== "." || all.length === 1 || !on || size === null || !isTrace(size));

/** Not a problem but a choice: someone switched it off. */
export const isChoice = ({ code }: BackupWarning) => code === "off" || code === "partly-off";
/** `about`: one app or shared folder, instead of a place or the box. */
export const troubleOf = ({ code }: BackupWarning, about?: "app" | "folder"): PlainKey => {
  if (about === "app" && code === "busy") return "trouble.busy.app";
  if (about === "folder" && code === "app-stuck") return "trouble.app-stuck.folder";
  return `trouble.${code}`;
};
export const restoreTroubleOf = ({ code }: BackupWarning): PlainKey =>
  code === "box-full" || code === "app-stuck" || code === "gone" || code === "busy" ? `trouble.${code}.restore` : `trouble.${code}`;
/** It can also wait for the files of a shared folder, with its own data in place. */
export const appTroubleOf = ({ warning, waiting }: AppBackup): PlainKey | null => {
  if (!warning || isChoice(warning)) return null;
  return warning.code === "waiting" && !waiting ? "trouble.waiting.folder" : troubleOf(warning, "app");
};

/** What needs someone, apart from choices. A box without a backup place has one problem, not one per app. */
export const problemsOf = ({ places, config, apps, folders }: BackupInfo) =>
  [...Object.values(places), config, ...Object.values(apps), ...Object.values(folders)].flatMap(({ warning }) =>
    warning && !isChoice(warning) ? [warning] : [],
  );

const NAMES: Record<BackupPlace["kind"], string> = { ssh: "offsite", s3: "s3", disk: "usb" };
/** What the box will call it. Free among those there are: saving under a name that is taken changes that one. */
export const newName = (kind: BackupPlace["kind"], taken: string[]) => {
  const names = [NAMES[kind], ...taken.map((_, i) => `${NAMES[kind]}-${i + 2}`)];
  return names.find((name) => !taken.includes(name)) ?? NAMES[kind];
};
