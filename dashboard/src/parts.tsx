import { ChevronLeft, LoaderCircle } from "lucide-react"
import { ViewTransition } from "react"
import { links } from "@/lib/route"
import { t } from "@/lib/text"
import { cn } from "@/lib/utils"
import type { AppInfo } from "../../server/request.ts"

export function Mark() {
  return (
    <svg viewBox="0 0 32 32" className="size-6 shrink-0" aria-hidden>
      <rect width="32" height="32" rx="7" className="fill-primary" />
      <path
        d="M9 19.5 16 12.5l7 7"
        fill="none"
        strokeWidth="3"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="stroke-primary-foreground"
      />
    </svg>
  )
}

/** The frame puts the focus here after going to another page. */
export function Title({ children }: { children: React.ReactNode }) {
  return (
    <h1 tabIndex={-1} className="font-heading text-2xl font-medium tracking-tight text-balance break-words outline-none">
      {children}
    </h1>
  )
}

/** With an `id`, its title can have the focus. */
export function Section({ id, title, children }: { id?: string; title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3">
      <h2 id={id} tabIndex={id ? -1 : undefined} className="font-heading text-lg font-medium outline-none">
        {title}
      </h2>
      {children}
    </section>
  )
}

export function Back({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a
      href={href}
      className={cn(
        "-mt-3 mb-5 -ml-1 inline-flex items-center gap-1 rounded-md p-1 text-sm text-muted-foreground hover:text-foreground",
        // On a wide screen the list of settings is next to the page.
        href === links.settings && "lg:hidden",
      )}
    >
      <ChevronLeft className="size-4" />
      {children}
    </a>
  )
}

export function Rows({ children }: { children: React.ReactNode }) {
  return <ul className="divide-y border-y">{children}</ul>
}

export function AppIcon({ src, isOff, className }: { src?: string; isOff?: boolean; className?: string }) {
  return (
    <img
      src={src}
      alt=""
      className={cn("size-11 shrink-0 rounded-lg bg-logo object-contain p-1.5", isOff && "opacity-50 grayscale", className)}
    />
  )
}

/** The icon or the name of an app, which Home and the app's own page both show: it moves from one to the other. */
export function Shared({ part, id, children }: { part: "icon" | "name"; id: string; children: React.ReactNode }) {
  return (
    <ViewTransition name={`${part}-${id}`} default="none" share="shared">
      {children}
    </ViewTransition>
  )
}

const stateOf = ({ busy, enabled, running, healthy, waitsFor }: AppInfo) => {
  if (busy) return busy.queued ? "app.waiting" : (`doing.${busy.action}` as const)
  if (!enabled) return "app.notInstalled"
  if (!running) return waitsFor ? "app.waitsFor" : "app.stopped"
  return healthy === false ? "app.notAnswering" : "app.running"
}

export function AppState({ app }: { app: AppInfo }) {
  const state = stateOf(app)
  return (
    <p className={state === "app.notAnswering" ? "text-destructive" : "text-muted-foreground"} role={app.busy ? "status" : undefined}>
      <ViewTransition key={state} default="none" enter="grow" exit="auto">
        <span className="inline-flex items-center gap-2">
          {app.busy && <LoaderCircle className="size-4 shrink-0 animate-spin" />}
          {t(state)}
        </span>
      </ViewTransition>
    </p>
  )
}

export function Offline({ boxName, isUpdating = false }: { boxName: string; isUpdating?: boolean }) {
  return (
    <div className="space-y-1" role="alert">
      <Title>{t("offline.title", { box: boxName })}</Title>
      <p className="text-muted-foreground">{t(isUpdating ? "offline.updating" : "offline.text", { box: boxName })}</p>
    </div>
  )
}

type ChoiceProps = { group: string; title: string; text: string; isChosen: boolean; isDisabled?: boolean; onChoose: () => void }

/** One of a few, all shown. */
export function Choice({ group, title, text, isChosen, isDisabled = false, onChoose }: ChoiceProps) {
  return (
    <label className={cn("flex gap-3 py-3", isDisabled ? "text-muted-foreground" : "cursor-pointer")}>
      <input
        type="radio"
        name={group}
        className="mt-0.75 size-4.5 shrink-0 accent-primary"
        checked={isChosen}
        disabled={isDisabled}
        onChange={onChoose}
      />
      <span className="min-w-0">
        {title}
        <span className="block text-xs text-muted-foreground">{text}</span>
      </span>
    </label>
  )
}

type SegmentsProps<T extends string> = {
  label: string
  options: { value: T; label: React.ReactNode }[]
  value: T
  set: (value: T) => void
}

/** Another view of the same thing, close by. */
export function Segments<T extends string>({ label, options, value, set }: SegmentsProps<T>) {
  return (
    <div className="flex w-fit rounded-md bg-muted p-0.5" role="group" aria-label={label}>
      {options.map((one) => (
        <button
          key={one.value}
          type="button"
          aria-pressed={one.value === value}
          className={cn(
            "rounded-[calc(var(--radius-control)-2px)] px-2.5 py-1 text-sm font-medium whitespace-nowrap",
            one.value === value ? "bg-background" : "text-muted-foreground hover:text-foreground",
          )}
          onClick={() => set(one.value)}
        >
          {one.label}
        </button>
      ))}
    </div>
  )
}
