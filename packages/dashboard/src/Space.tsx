import { useState } from "react"
import { Button } from "@/components/ui/button"
import { useBackups } from "@/lib/backups"
import { useFolders } from "@/lib/folders"
import { DiskIcon, MemoryIcon } from "@/lib/icons"
import { may } from "@/lib/people"
import { links } from "@/lib/route"
import { shareOfBox, shareOfFolders } from "@/lib/share"
import { formatBytes, t } from "@/lib/text"
import type { AppDetail, AppInfo, BackupInfo, BoxInfo, SharedFolder } from "@erf/contract/request.ts"
import type { Act } from "./AppPage.tsx"
import { Confirm } from "./Confirm.tsx"
import { AppIcon, AppState, Back, Rows, Section, Title } from "./parts.tsx"
import { Share } from "./Share.tsx"

/** What one app uses, by folder. */
export function AppSpace({ id, app, detail, folders }: { id: string; app: AppInfo; detail?: AppDetail; folders?: SharedFolder[] }) {
  const whole = shareOfFolders(id, app, detail, folders)
  return (
    <div className="max-w-2xl">
      <Back href={links.app(id)}>{app.name}</Back>
      <div className="space-y-8">
        <Title>{t("space.of", { app: app.name })}</Title>
        {whole.total > 0 ? <Share icon={DiskIcon} title={t("use.disk")} whole={whole} hasRows /> : <p>{t("space.nothing")}</p>}
      </div>
    </div>
  )
}

type Entry = [id: string, app: AppInfo]

export const goneText = ([id, app]: Entry, boxName: string, backups?: BackupInfo | null) =>
  [t("deleteData.text", { box: boxName, size: formatBytes(app.disk ?? 0) }), backups?.apps[id]?.backups.length && t("deleteData.backups")].filter(Boolean).join(" ")

/** What a removed app left behind. Open while there is an `entry`. */
export function DeleteData({ entry, boxName, act, onClose }: { entry?: Entry; boxName: string; act: Act; onClose: () => void }) {
  const { backups } = useBackups(entry !== undefined)
  const names = { app: entry?.[1].name ?? "", size: formatBytes(entry?.[1].disk ?? 0) }
  return (
    <Confirm
      isOpen={entry !== undefined}
      onClose={onClose}
      title={t("deleteData.title", names)}
      text={entry ? goneText(entry, boxName, backups) : ""}
      no={t("deleteData.no")}
      yes={t("deleteData.yes", names)}
      onYes={() => entry && void act(entry[0], "delete-data")}
    />
  )
}

export function Space({ box, boxName, act }: { box: BoxInfo; boxName: string; act: Act }) {
  const [deleting, setDeleting] = useState<Entry>()
  const { folders } = useFolders(box, may(box, "folders.manage"))
  const leftovers = Object.entries(box.apps)
    .filter(([, app]) => !app.enabled && app.disk !== null && app.busy?.action !== "install")
    .toSorted(([, a], [, b]) => (b.disk ?? 0) - (a.disk ?? 0))
  const [disk, memory] = [shareOfBox(box, boxName, "disk", folders, true), shareOfBox(box, boxName, "memory", folders)]
  return (
    <div>
      <Back href={links.settings}>{t("settings.title")}</Back>
      <div className="space-y-12">
        <div className="space-y-8">
          <Title>{t("space.title")}</Title>
          {disk && <Share icon={DiskIcon} title={t("use.disk")} whole={disk} hasRows />}
          {memory && <Share icon={MemoryIcon} title={t("use.memory")} whole={memory} />}
        </div>
        {leftovers.length > 0 && (
          <Section title={t("space.left")}>
            <Rows>
              {leftovers.map((entry) => {
                const [id, app] = entry
                return (
                  <li key={id} className="flex min-h-13 items-center gap-3 py-3">
                    <AppIcon src={app.icon} isOff className="size-8 rounded-md p-1" />
                    <div className="min-w-0 flex-1">
                      <a href={links.app(id)} className="rounded-md font-medium break-words underline-offset-3 hover:underline">
                        {app.name}
                      </a>
                      <p className="text-xs text-muted-foreground">{formatBytes(app.disk ?? 0)}</p>
                    </div>
                    {app.busy ? (
                      <AppState app={app} />
                    ) : (
                      app.canDeleteData && (
                        <Button variant="outline" aria-label={t("space.deleteOne", { app: app.name })} onClick={() => setDeleting(entry)}>
                          {t("space.delete")}
                        </Button>
                      )
                    )}
                  </li>
                )
              })}
            </Rows>
          </Section>
        )}
      </div>
      <DeleteData entry={deleting} boxName={boxName} act={act} onClose={() => setDeleting(undefined)} />
    </div>
  )
}
