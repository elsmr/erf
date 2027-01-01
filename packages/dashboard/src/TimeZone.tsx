import { useState } from "react"
import { Button } from "@/components/ui/button"
import { links } from "@/lib/route"
import { t } from "@/lib/text"
import type { BoxInfo } from "@erf/contract/request.ts"
import { Back, Title } from "./parts.tsx"

const words = (name: string) => name.replaceAll("_", " ")

type Props = { timeZone: NonNullable<BoxInfo["timeZone"]>; save: (timeZone: string) => Promise<boolean> }

export function TimeZone({ timeZone: { name, isFixed }, save }: Props) {
  const now = name ?? "UTC"
  const [chosen, setChosen] = useState<string>()
  const wanted = isFixed ? now : (chosen ?? now)
  const [isSaved, setIsSaved] = useState(false)
  // The box can have one that this browser calls something else.
  const all = [...new Set([...Intl.supportedValuesOf("timeZone"), "UTC", now])].toSorted()
  return (
    <div>
      <Back href={links.settings}>{t("settings.title")}</Back>
      <form
        className="space-y-6"
        onSubmit={(e) => {
          e.preventDefault()
          void save(wanted).then(setIsSaved)
        }}
      >
        <div className="flex items-baseline justify-between gap-4">
          <Title>{t("timeZone.title")}</Title>
          <p className="text-sm text-muted-foreground" role="status">
            {isSaved && t("look.saved")}
          </p>
        </div>
        <div className="max-w-80 space-y-1.5">
          <select
            aria-label={t("timeZone.title")}
            aria-describedby="time-zone-text"
            className="h-(--control-height) w-full rounded-md border border-input bg-card px-3 text-[1rem] disabled:opacity-60 md:text-sm"
            disabled={isFixed}
            value={wanted}
            onChange={(e) => {
              setChosen(e.target.value)
              setIsSaved(false)
            }}
          >
            {all.map((one) => (
              <option key={one} value={one}>
                {words(one)}
              </option>
            ))}
          </select>
          <p id="time-zone-text" className="text-xs text-muted-foreground">
            {t(isFixed ? "timeZone.fixed" : "timeZone.text")}
          </p>
        </div>
        {!isFixed && <Button disabled={wanted === now}>{t("timeZone.save")}</Button>}
      </form>
    </div>
  )
}
