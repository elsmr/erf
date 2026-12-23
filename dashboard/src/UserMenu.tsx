import { Check, KeyRound, LogOut } from "lucide-react"
import { DropdownMenu } from "radix-ui"
import { useState } from "react"
import { keepProof, post } from "@/lib/api"
import { DevicesIcon } from "@/lib/icons"
import { type Mode, MODES, readMode, setMode } from "@/lib/mode"
import { may, roleName } from "@/lib/people"
import { links } from "@/lib/route"
import { t } from "@/lib/text"
import type { BoxInfo, Me } from "../../server/request.ts"

const item = "flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-sm outline-none data-highlighted:bg-accent"

/** What is of the person, or of this browser. What is of the box is under Settings. */
export function UserMenu({ box, me, onSignedOut }: { box: BoxInfo; me: Me; onSignedOut: () => void }) {
  const [mode, setModeState] = useState(readMode)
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
          <DropdownMenu.Content align="end" sideOffset={6} className="z-50 w-60 rounded-lg border bg-popover p-1.5 shadow-lg">
            <DropdownMenu.Label className="px-2.5 pt-1.5 pb-2.5">
              <span className="block font-medium break-words">{me.name}</span>
              <span className="block text-xs text-muted-foreground">{roleName(me.role)}</span>
            </DropdownMenu.Label>
            <DropdownMenu.Separator className="-mx-1.5 my-1.5 h-px bg-border" />
            <DropdownMenu.Label className="px-2.5 py-1 text-xs text-muted-foreground">{t("me.theme")}</DropdownMenu.Label>
            <DropdownMenu.RadioGroup
              value={mode}
              onValueChange={(value) => {
                setMode(value as Mode)
                setModeState(value as Mode)
              }}
            >
              {MODES.map((one) => (
                <DropdownMenu.RadioItem key={one} value={one} className={item} onSelect={(e) => e.preventDefault()}>
                  <span className="grid size-4 place-items-center">
                    <DropdownMenu.ItemIndicator>
                      <Check className="size-4" />
                    </DropdownMenu.ItemIndicator>
                  </span>
                  {t(`mode.${one}`)}
                </DropdownMenu.RadioItem>
              ))}
            </DropdownMenu.RadioGroup>
            {may(box, "devices.own") && (
              <>
                <DropdownMenu.Separator className="-mx-1.5 my-1.5 h-px bg-border" />
                <DropdownMenu.Item asChild className={item}>
                  <a href={links.myDevices}>
                    <DevicesIcon className="size-4 text-muted-foreground" aria-hidden />
                    {t("me.devices")}
                  </a>
                </DropdownMenu.Item>
              </>
            )}
            <DropdownMenu.Item asChild className={item}>
              <a href={links.myPassword}>
                <KeyRound className="size-4 text-muted-foreground" aria-hidden />
                {t("password.title")}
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
