import { useState } from "react"
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { openingLines } from "@/lib/app"
import { t } from "@/lib/text"
import type { AppInfo, AppNetworkInfo, Openness } from "@erf/contract/request.ts"

type Props = {
  asked: "public" | "whole" | undefined
  app: AppInfo
  boxName: string
  info: AppNetworkInfo
  canPrivate: boolean
  onClose: () => void
  choose: (openness: Openness) => void
}

/** The one choice that lets strangers in: it takes a tick. */
export function OpenToAll({ asked, app, boxName, info, canPrivate, onClose, choose }: Props) {
  const [isUnderstood, setIsUnderstood] = useState(false)
  const close = () => {
    setIsUnderstood(false)
    onClose()
  }
  const names = { app: app.name, box: boxName }
  const isWhole = asked === "whole"
  return (
    <AlertDialog open={asked !== undefined} onOpenChange={(open) => !open && close()}>
      <AlertDialogContent>
        <AlertDialogTitle>{t(isWhole ? "toAll.whole" : "toAll.title", names)}</AlertDialogTitle>
        <AlertDialogDescription>{t("toAll.text")}</AlertDialogDescription>
        <ul className="list-disc space-y-1.5 pl-5 text-muted-foreground">
          {asked && openingLines(asked, app, info, boxName).map((line) => <li key={line}>{line}</li>)}
        </ul>
        <label className="flex cursor-pointer gap-3 pt-1">
          <input
            type="checkbox"
            className="mt-0.75 size-4.5 shrink-0 accent-primary"
            checked={isUnderstood}
            onChange={(e) => setIsUnderstood(e.target.checked)}
          />
          {t("toAll.tick")}
        </label>
        <AlertDialogFooter>
          <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
          <Button
            variant="destructive"
            disabled={!isUnderstood}
            onClick={() => {
              setIsUnderstood(false)
              choose(asked ?? "lan")
            }}
          >
            {t("toAll.yes")}
          </Button>
          {canPrivate && (
            <Button
              onClick={() => {
                setIsUnderstood(false)
                choose("private")
              }}
            >
              {t("exposure.private")}
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
