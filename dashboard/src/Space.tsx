import { useState } from "react"
import { Button } from "@/components/ui/button"
import { DiskIcon, MemoryIcon } from "@/lib/icons"
import { links } from "@/lib/route"
import { shareOfBox } from "@/lib/share"
import { formatBytes, t } from "@/lib/text"
import type { AppInfo, BoxInfo } from "../../server/request.ts"
import type { Act } from "./AppPage.tsx"
import { Confirm } from "./Confirm.tsx"
import { AppIcon, AppState, Back, Rows, Section, Title } from "./parts.tsx"
import { Share } from "./Share.tsx"

type Entry = [id: string, app: AppInfo]

export function Space({ box, boxName, act }: { box: BoxInfo; boxName: string; act: Act }) {
  const [deleting, setDeleting] = useState<Entry>()
  const { capacity } = box
  const names = { app: deleting?.[1].name ?? "", box: boxName, size: formatBytes(deleting?.[1].disk ?? 0) }
  const leftovers = Object.entries(box.apps)
    .filter(([, app]) => !app.enabled && app.disk !== null && app.busy?.action !== "install")
    .toSorted(([, a], [, b]) => (b.disk ?? 0) - (a.disk ?? 0))
  const [disk, memory] = [shareOfBox(box, boxName, "disk"), shareOfBox(box, boxName, "memory")]
  return (
    <div>
      <Back href={links.settings}>{t("settings.title")}</Back>
      <div className="space-y-12">
        <div className="space-y-8">
          <div className="space-y-1">
            <Title>{t("space.title")}</Title>
            {capacity && <p className="text-muted-foreground">{t("space.free", { size: formatBytes(capacity.diskFree) })}</p>}
          </div>
          {disk && <Share icon={DiskIcon} title={t("use.disk")} whole={disk} />}
          {memory && <Share icon={MemoryIcon} title={t("use.memory")} whole={memory} />}
          <a className="inline-block rounded-md underline decoration-input underline-offset-3 hover:decoration-current" href={links.overview}>
            {t("space.perApp")}
          </a>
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
            <p className="text-xs text-muted-foreground">{t("space.left.text")}</p>
          </Section>
        )}
      </div>
      <Confirm
        isOpen={deleting !== undefined}
        onClose={() => setDeleting(undefined)}
        title={t("deleteData.title", names)}
        text={t("deleteData.text", names)}
        no={t("deleteData.no")}
        yes={t("deleteData.yes", names)}
        onYes={() => deleting && void act(deleting[0], "delete-data")}
      />
    </div>
  )
}
