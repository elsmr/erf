import { ChevronRight, Ellipsis, Plus } from "lucide-react"
import { ViewTransition } from "react"
import { Button } from "@/components/ui/button"
import { appUrl, isHere } from "@/lib/app"
import { may } from "@/lib/people"
import { links } from "@/lib/route"
import { formatWhen, t } from "@/lib/text"
import type { AppInfo, BoxInfo, Notice } from "../../server/request.ts"
import { Notices } from "./Notices.tsx"
import { AppIcon, AppState, Offline, Shared, Title } from "./parts.tsx"

/** Enough to start with; the rest is one click away. */
const FIRST_APPS = 5

function Tile({ id, app }: { id: string; app: AppInfo }) {
  const isReady = app.enabled && app.running && app.healthy !== false && !app.busy
  return (
    <li className="relative flex items-center gap-3.5 py-3 sm:min-h-21 sm:rounded-lg sm:border sm:bg-card sm:p-4 sm:pr-2 sm:hover:border-input">
      <Shared part="icon" id={id}>
        <AppIcon src={app.icon} isOff={!app.running && !app.busy} />
      </Shared>
      <div className="min-w-0 flex-1">
        <a
          href={isReady ? appUrl(app) : links.app(id)}
          // Stretched over the tile; the other link sits above it.
          className="line-clamp-2 font-medium break-words outline-none after:absolute after:inset-0 after:rounded-lg focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-ring"
        >
          <Shared part="name" id={id}>
            <span>{app.name}</span>
          </Shared>
        </a>
        <div className="line-clamp-2 text-xs">
          {isReady ? <p className="text-muted-foreground">{app.description}</p> : <AppState app={app} />}
        </div>
      </div>
      <Button variant="ghost" size="icon" className="relative text-muted-foreground" asChild>
        <a href={links.app(id)} aria-label={t("home.manage", { app: app.name })}>
          <Ellipsis />
        </a>
      </Button>
    </li>
  )
}

/** To an app's page, which says what it needs before it is installed. */
function FirstApps({ apps }: { apps: [string, AppInfo][] }) {
  return (
    <ul className="max-w-2xl divide-y border-y">
      {apps.slice(0, FIRST_APPS).map(([id, app]) => (
        <li key={id}>
          <a href={links.app(id)} className="group flex items-center gap-3 rounded-md py-3">
            <AppIcon src={app.icon} />
            <span className="min-w-0 flex-1">
              <span className="block font-medium break-words underline-offset-3 group-hover:underline">{app.name}</span>
              <span className="block text-xs text-muted-foreground">{app.description}</span>
            </span>
            <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
          </a>
        </li>
      ))}
    </ul>
  )
}

type Props = {
  box: BoxInfo
  boxName: string
  notices: Notice[]
  /** There is something that only an Admin can solve. */
  needsAdmin: boolean
  isOffline: boolean
  dismiss: (id: string) => void
  /** Opens the list of what there is. */
  add: () => void
}

export function Home({ box, boxName, notices, needsAdmin, isOffline, dismiss, add }: Props) {
  const all = Object.entries(box.apps)
  const here = all.filter(([, app]) => isHere(app))
  const needs = notices.filter(({ level }) => level !== "info").length
  const isFirst = here.length === 0
  const isPublic = here.filter(([, app]) => app.exposure === "public")
  const canInstall = may(box, "apps.install")
  const heading = () => {
    if (needs > 0) return t("home.needs", { box: boxName, count: needs })
    if (needsAdmin) return t("home.admin", { box: boxName })
    return t(isFirst ? "home.first" : "home.fine", { box: boxName })
  }
  return (
    <div className="space-y-8 sm:space-y-10">
      {isOffline ? (
        <Offline boxName={boxName} isUpdating={box.updates?.installing != null} />
      ) : (
        <div className="space-y-4">
          <div className="flex items-start justify-between gap-4">
          <div className="min-w-0 space-y-1">
            <Title>{heading()}</Title>
            {!isFirst && box.lastBackup && (
              <p className="text-muted-foreground">{t("home.backup", { when: formatWhen(box.lastBackup) })}</p>
            )}
            {isPublic.length > 0 && (
              <p className="text-muted-foreground">
                {isPublic.map(([id, app]) => (
                  <a key={id} href={links.app(id)} className="mr-3 underline decoration-input underline-offset-3 hover:decoration-current">
                    {t("home.public", { app: app.name })}
                  </a>
                ))}
              </p>
            )}
            {isFirst && (
              <p className="text-muted-foreground">
                {!canInstall ? t("home.first.ask") : all.length > 0 ? t("home.first.text") : t("home.noCatalog", { box: boxName })}
              </p>
            )}
          </div>
          {canInstall && all.length > 0 && (
            <Button variant={isFirst ? "default" : "outline"} onClick={add}>
              <Plus />
              {t("home.add")}
            </Button>
          )}
          </div>
          <div className="space-y-3 empty:hidden">
            <Notices notices={notices} box={box} boxName={boxName} dismiss={dismiss} />
          </div>
        </div>
      )}
      {isFirst ? (
        canInstall && <FirstApps apps={all} />
      ) : (
        <ul aria-label={t("palette.apps")} className="divide-y border-y sm:grid sm:grid-cols-2 sm:gap-3 sm:divide-y-0 sm:border-0 lg:grid-cols-3">
          {here.map(([id, app]) => (
            <ViewTransition key={id} enter="grow" exit="shrink">
              <Tile id={id} app={app} />
            </ViewTransition>
          ))}
        </ul>
      )}
    </div>
  )
}
