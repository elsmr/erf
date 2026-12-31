import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { get } from "@/lib/api"
import { makersVersion } from "@/lib/app"
import { placeName } from "@/lib/backups"
import { may, roleName } from "@/lib/people"
import { links } from "@/lib/route"
import { formatDate, formatWhen, sentence, t } from "@/lib/text"
import type { AccessChange, BoxInfo, Destination, HistoryLine, HistoryPage } from "@erf/contract/request.ts"
import { Back, Rows, Title } from "./parts.tsx"

const nameOf = ({ to, id, name }: Destination) => (id === "*" && to !== "app" ? t(`history.reach.${to}`) : name)

const accessKey = ({ before, after }: AccessChange) =>
  after === null ? "history.folder-taken" : before === "change" ? "history.folder-less" : `history.folder-${after}` as const

/** What happened, in a few short sentences: installing an app can also change what it reaches. */
function sentencesOf(line: HistoryLine, box: string): string[] {
  const { by } = line
  const who = by === null ? t("history.someone") : by === "root" ? t("history.root") : by === "box" ? box : by.name
  switch (line.what) {
    case "install":
    case "remove":
    case "start":
    case "stop":
    case "backup":
    case "network":
    case "folders":
    case "inputs": {
      const { what, app, more = [], less = [], from, ports = [], inputs = [], folders = [] } = line
      return [
        ...(what === "network" || what === "inputs" || what === "folders" ? [] : [t(`history.${what}`, { who, app })]),
        ...(inputs.length > 0 ? [t("history.inputs", { who, app, what: inputs.join(", ") })] : []),
        ...(from ? [t(`history.from.${from}`, { who, app })] : []),
        ...ports.map(({ name, from }) => t(`history.port.${from}`, { who, app, port: name })),
        ...(more.length > 0 ? [t("history.more", { who, app, what: more.map(nameOf).join(", ") })] : []),
        ...(less.length > 0 ? [t("history.less", { who, app, what: less.map(nameOf).join(", ") })] : []),
        ...folders.map((change) => t(accessKey(change), { who, app, folder: change.folder })),
      ]
    }
    case "device-add":
    case "device-remove":
      return [t(`history.${line.what}`, { who, app: line.app, device: line.device })]
    case "folder-add":
    case "folder-remove":
      return [t(`history.${line.what}`, { who, folder: line.folder })]
    case "restart":
    case "restore":
    case "put-back":
    case "delete-data":
      return [t(`history.${line.what}`, { who, app: line.app })]
    case "place-add":
    case "place-change":
    case "place-remove":
      return [t(`history.${line.what}`, { who, place: placeName(line.place, line.name) })]
    case "update":
      return [t("history.update", { who, box, version: line.version })]
    case "app-update": {
      const [from, version] = [makersVersion(line.from), makersVersion(line.version)]
      return [from === version ? t("history.app-update.same", { who, app: line.app, box }) : t("history.app-update", { who, app: line.app, from, version })]
    }
    case "app-push":
      return [t("history.app-push", { who, app: line.app, box })]
    case "restore-box":
      return [t(line.hasPeople ? "history.restore-box.people" : "history.restore-box", { who, box })]
    case "deploy":
    case "help-on":
      return [t(`history.${line.what}`, { who, box })]
    case "address-on":
    case "address-off":
      return [t(`history.${line.what}`, { who, box, address: line.address })]
    case "home-dns-app":
      return [line.app === null ? t("history.home-dns-box", { who, box }) : t("history.home-dns-app", { who, app: line.app })]
    case "remote-on":
      return [t("history.remote-on", { who, box, account: line.account })]
    case "help-off":
    case "remote-off":
    case "home-dns-on":
    case "home-dns-off":
    case "wireguard-on":
    case "code-show":
    case "code-replace":
      return [t(`history.${line.what}`, { who })]
    case "help-ended":
      return [t("history.help-ended")]
    case "sign-in":
    case "claim":
    case "wireguard-add":
    case "wireguard-remove":
      return [t(`history.${line.what}`, { who, device: line.device })]
    case "person-add":
      return [t("history.person-add", { who, person: line.person, role: roleName(line.role) })]
    case "person-invite":
    case "person-withdraw":
    case "person-remove":
      return [t(`history.${line.what}`, { who, person: line.person })]
    case "passkey-add":
    case "passkey-remove":
      return [t(`history.${line.what}`, { who, passkey: line.passkey })]
    case "ssh-add":
    case "ssh-remove":
      return [line.person === null ? t("history.ssh-remove.installer", { who, key: line.key }) : t(`history.${line.what}`, { who, key: line.key, person: line.person })]
    case "person-change": {
      const { person, name, role, expiresAt, isSupport } = line
      return [
        ...(name !== undefined ? [t("history.person-name", { who, person, name })] : []),
        ...(role !== undefined ? [t("history.person-role", { who, person, role: roleName(role) })] : []),
        ...(expiresAt === null ? [t("history.person-noLastDay", { who, person })] : []),
        ...(typeof expiresAt === "number" ? [t("history.person-lastDay", { who, person, date: formatDate(expiresAt) })] : []),
        ...(isSupport !== undefined ? [t(isSupport ? "history.person-support" : "history.person-noSupport", { who, person })] : []),
      ]
    }
    // From a newer version, which the box went back from.
    default:
      return [t("history.other", { who })]
  }
}

const ask = (before?: number) => get<HistoryPage>(`history${before === undefined ? "" : `?before=${before}`}`)

export function History({ box, boxName }: { box: BoxInfo; boxName: string }) {
  const [page, setPage] = useState<HistoryPage>()
  const [hasFailed, setHasFailed] = useState(false)
  const load = (before?: number, shown: HistoryLine[] = []) =>
    ask(before).then(
      ({ lines, hasOlder }) => {
        setPage({ lines: [...shown, ...lines], hasOlder })
        setHasFailed(false)
      },
      () => setHasFailed(true),
    )
  useEffect(() => void load(), [])
  return (
    <div>
      <Back href={links.settings}>{t("settings.title")}</Back>
      <div className="space-y-6">
        <div className="space-y-1">
          <Title>{t("history.title")}</Title>
          {!may(box, "history.all") && <p className="text-muted-foreground">{t("history.text.own")}</p>}
        </div>
        {page?.lines.length === 0 && <p>{t("history.none")}</p>}
        {page && page.lines.length > 0 && (
          <Rows>
            {page.lines.map((line, index) => (
              <li key={`${line.time}-${index}`} className="space-y-0.5 py-3">
                <p className="break-words">{sentencesOf(line, boxName).join(". ")}</p>
                {line.failure && (
                  <p className="text-sm break-words text-destructive">
                    {t(line.failure.reverted ? "history.undone" : "history.didntWork", { reason: sentence(line.failure.reason) })}
                  </p>
                )}
                <p className="text-xs text-muted-foreground">{formatWhen(line.time)}</p>
              </li>
            ))}
          </Rows>
        )}
        {page?.hasOlder && (
          <Button variant="outline" onClick={() => void load(page.lines.at(-1)?.time, page.lines)}>
            {t("history.older")}
          </Button>
        )}
        {(hasFailed || !page) && (
          <p className="text-muted-foreground" role="status">
            {t(hasFailed ? "history.failed" : "loading")}
          </p>
        )}
      </div>
    </div>
  )
}
