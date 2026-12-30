import { Tooltip as Primitive } from "radix-ui"
import type { ReactElement, ReactNode, SyntheticEvent } from "react"

export const TooltipProvider = Primitive.Provider

/** Whether it is a button of which the menu is open: the tooltip would be in front of that. */
const isExpanded = ({ currentTarget }: SyntheticEvent) => currentTarget.getAttribute("aria-expanded") === "true"

/** On hover and keyboard focus, never by touch: what is only in here has to be in reach some other way too. */
export function Tooltip({ text, side = "top", children }: { text: ReactNode; side?: "top" | "right" | "bottom" | "left"; children: ReactElement<{ "aria-label"?: string }> }) {
  if (!text) return children
  return (
    <Primitive.Root>
      <Primitive.Trigger
        asChild
        onPointerMove={(e) => isExpanded(e) && e.preventDefault()}
        // A tap gives the focus too, and so does a menu that closes.
        onFocus={(e) => (isExpanded(e) || !e.currentTarget.matches(":focus-visible")) && e.preventDefault()}
      >
        {children}
      </Primitive.Trigger>
      <Primitive.Portal>
        <Primitive.Content
          side={side}
          sideOffset={6}
          collisionPadding={8}
          className="z-50 max-w-64 rounded-md border bg-popover px-2.5 py-1.5 text-xs text-balance shadow-lg animate-in fade-in-0 zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 motion-reduce:animate-none"
        >
          {/* The description of what it is about. Empty when that has the same words for a name, or they are read twice. */}
          <span aria-hidden={children.props["aria-label"] === text}>{text}</span>
        </Primitive.Content>
      </Primitive.Portal>
    </Primitive.Root>
  )
}
