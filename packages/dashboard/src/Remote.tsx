import { LoaderCircle } from "lucide-react"
import { useCallback, useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { get, post } from "@/lib/api"
import { isOver, usePeople } from "@/lib/people"
import { links } from "@/lib/route"
import { formatDate, formatWhen, isOlderThan, t } from "@/lib/text"
import type { BoxInfo, PersonInfo, RemoteDevice, RemoteDeviceAdded, RemoteInfo } from "@erf/contract/request.ts"
import { Confirm } from "./Confirm.tsx"
import type { Send } from "./Devices.tsx"
import { CopyField } from "./InviteLink.tsx"
import { Back, Rows, Section, Title } from "./parts.tsx"
import { PeopleRows } from "./People.tsx"

const FORTNIGHT = 14 * 24

type Props = { remote: RemoteInfo; box: BoxInfo; boxName: string; connect: () => void; turnOnWireguard: () => void; turnOff: () => void; load: () => Promise<void>; send: Send; isBusy: boolean }
type Tunnel = Extract<RemoteInfo, { state: "wireguard" }>

const SignIn = ({ link }: { link: string }) => (
  <Button asChild>
    <a href={link} target="_blank" rel="noreferrer">
      {t("remote.signIn")}
    </a>
  </Button>
)

/** Not one that is only for other apps: turning it off again would open it at home. Unless a port of it is open away. */
function Apps({ box, text, send }: { box: BoxInfo; text: string; send: Send }) {
  const apps = Object.entries(box.apps).filter(([, { enabled, exposure, isAway }]) => enabled && (exposure !== "apps" || isAway))
  if (apps.length === 0) return null
  return (
    <Section title={t("remote.apps")}>
      <Rows>
        {apps.map(([id, { name, exposure, isAway }]) => (
          <li key={id}>
            <label className="flex min-h-13 cursor-pointer items-center gap-4 py-3">
              <span className="min-w-0 flex-1 font-medium break-words">{name}</span>
              <Switch checked={isAway === true} onChange={(e) => void send(`apps/${id}/network`, { ingress: { from: e.target.checked ? "private" : exposure === "apps" ? "apps" : "lan" } }, t("cant.keep"))} />
            </label>
          </li>
        ))}
      </Rows>
      <p className="text-xs text-muted-foreground">{text}</p>
    </Section>
  )
}

function TurnOff({ text, turnOff, isBusy }: { text: string; turnOff: () => void; isBusy: boolean }) {
  const [isAsking, setIsAsking] = useState(false)
  return (
    <>
      <Button variant="outline" disabled={isBusy} onClick={() => setIsAsking(true)}>
        {t("remote.turnOff")}
      </Button>
      <Confirm isOpen={isAsking} onClose={() => setIsAsking(false)} title={t("remote.turnOff.title")} text={text} yes={t("remote.turnOff")} onYes={turnOff} />
    </>
  )
}

const Problem = ({ children }: { children?: string }) =>
  children ? (
    <p className="text-destructive" role="alert">
      {children}
    </p>
  ) : null

/** `key` it by the saved one. */
function Host({ host, outside, load }: { host: string; outside: string | null; load: () => Promise<void> }) {
  const [typed, setTyped] = useState(host || (outside ?? ""))
  const [problem, setProblem] = useState<string>()
  const save = (address: string) => {
    setProblem(undefined)
    post("remote/address", { host: address.trim() }).then(load, (cause: Error) => setProblem(cause.message))
  }
  const hasMoved = outside !== null && outside !== host && /^[\d.]+$/.test(host)
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault()
        save(typed)
      }}
    >
      <label className="block space-y-1.5">
        <span className="block text-sm font-medium">{t("remote.host")}</span>
        <span className="flex gap-2">
          <Input value={typed} maxLength={253} autoComplete="off" autoCapitalize="none" spellCheck={false} onChange={(e) => setTyped(e.target.value)} />
          <Button type="submit" variant="outline" disabled={!typed.trim() || typed.trim() === host}>
            {t("remote.host.save")}
          </Button>
        </span>
      </label>
      <p className="text-xs text-muted-foreground">{t("remote.host.text")}</p>
      {hasMoved && (
        <div className="flex flex-wrap items-center gap-2" role="status">
          <p className="text-destructive">{t("remote.host.moved", { address: outside })}</p>
          <Button type="button" variant="outline" onClick={() => save(outside)}>
            {t("remote.host.use", { address: outside })}
          </Button>
        </div>
      )}
      <Problem>{problem}</Problem>
    </form>
  )
}

