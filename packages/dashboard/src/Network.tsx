import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { post } from "@/lib/api"
import { may } from "@/lib/people"
import { go, links } from "@/lib/route"
import { rich, t } from "@/lib/text"
import { strengthOf, useWifi } from "@/lib/wifi"
import { type BoxInfo, HOST_NAME, type WifiInfo, type WifiNetwork } from "@erf/contract/request.ts"
import { TrafficLog } from "./AppTraffic.tsx"
import { Confirm } from "./Confirm.tsx"
import type { Send } from "./Devices.tsx"
import { Back, Choice, Rows, Section, Title } from "./parts.tsx"

const canTakeOver = ({ known, signal, refused }: WifiNetwork) => known && signal !== null && !refused

type WifiProps = { wifi: WifiInfo; hostName: string; boxName: string; forget: (body: Record<string, unknown>) => void }

function Wifi({ wifi, hostName, boxName, forget }: WifiProps) {
  const [leaving, setLeaving] = useState<string>()
  const known = wifi.networks.filter((network) => network.known)
  const stateOf = (network: WifiNetwork) => {
    if (network.refused) return t("wifi.refused", { box: boxName })
    if (network.name === wifi.connected) return t(wifi.cable ? "wifi.connectedToo" : "wifi.connected")
    return t(canTakeOver(network) ? "wifi.ready" : "wifi.away")
  }
  return (
    <Section title={t("wifi.title")}>
      {known.length > 0 ? (
        <Rows>
          {known.map((network) => (
            <li key={network.name} className="flex min-h-13 flex-wrap items-center gap-x-4 gap-y-1 py-3">
              <div className="min-w-40 flex-1">
                <p className="font-medium break-words">{network.name}</p>
                <p className={network.refused ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
                  {stateOf(network)}
                </p>
              </div>
              <div className="-mx-3.5 flex">
                {network.refused && (
                  <Button variant="ghost" asChild>
                    <a href={links.wifi(network.name)}>{t("wifi.password.again")}</a>
                  </Button>
                )}
                <Button
                  variant="ghost"
                  aria-label={t("wifi.forgetOne", { network: network.name })}
                  onClick={() =>
                    network.name === wifi.connected && !wifi.cable
                      ? setLeaving(network.name)
                      : forget({ name: network.name })
                  }
                >
                  {t("wifi.forget")}
                </Button>
              </div>
            </li>
          ))}
        </Rows>
      ) : (
        <p className="text-muted-foreground">{t("wifi.none")}</p>
      )}
      <Button variant="outline" asChild>
        <a href={links.wifi()}>{t("wifi.add")}</a>
      </Button>
      <p className="text-xs text-muted-foreground">{t("wifi.router")}</p>
      <Confirm
        isOpen={leaving !== undefined}
        onClose={() => setLeaving(undefined)}
        title={t("leaveWifi.title", { network: leaving ?? "", box: boxName })}
        text={t("leaveWifi.text", { box: boxName, setup: `${hostName}-setup` })}
        yes={t("leaveWifi.yes")}
        onYes={() => forget({ name: leaving, evenIfConnected: true })}
      />
    </Section>
  )
}

export function Network({ box, boxName, send }: { box: BoxInfo; boxName: string; send: Send }) {
  const { wifi, load } = useWifi()
  const { network, hostName } = box
  const title = () => {
    if (!wifi) return t("network.title")
    if (wifi.cable) return t("network.cable")
    return wifi.connected === null ? t("network.title") : t("network.wifi", { network: wifi.connected })
  }
  return (
    <div>
      <Back href={links.settings}>{t("settings.title")}</Back>
      <div className="space-y-10">
        <div className="space-y-1">
          <Title>{title()}</Title>
          {wifi === null && !network && (
            <p className="text-muted-foreground">{t("network.unknown", { box: boxName, address: `http://${hostName}.local` })}</p>
          )}
          {wifi?.cable && (
            <p className="text-muted-foreground">
              {t(wifi.networks.some(canTakeOver) ? "network.cable.backup" : "network.cable.only", { box: boxName })}
            </p>
          )}
          {wifi && !wifi.cable && <p className="text-muted-foreground">{t("network.wifi.text")}</p>}
        </div>
        {wifi && (
          <Wifi
            wifi={wifi}
            hostName={hostName}
            boxName={boxName}
            forget={(body) => void send("wifi/forget", body, t("cant.forget")).then(load)}
          />
        )}
        {network && (
          <Section title={t("address.title")}>
            <Rows>
              <li className="flex min-h-13 flex-wrap items-center gap-x-4 gap-y-2 py-3">
                <div className="min-w-48 flex-1">
                  <p className="font-medium [overflow-wrap:anywhere]">http://{network.address}</p>
                  <p className="text-xs text-muted-foreground">
                    {t("address.text", { box: boxName })}{" "}
                    {network.ips.length > 0 &&
                      t("address.ip", { address: network.ips.map((ip) => `http://${ip}`).join(", ") })}
                  </p>
                </div>
                <Button variant="outline" asChild>
                  <a href={links.address}>{t("address.change")}</a>
                </Button>
              </li>
            </Rows>
          </Section>
        )}
        {may(box, "apps.logs") && (
          <Section title={t("traffic.apps")}>
            <TrafficLog id={null} box={box} send={send} />
          </Section>
        )}
      </div>
    </div>
  )
}

const OTHER = ""

/** `wanted`: a known network whose password has to be typed again. */
export function AddWifi({ boxName, wanted }: { boxName: string; wanted?: string }) {
  const { wifi } = useWifi()
  const [chosen, setChosen] = useState(wanted)
  const [other, setOther] = useState("")
  const [password, setPassword] = useState("")
  const [isSending, setIsSending] = useState(false)
  const [problem, setProblem] = useState<string>()
  const [renewed, setRenewed] = useState<string>()

  const near = (wifi?.networks ?? []).filter(({ name, known, signal }) => name === wanted || (!known && signal !== null))
  const network = near.find(({ name }) => name === chosen)
  const name = chosen === OTHER ? other.trim() : (chosen ?? "")
  // An unknown one may be open too: then its password stays empty.
  const needsPassword = network?.secured ?? false
  const isNewPassword = password !== "" && (wifi?.networks.some((one) => one.known && one.name === name) ?? false)
  const submit = () => {
    setIsSending(true)
    setProblem(undefined)
    post("wifi/add", { name, password: password || null })
      .then(() => (isNewPassword ? setRenewed(name) : go(links.network)))
      .catch((cause: Error) => setProblem(cause.message))
      .finally(() => setIsSending(false))
  }

  if (renewed !== undefined) {
    return (
      <div className="space-y-4" role="status">
        <Title>{t("newPassword.title")}</Title>
        <p>{t("newPassword.text", { box: boxName, network: renewed })}</p>
        <p>{t("newPassword.wrong", { box: boxName })}</p>
        <Button asChild>
          <a href={links.network}>{t("newPassword.back")}</a>
        </Button>
      </div>
    )
  }
  return (
    <div>
      <Back href={links.network}>{t("network.title")}</Back>
      <form
        className="space-y-8"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <div className="space-y-1">
          <Title>{t("addWifi.title")}</Title>
          <p className="text-muted-foreground">{t("addWifi.text", { box: boxName })}</p>
        </div>
        <div className="divide-y border-y" role="radiogroup" aria-label={t("wifi.title")}>
          {near.map((one) => (
            <Choice
              key={one.name}
              group="network"
              title={one.name}
              text={t(one.secured ? strengthOf(one) : "wifi.open")}
              isChosen={chosen === one.name}
              onChoose={() => setChosen(one.name)}
            />
          ))}
          {!wifi && (
            <p className="py-3 text-muted-foreground" role="status">
              {t("addWifi.looking")}
            </p>
          )}
          <Choice
            group="network"
            title={t("addWifi.other")}
            text={t("addWifi.other.text")}
            isChosen={chosen === OTHER}
            onChoose={() => setChosen(OTHER)}
          />
        </div>
        {chosen !== undefined && (
          <div className="max-w-md space-y-4">
            {chosen === OTHER && (
              <label className="block space-y-1.5">
                <span className="block text-sm font-medium">{t("addWifi.name")}</span>
                <Input
                  value={other}
                  maxLength={32}
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  onChange={(e) => setOther(e.target.value)}
                />
              </label>
            )}
            {(needsPassword || chosen === OTHER || !network) && (
              <label className="block space-y-1.5">
                <span className="block text-sm font-medium">
                  {chosen === OTHER ? t("addWifi.passwordMaybe") : t("addWifi.password", { network: name })}
                </span>
                <Input
                  type="password"
                  autoComplete="off"
                  maxLength={63}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </label>
            )}
          </div>
        )}
        <div className="space-y-3">
          {problem && (
            <p className="text-destructive" role="alert">
              {problem}
            </p>
          )}
          <Button type="submit" disabled={isSending || !name || (needsPassword && !password)}>
            {t("addWifi.yes")}
          </Button>
        </div>
      </form>
    </div>
  )
}

export function ChangeAddress({ box, boxName }: { box: BoxInfo; boxName: string }) {
  const [name, setName] = useState(box.hostName)
  const [moved, setMoved] = useState<string>()
  const [isSending, setIsSending] = useState(false)
  const [problem, setProblem] = useState<string>()
  if (moved) {
    const address = `http://${moved}.local`
    return (
      <div className="space-y-2">
        <Title>{t("address.moved", { box: boxName })}</Title>
        <p>
          {rich("address.moved.text", {
            address: (
              <a className="font-medium underline decoration-input underline-offset-3" href={address}>
                {address}
              </a>
            ),
          })}
        </p>
      </div>
    )
  }
  const submit = () => {
    if (!HOST_NAME.test(name)) {
      setProblem(t("error.address-invalid"))
      return
    }
    setIsSending(true)
    setProblem(undefined)
    post("network/rename", { hostName: name })
      .then(() => setMoved(name))
      .catch((cause: Error) => setProblem(cause.message))
      .finally(() => setIsSending(false))
  }
  return (
    <div>
      <Back href={links.network}>{t("network.title")}</Back>
      <form
        className="space-y-6"
        onSubmit={(e) => {
          e.preventDefault()
          submit()
        }}
      >
        <Title>{t("address.changeTitle")}</Title>
        <label className="block space-y-1.5">
          <span className="block text-sm font-medium">{t("address.new")}</span>
          <span className="flex items-center gap-1.5">
            http://
            <Input
              className="w-40"
              value={name}
              maxLength={32}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              onChange={(e) => setName(e.target.value.toLowerCase())}
            />
            .local
          </span>
        </label>
        <ul className="max-w-prose list-disc space-y-1 pl-5">
          <li>{t("address.warn.old")}</li>
          <li>{t("address.warn.apps")}</li>
          <li>{t("address.warn.devices", { box: boxName })}</li>
        </ul>
        {problem && (
          <p className="text-destructive" role="alert">
            {problem}
          </p>
        )}
        <Button type="submit" disabled={isSending || !name || name === box.hostName}>
          {t("address.yes")}
        </Button>
      </form>
    </div>
  )
}
