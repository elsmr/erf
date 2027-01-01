import type { ReactNode } from "react"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { t } from "@/lib/text"

type Props = {
  isOpen: boolean
  onClose: () => void
  title: string
  /** Each line on a line of its own. */
  text: string
  /** Names what happens, never "OK". */
  yes: string
  no?: string
  /** Nothing is lost by it. */
  isCalm?: boolean
  onYes: () => void
  /** To choose with it. */
  children?: ReactNode
}

/** Before something that can't be undone, or that people may not expect the result of. */
export function Confirm({ isOpen, onClose, title, text, yes, no = t("cancel"), isCalm = false, onYes, children }: Props) {
  return (
    <AlertDialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogTitle>{title}</AlertDialogTitle>
        <AlertDialogDescription className="whitespace-pre-line">{text}</AlertDialogDescription>
        {children}
        <AlertDialogFooter>
          <AlertDialogCancel>{no}</AlertDialogCancel>
          <AlertDialogAction variant={isCalm ? "default" : "destructive"} onClick={onYes}>
            {yes}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
