import type { LucideIcon } from "lucide-react"
import type { Whole } from "@/lib/share"
import { formatBytes, t } from "@/lib/text"

type Props = { icon: LucideIcon; title: string; whole: Whole; children?: React.ReactNode }

/** Parts of a whole, side by side, and what is left. The list below says the same in words. */
export function Share({ icon: Icon, title, whole, children }: Props) {
  const { parts, free, total } = whole
  return (
    <div className="min-w-0 space-y-3">
      <div className="flex items-center justify-between gap-3">
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Icon className="size-4 shrink-0" aria-hidden />
          {title}
        </p>
        <p className="text-sm tabular-nums">{t("share.free", { free: formatBytes(free), total: formatBytes(total) })}</p>
      </div>
      <div className="flex h-4 gap-0.5 overflow-hidden rounded-full bg-accent" aria-hidden>
        {parts.map(({ name, size, fill }) => (
          <div key={name} className={`${fill} min-w-1`} style={{ width: `${(size / total) * 100}%` }} />
        ))}
      </div>
      <ul className="flex flex-wrap gap-x-5 gap-y-1.5 text-xs">
        {[...parts, { name: t("share.left"), size: free, fill: "bg-accent" }].map(({ name, size, fill }) => (
          <li key={name} className="flex min-w-0 items-center gap-1.5">
            <span className={`${fill} size-2.5 shrink-0 rounded-full`} aria-hidden />
            <span className="min-w-0 break-words">{name}</span>
            <span className="whitespace-nowrap text-muted-foreground tabular-nums">{formatBytes(size)}</span>
          </li>
        ))}
      </ul>
      {children}
    </div>
  )
}
