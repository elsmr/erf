// What the box has to say, in sentences: its messages and its history. For the pages, and for `erf` on the box.
import type { AccessChange, BoxInfo, Destination, HistoryLine, Notice } from "./request.ts";
import { formatDate, formatWhen, makersVersion, oldDataText, placeName, roleName, sentence, t } from "./text.ts";

/** Buttons of one message. With more apps than this it only names them: their tiles have a sign. */
export const MOST_STEPS = 3;

export const appName = (box: BoxInfo, app: string) => box.apps[app]?.name ?? app;

export function wordsFor(notice: Notice, box: BoxInfo, boxName: string): { title: string; text: string } {
  const names = { box: boxName };
  switch (notice.kind) {
    case "undo-stuck":
      return { title: t("notice.stuck", names), text: t("notice.stuck.text", names) };
    case "box-full":
      return { title: t("notice.full", names), text: t("notice.full.text") };
    case "unsaved":
      return { title: t("notice.unsaved", names), text: t("notice.unsaved.text", { ...names, files: `${notice.files.slice(0, MOST_STEPS).join(", ")}${notice.files.length > MOST_STEPS ? ", …" : ""}` }) };
    case "backup-none":
      return { title: t("notice.backupNone", names), text: t("notice.backupNone.text") };
    case "backup-code-unseen":
      return { title: t("sheet.missing"), text: t("sheet.missing.text", names) };
    case "backup-late":
      return notice.since === null
        ? { title: t("notice.backupNever"), text: t("notice.backupNever.text", names) }
        : { title: t("notice.backupLate", { when: formatWhen(notice.since) }), text: t("notice.backupLate.text", names) };
    case "address-taken":
      return {
        title: t("notice.address", { box: boxName, address: `http://${notice.address}` }),
        text: t("notice.address.text", { name: box.hostName }),
      };
    case "address-ends":
      return { title: t("notice.https", names), text: t("notice.https.text") };
    case "tunnel-down":
      return { title: t("notice.tunnel"), text: t("notice.tunnel.text") };
    case "guessing":
      return { title: t("notice.guessing", { app: appName(box, notice.app) }), text: t("notice.guessing.text", { app: appName(box, notice.app) }) };
    case "remote-ends":
      return { title: t("notice.remote"), text: t("notice.remote.text", names) };
    case "ssh-key":
      return { title: t("notice.sshKey", { person: notice.person, key: notice.key }), text: t("notice.sshKey.text", names) };
    case "remote-moved":
      return { title: t("notice.moved"), text: t("notice.moved.text", names) };
    case "home-dns":
      return notice.problem === "moved"
        ? { title: t("notice.homeDns.moved", { box: boxName, ip: notice.ip }), text: t("notice.homeDns.moved.text", { ip: notice.ip }) }
        : notice.problem === "away"
          ? { title: t("notice.homeDns.away", { app: appName(box, notice.app) }), text: t("notice.homeDns.away.text", names) }
          : { title: t("notice.homeDns.circle"), text: t(`homeDns.${notice.problem}`, names) };
    case "update-available":
      return { title: t("notice.update", names), text: t("notice.update.text", { version: notice.version }) };
    case "app-updates": {
      const apps = notice.apps.map((app) => appName(box, app));
      return { title: t("notice.apps", { count: apps.length, app: apps[0]! }), text: `${apps.length > MOST_STEPS ? `${apps.join(", ")}. ` : ""}${t("notice.apps.text")}` };
    }
    case "updating":
      return { title: t("notice.updating", names), text: t("notice.updating.text", names) };
    case "update-failed":
      return notice.reverted
        ? { title: t("notice.updateUndone", names), text: `${t("updates.back", names)} ${t(notice.hasOldData ? "updates.back.some" : "updates.back.same")}` }
        : { title: t("notice.updateFailed", names), text: t("updates.nothing", names) };
    case "app-down":
      if (notice.failing) return { title: t("notice.part", { app: appName(box, notice.app) }), text: [notice.failing.length > 0 && t("notice.part.which", { parts: notice.failing.join(", ") }), t("notice.down.text", names)].filter(Boolean).join(" ") };
      return { title: t("notice.down", { app: appName(box, notice.app) }), text: t("notice.down.text", names) };
    case "change-failed": {
      const reason = notice.code ? t(`reason.${notice.code}`) : sentence(notice.reason);
      if (notice.dataFrom !== undefined) {
        const app = appName(box, notice.app);
        return { title: t("notice.update-app.undone", { app }), text: `${reason} ${t("updates.back", { box: app })} ${oldDataText(app, notice.dataFrom, notice.time, boxName)}` };
      }
      // It works, so the box refused the change before it began.
      if (notice.action === "folders" && !notice.reverted && box.apps[notice.app]?.healthy) return { title: t("notice.folders.refused", { app: appName(box, notice.app) }), text: reason };
      return {
        title: t(notice.action === "update" ? "notice.update-app" : `notice.${notice.action}`, { app: appName(box, notice.app) }),
        text: notice.action === "folders" && !notice.reverted ? `${reason} ${t("notice.folders.next")}` : notice.reverted ? `${reason} ${t(notice.action === "network" ? "notice.reverted.network" : "notice.reverted", { app: appName(box, notice.app) })}` : reason,
      };
    }
  }
}

/** When it happened, where the text doesn't say that already. */
export const timeOf = (notice: Notice) => (notice.kind === "app-updates" || notice.kind.startsWith("backup-") || "dataFrom" in notice ? null : notice.since);

// --- history ---

