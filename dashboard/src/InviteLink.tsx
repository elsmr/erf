import { Check, Copy } from "lucide-react"
import { useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { links } from "@/lib/route"
import { formatDate, t } from "@/lib/text"
import type { BoxInfo, Invite } from "../../server/request.ts"

/** Only here and now: the box doesn't keep the link itself. */
export function InviteLink({ box, name, invite }: { box: BoxInfo; name: string; invite: Invite }) {
  const [isCopied, setIsCopied] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  const link = `http://${box.hostName}.local/${links.invite(invite.code)}`
  const copy = async () => {
    field.current?.select()
    // The clipboard is only there on an encrypted page; the old way works on the box's plain address too.
    const isDone = navigator.clipboard
      ? await navigator.clipboard.writeText(link).then(
          () => true,
          () => false,
        )
      : document.execCommand("copy")
    setIsCopied(isDone)
  }
  return (
    <div className="space-y-3 rounded-lg border border-input p-4" role="status">
      <div>
        <p className="font-medium">{t("inviteLink.title", { name })}</p>
        <p className="text-sm text-muted-foreground">{t("inviteLink.text", { name, date: formatDate(invite.until) })}</p>
      </div>
      <div className="flex gap-2">
        <Input ref={field} readOnly aria-label={t("inviteLink.label")} className="font-mono md:text-xs" value={link} onFocus={(e) => e.target.select()} />
        <Button type="button" variant="outline" onClick={() => void copy()}>
          {isCopied ? <Check /> : <Copy />}
          {t(isCopied ? "inviteLink.copied" : "inviteLink.copy")}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">{t("inviteLink.once")}</p>
    </div>
  )
}
