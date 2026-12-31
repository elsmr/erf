import type { LucideIcon } from "lucide-react"
import { ChevronLeft, CircleQuestionMark, Hourglass, LoaderCircle, TriangleAlert } from "lucide-react"
import { DropdownMenu, Popover } from "radix-ui"
import { type ComponentProps, useId, useState, ViewTransition } from "react"
import { AppsIcon } from "@/lib/icons"
import { links } from "@/lib/route"
import { t } from "@/lib/text"
import { cn } from "@/lib/utils"
import { isDark } from "@erf/contract/look.ts"
import type { AppInfo } from "@erf/contract/request.ts"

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
/** What someone may want to know but doesn't have to read. Not for what goes wrong. */
export function Help({ about, text }: { about: string; text: string }) {
  const [isOpen, setIsOpen] = useState(false)
  const id = useId()
  return (
    <Popover.Root open={isOpen} onOpenChange={setIsOpen}>
      <Popover.Anchor asChild>
        <button
          type="button"
          aria-label={t("help", { what: about })}
          aria-describedby={id}
          className="-m-2 inline-flex p-2 align-middle text-muted-foreground hover:text-foreground"
          onClick={() => setIsOpen(true)}
          // Not for a click, which opens it anyway: that would come right after.
          onFocus={(e) => e.currentTarget.matches(":focus-visible") && setIsOpen(true)}
          onBlur={() => setIsOpen(false)}
          onPointerEnter={(e) => e.pointerType === "mouse" && setIsOpen(true)}
          onPointerLeave={(e) => e.pointerType === "mouse" && setIsOpen(false)}
        >
          <CircleQuestionMark className="size-4" aria-hidden />
        </button>
      </Popover.Anchor>
      <span id={id} hidden>
        {text}
      </span>
      <Popover.Portal>
        {/* The button keeps the focus, and closes it when that goes. */}
        <Popover.Content sideOffset={6} collisionPadding={12} aria-hidden onOpenAutoFocus={(e) => e.preventDefault()} onFocusOutside={(e) => e.preventDefault()} className="z-50 max-w-72 rounded-lg border bg-popover px-3 py-2 text-sm shadow-lg">
          {text}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

export function Section({ id, title, help, children }: { id?: string; title: string; help?: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3">
      <div className="flex items-center gap-2">
        <h2 id={id} tabIndex={id ? -1 : undefined} className="font-heading text-lg font-medium outline-none">
          {title}
        </h2>
        {help && <Help about={title} text={help} />}
      </div>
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

/** Room for what is on its way, in the size of that. */
export function Waiting({ className }: { className: string }) {
  return <span className={cn("late block rounded-md bg-muted", className)} aria-hidden />
}

export function WaitingRows({ count }: { count: number }) {
  return (
    <div role="status">
      <span className="sr-only">{t("loading")}</span>
      <div className="late divide-y border-y" aria-hidden>
        {Array.from({ length: count }, (_, i) => (
          <div key={i} className="flex h-13 items-center">
            <span className={cn("h-4 rounded-md bg-muted", i % 2 === 0 ? "w-2/5" : "w-1/4")} />
          </div>
        ))}
      </div>
    </div>
  )
}

/** What a button opens, within a `DropdownMenu.Root`. */
export function MenuContent({ onCloseAutoFocus, ...props }: Omit<ComponentProps<typeof DropdownMenu.Content>, "className">) {
  return (
    <DropdownMenu.Portal>
      <DropdownMenu.Content
        collisionPadding={8}
        className="z-50 w-44 rounded-lg border bg-popover p-1.5 shadow-lg"
        onCloseAutoFocus={(e) => {
          onCloseAutoFocus?.(e)
          // The heading of the page that was chosen can have the focus by now.
          if (document.activeElement !== document.body) e.preventDefault()
        }}
        {...props}
      />
    </DropdownMenu.Portal>
  )
}

type MenuItemProps = Pick<ComponentProps<typeof DropdownMenu.Item>, "disabled" | "onSelect"> & { icon: LucideIcon; text: string; href?: string }

export function MenuItem({ icon: Icon, text, href, ...props }: MenuItemProps) {
  const Row = href === undefined ? "div" : "a"
  return (
    <DropdownMenu.Item
      asChild
      className="flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-sm outline-none data-disabled:cursor-default data-disabled:opacity-50 data-highlighted:bg-accent any-pointer-coarse:py-3 [&>svg]:size-4 [&>svg]:text-muted-foreground"
      {...props}
    >
      <Row href={href}>
        <Icon aria-hidden />
        {text}
      </Row>
    </DropdownMenu.Item>
  )
}

export const MenuLine = () => <DropdownMenu.Separator className="-mx-1.5 my-1.5 h-px bg-border" />

export function Rows({ children }: { children: React.ReactNode }) {
  return <ul className="divide-y border-y">{children}</ul>
}

/** With a hairline, so that a white one shows on a white page. */
export function Squircle({ className, color, children }: { className?: string; color?: string; children?: React.ReactNode }) {
  return (
    <span className="grid size-full bg-border p-px clip-squircle">
      <span className={cn("grid min-h-0 min-w-0 place-items-center clip-squircle", className)} style={{ backgroundColor: color }}>
        {children}
      </span>
    </span>
  )
}

/** Icons that would be lost on white, by address: what was found out once is right at once the next time. */
const whiteIcons = new Set<string>()

/** Of what is drawn, on average nearly white. */
function isWhite(icon: HTMLImageElement) {
  const size = 32
  const context = Object.assign(document.createElement("canvas"), { width: size, height: size }).getContext("2d")
  if (!context) return false
  context.drawImage(icon, 0, 0, size, size)
  const { data } = context.getImageData(0, 0, size, size)
  const [light, drawn] = Array.from({ length: size * size }, (_, i) => data.subarray(i * 4, i * 4 + 4)).reduce(
    ([light, drawn], [r = 0, g = 0, b = 0, a = 0]) => [light + Math.min(r, g, b) * a, drawn + a],
    [0, 0],
  )
  return drawn > 0 && light / drawn > 230
}

/** The one place that says how an app's icon looks. */
export function AppIcon({ app: { icon: src, tile }, isOff, className }: { app: Pick<AppInfo, "icon" | "tile">; isOff?: boolean; className?: string }) {
  const [, setFound] = useState<string>()
  return (
    <span className={cn("block size-11 shrink-0", isOff && "opacity-50 grayscale", className)}>
      <Squircle className={src && whiteIcons.has(src) ? "bg-logo-dark" : "bg-logo"} color={tile?.color}>
        {src ? (
          <img
            src={src}
            alt=""
            className={cn(
              tile?.picture === "fills" ? "size-full" : "size-[64%] object-contain",
              tile?.picture === "lines" && tile.color && isDark(tile.color) && "invert",
            )}
            onLoad={({ currentTarget }) => {
              if (whiteIcons.has(src) || !isWhite(currentTarget)) return
              whiteIcons.add(src)
              setFound(src)
            }}
          />
        ) : (
          <AppsIcon className="size-1/2 text-logo-dark" aria-hidden />
        )}
      </Squircle>
    </span>
  )
}

export const stateOf = ({ busy, enabled, running, healthy, failing, waitsFor }: AppInfo) => {
  if (busy) return busy.queued ? "app.waiting" : busy.isUndoing ? "doing.undo" : (`doing.${busy.action}` as const)
  if (!enabled) return "app.notInstalled"
  if (!running) return waitsFor ? "app.waitsFor" : "app.stopped"
  if (failing) return "app.partFails"
  return healthy === false ? "app.notAnswering" : "app.running"
}

function StateMark({ state, isBusy }: { state: ReturnType<typeof stateOf>; isBusy: boolean }) {
  if (isBusy) return <LoaderCircle className="size-4 shrink-0 animate-spin" aria-hidden />
  if (state === "app.notAnswering") return <TriangleAlert className="size-4 shrink-0 text-destructive" aria-hidden />
  if (state === "app.partFails") return <TriangleAlert className="size-4 shrink-0 text-warning" aria-hidden />
  if (state === "app.waitsFor") return <Hourglass className="size-4 shrink-0 text-warning" aria-hidden />
  if (state === "app.notInstalled") return null
  return <span className={cn("size-2.5 shrink-0 rounded-full", state === "app.running" ? "bg-success" : "border-[1.5px] border-current")} aria-hidden />
}

/** Only the sign has a colour, not the words. */
export function StateLabel({ app }: { app: AppInfo }) {
  const state = stateOf(app)
  return (
    <ViewTransition key={state} default="none" enter="grow" exit="auto">
      <span className="inline-flex items-center gap-1.5 align-bottom">
        <StateMark state={state} isBusy={app.busy !== null} />
        {t(state)}
      </span>
    </ViewTransition>
  )
}

export function AppState({ app }: { app: AppInfo }) {
  return (
    <p role={app.busy ? "status" : undefined}>
      <StateLabel app={app} />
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

type ChoiceProps = { group: string; title: string; text: React.ReactNode; isChosen: boolean; isDisabled?: boolean; onChoose: () => void }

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