const placeOf = ({ to, id, name }: Destination) => (id === "*" && to !== "app" ? t(`history.reach.${to}`) : name);

const accessKey = ({ before, after }: AccessChange) =>
  after === null ? "history.folder-taken" : before === "change" ? "history.folder-less" : `history.folder-${after}` as const;

/** What happened, in a few short sentences: installing an app can also change what it reaches. */
export function sentencesOf(line: HistoryLine, box: string): string[] {
  const { by } = line;
  const who = by === null ? t("history.someone") : by === "root" ? t("history.root") : by === "box" ? box : by.name;
  switch (line.what) {
    case "install":
    case "remove":
    case "start":
    case "stop":
    case "backup":
    case "network":
    case "folders":
    case "inputs":
    case "variables": {
      const { what, app, more = [], less = [], from, ports = [], mdns = {}, inputs = [], variables = [], folders = [] } = line;
      return [
        ...(what === "network" || what === "inputs" || what === "variables" || what === "folders" ? [] : [t(`history.${what}`, { who, app })]),
        ...(inputs.length > 0 ? [t("history.inputs", { who, app, what: inputs.join(", ") })] : []),
        ...(variables.length > 0 ? [t(variables.length === 1 ? "history.variable" : "history.variables", { who, app, what: variables.join(", ") })] : []),
        ...(from ? [t(`history.from.${from}`, { who, app })] : []),
        ...ports.map(({ name, from }) => t(`history.port.${from}`, { who, app, port: name })),
        ...(more.length > 0 ? [t("history.more", { who, app, what: more.map(placeOf).join(", ") })] : []),
        ...(less.length > 0 ? [t("history.less", { who, app, what: less.map(placeOf).join(", ") })] : []),
        ...(["query", "respond"] as const).flatMap((can) => (mdns[can] === undefined ? [] : [t(`history.${can}.${mdns[can] ? "on" : "off"}`, { who, app })])),
        ...folders.map((change) => t(accessKey(change), { who, app, folder: change.folder })),
      ];
    }
    case "device-add":
    case "device-remove":
      return [t(`history.${line.what}`, { who, app: line.app, device: line.device })];
    case "folder-add":
    case "folder-remove":
      return [t(`history.${line.what}`, { who, folder: line.folder })];
    case "drive-add":
    case "drive-remove":
      return [t(`history.${line.what}`, { who, drive: line.drive })];
    case "restart":
    case "restore":
    case "put-back":
    case "delete-data":
      return [t(`history.${line.what}`, { who, app: line.app })];
    case "place-add":
    case "place-change":
    case "place-remove":
      return [t(`history.${line.what}`, { who, place: placeName(line.place, line.name) })];
    case "update":
      return [t("history.update", { who, box, version: line.version })];
    case "app-update": {
      const [from, version] = [makersVersion(line.from), makersVersion(line.version)];
      return [from === version ? t("history.app-update.same", { who, app: line.app, box }) : t("history.app-update", { who, app: line.app, from, version })];
    }
    case "app-push":
      return [t("history.app-push", { who, app: line.app, box })];
    case "restore-box":
      return [t(line.hasPeople ? "history.restore-box.people" : "history.restore-box", { who, box })];
    case "deploy":
    case "help-on":
      return [t(`history.${line.what}`, { who, box })];
    case "address-on":
    case "address-off":
      return [t(`history.${line.what}`, { who, box, address: line.address })];
    case "home-dns-app":
      return [line.app === null ? t("history.home-dns-box", { who, box }) : t("history.home-dns-app", { who, app: line.app })];
    case "time-zone":
      return [t(line.isFirst ? "history.time-zone.first" : "history.time-zone", { who, box, zone: line.timeZone })];
    case "remote-on":
      return [t("history.remote-on", { who, box, account: line.account })];
    case "help-off":
    case "remote-off":
    case "home-dns-on":
    case "home-dns-off":
    case "wireguard-on":
    case "code-show":
    case "code-replace":
      return [t(`history.${line.what}`, { who })];
    case "help-ended":
      return [t("history.help-ended")];
    case "sign-in":
    case "claim":
    case "wireguard-add":
    case "wireguard-remove":
      return [t(`history.${line.what}`, { who, device: line.device })];
    case "person-add":
      return [t("history.person-add", { who, person: line.person, role: roleName(line.role) })];
    case "person-invite":
    case "person-withdraw":
    case "person-remove":
      return [t(`history.${line.what}`, { who, person: line.person })];
    case "passkey-add":
    case "passkey-remove":
      return [t(`history.${line.what}`, { who, passkey: line.passkey })];
    case "ssh-add":
    case "ssh-remove":
      return [line.person === null ? t("history.ssh-remove.installer", { who, key: line.key }) : t(`history.${line.what}`, { who, key: line.key, person: line.person })];
    case "person-change": {
      const { person, name, role, expiresAt, isSupport } = line;
      return [
        ...(name !== undefined ? [t("history.person-name", { who, person, name })] : []),
        ...(role !== undefined ? [t("history.person-role", { who, person, role: roleName(role) })] : []),
        ...(expiresAt === null ? [t("history.person-noLastDay", { who, person })] : []),
        ...(typeof expiresAt === "number" ? [t("history.person-lastDay", { who, person, date: formatDate(expiresAt) })] : []),
        ...(isSupport !== undefined ? [t(isSupport ? "history.person-support" : "history.person-noSupport", { who, person })] : []),
      ];
    }
    // From a newer version, which the box went back from.
    default:
      return [t("history.other", { who })];
  }
}
