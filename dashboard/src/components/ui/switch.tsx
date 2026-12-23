import * as React from "react"
import { cn } from "cn"

/** For what works at once, or what is part of a bigger choice made with one button. */
function Switch({ className, ...props }: Omit<React.ComponentProps<"input">, "type" | "role">) {
  return (
    <input
      type="checkbox"
      role="switch"
      className={cn(
        "relative h-5.5 w-9 shrink-0 cursor-pointer appearance-none rounded-full bg-input transition-colors after:absolute after:top-0.75 after:left-0.75 after:size-4 after:rounded-full after:bg-background after:transition-transform checked:bg-primary checked:after:translate-x-3.5 checked:after:bg-primary-foreground disabled:cursor-default disabled:opacity-50",
        className
      )}
      {...props}
    />
  )
}

export { Switch }
