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
import { t } from "@/lib/text"
import type { AppInfo, Exposure } from "../../server/request.ts"

type Props = { isOpen: boolean; app: AppInfo; canPrivate: boolean; onClose: () => void; choose: (exposure: Exposure) => void }

/** The one choice that lets strangers in. It says what the other one would avoid, and takes a tick. */
export function OpenToAll({ isOpen, app, canPrivate, onClose, choose }: Props) {
  const [isUnderstood, setIsUnderstood] = useState(false)
  const close = () => {
    setIsUnderstood(false)
    onClose()
  }
  const names = { app: app.name }
  return (
    <AlertDialog open={isOpen} onOpenChange={(open) => !open && close()}>
      <AlertDialogContent>
        <AlertDialogTitle>{t("toAll.title", names)}</AlertDialogTitle>
        <AlertDialogDescription>{t("toAll.text")}</AlertDialogDescription>
        <ul className="list-disc space-y-1.5 pl-5 text-muted-foreground">
          <li>{t("toAll.find")}</li>
          <li>{t("toAll.hole", names)}</li>
          {canPrivate && <li>{t("toAll.instead")}</li>}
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
              choose("public")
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
