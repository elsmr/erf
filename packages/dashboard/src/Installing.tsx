import { Check, Circle, LoaderCircle } from "lucide-react"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { needsOf, sizesOf } from "@/lib/app"
import { formatBytes, t } from "@/lib/text"
import { cn } from "@/lib/utils"
import type { AppInfo, BoxInfo, Busy } from "@erf/contract/request.ts"
import { Section } from "./parts.tsx"

const STEPS = ["download", "start", "check"] as const

export function Progress({ progress }: { progress: NonNullable<Busy["progress"]> }) {
  const at = STEPS.indexOf(progress.step)
  const share = progress.step === "download" && progress.total ? progress.done / progress.total : null
  const label = (step: (typeof STEPS)[number]) => {
    if (step !== "download" || progress.step !== "download") return t(`step.${step}`)
    const done = formatBytes(progress.done)
    return progress.total === null
      ? t("step.downloading", { done })
      : t("step.downloadingOf", { done, total: formatBytes(progress.total) })
  }
  return (
    <div className="space-y-4">
      <ol className="space-y-1.5">
        {STEPS.map((step, i) => {
          const Icon = i < at ? Check : i === at ? LoaderCircle : Circle
          return (
            <li
              key={step}
              aria-current={i === at ? "step" : undefined}
              className={cn("flex items-center gap-2.5 tabular-nums", i === at ? "font-medium" : "text-muted-foreground")}
            >
              <Icon className={cn("size-4.5 shrink-0", i === at && "animate-spin")} aria-hidden />
              {label(step)}
            </li>
          )
        })}
      </ol>
      {share !== null && (
        <div
          role="progressbar"
          aria-label={t("step.download")}
          aria-valuenow={Math.round(share * 100)}
          className="h-1.5 overflow-hidden rounded-full bg-accent"
        >
          <div className="h-full rounded-full bg-primary transition-[width]" style={{ width: `${share * 100}%` }} />
        </div>
      )}
    </div>
  )
}

export function Installing({ app, busy, cancel }: { app: AppInfo; busy: Busy; cancel: () => void }) {
  const [isCancelled, setIsCancelled] = useState(false)
  return (
    <div className="space-y-5">
      {busy.progress && !busy.queued && <Progress progress={busy.progress} />}
      <div className="space-y-2">
        <p>{t("installing.text")}</p>
        <p>{t("installing.first", { app: app.name })}</p>
      </div>
      {busy.canCancel && (
        <Button
          variant="outline"
          disabled={isCancelled}
          onClick={() => {
            setIsCancelled(true)
            cancel()
          }}
        >
          {t("installing.cancel")}
        </Button>
      )}
    </div>
  )
}

/** What to know before saying yes. */
export function BeforeInstalling({ app, box, boxName }: { app: AppInfo; box: BoxInfo; boxName: string }) {
  const { needs = {} } = app
  const { memoryFree, diskFree } = box.capacity ?? {}
  const free = sizesOf({ memory: memoryFree, disk: diskFree })
  const isShort = (needs.memory ?? 0) > (memoryFree ?? Infinity) || (needs.disk ?? 0) > (diskFree ?? Infinity)
  return (
    <>
      {app.isOwn && <p>{t("before.own")}</p>}
      {app.signIn && <p>{t("before.signIn", { box: boxName })}</p>}
      {needsOf(app) && (
        <Section title={t("needs.title")}>
          <div>
            <p>{needsOf(app)}</p>
            {free && <p className="text-xs text-muted-foreground">{t("needs.free", { box: boxName, what: free })}</p>}
            {isShort && <p className="text-xs text-destructive">{t("needs.short", { app: app.name })}</p>}
          </div>
        </Section>
      )}
    </>
  )
}