function Added({ name, boxName, added, onDone }: { name: string; boxName: string; added: RemoteDeviceAdded; onDone: () => void }) {
  const { config, code } = added
  const squares = code.flatMap((line, y) => Array.from({ length: line.length / 2 }, (_, x) => (line[x * 2] === "#" ? `M${x} ${y}h1v1h-1z` : ""))).join("")
  // The app names the connection after the file, in at most 15 of these.
  const file = `${boxName.toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 15) || "home"}.conf`
  return (
    <div className="space-y-3 rounded-lg border border-input p-4" role="status">
      <p className="font-medium">{t("remote.devices.added", { device: name })}</p>
      {/* Always black on white, with the empty edge that cameras need. */}
      <svg viewBox={`-4 -4 ${code.length + 8} ${code.length + 8}`} className="w-full max-w-80 rounded-md bg-white" shapeRendering="crispEdges" role="img" aria-label={t("remote.devices.code")}>
        <path d={squares} fill="black" />
      </svg>
      <p className="text-xs text-muted-foreground">{t("remote.devices.once")}</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" asChild>
          <a href={`data:application/octet-stream,${encodeURIComponent(config)}`} download={file}>
            {t("remote.devices.file")}
          </a>
        </Button>
        <Button onClick={onDone}>{t("remote.devices.done")}</Button>
      </div>
    </div>
  )
}

