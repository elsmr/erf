import { Check, Circle, LoaderCircle } from "lucide-react"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { formatBytes, t } from "@/lib/text"
import { cn } from "@/lib/utils"
import type { AppDetail, AppInfo, BoxInfo, Busy } from "../../server/request.ts"
import { Rows, Section } from "./parts.tsx"

const STEPS = ["download", "start", "check"] as const

function Progress({ progress }: { progress: NonNullable<Busy["progress"]> }) {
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

export function Installing({ app, busy, boxName, cancel }: { app: AppInfo; busy: Busy; boxName: string; cancel: () => void }) {
  const [isCancelled, setIsCancelled] = useState(false)
  const names = { app: app.name, box: boxName }
  return (
    <div className="space-y-5">
      {busy.progress && !busy.queued && <Progress progress={busy.progress} />}
      <div className="space-y-2">
        <p>{t("installing.text", names)}</p>
        <p>{t("installing.first", names)}</p>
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

type BeforeProps = { detail: AppDetail; app: AppInfo; box: BoxInfo; boxName: string }

/** What to know before saying yes. */
export function BeforeInstalling({ detail, app, box, boxName }: BeforeProps) {
  const { network, download } = detail
  const free = box.capacity?.diskFree
  const isTooBig = free !== undefined && download !== undefined && download > free
  return (
    <Section title={t("before.title")}>
      <Rows>
        {(download !== undefined || free !== undefined) && (
          <Fact
            title={
              download === undefined
                ? t("before.downloadUnknown")
                : download === 0
                  ? t("before.downloaded")
                  : t("before.download", { size: formatBytes(download) })
            }
            text={
              free === undefined
                ? undefined
                : t(isTooBig ? "before.tooBig" : "before.free", { box: boxName, size: formatBytes(free) })
            }
            isWrong={isTooBig}
          />
        )}
        {app.disk !== null && <Fact title={t("before.kept", { size: formatBytes(app.disk) })} text={t("before.kept.text")} />}
        {!network && <Fact title={t("exposure.lan")} text={t("exposure.lan.text")} />}
        {detail.leftOut?.length ? <Fact title={t("before.leftOut")} text={detail.leftOut.join(". ")} /> : null}
        {app.isOwn && <Fact title={t("add.own")} text={t("before.own")} />}
      </Rows>
    </Section>
  )
}

function Fact({ title, text, isWrong }: { title: string; text?: string; isWrong?: boolean }) {
  return (
    <li className="py-3">
      <p className="font-medium">{title}</p>
      {text && <p className={cn("text-xs", isWrong ? "text-destructive" : "text-muted-foreground")}>{text}</p>}
    </li>
  )
}
