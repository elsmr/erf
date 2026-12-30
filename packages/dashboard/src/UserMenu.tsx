import { LogOut } from "lucide-react"
import { DropdownMenu } from "radix-ui"
import { useState } from "react"
import { keepProof, post } from "@/lib/api"
import { SettingsIcon } from "@/lib/icons"
import { roleName } from "@/lib/people"
import { links } from "@/lib/route"
import { t } from "@/lib/text"
import type { Me } from "@erf/contract/request.ts"

const item = "flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-sm outline-none data-highlighted:bg-accent"

export function UserMenu({ me, onSignedOut }: { me: Me; onSignedOut: () => void }) {
  const [problem, setProblem] = useState<string>()
  const signOut = () =>
    void post("sign-out").then(
      () => {
        keepProof({})
        onSignedOut()
      },
      (cause: Error) => setProblem(cause.message),
    )
  return (
    <DropdownMenu.Root>
        <DropdownMenu.Trigger
          aria-label={t("me.menu", { name: me.name })}
          className="grid size-8 shrink-0 cursor-pointer place-items-center rounded-full bg-accent text-sm font-medium uppercase"
        >
          {[...me.name][0]}
        </DropdownMenu.Trigger>
        <DropdownMenu.Portal>
          <DropdownMenu.Content
            align="end"
            sideOffset={6}
            className="z-50 w-60 rounded-lg border bg-popover p-1.5 shadow-lg"
            // The heading of the page that was chosen can have the focus by now.
            onCloseAutoFocus={(e) => document.activeElement !== document.body && e.preventDefault()}
          >
            <DropdownMenu.Label className="px-2.5 pt-1.5 pb-2.5">
              <span className="block font-medium break-words">{me.name}</span>
              <span className="block text-xs text-muted-foreground">{roleName(me.role)}</span>
            </DropdownMenu.Label>
            <DropdownMenu.Separator className="-mx-1.5 my-1.5 h-px bg-border" />
            <DropdownMenu.Item asChild className={item}>
              <a href={links.settings}>
                <SettingsIcon className="size-4 text-muted-foreground" aria-hidden />
                {t("nav.settings")}
              </a>
            </DropdownMenu.Item>
            <DropdownMenu.Item
              className={item}
              onSelect={(e) => {
                // Stays open until it worked, or to say why it didn't.
                e.preventDefault()
                signOut()
              }}
            >
              <LogOut className="size-4 text-muted-foreground" aria-hidden />
              {t("me.signOut")}
            </DropdownMenu.Item>
            {problem && (
              <p className="px-2.5 py-2 text-xs text-destructive" role="alert">
                {problem}
              </p>
            )}
          </DropdownMenu.Content>
        </DropdownMenu.Portal>
    </DropdownMenu.Root>
  )
}
