import { Pencil, Trash2 } from "lucide-react"
import { useCallback, useEffect, useState } from "react"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { formatCode, get } from "@/lib/api"
import type { DeviceInfo, JoinInfo } from "../../server/request.ts"

type Send = (path: string, body?: Record<string, string>) => void

/** Shown wherever someone is: the person at the other device is waiting. */
export function JoinRequests({ joins, send }: { joins: JoinInfo[]; send: Send }) {
  return joins.map(({ code, name }) => (
    <section key={code} className="space-y-4 rounded-lg border border-amber-500/40 px-5 py-5" role="alert">
      <div className="space-y-1">
        <h2 className="text-sm font-medium">A device wants to connect. It calls itself “{name}”.</h2>
        <p className="text-sm text-muted-foreground">
          Look at its screen. Does it show exactly this code? If you can’t see it, or it shows something else, say no.
        </p>
      </div>
      <p className="font-mono text-3xl tracking-wider">{formatCode(code)}</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={() => send(`joins/${code}/deny`)}>
          No, keep it out
        </Button>
        <Button onClick={() => send(`joins/${code}/approve`)}>Yes, same code</Button>
      </div>
    </section>
  ))
}

function RemoveDevice({ device, isLast, onClose, send }: { device?: DeviceInfo; isLast: boolean; onClose: () => void; send: Send }) {
  return (
    <AlertDialog open={device !== undefined} onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            Remove {device?.name}
            {device?.current && ", the device you’re using now"}?
          </AlertDialogTitle>
          <AlertDialogDescription>
            {isLast
              ? "It is the only device that is connected. After this nobody can manage the apps, until someone plugs a screen and a keyboard into the box to get a new code. The apps keep running."
              : "It can’t open this page anymore, until someone lets it in again. Apps have their own sign-ins: on a lost phone, sign out there too."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => device && send(`devices/${device.id}/remove`)}>
            {isLast ? "Remove the last device" : "Remove"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

function DeviceRow({ device, onRemove, send }: { device: DeviceInfo; onRemove: () => void; send: Send }) {
  const [name, setName] = useState<string>()
  if (name !== undefined) {
    return (
      <form
        className="flex items-center gap-2 px-5 py-3"
        onSubmit={(e) => {
          e.preventDefault()
          send(`devices/${device.id}/rename`, { name })
          setName(undefined)
        }}
      >
        <Input autoFocus aria-label="Name" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
        <Button type="button" variant="ghost" onClick={() => setName(undefined)}>
          Cancel
        </Button>
        <Button type="submit" disabled={!name.trim()}>
          Save
        </Button>
      </form>
    )
  }
  return (
    <div className="flex items-center gap-2 px-5 py-3">
      <div className="min-w-0 grow">
        <p className="truncate text-sm">{device.name}</p>
        <p className="text-xs text-muted-foreground">
          {device.current && "This device · "}Connected on{" "}
          {new Date(device.added * 1000).toLocaleDateString([], { dateStyle: "medium" })}
        </p>
      </div>
      <Button variant="ghost" size="icon-sm" aria-label={`Rename ${device.name}`} onClick={() => setName(device.name)}>
        <Pencil />
      </Button>
      <Button variant="ghost" size="icon-sm" aria-label={`Remove ${device.name}`} onClick={onRemove}>
        <Trash2 />
      </Button>
    </div>
  )
}

/** `version` changes when something may have changed the list. */
export function Devices({ hostName, version, send }: { hostName: string; version: unknown; send: Send }) {
  const [devices, setDevices] = useState<DeviceInfo[]>()
  const [removing, setRemoving] = useState<DeviceInfo>()
  const load = useCallback(() => get<DeviceInfo[]>("devices").then(setDevices, () => {}), [])
  useEffect(() => void load(), [load, version])

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        These phones and computers can open this page and manage the apps. To connect another one, open{" "}
        <span className="text-foreground">http://{hostName}.local</span> on it and ask to be let in.
      </p>
      <div className="divide-y rounded-lg border">
        {devices?.map((device) => (
          <DeviceRow key={device.id} device={device} send={send} onRemove={() => setRemoving(device)} />
        ))}
      </div>
      <RemoveDevice device={removing} isLast={devices?.length === 1} send={send} onClose={() => setRemoving(undefined)} />
    </div>
  )
}
