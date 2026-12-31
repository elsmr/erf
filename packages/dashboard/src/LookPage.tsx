import { useEffect, useRef, useState } from "react"
import { Input } from "@/components/ui/input"
import { Tooltip } from "@/components/ui/tooltip"
import { COLORS } from "@/lib/look"
import { links } from "@/lib/route"
import { boxNameOf, t } from "@/lib/text"
import { cn } from "@/lib/utils"
import type { Look } from "@erf/contract/request.ts"
import { Back, Section, Title } from "./parts.tsx"

const swatch = "size-9 cursor-pointer appearance-none rounded-full border border-input checked:outline-2 checked:outline-offset-2 checked:outline-ring"

const pill = (isChosen: boolean) =>
  cn(
    "inline-flex h-(--control-height) cursor-pointer items-center gap-2 rounded-md border border-input px-3 text-sm font-medium has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring",
    isChosen && "outline-2 outline-offset-2 outline-ring",
  )

export function Colors({ color, change }: { color: string | null; change: (color: string | null) => void }) {
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  // The browser's colour picker reports every colour the pointer passes.
  const changeSoon = (color: string) => {
    clearTimeout(timer.current)
    timer.current = setTimeout(change, 300, color)
  }
  const isCustom = color !== null && !COLORS.some(({ value }) => value === color)
  return (
    <div className="flex flex-wrap items-center gap-3" role="radiogroup" aria-label={t("look.color")}>
      <label className={pill(color === null)}>
        {t("color.none")}
        <input
          type="radio"
          name="color"
          className="size-5 cursor-pointer appearance-none rounded-full border border-input bg-linear-135 from-foreground from-50% to-background to-50% outline-none"
          checked={color === null}
          onChange={() => change(null)}
        />
      </label>
      {COLORS.map(({ value, key }) => (
        <Tooltip key={value} text={t(key)}>
          <input
            type="radio"
            name="color"
            aria-label={t(key)}
            className={swatch}
            style={{ backgroundColor: value }}
            checked={color === value}
            onChange={() => change(value)}
          />
        </Tooltip>
      ))}
      <label className={pill(isCustom)}>
        {t("color.other")}
        <input
          type="color"
          className="size-5 cursor-pointer rounded-sm outline-none"
          defaultValue={color ?? COLORS[0].value}
          onChange={(e) => changeSoon(e.target.value)}
        />
      </label>
    </div>
  )
}

type Props = { look: Look; hostName: string; save: (change: Partial<Look>) => Promise<boolean> }

/** Every change is saved at once. */
export function LookPage({ look: saved, hostName, save }: Props) {
  const [chosen, setChosen] = useState<Partial<Look>>({})
  const look = { ...saved, ...chosen }
  /** Until it is saved: the box may leave something out of it. */
  const [typed, setTyped] = useState<string>()
  const name = typed ?? look.name ?? ""
  const [isSaved, setIsSaved] = useState(false)

  const change = (part: Partial<Look>) => {
    setIsSaved(false)
    setChosen((before) => ({ ...before, ...part }))
    void save(part).then((isDone) => {
      setChosen({})
      if (isDone) setTyped(undefined)
      setIsSaved(isDone)
    })
  }
  const saveName = () => {
    const wanted = name.trim() || null
    if (wanted !== look.name) change({ name: wanted })
  }

  return (
    <div>
      <Back href={links.settings}>{t("settings.title")}</Back>
      <div className="space-y-10">
        <div className="flex items-baseline justify-between gap-4">
          <Title>{t(look.color === undefined ? "look.name" : "look.title")}</Title>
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
          <label htmlFor="name" className={look.color === undefined ? "sr-only" : "block font-heading text-lg font-medium"}>
            {t("look.name")}
          </label>
          <Input
            id="name"
            className="max-w-80"
            value={name}
            placeholder={boxNameOf({ hostName })}
            maxLength={40}
            autoComplete="off"
            aria-describedby="name-text"
            onChange={(e) => setTyped(e.target.value)}
            onBlur={saveName}
          />
          <p id="name-text" className="text-xs text-muted-foreground">
            {t("look.name.text", { address: `http://${hostName}.local` })}
          </p>
        </form>
        {look.color !== undefined && (
          <Section title={t("look.color")}>
            <Colors color={look.color} change={(color) => change({ color })} />
          </Section>
        )}
      </div>
    </div>
  )
}