function AddDevice({ people, boxName, load, onDone }: { people: PersonInfo[]; boxName: string; load: () => Promise<void>; onDone: () => void }) {
  const [person, setPerson] = useState((people.find(({ isMe }) => isMe) ?? people[0])?.id ?? "")
  const [name, setName] = useState("")
  const [added, setAdded] = useState<RemoteDeviceAdded>()
  const [problem, setProblem] = useState<string>()
  const [isSending, setIsSending] = useState(false)
  if (added) return <Added name={name.trim()} boxName={boxName} added={added} onDone={onDone} />
  return (
    <form
      className="space-y-4 rounded-lg border border-input p-4"
      onSubmit={(e) => {
        e.preventDefault()
        setIsSending(true)
        setProblem(undefined)
        post<RemoteDeviceAdded>("remote/devices/add", { person, name })
          .then(
            (answer) => {
              setAdded(answer)
              void load()
            },
            (cause: Error) => setProblem(cause.message),
          )
          .finally(() => setIsSending(false))
      }}
    >
      <label className="block max-w-64 space-y-1.5">
        <span className="block text-sm font-medium">{t("remote.devices.person")}</span>
        <select className="h-(--control-height) w-full rounded-md border border-input bg-card px-3 text-[1rem] md:text-sm" value={person} onChange={(e) => setPerson(e.target.value)}>
          {people.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <label className="block max-w-64 space-y-1.5">
        <span className="block text-sm font-medium">{t("remote.devices.name")}</span>
        <Input value={name} maxLength={40} autoComplete="off" onChange={(e) => setName(e.target.value)} />
      </label>
      <Problem>{problem}</Problem>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={isSending || !name.trim()}>
          {t("remote.devices.add")}
        </Button>
        <Button type="button" variant="outline" onClick={onDone}>
          {t("cancel")}
        </Button>
      </div>
    </form>
  )
}

function DeviceRow({ device, people, remove }: { device: RemoteDevice; people: PersonInfo[]; remove: () => void }) {
  const person = people.find(({ id }) => id === device.person)?.name ?? ""
  return (
    <li className="flex min-h-13 items-center gap-3 py-3">
      <span className="min-w-0 flex-1">
        <span className="block font-medium break-words">{device.name}</span>
        <span className="block text-xs text-muted-foreground">
          {device.seen === null ? t("remote.devices.never", { person }) : t("remote.devices.seen", { person, when: formatWhen(device.seen) })}
        </span>
        {device.isOld && <span className="block text-xs text-destructive">{t("remote.devices.old")}</span>}
      </span>
      <Button variant="outline" aria-label={t("remote.devices.removeOne", { device: device.name })} onClick={remove}>
        {t("remote.devices.remove")}
      </Button>
    </li>
  )
}

function Wireguard({ remote, box, boxName, turnOff, load, send, isBusy }: Omit<Props, "remote"> & { remote: Tunnel }) {
  const { address, own, port, lan, host, outside, isShared, devices } = remote
  const [isAdding, setIsAdding] = useState(false)
  const people = usePeople(box) ?? []
  return (
    <>
      <p role="status">{t("remote.wireguard.on")}</p>
      {isShared && <p className="text-destructive">{t("remote.shared")}</p>}
      <CopyField label={t("remote.address")} value={own ? `https://${own}` : `http://${address}`} />
      <div className="space-y-8 py-6">
        <Section title={t("remote.router")}>
          <p>{t("remote.router.text", { port, address: lan ?? box.hostName })}</p>
          <Host key={host || outside} host={host} outside={outside} load={load} />
        </Section>
        <Section title={t("remote.devices")}>
          {devices.length > 0 && (
            <Rows>
              {devices.map((device) => (
                <DeviceRow key={device.id} device={device} people={people} remove={() => void send(`remote/devices/${device.id}/remove`, {}, t("cant.remoteDevice")).then(load)} />
              ))}
            </Rows>
          )}
          {isAdding ? (
            <AddDevice people={people.filter((person) => !isOver(person))} boxName={boxName} load={load} onDone={() => setIsAdding(false)} />
          ) : (
            <Button variant="outline" disabled={!host || people.length === 0} onClick={() => setIsAdding(true)}>
              {t("remote.devices.add")}
            </Button>
          )}
        </Section>
        <Apps box={box} text={t("remote.apps.devices")} send={send} />
      </div>
      <TurnOff text={t("remote.turnOff.devices", { box: boxName })} turnOff={turnOff} isBusy={isBusy} />
    </>
  )
}

function State(props: Props) {
  const { remote, box, boxName, connect, turnOnWireguard, turnOff, send, isBusy } = props
  const people = usePeople(box)
  if (remote.state === "off") {
    return (
      <>
        <p>{t("remote.off", { box: boxName })}</p>
        <Rows>
          <li className="flex flex-wrap items-center justify-between gap-3 py-4">
            <p className="text-sm text-muted-foreground">{t("remote.tailscale.text")}</p>
            <Button disabled={isBusy} onClick={connect}>
              {t("remote.connect")}
            </Button>
          </li>
          <li className="flex flex-wrap items-center justify-between gap-3 py-4">
            <p className="text-sm text-muted-foreground">{t("remote.wireguard.text")}</p>
            <Button variant="outline" disabled={isBusy} onClick={turnOnWireguard}>
              {t("remote.wireguard")}
            </Button>
          </li>
        </Rows>
      </>
    )
  }
  if (remote.state === "wireguard") return <Wireguard {...props} remote={remote} />
  if (remote.state === "waiting") {
    return (
      <>
        <p role="status">{t("remote.waiting", { box: boxName })}</p>
        <div className="flex flex-wrap items-center gap-2">
          {remote.link ? <SignIn link={remote.link} /> : <LoaderCircle className="size-4 shrink-0 animate-spin" aria-label={t("loading")} />}
          <Button variant="outline" disabled={isBusy} onClick={turnOff}>
            {t("cancel")}
          </Button>
        </div>
      </>
    )
  }
  const { account, address, isConnected, ends, link, own } = remote
  return (
    <>
      <div role="status">
        <p>{t("remote.on", { account })}</p>
        {!isConnected && !link && <p className="text-destructive">{t("remote.offline")}</p>}
      </div>
      <CopyField label={t("remote.address")} value={own?.isLed ? `https://${own.address}` : `http://${address}`} />
      {own && !own.isLed && (
        <div className="space-y-2">
          <p>{t("remote.route", { address: `https://${own.address}`, box: box.hostName })}</p>
          <Button asChild>
            <a href="https://console.tailscale.com/admin/machines" target="_blank" rel="noreferrer">
              {t("remote.route.open")}
            </a>
          </Button>
        </div>
      )}
      {(link || (ends !== null && isOlderThan(ends, -FORTNIGHT))) && (
        <div className="space-y-2">
          <p>{link || ends === null ? t("remote.finish") : t("remote.ends", { date: formatDate(ends) })}</p>
          {link ? (
            <SignIn link={link} />
          ) : (
            <Button disabled={isBusy} onClick={connect}>
              {t("remote.again")}
            </Button>
          )}
        </div>
      )}
      <div className="space-y-8 py-6">
        <Section title={t("people.title")}>
          {people && <PeopleRows people={people} />}
          <Button variant="outline" asChild>
            <a href={links.addPerson}>{t("people.add")}</a>
          </Button>
        </Section>
        <Apps box={box} text={t("remote.apps.text")} send={send} />
      </div>
      <TurnOff text={t("remote.turnOff.text", { box: boxName, hostName: box.hostName })} turnOff={turnOff} isBusy={isBusy} />
    </>
  )
}

export function Remote({ box, boxName, send }: { box: BoxInfo; boxName: string; send: Send }) {
  const [remote, setRemote] = useState<RemoteInfo>()
  const [isBusy, setIsBusy] = useState(false)
  const load = useCallback(() => get<RemoteInfo>("remote").then(setRemote, () => {}), [])
  useEffect(() => {
    void load()
    // Someone signs in elsewhere, in another tab.
    const timer = setInterval(() => void load(), 3000)
    return () => clearInterval(timer)
  }, [load])
  const ask = (path: string, failed: string) => {
    setIsBusy(true)
    void send(path, {}, failed)
      .then(load)
      .finally(() => setIsBusy(false))
  }
  return (
    <div>
      <Back href={links.settings}>{t("settings.title")}</Back>
      <div className="max-w-prose space-y-4">
        <Title>{t("remote.title")}</Title>
        {remote ? (
          <State
            remote={remote}
            box={box}
            boxName={boxName}
            connect={() => ask("remote/connect", t("cant.remote"))}
            turnOnWireguard={() => ask("remote/wireguard", t("cant.wireguard"))}
            turnOff={() => ask("remote/off", t("cant.remoteOff"))}
            load={load}
            send={send}
            isBusy={isBusy}
          />
        ) : (
          <p role="status">{t("loading")}</p>
        )}
      </div>
    </div>
  )
}
