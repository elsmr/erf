import type { LucideIcon } from "lucide-react"
import { Search } from "lucide-react"
import { Dialog } from "radix-ui"
import { type ReactNode, useLayoutEffect, useRef, useState } from "react"
import { isHere, needsOf } from "@/lib/app"
import { OverviewIcon, SettingsIcon, HomeIcon } from "@/lib/icons"
import { gentle, settle, snappy } from "@/lib/motion"
import { may } from "@/lib/people"
import { design, go, links } from "@/lib/route"
import { settingsFor } from "@/lib/settings"
import { formatBytes, t } from "@/lib/text"
import { cn } from "@/lib/utils"
import type { AppInfo, BoxInfo } from "@erf/contract/request.ts"
import { AppIcon } from "./parts.tsx"

type Item = { key: string; link: string; title: string; text?: string; needs?: string; note?: string; icon: ReactNode; words: string }
type Group = { title: string; items: Item[] }
/** `add`: only what can be added, as after "Add app". */
export type PaletteMode = "all" | "add"

const pageIcon = (Icon: LucideIcon) => (
  <span className="grid size-9 shrink-0 place-items-center">
    <Icon className="size-4.5 text-muted-foreground" aria-hidden />
  </span>
)

function groupsFor(box: BoxInfo, mode: PaletteMode, isSearching: boolean): Group[] {
  const apps = Object.entries(box.apps).toSorted(([, a], [, b]) => a.name.localeCompare(b.name))
  const appItem = ([id, app]: [string, AppInfo]): Item => ({
    key: id,
    link: links.app(id),
    title: app.name,
    text: app.disk !== null && !app.enabled ? t("add.kept", { size: formatBytes(app.disk) }) : app.description,
    needs: isHere(app) ? undefined : needsOf(app),
    note: app.isOwn ? t("add.own") : app.category && !app.enabled ? t(`category.${app.category}`) : undefined,
    icon: <AppIcon src={app.icon} isOff={app.enabled && !app.running} className="size-9 rounded-md p-1" />,
    words: `${app.name} ${app.description} ${app.category ? t(`category.${app.category}`) : ""}`,
  })
  const toAdd = may(box, "apps.install") ? apps.filter(([, app]) => !isHere(app)) : []
  const addGroups = [
    { title: t("add.usedBefore"), items: toAdd.filter(([, app]) => app.disk !== null).map(appItem) },
    { title: t("palette.add"), items: toAdd.filter(([, app]) => app.disk === null).map(appItem) },
  ]
  if (mode === "add") return addGroups
  const here = apps.filter(([, app]) => isHere(app))
  const page = (key: string, link: string, title: string, icon: LucideIcon): Item => ({ key, link, title, icon: pageIcon(icon), words: title })
  const settings = settingsFor(box)
  return [
    { title: t("palette.apps"), items: here.map(appItem) },
    {
      title: t("palette.go"),
      items: [
        page("home", links.home, t("nav.home"), HomeIcon),
        page("overview", links.overview, t(`nav.overview.${design}`), OverviewIcon),
        ...settings.map(({ id, link, title, icon }) => page(id, link, title, icon)),
        // Only when someone types: with them the list would start with four lines per app.
        ...(isSearching && settings.length > 0
          ? here.map(([id, app]) => page(`${id}/settings`, links.appTab(id, "settings"), t("palette.appSettings", { app: app.name }), SettingsIcon))
          : []),
      ],
    },
    ...addGroups,
  ]
}

const FAR = 24

type Props = { box: BoxInfo; mode: PaletteMode; onClose: () => void }

