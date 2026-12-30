import { useCallback, useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { get } from "@/lib/api"
import { BluetoothIcon, CameraIcon, KeyboardIcon, PrinterIcon, SoundIcon, UsbIcon } from "@/lib/icons"
import { t } from "@/lib/text"
import { cn } from "@/lib/utils"
import type { AppDevices, AppInfo, Device } from "@erf/contract/request.ts"
import { NamedRow, type Send } from "./Devices.tsx"
import { Choice, Help, Rows, Section, WaitingRows } from "./parts.tsx"

type Free = AppDevices["free"][number]
type Given = AppDevices["given"][number]

const ICONS = { sound: SoundIcon, camera: CameraIcon, bluetooth: BluetoothIcon, input: KeyboardIcon, printer: PrinterIcon, serial: UsbIcon }

const keyOf = ({ id, serial, port }: Device) => [id, serial, port].join("/")
const deviceOf = ({ kind, id, serial, port, name }: Device): Device => ({ kind, id, ...(serial && { serial }), ...(port && { port }), name })

/** Someone may only plug it in now. */
function useAppDevices(id: string) {
  const [devices, setDevices] = useState<AppDevices>()
  const load = useCallback(() => get<AppDevices>(`apps/${id}/devices`).then(setDevices, () => {}), [id])
  const isChanging = devices?.isChanging ?? false
  useEffect(() => {
    void load()
    const timer = setInterval(load, isChanging ? 1500 : 3000)
    return () => clearInterval(timer)
  }, [load, isChanging])
  return { devices, load }
}

function Port({ port, boxName }: { port: string; boxName: string }) {
  const text = t("given.stays", { port })
  return (
    <span className="flex items-center gap-2">
      {text}
      <Help about={text} text={t("given.keep", { box: boxName })} />
    </span>
  )
}

/** Before there is any. */
function NoDevices({ add }: { add?: () => void }) {
  return (
    <div className="flex flex-col items-center gap-4 rounded-lg border px-4 py-8 text-center">
      <div className="flex gap-5 text-muted-foreground/60" aria-hidden>
        {[UsbIcon, BluetoothIcon, SoundIcon].map((Icon, index) => (
          <Icon key={index} className="size-9" strokeWidth={1.5} />
        ))}
      </div>
      <p className="font-medium">{t("given.none")}</p>
      {add && (
        <Button variant="outline" onClick={add}>
          {t("given.add")}
        </Button>
      )}
    </div>
  )
}

type AddProps = { app: AppInfo; free: Free[]; boxName: string; isChanging: boolean; onClose: () => void; give: (device: Device) => void }

function AddDevice({ app, free, boxName, isChanging, onClose, give }: AddProps) {
  const [before] = useState(() => new Set(free.map(keyOf)))
  const [chosenKey, setChosenKey] = useState<string>()
  const [named, setNamed] = useState<string>()
  const names = { app: app.name, box: boxName }
  const isNew = (device: Free) => !before.has(keyOf(device))
  const sorted = [...free.filter(isNew), ...free.filter((device) => !isNew(device))]
  const chosen = free.find((device) => keyOf(device) === chosenKey && !device.usedBy)
  const name = named ?? chosen?.name ?? ""
  return (
    <form
      className="space-y-4 rounded-lg border bg-card p-4 sm:p-5"
      onSubmit={(e) => {
        e.preventDefault()
        if (chosen && name.trim()) give({ ...deviceOf(chosen), name: name.trim() })
      }}
    >
      <div className="flex items-center gap-2">
        <h3 className="font-heading text-lg font-medium">{t("given.choose")}</h3>
        <Help about={t("given.choose")} text={t("given.plug")} />
      </div>
      {free.length > 0 ? (
        <div className="divide-y border-y" role="radiogroup" aria-label={t("given.choose")}>
          {sorted.map((device) => {
            const about = [device.maker, t(`given.sort.${device.sort ?? "usb"}`), device.port && t("given.port", { port: device.port })].filter(Boolean).join(" · ")
            const note = device.usedBy ? t("given.usedBy", { app: device.usedBy }) : isNew(device) && t("given.new")
            return (
              <Choice
                key={keyOf(device)}
                group="device"
                title={device.name}
                text={
                  <>
                    {about}
                    {note && <span className="block font-medium text-foreground">{note}</span>}
                  </>
                }
                isChosen={device === chosen}
                isDisabled={device.usedBy !== undefined}
                onChoose={() => {
                  setChosenKey(keyOf(device))
                  setNamed(undefined)
                }}
              />
            )
          })}
        </div>
      ) : (
        <p className="text-muted-foreground" role="status">
          {t("given.nothing")}
        </p>
      )}
      {chosen && (
        <div className="max-w-md space-y-3">
          <label className="block space-y-1.5">
            <span className="block text-sm font-medium">{t("given.name")}</span>
            <Input value={name} maxLength={60} autoComplete="off" onChange={(e) => setNamed(e.target.value)} />
          </label>
          {(chosen.sort === "input" || chosen.sort === "bluetooth") && <p className="text-sm">{t("given.loses", names)}</p>}
          {chosen.port && <Port port={chosen.port} boxName={boxName} />}
          <details>
            <summary className="w-fit cursor-pointer rounded-md text-sm text-muted-foreground hover:text-foreground">{t("given.details")}</summary>
            <p className="pt-2 text-xs [overflow-wrap:anywhere] text-muted-foreground">
              {[`${t("given.number")} ${chosen.id}`, chosen.serial && `${t("given.serial")} ${chosen.serial}`, chosen.port && `${t("given.portName")} ${chosen.port}`].filter(Boolean).join(" · ")}
            </p>
          </details>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={!chosen || !name.trim() || isChanging}>
          {t("given.give", names)}
        </Button>
        <Button type="button" variant="ghost" onClick={onClose}>
          {t("cancel")}
        </Button>
      </div>
    </form>
  )
}

type Props = { id: string; app: AppInfo; boxName: string; send: Send }

export function DevicesSection({ id, app, boxName, send }: Props) {
  const { devices, load } = useAppDevices(id)
  const [isAdding, setIsAdding] = useState(false)
  const names = { app: app.name, box: boxName }
  if (!devices) {
    return (
      <Section title={t("given.title")} help={t("given.help", names)}>
        <WaitingRows count={2} />
      </Section>
    )
  }
  const { given, free, isChanging, canChange } = devices
  const save = (wanted: Device[]) => send(`apps/${id}/devices`, { devices: wanted.map(deviceOf) }, t("cant.devices", names)).finally(load)
  const add = canChange && !isAdding ? () => setIsAdding(true) : undefined
  const textOf = (device: Given) => {
    const what = device.maker ? t("given.from", { what: device.says, maker: device.maker }) : device.says
    const isStopped = device.state === "waiting" && !app.running
    const state = t(isStopped ? "given.stopped" : `given.${device.state}`)
    const isTrouble = device.state !== "in-use" && !isStopped && !isChanging
    return (
      <>
        <span className={cn("flex items-center gap-2", isTrouble ? "text-destructive" : "text-foreground")}>
          {state}
          {(device.state === "waiting" || device.state === "twins") && !isStopped && <Help about={state} text={t(`given.${device.state}.help`, names)} />}
        </span>
        {what !== device.name && <span className="block">{what}</span>}
        {device.port && <Port port={device.port} boxName={boxName} />}
      </>
    )
  }
  return (
    <Section title={t("given.title")} help={t("given.help", names)}>
      {given.length > 0 && (
        <Rows>
          {given.map((device) => {
            const Icon = ICONS[device.sort ?? "serial"]
            return (
              <NamedRow
                key={keyOf(device)}
                icon={<Icon className="size-4.5 shrink-0 text-muted-foreground" aria-hidden />}
                name={device.name}
                text={textOf(device)}
                remove={{ text: t("given.remove"), label: t("given.removeOne", { device: device.name }) }}
                onRename={canChange && !isChanging ? (name) => void save(given.map((one) => (one === device ? { ...one, name: name.trim() } : one))) : undefined}
                onRemove={() => void save(given.filter((one) => one !== device))}
              />
            )
          })}
        </Rows>
      )}
      {given.length === 0 && !isAdding && <NoDevices add={add} />}
      {isChanging && (
        <p className="text-xs text-muted-foreground" role="status">
          {t("network.changing")}
        </p>
      )}
      {given.length > 0 && add && (
        <Button variant="outline" onClick={add}>
          {t("given.add")}
        </Button>
      )}
      {isAdding && (
        <AddDevice app={app} free={free} boxName={boxName} isChanging={isChanging} onClose={() => setIsAdding(false)} give={(device) => void save([...given, device]).then((isTaken) => isTaken && setIsAdding(false))} />
      )}
    </Section>
  )
}
