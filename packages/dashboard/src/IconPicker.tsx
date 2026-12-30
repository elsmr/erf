// All icons of Lucide, which is a lot: only to be loaded when someone wants to see them.
import * as lucide from "lucide-react"
import { useRef, useState } from "react"
import { Input } from "@/components/ui/input"
import { t } from "@/lib/text"
import { cn } from "@/lib/utils"

const COLUMNS = 7
/** In pixels, large enough for a finger. */
const ROW = 44
const PADDING = 8
/** More than there is room for, so that scrolling doesn't show empty ones. */
const ROWS = 14
const ROWS_ABOVE = 4

/** "AArrowDown": "a arrow down" */
const wordsOf = (name: string) => name.replace(/(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])/g, " ").toLowerCase()

/** By icon, also the names it had before: "home" for the house. */
const names = new Map<unknown, string[]>()
for (const [name, icon] of Object.entries(lucide)) {
  // Each is also there as LucideHouse and HouseIcon.
  if (!/^Lucide|Icon$/.test(name)) names.set(icon, [...(names.get(icon) ?? []), wordsOf(name)])
}
const ICONS = Object.entries(lucide.icons).map(([name, Icon]) => ({ name: wordsOf(name), Icon, words: names.get(Icon)?.join(" ") ?? wordsOf(name) }))

function find(query: string) {
  const wanted = query.toLowerCase().split(/[\s-]+/).filter(Boolean)
  const found = ICONS.filter(({ words }) => wanted.every((word) => words.includes(word)))
  // For "car", the car goes before the card.
  const isWhole = ({ words }: (typeof ICONS)[number]) => wanted.every((word) => words.split(" ").includes(word))
  return wanted.length === 0 ? found : [...found.filter(isWhole), ...found.filter((one) => !isWhole(one))]
}

const STEPS: Record<string, number> = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: COLUMNS, ArrowUp: -COLUMNS }
const idOf = (at: number) => `icon-${at}`

/** Type to find, arrows and Enter to choose. The focus stays in the field, as in Palette.tsx. */
export function IconPicker({ choose }: { choose: (icon: SVGSVGElement) => void }) {
  const [query, setQuery] = useState("")
  const [at, setAt] = useState(0)
  const [topRow, setTopRow] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const found = find(query)
  const first = Math.max(0, topRow - ROWS_ABOVE) * COLUMNS
  const shown = found.slice(first, first + ROWS * COLUMNS)

  const chooseAt = (at: number) => {
    const icon = document.getElementById(idOf(at))?.querySelector("svg")
    if (icon) choose(icon)
  }
  const move = (by: number) => {
    const next = at + by
    if (next < 0 || next >= found.length) return
    setAt(next)
    const { scrollTop, clientHeight } = list.current!
    const top = Math.floor(next / COLUMNS) * ROW
    list.current!.scrollTop = Math.min(top, Math.max(scrollTop, top + ROW + 2 * PADDING - clientHeight))
  }

  return (
    <>
      <div className="border-b p-2">
        <Input
          autoFocus
          role="combobox"
          aria-expanded
          aria-controls="icons"
          aria-activedescendant={at >= first && at < first + shown.length ? idOf(at) : undefined}
          aria-label={t("tile.search")}
          placeholder={t("tile.search")}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value)
            setAt(0)
            // The list only says that it scrolled in the next frame, and Enter can come before that.
            setTopRow(0)
            list.current!.scrollTop = 0
          }}
          onKeyDown={(e) => {
            const step = STEPS[e.key]
            if (e.shiftKey || e.altKey || e.metaKey || e.ctrlKey) return
            if (step) move(step)
            else if (e.key === "Enter") chooseAt(at)
            else return
            e.preventDefault()
          }}
        />
      </div>
      <div
        ref={list}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain"
        style={{ padding: PADDING }}
        onScroll={(e) => setTopRow(Math.floor(e.currentTarget.scrollTop / ROW))}
      >
        {found.length === 0 && (
          <p className="px-3 py-8 text-center text-sm text-muted-foreground" role="status">
            {t("palette.nothing", { query: query.trim() })}
          </p>
        )}
        <div
          id="icons"
          role="listbox"
          aria-label={t("tile.icons")}
          className="grid content-start"
          style={{
            gridTemplateColumns: `repeat(${COLUMNS}, 1fr)`,
            gridAutoRows: ROW,
            height: Math.ceil(found.length / COLUMNS) * ROW,
            paddingTop: (first / COLUMNS) * ROW,
          }}
        >
          {shown.map(({ name, Icon }, i) => (
            <div
              key={name}
              id={idOf(first + i)}
              role="option"
              aria-label={name}
              aria-selected={first + i === at}
              aria-setsize={found.length}
              aria-posinset={first + i + 1}
              title={name}
              className={cn("grid cursor-pointer place-items-center rounded-md", first + i === at && "bg-accent")}
              onPointerMove={() => first + i !== at && setAt(first + i)}
              onClick={() => chooseAt(first + i)}
            >
              <Icon className="size-5" aria-hidden />
            </div>
          ))}
        </div>
      </div>
    </>
  )
}