/** Type to find, arrows and Enter to choose. The focus stays in the field; `aria-activedescendant` says what is chosen. */
function List({ box, mode, onClose }: Props) {
  const [query, setQuery] = useState("")
  const [at, setAt] = useState(0)
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const groups = groupsFor(box, mode, words.length > 0)
    .map(({ title, items }) => ({ title, items: items.filter((item) => words.every((word) => item.words.toLowerCase().includes(word))) }))
    .filter(({ items }) => items.length > 0)
  const all = groups.flatMap(({ items }) => items)
  const chosen = all[Math.min(at, all.length - 1)]
  const list = useRef<HTMLDivElement>(null)
  const tops = useRef(new Map<string, number>())
  useLayoutEffect(() => {
    const options = [...list.current!.querySelectorAll<HTMLElement>("[role=option]")]
    for (const option of options) {
      const moved = (tops.current.get(option.id) ?? option.offsetTop) - option.offsetTop
      // Only the last bit of the way: a line from far below would fly past the others.
      if (moved) settle(option, { transform: `translateY(${Math.max(-FAR, Math.min(FAR, moved))}px)` }, snappy)
    }
    tops.current = new Map(options.map((option) => [option.id, option.offsetTop]))
  }, [query])
  const choose = (item: Item | undefined) => {
    if (!item) return
    onClose()
    go(item.link)
  }
  const move = (by: number) => {
    const next = (Math.min(at, all.length - 1) + by + all.length) % Math.max(all.length, 1)
    setAt(next)
    document.getElementById(`palette-${all[next]?.key}`)?.scrollIntoView({ block: "nearest" })
  }
  return (
    <>
      <div className="flex items-center gap-3 border-b px-4">
        <Search className="size-4.5 shrink-0 text-muted-foreground" aria-hidden />
        <input
          autoFocus
          role="combobox"
          aria-expanded
          aria-controls="palette"
          aria-activedescendant={chosen && `palette-${chosen.key}`}
          aria-label={t(mode === "add" ? "palette.searchAdd" : "palette.search")}
          placeholder={t(mode === "add" ? "palette.searchAdd" : "palette.search")}
          className="h-13 min-w-0 flex-1 bg-transparent text-[1rem] outline-none placeholder:text-muted-foreground"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setAt(0)
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") move(1)
            else if (e.key === "ArrowUp") move(-1)
            else if (e.key === "Enter") choose(chosen)
            else return
            e.preventDefault()
          }}
        />
        <Dialog.Close className="rounded-md border px-1.5 py-0.5 text-xs text-muted-foreground">
          {t("palette.close")}
        </Dialog.Close>
      </div>
      <div ref={list} id="palette" role="listbox" aria-label={t("palette.results")} className="min-h-0 flex-1 overflow-y-auto p-2">
        {all.length === 0 && (
          <p className="px-3 py-8 text-center text-muted-foreground" role="status">
            {query.trim() ? t("palette.nothing", { query: query.trim() }) : t("add.allInstalled")}
          </p>
        )}
        {groups.map(({ title, items }) => (
          <div key={title} role="group" aria-label={title} className="pb-2">
            <p className="px-3 pt-2 pb-1 text-xs text-muted-foreground" aria-hidden>
              {title}
            </p>
            {items.map((item) => (
              <div
                key={item.key}
                id={`palette-${item.key}`}
                role="option"
                aria-selected={item === chosen}
                className={cn("flex cursor-pointer items-center gap-3 rounded-md px-3 py-1.5", item === chosen && "bg-accent")}
                onPointerMove={() => item !== chosen && setAt(all.indexOf(item))}
                onClick={() => choose(item)}
              >
                {item.icon}
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium">{item.title}</span>
                  {item.text && <span className="block truncate text-xs text-muted-foreground">{item.text}</span>}
                  {item.needs && <span className="block text-xs text-muted-foreground">{item.needs}</span>}
                </span>
                {item.note && <span className="shrink-0 text-xs text-muted-foreground max-sm:hidden">{item.note}</span>}
              </div>
            ))}
          </div>
        ))}
      </div>
    </>
  )
}

const fadeIn = (element: Element | null) => {
  if (element) settle(element, { opacity: 0 }, gentle)
}
const springOpen = (element: Element | null) => {
  if (element) settle(element, { opacity: 0, transform: "scale(0.97)" }, snappy)
}

export function Palette({ box, mode, onClose }: { box: BoxInfo; mode: PaletteMode | null; onClose: () => void }) {
  return (
    <Dialog.Root open={mode !== null} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay ref={fadeIn} className="fixed inset-0 z-50 bg-scrim" />
        <Dialog.Content
          ref={springOpen}
          aria-describedby={undefined}
          className="fixed inset-x-3 top-3 z-50 mx-auto flex max-h-[calc(100svh-1.5rem)] max-w-xl flex-col overflow-hidden rounded-xl border bg-popover shadow-lg sm:top-[12svh] sm:max-h-[70svh]"
        >
          <Dialog.Title className="sr-only">{t(mode === "add" ? "home.add" : "palette.title")}</Dialog.Title>
          {mode && <List key={mode} box={box} mode={mode} onClose={onClose} />}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
