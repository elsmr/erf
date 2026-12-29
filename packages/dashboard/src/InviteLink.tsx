import { Check, Copy } from "lucide-react"
import { useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { links } from "@/lib/route"
import { formatDate, t } from "@/lib/text"
import type { Invite } from "@erf/contract/request.ts"

export function CopyField({ label, value }: { label: string; value: string }) {
  const [isCopied, setIsCopied] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  const copy = async () => {
    field.current?.select()
    // The clipboard is only there on an encrypted page; the old way works on the box's plain address too.
    const isDone = navigator.clipboard
      ? await navigator.clipboard.writeText(value).then(
          () => true,
          () => false,
        )
      : document.execCommand("copy")
    setIsCopied(isDone)
  }
  return (
    <div className="flex gap-2">
      <Input ref={field} readOnly aria-label={label} className="font-mono md:text-xs" value={value} onFocus={(e) => e.target.select()} />
      <Button type="button" variant="outline" onClick={() => void copy()}>
        {isCopied ? <Check /> : <Copy />}
        {t(isCopied ? "inviteLink.copied" : "inviteLink.copy")}
      </Button>
    </div>
  )
}

/** Only here and now: the box doesn't keep the link itself. */
export function InviteLink({ name, address, way, invite }: { name: string; address: string; way?: "Tailscale" | "WireGuard"; invite: Invite }) {
  return (
    <div className="space-y-3 rounded-lg border border-input p-4" role="status">
      <div>
        <p className="font-medium">{t("inviteLink.title", { name })}</p>
        <p className="text-sm text-muted-foreground">{way ? t("inviteLink.outside", { name, date: formatDate(invite.until), way }) : t("inviteLink.text", { name, date: formatDate(invite.until) })}</p>
      </div>
      <CopyField label={t("inviteLink.label")} value={`http://${address}/${links.invite(invite.code)}`} />
      <p className="text-xs text-muted-foreground">{t("inviteLink.once")}</p>
    </div>
  )
}
