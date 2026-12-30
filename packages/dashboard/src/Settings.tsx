import { ChevronRight } from "lucide-react"
import { type ReactNode, useSyncExternalStore } from "react"
import { MODES, setMode, useMode } from "@/lib/mode"
import { links } from "@/lib/route"
import type { Page } from "@/lib/settings"
import { formatDate, t } from "@/lib/text"
import type { BoxInfo } from "@erf/contract/request.ts"
import { Back, Segments, Title } from "./parts.tsx"

const wide = window.matchMedia("(min-width: 64rem)")
const subscribe = (onChange: () => void) => {
  wide.addEventListener("change", onChange)
  return () => wide.removeEventListener("change", onChange)
}

type Props = { label: string; /** Above the list, on a phone. */ title?: ReactNode; pages: Page[]; current?: string; children: (id: string) => ReactNode }

/** The list next to the page; on a phone the list first, and then the page. */
export function SettingsFrame({ label, title, pages, current, children }: Props) {
  const isWide = useSyncExternalStore(subscribe, () => wide.matches)
  const isOne = pages.length === 1
  const shown = pages.find(({ id }) => id === current)?.id ?? (isWide || isOne ? pages[0]?.id : undefined)
  const groups = [...new Set(pages.map(({ group }) => group))]
  const list = (
    <nav aria-label={label} className="space-y-6">
      {shown === undefined && title}
      {groups.map((group) => (
        <div key={group ?? ""}>
          {group && <h2 className="pb-1 text-xs text-muted-foreground lg:px-2.5">{t(`settings.${group}`)}</h2>}
          <ul className="max-lg:divide-y max-lg:border-y lg:space-y-0.5">
            {pages
              .filter((page) => page.group === group)
              .map(({ id, link, title, icon: Icon }) => (
                <li key={id}>
                  <a
                    href={link}
                    aria-current={id === shown ? "page" : undefined}
                    className="flex items-center gap-3 rounded-md font-medium max-lg:min-h-13 lg:px-2.5 lg:py-1.5 lg:text-sm lg:text-muted-foreground lg:hover:text-foreground lg:aria-[current]:bg-muted lg:aria-[current]:text-foreground"
                  >
                    <Icon className="size-4.5 shrink-0 text-muted-foreground lg:size-4" aria-hidden />
                    <span className="flex-1">{title}</span>
                    <ChevronRight className="size-4 text-muted-foreground lg:hidden" />
                  </a>
                </li>
              ))}
          </ul>
        </div>
      ))}
    </nav>
  )
  // The same place for the page either way: turning a tablet must not lose what is typed or shown there.
  return (
    <div className={isWide && !isOne ? "grid grid-cols-[13rem_minmax(0,1fr)] gap-14" : undefined}>
      {!isOne && (isWide || !shown) && <aside className="print:hidden">{list}</aside>}
      {shown && <div className={isWide ? "max-w-2xl" : undefined}>{children(shown)}</div>}
    </div>
  )
}

/** Of this browser: a phone in the dark says nothing about someone's laptop. */
export function ModePage() {
  const mode = useMode()
  return (
    <div>
      <Back href={links.settings}>{t("settings.title")}</Back>
      <div className="space-y-6">
        <div className="space-y-1">
          <Title>{t("mode.title")}</Title>
          <p className="text-muted-foreground">{t("mode.text")}</p>
        </div>
        <Segments label={t("mode.title")} value={mode} set={setMode} options={MODES.map((one) => ({ value: one, label: t(`mode.${one}`) }))} />
      </div>
    </div>
  )
}

export function About({ box: { platform } }: { box: BoxInfo }) {
  return (
    <div>
      <Back href={links.settings}>{t("settings.title")}</Back>
      <div className="space-y-3">
        <Title>{t("about.title")}</Title>
        <p>
          {!platform
            ? t("about.name")
            : platform.updated === null
              ? t("about.versionOnly", { version: platform.version })
              : t("about.version", { version: platform.version, date: formatDate(platform.updated) })}
        </p>
        <p className="text-muted-foreground">
          {t("about.license")}{" "}
          <a className="underline decoration-input underline-offset-3 hover:decoration-current" href="https://github.com/elsmr/erf">
            {t("about.source")}
          </a>
        </p>
      </div>
    </div>
  )
}
