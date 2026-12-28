import type { LucideIcon } from "lucide-react"
import { ChevronRight } from "lucide-react"
import type { Part, Whole } from "@/lib/share"
import { formatBytes, formatShare, t } from "@/lib/text"
import { Rows } from "./parts.tsx"

/** `hasRows`: a line for each part, instead of all of them close together. */
type Props = { icon: LucideIcon; title: string; whole: Whole; hasRows?: boolean }

function Name({ name, link }: Part) {
  if (!link) return <span className="min-w-0 break-words">{name}</span>
  return (
    <a className="min-w-0 rounded-md break-words underline decoration-input underline-offset-3 hover:decoration-current" href={link}>
      {name}
    </a>
  )
}

function Row({ part: { name, detail, size, fill, link }, total }: { part: Part; total: number }) {
  const line = (
    <>
      <span className={`${fill} size-2.5 shrink-0 rounded-full`} aria-hidden />
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <span className="block font-medium">{name}</span>
        {detail && <span className="block text-xs text-muted-foreground">{detail}</span>}
      </span>
      <span className="shrink-0 text-right text-sm tabular-nums">
        {formatBytes(size)}
        <span className="block text-xs text-muted-foreground">{size > 0 && size / total < 0.01 ? "< 1%" : formatShare(size / total)}</span>
      </span>
      <ChevronRight className={link ? "size-4 shrink-0 text-muted-foreground" : "invisible size-4 shrink-0"} aria-hidden />
    </>
  )
  const look = "flex min-h-13 items-center gap-3 py-2.5"
  return <li>{link ? <a href={link} className={`${look} rounded-md`}>{line}</a> : <div className={look}>{line}</div>}</li>
}

/** Parts of a whole, side by side, and what is left. The list below says the same in words. */
export function Share({ icon: Icon, title, whole: { parts, free, total }, hasRows = false }: Props) {
  const all = [...parts, ...(free === undefined ? [] : [{ name: t("share.left"), size: free, fill: "bg-accent" }])]
  return (
    <div className="min-w-0 space-y-3">
      <div className="flex items-center justify-between gap-3">
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Icon className="size-4 shrink-0" aria-hidden />
          {title}
        </p>
        <p className="text-sm tabular-nums">{free === undefined ? formatBytes(total) : t("share.free", { free: formatBytes(free), total: formatBytes(total) })}</p>
      </div>
      <div className="flex h-4 gap-0.5 overflow-hidden rounded-full bg-accent" aria-hidden>
        {parts.map(({ name, size, fill, link }) => {
          const look = { className: `${fill} min-w-1`, style: { width: `${(size / total) * 100}%` } }
          return link ? <a key={link} href={link} tabIndex={-1} title={name} {...look} /> : <div key={name} {...look} />
        })}
      </div>
      {hasRows ? (
        <Rows>
          {all.map((part) => (
            <Row key={part.link ?? part.name} part={part} total={total} />
          ))}
        </Rows>
      ) : (
        <ul className="flex flex-wrap gap-x-5 gap-y-1.5 text-xs">
          {all.map((part) => (
            <li key={part.link ?? part.name} className="flex min-w-0 items-center gap-1.5">
              <span className={`${part.fill} size-2.5 shrink-0 rounded-full`} aria-hidden />
              <Name {...part} />
              <span className="whitespace-nowrap text-muted-foreground tabular-nums">{formatBytes(part.size)}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
