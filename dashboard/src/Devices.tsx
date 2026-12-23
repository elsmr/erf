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
import { type Approval, can, type DeviceInfo, type JoinInfo, type PersonInfo, ROLES } from "../../server/request.ts"

type Send = (path: string, body?: Record<string, unknown>) => void

const SELECT = "h-8 w-full rounded-lg border border-input bg-background px-2.5 text-sm"

function WhoIsThis({ onSay, onCancel }: { onSay: (who: Approval) => void; onCancel: () => void }) {
  const [people, setPeople] = useState<PersonInfo[]>()
  const [id, setId] = useState("")
  const [name, setName] = useState("")
  const [role, setRole] = useState("member")
  const [lastDay, setLastDay] = useState("")
  useEffect(() => void get<PersonInfo[]>("people").then(setPeople, () => {}), [])
  // The end of that day, here.
  const expiresAt = lastDay ? Math.floor(new Date(`${lastDay}T23:59:59`).getTime() / 1000) : null
  return (
    <form
      className="space-y-3 text-sm"
      onSubmit={(e) => {
        e.preventDefault()
        onSay(id ? { person: id } : { newPerson: { name, role, expiresAt } })
      }}
    >
      <label className="block space-y-2">
        <span className="block">Who is this?</span>
        <select className={SELECT} value={id} onChange={(e) => setId(e.target.value)}>
          <option value="">Someone new</option>
          {people?.map((person) => (
            <option key={person.id} value={person.id}>
              {person.name}
            </option>
          ))}
        </select>
      </label>
      {!id && (
        <>
          <label className="block space-y-2">
            <span className="block">Their name</span>
            <Input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="block space-y-2">
            <span className="block">What they can do</span>
            <select className={SELECT} value={role} onChange={(e) => setRole(e.target.value)}>
              {Object.keys(ROLES).map((key) => (
                <option key={key} value={key}>
                  {{ admin: "Admin: everything, also letting others in", member: "Member: use apps and restart them" }[key] ?? key}
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-2">
            <span className="block">Last day, if it is only for a while</span>
            <Input type="date" value={lastDay} onChange={(e) => setLastDay(e.target.value)} />
          </label>
        </>
      )}
      <div className="flex gap-2">
        <Button type="button" variant="outline" onClick={onCancel}>
          Back
        </Button>
        <Button type="submit" disabled={!id && !name.trim()}>
          Let in
        </Button>
      </div>
    </form>
  )
}

function JoinRequest({ code, name, others, send }: JoinInfo & { others: number; send: Send }) {
  // It can take the place of another one just as someone answers that.
  const [isReady, setIsReady] = useState(false)
  const [isSame, setIsSame] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setIsReady(true), 1000)
    return () => clearTimeout(timer)
  }, [])
  return (
    <section className="space-y-4 rounded-lg border border-amber-500/40 px-5 py-5" role="alert">
      <div className="space-y-1">
        <h2 className="text-sm font-medium">A device wants to connect. It calls itself “{name}”.</h2>
        <p className="text-sm text-muted-foreground">
          Look at its screen. Does it show exactly this code? If you can’t see it, or it shows something else, say no.
        </p>
      </div>
      <p className="font-mono text-3xl tracking-wider">{formatCode(code)}</p>
      {isSame ? (
        <WhoIsThis onSay={(who) => send(`joins/${code}/approve`, who)} onCancel={() => setIsSame(false)} />
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={!isReady} onClick={() => send(`joins/${code}/deny`)}>
            No, keep it out
          </Button>
          <Button disabled={!isReady} onClick={() => setIsSame(true)}>
            Yes, same code
          </Button>
        </div>
      )}
      {others > 0 && (
        <p className="text-sm text-amber-500">
          {others === 1 ? "Another device is" : `${others} other devices are`} asking too, and will show up here after this
          one. Not expecting that? Then someone may be trying to get in: check the code well.
        </p>
      )}
    </section>
  )
}

/** Shown wherever someone is: the person at the other device is waiting. One at a time, so that none moves under a finger. */
export function JoinRequests({ joins, send }: { joins: JoinInfo[]; send: Send }) {
  const [first] = joins
  return first && <JoinRequest key={first.code} {...first} others={joins.length - 1} send={send} />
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
              ? "It is the only device of an admin. After this nobody can manage the apps, until someone plugs a screen and a keyboard into the box to get a new code. The apps keep running."
              : "It can’t open this page anymore, until someone lets it in again. Apps have their own sign-ins: on a lost phone, sign out there too."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant="destructive" onClick={() => device && send(`devices/${device.id}/remove`)}>
            {isLast ? "Remove the last one" : "Remove"}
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

function DeviceRow({ device, person, onRemove, send }: { device: DeviceInfo; person?: PersonInfo; onRemove: () => void; send: Send }) {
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
          {person?.name} · {device.current ? "This device" : `Last used ${formatDay(device.used)}`} · Connected {formatDay(device.added)}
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
  const [people, setPeople] = useState<PersonInfo[]>()
  const load = useCallback(() => {
    get<DeviceInfo[]>("devices").then(setDevices, () => {})
    get<PersonInfo[]>("people").then(setPeople, () => {})
  }, [])
  useEffect(load, [load, version])
  const personOf = (device: DeviceInfo) => people?.find(({ id }) => id === device.person)
  const admins = devices?.filter((device) => can(personOf(device)?.role ?? "", "people.manage")) ?? []

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        These phones and computers can open this page and manage the apps. To connect another one, open{" "}
        <span className="text-foreground">http://{hostName}.local</span> on it and ask to be let in. Remove those
        nobody knows or uses.
      </p>
      <div className="divide-y rounded-lg border">
        {devices?.map((device) => (
          <DeviceRow key={device.id} device={device} person={personOf(device)} send={send} onRemove={() => setRemoving(device)} />
        ))}
      </div>
      <RemoveDevice device={removing} isLast={admins.length === 1 && admins[0]?.id === removing?.id} send={send} onClose={() => setRemoving(undefined)} />
    </div>
  )
}
