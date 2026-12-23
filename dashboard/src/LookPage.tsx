import { useEffect, useRef, useState } from "react"
import { Input } from "@/components/ui/input"
import { COLORS } from "@/lib/look"
import { links } from "@/lib/route"
import { t } from "@/lib/text"
import { cn } from "@/lib/utils"
import type { Look } from "../../server/request.ts"
import { Back, Section, Title } from "./parts.tsx"

const swatch = "size-9 cursor-pointer appearance-none rounded-full border border-input checked:outline-2 checked:outline-offset-2 checked:outline-ring"

type Props = { look: Look; hostName: string; boxName: string; save: (change: Partial<Look>) => Promise<boolean> }

/** Every change is saved at once. */
export function LookPage({ look: saved, hostName, boxName, save }: Props) {
  const [chosen, setChosen] = useState<Partial<Look>>({})
  const look = { ...saved, ...chosen }
  const [name, setName] = useState(boxName)
  const [isSaved, setIsSaved] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])

  const change = (part: Partial<Look>) => {
    setIsSaved(false)
    setChosen((before) => ({ ...before, ...part }))
    void save(part).then((isDone) => {
      setChosen({})
      setIsSaved(isDone)
    })
  }
  const saveName = () => {
    const wanted = name.trim()
    if (wanted === boxName) return
    if (!wanted) setName(boxName)
    else change({ name: wanted })
  }
  // The browser's colour picker reports every colour the pointer passes.
  const changeSoon = (color: string) => {
    clearTimeout(timer.current)
    timer.current = setTimeout(change, 300, { color })
  }
  const isCustom = look.color !== null && !COLORS.some(({ value }) => value === look.color)

  return (
    <div>
      <Back href={links.settings}>{t("settings.title")}</Back>
      <div className="space-y-10">
        <div className="flex items-baseline justify-between gap-4">
          <Title>{t("look.title")}</Title>
          <p className="text-sm text-muted-foreground" role="status">
            {isSaved && t("look.saved")}
          </p>
        </div>
        <form
          className="space-y-1.5"
          onSubmit={(e) => {
            e.preventDefault()
            saveName()
          }}
        >
          <label htmlFor="name" className="block font-heading text-lg font-medium">
            {t("look.name")}
          </label>
          <Input
            id="name"
            className="max-w-64"
            value={name}
            maxLength={30}
            autoComplete="off"
            aria-describedby="name-text"
            onChange={(e) => setName(e.target.value)}
            onBlur={saveName}
          />
          <p id="name-text" className="text-xs text-muted-foreground">
            {t("look.name.text", { address: `http://${hostName}.local` })}
          </p>
        </form>
        <Section title={t("look.color")}>
          <div className="flex flex-wrap items-center gap-3" role="radiogroup" aria-label={t("look.color")}>
            <input
              type="radio"
              name="color"
              aria-label={t("color.none")}
              title={t("color.none")}
              className={cn(swatch, "bg-linear-135 from-foreground from-50% to-background to-50%")}
              checked={look.color === null}
              onChange={() => change({ color: null })}
            />
            {COLORS.map(({ value, key }) => (
              <input
                key={value}
                type="radio"
                name="color"
                aria-label={t(key)}
                title={t(key)}
                className={swatch}
                style={{ backgroundColor: value }}
                checked={look.color === value}
                onChange={() => change({ color: value })}
              />
            ))}
            <label
              className={cn(
                "inline-flex h-(--control-height) cursor-pointer items-center gap-2 rounded-md border border-input px-3 text-sm font-medium has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring",
                isCustom && "outline-2 outline-offset-2 outline-ring",
              )}
            >
              {t("color.other")}
              <input
                type="color"
                className="size-5 cursor-pointer rounded-sm outline-none"
                defaultValue={look.color ?? COLORS[0].value}
                onChange={(e) => changeSoon(e.target.value)}
              />
            </label>
          </div>
          <p className="text-xs text-muted-foreground">{t("look.color.text")}</p>
        </Section>
      </div>
    </div>
  )
}
