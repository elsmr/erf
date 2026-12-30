import { Check, LoaderCircle } from "lucide-react"
import { useCallback, useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { get, post } from "@/lib/api"
import { links } from "@/lib/route"
import { formatDate, sentence, t } from "@/lib/text"
import type { AddressAnswer, AddressPage, AddressProblem, AddressStep } from "@erf/contract/request.ts"
import { Confirm } from "./Confirm.tsx"
import { CopyField } from "./InviteLink.tsx"
import { Back, Section, Title } from "./parts.tsx"

/** Cloudflare's page for a new key, with what it has to be able to do filled in. It can't fill in the domain. */
const CLOUDFLARE = `https://dash.cloudflare.com/profile/api-tokens?${new URLSearchParams({
  permissionGroupKeys: JSON.stringify([
    { key: "dns", type: "edit" },
    { key: "zone", type: "read" },
  ]),
  accountId: "*",
  zoneId: "all",
  name: "erf",
})}`
const STEPS: AddressStep[] = ["names", "certificate", "router", "switch"]
/** A new key helps. */
const OF_KEY: AddressProblem[] = ["domain-not-there", "key-cant-change", "key-global", "key-wrong"]
/** Only this box's router or lookups: other devices may find the name all the same. */
const MAY_GO_ON: AddressProblem[] = ["name-not-found", "router-blocks"]

/** For a tunnel. What it needs is also in words: the name of that right is not in Cloudflare's manual. */
const FOR_TUNNEL = `https://dash.cloudflare.com/profile/api-tokens?${new URLSearchParams({ permissionGroupKeys: JSON.stringify([{ key: "argotunnel", type: "edit" }]), accountId: "*", zoneId: "all", name: "erf tunnel" })}`

type Ask = (action: "on" | "again" | "off" | "tunnel", body?: Record<string, unknown>) => Promise<AddressAnswer | undefined>
type Trouble = Pick<AddressAnswer, "problem" | "about">

function Problem({ problem, about = "", boxName }: Trouble & { boxName: string }) {
  if (!problem) return null
  return (
    <div className="space-y-2" role="alert">
      <p className="text-destructive">{t(`https.problem.${problem}`, { about: problem === "switch" ? sentence(about) : about, box: boxName })}</p>
      {problem === "router-blocks" && (
        <ul className="space-y-1 text-xs text-muted-foreground">
          {(["fritz", "opnsense", "openwrt", "google"] as const).map((router) => (
            <li key={router}>{t(`https.router.${router}`)}</li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** `domain`: to only change the key of that one. */
function Form({ domain: known, boxName, ask, isBusy }: { domain?: string; boxName: string; ask: Ask; isBusy: boolean }) {
  const [domain, setDomain] = useState(known ?? "")
  const [key, setKey] = useState("")
  const [answer, setAnswer] = useState<AddressAnswer>()
  const change = (set: (value: string) => void) => (e: React.ChangeEvent<HTMLInputElement>) => {
    set(e.target.value)
    setAnswer(undefined)
  }
  const others = answer?.others
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault()
        void ask("on", { domain, key, goOn: others !== undefined }).then(setAnswer)
      }}
    >
      {known === undefined && (
        <label className="block space-y-1.5">
          <span className="block text-sm font-medium">{t("https.domain")}</span>
          <Input placeholder="lab.example.com" autoComplete="off" autoCapitalize="none" spellCheck={false} value={domain} onChange={change(setDomain)} />
          <span className="block text-xs text-muted-foreground">{t("https.domain.text")}</span>
        </label>
      )}
      <div className="space-y-1.5">
        <label className="block space-y-1.5">
          <span className="block text-sm font-medium">{t("https.key")}</span>
          <Input type="password" autoComplete="off" value={key} onChange={change(setKey)} />
        </label>
        <p className="text-xs text-muted-foreground">
          <a className="underline underline-offset-4" href={CLOUDFLARE} target="_blank" rel="noreferrer">
            {t("https.key.make")}
          </a>{" "}
          {t("https.key.text")}
        </p>
      </div>
      <Problem problem={answer?.problem} about={answer?.about} boxName={boxName} />
      {others && <p role="alert">{t("https.others", { domains: others.join(", ") })}</p>}
      <Button type="submit" disabled={isBusy || !domain.trim() || !key.trim()}>
        {isBusy && <LoaderCircle className="animate-spin" />}
        {t(others ? "https.goOn" : known === undefined ? "https.setUp" : "https.saveKey")}
      </Button>
    </form>
  )
}

function Open({ isOn, boxName, ask, isBusy }: { isOn: boolean; boxName: string; ask: Ask; isBusy: boolean }) {
  const [key, setKey] = useState("")
  const [answer, setAnswer] = useState<AddressAnswer>()
  if (isOn) {
    return (
      <Section title={t("https.open")}>
        <p>{t("https.open.on")}</p>
      </Section>
    )
  }
  return (
    <Section title={t("https.open")}>
      <p>{t("https.open.text")}</p>
      <form
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault()
          void ask("tunnel", { key }).then((next) => {
            setAnswer(next)
            if (next && !next.problem) setKey("")
          })
        }}
      >
        <div className="space-y-1.5">
          <label className="block space-y-1.5">
            <span className="block text-sm font-medium">{t("https.open.key")}</span>
            <Input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} />
          </label>
          <p className="text-xs text-muted-foreground">
            <a className="underline underline-offset-4" href={FOR_TUNNEL} target="_blank" rel="noreferrer">
              {t("https.key.make")}
            </a>{" "}
            {t("https.open.key.text", { box: boxName })}
          </p>
        </div>
        <Problem problem={answer?.problem} about={answer?.about} boxName={boxName} />
        <Button type="submit" disabled={isBusy || !key.trim()}>
          {isBusy && <LoaderCircle className="animate-spin" />}
          {t("https.open.yes")}
        </Button>
      </form>
    </Section>
  )
}

function Progress({ step }: { step: AddressStep }) {
  const steps = step === "remove" ? [step] : STEPS
  return (
    <ul className="space-y-2" role="status">
      {steps.map((one) => {
        const isDone = steps.indexOf(one) < steps.indexOf(step)
        return (
          <li key={one} className={one === step ? "flex items-center gap-2" : "flex items-center gap-2 text-muted-foreground"}>
            <span className="size-4 shrink-0">
              {isDone && <Check className="size-4" aria-label={t("https.done")} />}
              {one === step && <LoaderCircle className="size-4 animate-spin" aria-label={t("loading")} />}
            </span>
            {t(`https.step.${one}`)}
          </li>
        )
      })}
    </ul>
  )
}

type Props = { page: AddressPage; hostName: string; boxName: string; ask: Ask; isBusy: boolean }

function State({ page, hostName, boxName, ask, isBusy }: Props) {
  const [isAsking, setIsAsking] = useState(false)
  if (page.state === "off") {
    return (
      <>
        <p>{t("https.off", { box: boxName })}</p>
        {page.left && <p role="alert">{t("https.left", { domain: page.left })}</p>}
        <Form boxName={boxName} ask={ask} isBusy={isBusy} />
        {page.restarts.length > 0 && <p className="text-xs text-muted-foreground">{t("https.restarts", { apps: page.restarts.join(", ") })}</p>}
        {page.closes.length > 0 && (
          <p className="text-xs text-muted-foreground">
            {t("https.closes", { apps: page.closes.join(", "), box: boxName })}
            {/* The others have none, or one that takes a key. */}
            {page.closes.includes("qBittorrent") && ` ${t("https.closes.phone")}`}
          </p>
        )}
      </>
    )
  }
  if (page.state === "busy") {
    return (
      <>
        <p>{page.domain}</p>
        <Progress step={page.step} />
        {/* On a box that came back from a backup, cancelling takes the address away. */}
        {page.step !== "remove" && page.breaks.length > 0 && <p>{t("https.cancel.breaks", { apps: page.breaks.join(", ") })}</p>}
        {page.step !== "remove" && page.step !== "switch" && (
          <Button variant="outline" disabled={isBusy} onClick={() => void ask("off")}>
            {t("cancel")}
          </Button>
        )}
      </>
    )
  }
  if (page.state === "failed") {
    return (
      <>
        <p>{page.domain}</p>
        <Problem problem={page.problem} about={page.about} boxName={boxName} />
        <div className="flex flex-wrap gap-2">
          <Button disabled={isBusy} onClick={() => void ask("again")}>
            {t("https.again")}
          </Button>
          {MAY_GO_ON.includes(page.problem) && (
            <Button variant="outline" disabled={isBusy} onClick={() => void ask("again", { goOn: true })}>
              {t("https.goOn")}
            </Button>
          )}
          <Button variant="outline" disabled={isBusy} onClick={() => void ask("off")}>
            {t("cancel")}
          </Button>
        </div>
      </>
    )
  }
  const { domain, zone, problem, about, until, hasTunnel = false } = page
  const restarts = page.restarts.filter((app) => !page.breaks.includes(app))
  const removal = [
    page.breaks.length > 0 && t("https.breaks", { apps: page.breaks.join(", ") }),
    t("https.remove.text", { box: boxName, address: `http://${hostName}.local` }),
    restarts.length > 0 && t("https.restarts", { apps: restarts.join(", ") }),
    hasTunnel && t("https.open.left"),
  ]
  return (
    <>
      <CopyField label={t("https.title")} value={`https://${domain}`} />
      <p>{t("https.on.apps", { address: `https://immich.${domain}` })}</p>
      <p>{t("https.on.local", { address: `http://${hostName}.local` })}</p>
      <p className="text-xs text-muted-foreground">{t("https.on.key", { zone })}</p>
      {problem && (
        <Section title={t("https.trouble")}>
          <Problem problem={problem} about={about} boxName={boxName} />
          {until !== null && <p>{t("https.until", { date: formatDate(until) })}</p>}
          {OF_KEY.includes(problem) ? (
            <Form domain={domain} boxName={boxName} ask={ask} isBusy={isBusy} />
          ) : (
            <Button disabled={isBusy} onClick={() => void ask("again")}>
              {t("https.again")}
            </Button>
          )}
        </Section>
      )}
      <Open isOn={hasTunnel} boxName={boxName} ask={ask} isBusy={isBusy} />
      <Button variant="outline" disabled={isBusy} onClick={() => setIsAsking(true)}>
        {t("https.remove")}
      </Button>
      <Confirm
        isOpen={isAsking}
        onClose={() => setIsAsking(false)}
        title={t("https.remove.title", { domain })}
        text={removal.filter(Boolean).join(" ")}
        yes={t("https.remove")}
        onYes={() => void ask("off")}
      />
    </>
  )
}

export function Address({ hostName, boxName }: { hostName: string; boxName: string }) {
  const [page, setPage] = useState<AddressPage>()
  const [isBusy, setIsBusy] = useState(false)
  const [failed, setFailed] = useState<string>()
  const load = useCallback(() => get<AddressPage>("address").then(setPage, () => {}), [])
  useEffect(() => {
    void load()
    const timer = setInterval(() => void load(), 2000)
    return () => clearInterval(timer)
  }, [load])
  const ask: Ask = async (action, body = {}) => {
    setIsBusy(true)
    setFailed(undefined)
    try {
      const answer = await post<AddressAnswer>(`address/${action}`, body)
      await load()
      return answer
    } catch (cause) {
      setFailed((cause as Error).message)
      return undefined
    } finally {
      setIsBusy(false)
    }
  }
  return (
    <div>
      <Back href={links.settings}>{t("settings.title")}</Back>
      <div className="max-w-prose space-y-4">
        <Title>{t("https.title")}</Title>
        {page ? <State key={page.state} page={page} hostName={hostName} boxName={boxName} ask={ask} isBusy={isBusy} /> : <p role="status">{t("loading")}</p>}
        {failed && (
          <p className="text-destructive" role="alert">
            {failed}
          </p>
        )}
      </div>
    </div>
  )
}
