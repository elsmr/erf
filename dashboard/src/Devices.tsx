import { useCallback, useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { get } from "@/lib/api"
import { may } from "@/lib/people"
import { links } from "@/lib/route"
import { formatDay, rich, t } from "@/lib/text"
import type { BoxInfo, DeviceInfo } from "../../server/request.ts"
import { Confirm } from "./Confirm.tsx"
import { Back, Rows, Section, Title } from "./parts.tsx"

export type Send = (path: string, body?: Record<string, unknown>, failed?: string) => Promise<boolean>

type RowProps = { device: DeviceInfo; hasOthers: boolean; onRemove: () => void; send: Send }

function DeviceRow({ device, hasOthers, onRemove, send }: RowProps) {
  const [name, setName] = useState<string>()
  if (name !== undefined) {
    return (
      <li>
        <form
          className="flex min-h-13 flex-wrap items-center gap-2 py-3"
          onSubmit={(e) => {
            e.preventDefault()
            send(`devices/${device.id}/rename`, { name })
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
  const added = formatDay(device.added)
  return (
    <li className="flex min-h-13 flex-wrap items-center gap-x-4 gap-y-1 py-3">
      <div className="min-w-40 flex-1">
        <p className="font-medium break-words">{device.name}</p>
        <p className="text-xs text-muted-foreground">
          {hasOthers && `${device.personName}. `}
          {device.current ? t("devices.this", { added }) : t("devices.other", { used: formatDay(device.used), added })}
        </p>
      </div>
      {device.canChange && (
        <div className="-mx-3.5 flex">
          <Button variant="ghost" aria-label={t("devices.renameOne", { device: device.name })} onClick={() => setName(device.name)}>
            {t("devices.rename")}
          </Button>
          <Button variant="ghost" aria-label={t("devices.removeOne", { device: device.name })} onClick={onRemove}>
            {t("devices.remove")}
          </Button>
        </div>
      )}
    </li>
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
      {!isMine && <Back href={links.settings}>{t("settings.title")}</Back>}
      <div className="space-y-12">
        <div className="space-y-6">
          <div className="space-y-1">
            <Title>{t(isMine ? "me.devices" : "devices.title")}</Title>
            <p className="text-muted-foreground">{t(isMine ? "devices.own" : "devices.text", { box: boxName })}</p>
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
