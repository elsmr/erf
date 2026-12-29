import { useCallback, useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { get } from "@/lib/api"
import { may } from "@/lib/people"
import { links } from "@/lib/route"
import { formatDay, rich, t } from "@/lib/text"
import type { BoxInfo, DeviceInfo } from "@erf/contract/request.ts"
import { Confirm } from "./Confirm.tsx"
import { Back, Rows, Section, Title } from "./parts.tsx"

export type Send = (path: string, body?: Record<string, unknown>, failed?: string) => Promise<boolean>

type RowProps = { icon?: React.ReactNode; name: string; text: React.ReactNode; remove: { text: string; label: string }; onRename?: (name: string) => void; onRemove: () => void }

/** Without `onRename` it can't be changed. */
export function NamedRow({ icon, name: saved, text, remove, onRename, onRemove }: RowProps) {
  const [name, setName] = useState<string>()
  if (name !== undefined) {
    return (
      <li>
        <form
          className="flex min-h-13 flex-wrap items-center gap-2 py-3"
          onSubmit={(e) => {
            e.preventDefault()
            onRename?.(name)
            setName(undefined)
          }}
        >
          <Input
            autoFocus
            aria-label={t("devices.name")}
            className="w-auto min-w-40 flex-1"
            value={name}
            maxLength={40}
            onChange={(e) => setName(e.target.value)}
          />
          <Button type="submit" disabled={!name.trim()}>
            {t("devices.save")}
          </Button>
          <Button type="button" variant="ghost" onClick={() => setName(undefined)}>
            {t("cancel")}
          </Button>
        </form>
      </li>
    )
  }
  return (
    <li className="flex min-h-13 flex-wrap items-center gap-x-4 gap-y-1 py-3">
      {icon}
      <div className="min-w-40 flex-1">
        <p className="font-medium break-words">{saved}</p>
        <div className="text-xs text-muted-foreground">{text}</div>
      </div>
      {onRename && (
        <div className="-mx-3.5 flex">
          <Button variant="ghost" aria-label={t("devices.renameOne", { device: saved })} onClick={() => setName(saved)}>
            {t("devices.rename")}
          </Button>
          <Button variant="ghost" aria-label={remove.label} onClick={onRemove}>
            {remove.text}
          </Button>
        </div>
      )}
    </li>
  )
}

type DeviceProps = { device: DeviceInfo; hasOthers: boolean; onRemove: () => void; send: Send }

function DeviceRow({ device, hasOthers, onRemove, send }: DeviceProps) {
  const added = formatDay(device.added)
  const last = device.current ? t("devices.this", { added }) : t("devices.other", { used: formatDay(device.used), added })
  return (
    <NamedRow
      name={device.name}
      text={hasOthers ? `${device.personName}. ${last}` : last}
      remove={{ text: t("devices.remove"), label: t("devices.removeOne", { device: device.name }) }}
      onRename={device.canChange ? (name) => void send(`devices/${device.id}/rename`, { name }) : undefined}
      onRemove={onRemove}
    />
  )
}

type Props = { box: BoxInfo; boxName: string; send: Send; isMine?: boolean }

/** `isMine`: only one's own, from the personal menu. Everyone's are under Settings. */
export function Devices({ box, boxName, send, isMine = false }: Props) {
  const me = box.me?.id
  const [devices, setDevices] = useState<DeviceInfo[]>()
  const [hasFailed, setHasFailed] = useState(false)
  const [removing, setRemoving] = useState<DeviceInfo>()
  const load = useCallback(
    () =>
      get<DeviceInfo[]>("devices").then(
        (loaded) => {
          setDevices(isMine ? loaded.filter(({ person }) => person === me) : loaded)
          setHasFailed(false)
        },
        () => setHasFailed(true),
      ),
    [isMine, me],
  )
  // `box` is new after every change and every few seconds.
  useEffect(() => void load(), [load, box])

  const hasLost = may(box, "people.manage") && !isMine

  return (
    <div>
      <Back href={links.settings}>{t("settings.title")}</Back>
      <div className="space-y-12">
        <div className="space-y-6">
          <div className="space-y-1">
            <Title>{t(isMine ? "me.devices" : "devices.title")}</Title>
            <p className="text-muted-foreground">{t(isMine ? "devices.own" : "devices.text")}</p>
          </div>
          {devices ? (
            <Rows>
              {devices.map((device) => (
                <DeviceRow key={device.id} device={device} hasOthers={!isMine} send={send} onRemove={() => setRemoving(device)} />
              ))}
            </Rows>
          ) : (
            <p className="text-muted-foreground" role="status">
              {t(hasFailed ? "devices.failed" : "loading")}
            </p>
          )}
        </div>
        <Section title={t("devices.another")}>
          <p>{rich("devices.another.text", { address: <b className="font-medium">http://{box.hostName}.local</b> })}</p>
        </Section>
        {hasLost && (
          <Section title={t("devices.lost")}>
            <p>{rich("devices.lost.text", { box: boxName, command: <code className="font-mono">code</code> })}</p>
          </Section>
        )}
      </div>
      <Confirm
        isOpen={removing !== undefined}
        onClose={() => setRemoving(undefined)}
        title={t(removing?.current ? "removeDevice.this" : "removeDevice.title", { device: removing?.name ?? "" })}
        text={t("removeDevice.text")}
        yes={t("removeDevice.yes")}
        onYes={() => removing && void send(`devices/${removing.id}/remove`)}
      />
    </div>
  )
}
