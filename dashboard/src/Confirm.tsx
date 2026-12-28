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
  text: string
  /** Names what happens, never "OK". */
  yes: string
  no?: string
  onYes: () => void
  /** To choose with it. */
  children?: ReactNode
}

/** Before something that can't be undone, or that people may not expect the result of. */
export function Confirm({ isOpen, onClose, title, text, yes, no = t("cancel"), onYes, children }: Props) {
  return (
    <AlertDialog open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogTitle>{title}</AlertDialogTitle>
        <AlertDialogDescription>{text}</AlertDialogDescription>
        {children}
        <AlertDialogFooter>
          <AlertDialogCancel>{no}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={onYes}>
            {yes}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
