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
import { get, post } from "@/lib/api"
import { type DeviceInfo, MIN_PASSWORD } from "../../server/request.ts"

type Send = (path: string, body?: Record<string, unknown>) => void

function RemoveDevice({ device, onClose, send }: { device?: DeviceInfo; onClose: () => void; send: Send }) {
  return (
    <AlertDialog open={device !== undefined} onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            Sign out on {device?.name}
            {device?.current && ", the device you’re using now"}?
          </AlertDialogTitle>
          <AlertDialogDescription>
            Whoever uses it has to sign in again. Apps have their own sign-ins: on a lost phone, sign out there too, and
            change the password.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => device && send(`devices/${device.id}/remove`)}>
            Sign out
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

const formatDay = (seconds: number) => {
  const [day, today] = [seconds * 1000, Date.now()].map((time) => new Date(time).toLocaleDateString([], { dateStyle: "medium" }))
  return day === today ? "today" : `on ${day}`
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
          {device.personName} · {device.current ? "This device" : `Last used ${formatDay(device.used)}`} · Signed in {formatDay(device.added)}
        </p>
      </div>
      {device.canChange && (
        <>
          <Button variant="ghost" size="icon-sm" aria-label={`Rename ${device.name}`} onClick={() => setName(device.name)}>
            <Pencil />
          </Button>
          <Button variant="ghost" size="icon-sm" aria-label={`Sign out on ${device.name}`} onClick={onRemove}>
            <Trash2 />
          </Button>
        </>
      )}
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
        On these phones and computers someone is signed in to {hostName}. Sign out on those that nobody knows or uses.
      </p>
      <div className="divide-y rounded-lg border">
        {devices?.map((device) => (
          <DeviceRow key={device.id} device={device} send={send} onRemove={() => setRemoving(device)} />
        ))}
      </div>
      <RemoveDevice device={removing} send={send} onClose={() => setRemoving(undefined)} />
    </div>
  )
}

/** Signs out one's other devices as well. */
export function ChangePassword() {
  const [current, setCurrent] = useState("")
  const [password, setPassword] = useState("")
  const [answer, setAnswer] = useState<string>()
  return (
    <form
      className="max-w-sm space-y-4"
      onSubmit={(e) => {
        e.preventDefault()
        post("password", { current, password }).then(
          () => {
            setCurrent("")
            setPassword("")
            setAnswer("Changed. Your other devices are signed out")
          },
          (cause: Error) => setAnswer(cause.message),
        )
      }}
    >
      <label className="block space-y-2 text-sm">
        <span className="block">Your password now</span>
        <Input type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
      </label>
      <label className="block space-y-2 text-sm">
        <span className="block">New password</span>
        <Input
          type="password"
          autoComplete="new-password"
          required
          minLength={MIN_PASSWORD}
          maxLength={128}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </label>
      {answer && <p className="text-sm" role="status">{answer}.</p>}
      <Button type="submit" variant="outline">
        Change password
      </Button>
    </form>
  )
}
