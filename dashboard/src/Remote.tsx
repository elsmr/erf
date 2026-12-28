import { LoaderCircle } from "lucide-react"
import { useCallback, useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { get } from "@/lib/api"
import { usePeople } from "@/lib/people"
import { links } from "@/lib/route"
import { formatDate, isOlderThan, t } from "@/lib/text"
import type { BoxInfo, RemoteInfo } from "../../server/request.ts"
import { Confirm } from "./Confirm.tsx"
import type { Send } from "./Devices.tsx"
import { CopyField } from "./InviteLink.tsx"
import { Back, Section, Title } from "./parts.tsx"
import { PeopleRows } from "./People.tsx"

const FORTNIGHT = 14 * 24

type Props = { remote: RemoteInfo; box: BoxInfo; boxName: string; connect: () => void; turnOff: () => void; isBusy: boolean }

const SignIn = ({ link }: { link: string }) => (
  <Button asChild>
    <a href={link} target="_blank" rel="noreferrer">
      {t("remote.signIn")}
    </a>
  </Button>
)

function State({ remote, box, boxName, connect, turnOff, isBusy }: Props) {
  const [isAsking, setIsAsking] = useState(false)
  const people = usePeople(box)
  if (remote.state === "off") {
    return (
      <>
        <p>{t("remote.off", { box: boxName })}</p>
        <Button disabled={isBusy} onClick={connect}>
          {t("remote.connect")}
        </Button>
      </>
    )
  }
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
  const { account, address, isConnected, ends, link } = remote
  return (
    <>
      <div role="status">
        <p>{t("remote.on", { account })}</p>
        {!isConnected && !link && <p className="text-destructive">{t("remote.offline")}</p>}
      </div>
      <CopyField label={t("remote.address")} value={`http://${address}`} />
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
      </div>
      <Button variant="outline" disabled={isBusy} onClick={() => setIsAsking(true)}>
        {t("remote.turnOff")}
      </Button>
      <Confirm
        isOpen={isAsking}
        onClose={() => setIsAsking(false)}
        title={t("remote.turnOff.title")}
        text={t("remote.turnOff.text", { box: boxName })}
        yes={t("remote.turnOff")}
        onYes={turnOff}
      />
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
            turnOff={() => ask("remote/off", t("cant.remoteOff"))}
            isBusy={isBusy}
          />
        ) : (
          <p role="status">{t("loading")}</p>
        )}
      </div>
    </div>
  )
}
