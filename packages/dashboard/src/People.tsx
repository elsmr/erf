import { ChevronRight } from "lucide-react"
import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Switch } from "@/components/ui/switch"
import { get, post } from "@/lib/api"
import { dayOf, endOfDay, isOver, roleName, roleText, standing, today, usePeople } from "@/lib/people"
import { go, links } from "@/lib/route"
import { formatDate, formatDay, t } from "@/lib/text"
import { type BoxInfo, type DeviceInfo, type Invite, type PersonInfo, type RemoteInfo, ROLES, type SshKey } from "@erf/contract/request.ts"
import { Confirm } from "./Confirm.tsx"
import type { Send } from "./Devices.tsx"
import { InviteLink } from "./InviteLink.tsx"
import { Back, Choice, Rows, Section, Title } from "./parts.tsx"

export type Person = { name: string; role: string; lastDay: string; isSupport: boolean }
const NOBODY: Person = { name: "", role: "member", lastDay: "", isSupport: false }
const sent = ({ name, role, lastDay, isSupport }: Person) => ({ name: name.trim(), role, expiresAt: endOfDay(lastDay), isSupport })

function Fields({ person, boxName, change }: { person: Person; boxName: string; change: (person: Person) => void }) {
  return (
    <>
      <label className="block max-w-64 space-y-1.5">
        <span className="block text-sm font-medium">{t("person.name")}</span>
        <Input
          value={person.name}
          maxLength={40}
          autoComplete="off"
          onChange={(e) => change({ ...person, name: e.target.value })}
        />
      </label>
      <fieldset>
        <legend className="pb-1.5 text-sm font-medium">{t("person.role")}</legend>
        <div className="divide-y border-y">
          {Object.keys(ROLES).map((role) => (
            <Choice
              key={role}
              group="role"
              title={roleName(role)}
              text={roleText(role)}
              isChosen={person.role === role}
              onChoose={() => change({ ...person, role })}
            />
          ))}
        </div>
      </fieldset>
      <label className="flex cursor-pointer items-center gap-4">
        <span className="min-w-0 flex-1">
          {t("person.support")}
          <span className="block text-xs text-muted-foreground">{t("person.support.text", { box: boxName })}</span>
        </span>
        <Switch checked={person.isSupport} onChange={(e) => change({ ...person, isSupport: e.target.checked })} />
      </label>
      <div className="space-y-1.5">
        <label className="block max-w-64 space-y-1.5">
          <span className="block text-sm font-medium">{t("person.lastDay")}</span>
          <Input
            type="date"
            min={today()}
            value={person.lastDay}
            onChange={(e) => change({ ...person, lastDay: e.target.value })}
          />
        </label>
        <p className="text-xs text-muted-foreground">{t("person.lastDay.text")}</p>
      </div>
    </>
  )
}

/** Null until it is known, and when nobody asks. */
function useRemote(isWanted: boolean) {
  const [remote, setRemote] = useState<RemoteInfo | null>(null)
  useEffect(() => {
    if (isWanted) void get<RemoteInfo>("remote").then(setRemote, () => setRemote({ state: "off" }))
  }, [isWanted])
  return remote
}

export function PeopleRows({ people }: { people: PersonInfo[] }) {
  return (
    <Rows>
      {people.map((person) => (
        <li key={person.id}>
          <a href={links.person(person.id)} className="group flex min-h-13 items-center gap-3 rounded-md py-3">
            <span className="min-w-0 flex-1">
              <span className="block font-medium break-words underline-offset-3 group-hover:underline">
                {person.isMe ? t("people.me", { name: person.name }) : person.name}
              </span>
              <span className="block text-xs text-muted-foreground">{standing(person)}</span>
            </span>
            <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
          </a>
        </li>
      ))}
    </Rows>
  )
}

const OpenTailscale = () => (
  <Button variant="outline" asChild>
    <a href="https://console.tailscale.com/admin/machines" target="_blank" rel="noreferrer">
      {t("support.open")}
    </a>
  </Button>
)

type LinkFor = { box: BoxInfo; boxName: string; name: string; isSupport: boolean; invite: Invite }

/** Whoever helps mostly does that from elsewhere, with a Tailscale account of their own. */
function LinkFor({ box, boxName, name, isSupport, invite }: LinkFor) {
  const remote = useRemote(isSupport)
  if (isSupport && !remote) return <p role="status">{t("loading")}</p>
  if (remote?.state === "wireguard") {
    return (
      <>
        <InviteLink name={name} address={remote.address} way="WireGuard" invite={invite} />
        <Button variant="outline" asChild>
          <a href={links.remote}>{t("remote.devices.add")}</a>
        </Button>
      </>
    )
  }
  if (remote?.state !== "on") {
    return (
      <>
        <InviteLink name={name} address={`${box.hostName}.local`} invite={invite} />
        {isSupport && (
          <p className="text-sm">
            {t("inviteLink.atHome", { name })}{" "}
            <a className="underline decoration-input underline-offset-3 hover:decoration-current" href={links.remote}>
              {t("remote.title")}
            </a>
          </p>
        )}
      </>
    )
  }
  return (
    <>
      <InviteLink name={name} address={remote.address} way="Tailscale" invite={invite} />
      <div className="space-y-3 rounded-lg border border-input p-4">
        <div>
          <p className="font-medium">{t("support.share", { name, box: boxName })}</p>
          <p className="text-sm text-muted-foreground">{t("support.share.text", { name })}</p>
        </div>
        <OpenTailscale />
      </div>
    </>
  )
}

function useSshKeys(version: unknown) {
  const [keys, setKeys] = useState<SshKey[]>([])
  useEffect(() => void get<SshKey[]>("ssh-keys").then(setKeys, () => {}), [version])
  return keys
}

type KeysProps = { keys: SshKey[]; person: string | null; boxName: string; send: Send }

function KeyRows({ keys, person, boxName, send }: KeysProps) {
  const [removing, setRemoving] = useState<SshKey>()
  return (
    <>
      <Rows>
        {keys
          .filter((key) => key.person === person)
          .map((key) => (
            <li key={key.id} className="flex items-center gap-3 py-3">
              <span className="min-w-0 flex-1">
                <span className="block font-medium break-words">{key.name}</span>
                {key.added !== null && <span className="block text-xs text-muted-foreground">{t("ssh.added", { date: formatDate(key.added) })}</span>}
              </span>
              <Button variant="outline" aria-label={t("ssh.remove.label", { key: key.name })} onClick={() => setRemoving(key)}>
                {t("ssh.remove")}
              </Button>
            </li>
          ))}
      </Rows>
      <Confirm
        isOpen={removing !== undefined}
        onClose={() => setRemoving(undefined)}
        title={t("removeKey.title", { key: removing?.name ?? "" })}
        text={[t("removeKey.text", { box: boxName }), keys.length === 1 && t("ssh.last", { box: boxName })].filter(Boolean).join(" ")}
        yes={t("ssh.remove")}
        onYes={() => removing && void send(`ssh-keys/${removing.id}/remove`)}
      />
    </>
  )
}

function KeysOf({ keys, person, boxName, send }: Omit<KeysProps, "person"> & { person: PersonInfo }) {
  const [text, setText] = useState<string>()
  const [isSending, setIsSending] = useState(false)
  return (
    <Section title={t("ssh.title")}>
      {keys.some((key) => key.person === person.id) ? (
        <KeyRows keys={keys} person={person.id} boxName={boxName} send={send} />
      ) : (
        text === undefined && <p className="text-muted-foreground">{t("ssh.none")}</p>
      )}
      {text === undefined ? (
        <Button variant="outline" onClick={() => setText("")}>
          {t("ssh.add")}
        </Button>
      ) : (
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            setIsSending(true)
            void send(`people/${person.id}/ssh-key`, { key: text })
              .then((isDone) => isDone && setText(undefined))
              .finally(() => setIsSending(false))
          }}
        >
          <label className="block space-y-1.5">
            <span className="block text-sm font-medium">{t("ssh.key")}</span>
            <Input value={text} autoFocus autoComplete="off" spellCheck={false} placeholder="ssh-ed25519 AAAA…" onChange={(e) => setText(e.target.value)} />
            <span className="block text-xs text-muted-foreground">{t("ssh.add.text", { name: person.name, box: boxName })}</span>
          </label>
          <div className="flex gap-2">
            <Button type="submit" disabled={isSending || !text.trim()}>
              {t("ssh.add.yes")}
            </Button>
            <Button type="button" variant="outline" onClick={() => setText(undefined)}>
              {t("cancel")}
            </Button>
          </div>
        </form>
      )}
    </Section>
  )
}

export function People({ box, boxName, send }: { box: BoxInfo; boxName: string; send: Send }) {
  const people = usePeople(box)
  const keys = useSshKeys(box)
  return (
    <div>
      <Back href={links.settings}>{t("settings.title")}</Back>
      <div className="space-y-6">
        <div className="space-y-1">
          <Title>{t("people.title")}</Title>
          <p className="text-muted-foreground">{t("people.text", { box: boxName })}</p>
        </div>
        {people ? (
          <PeopleRows people={people} />
        ) : (
          <p className="text-muted-foreground" role="status">
            {t("loading")}
          </p>
        )}
        <Button variant="outline" asChild>
          <a href={links.addPerson}>{t("people.add")}</a>
        </Button>
        {keys.some(({ person }) => person === null) && (
          <Section title={t("ssh.installer")}>
            <KeyRows keys={keys} person={null} boxName={boxName} send={send} />
          </Section>
        )}
      </div>
    </div>
  )
}

export function AddPerson({ box, boxName }: { box: BoxInfo; boxName: string }) {
  const [person, setPerson] = useState(NOBODY)
  const [invite, setInvite] = useState<Invite>()
  const [problem, setProblem] = useState<string>()
  const [isSending, setIsSending] = useState(false)
  if (invite) {
    return (
      <div className="space-y-6">
        <Title>{t("people.added", { name: person.name.trim() })}</Title>
        <LinkFor box={box} boxName={boxName} name={person.name.trim()} isSupport={person.isSupport} invite={invite} />
        <Button asChild>
          <a href={links.people}>{t("people.done")}</a>
        </Button>
      </div>
    )
  }
  return (
    <div>
      <Back href={links.people}>{t("people.title")}</Back>
      <form
        className="space-y-6"
        onSubmit={(e) => {
          e.preventDefault()
          setIsSending(true)
          setProblem(undefined)
          post<Invite>("people/add", sent(person))
            .then(setInvite, (cause: Error) => setProblem(cause.message))
            .finally(() => setIsSending(false))
        }}
      >
        <div className="space-y-1">
          <Title>{t("people.add")}</Title>
          <p className="text-muted-foreground">{t("people.add.text")}</p>
        </div>
        <Fields person={person} boxName={boxName} change={setPerson} />
        {problem && (
          <p className="text-destructive" role="alert">
            {problem}
          </p>
        )}
        <Button type="submit" disabled={isSending || !person.name.trim()}>
          {t("people.add.yes")}
        </Button>
      </form>
    </div>
  )
}

/** Making a new link is also what helps against a forgotten password. */
type SignInProps = { person: PersonInfo; box: BoxInfo; boxName: string; invite?: Invite; setInvite: (invite?: Invite) => void; send: Send }

function SignInOf({ person, box, boxName, invite, setInvite, send }: SignInProps) {
  const [problem, setProblem] = useState<string>()
  const [isSending, setIsSending] = useState(false)
  const make = () => {
    setIsSending(true)
    setProblem(undefined)
    post<Invite>(`people/${person.id}/invite`)
      .then(setInvite, (cause: Error) => setProblem(cause.message))
      .finally(() => setIsSending(false))
  }
  const withdraw = () => {
    setIsSending(true)
    // Also when it failed: the list says whether there still is one.
    void send(`people/${person.id}/invite/withdraw`, {}, t("cant.withdraw")).finally(() => {
      setInvite(undefined)
      setIsSending(false)
    })
  }
  const state = () => {
    if (person.invite !== null) return t(person.hasPassword ? "person.reset" : "person.invited", { date: formatDate(person.invite) })
    return t(person.hasPasskey ? "person.hasPasskey" : person.hasPassword ? "person.hasPassword" : "person.noPassword")
  }
  return (
    <Section title={t("person.signIn")}>
      {invite ? <LinkFor box={box} boxName={boxName} name={person.name} isSupport={person.isSupport} invite={invite} /> : <p className="text-muted-foreground">{state()}</p>}
      <div className="flex flex-wrap gap-2">
        {!invite && (
          <Button variant="outline" disabled={isSending} onClick={make}>
            {t(person.hasPassword && person.invite === null ? "person.forgot" : "person.invite")}
          </Button>
        )}
        {(invite || person.invite !== null) && (
          <Button variant="outline" disabled={isSending} onClick={withdraw}>
            {t("person.withdraw")}
          </Button>
        )}
      </div>
      {problem && (
        <p className="text-destructive" role="alert">
          {problem}
        </p>
      )}
    </Section>
  )
}

function DevicesOf({ person, box }: { person: PersonInfo; box: BoxInfo }) {
  const [devices, setDevices] = useState<DeviceInfo[]>()
  useEffect(() => void get<DeviceInfo[]>("devices").then(setDevices, () => {}), [box])
  const own = devices?.filter((device) => device.person === person.id)
  if (!own) return null
  return (
    <Section title={t("devices.title")}>
      {own.length === 0 ? (
        <p className="text-muted-foreground">{t("person.noDevices")}</p>
      ) : (
        <>
          <Rows>
            {own.map(({ id, name, current, used }) => (
              <li key={id} className="py-3">
                <p className="font-medium break-words">{name}</p>
                <p className="text-xs text-muted-foreground">
                  {current ? t("devices.thisOne") : t("devices.used", { used: formatDay(used) })}
                </p>
              </li>
            ))}
          </Rows>
          <a className="text-sm underline decoration-input underline-offset-3 hover:decoration-current" href={links.devices}>
            {t("person.allDevices")}
          </a>
        </>
      )}
    </Section>
  )
}

function Edit({ person, box, boxName, send }: { person: PersonInfo; box: BoxInfo; boxName: string; send: Send }) {
  const saved = { name: person.name, role: person.role, lastDay: dayOf(person.expiresAt), isSupport: person.isSupport }
  const [changed, setChanged] = useState<Person>(saved)
  const [isSending, setIsSending] = useState(false)
  const [isSaved, setIsSaved] = useState(false)
  /** Just made, so its link can still be shown. */
  const [invite, setInvite] = useState<Invite>()
  const [hadInvite, setHadInvite] = useState(false)
  const [isRemoving, setIsRemoving] = useState(false)
  const names = { name: person.name, box: boxName }
  const remote = useRemote(person.isSupport)
  // Also those that hear of it: the keys that someone made there for other programs go on.
  const apps = Object.values(box.apps).filter(({ enabled }) => enabled).map(({ name }) => name).join(", ")
  const keys = useSshKeys(box)
  const hasLastKey = keys.length > 0 && keys.every((key) => key.person === person.id)
  // So that apps hear of it too.
  const endsSignIns = person.hasPassword && changed.role !== saved.role
  const isSame = JSON.stringify(sent(changed)) === JSON.stringify(sent(saved))
  return (
    <div className="space-y-12">
      <form
        className="space-y-6"
        onSubmit={(e) => {
          e.preventDefault()
          setIsSending(true)
          setHadInvite(person.invite !== null || invite !== undefined)
          // Only what changed: someone else may be changing the rest.
          const before: Record<string, unknown> = sent(saved)
          const change = Object.fromEntries(Object.entries(sent(changed)).filter(([key, value]) => value !== before[key]))
          void send(`people/${person.id}/change`, change)
            .then((isDone) => {
              setIsSaved(isDone)
              // Another role ends an open invite, and so can another last day. The list says what is left.
              if (isDone && ("role" in change || "expiresAt" in change)) setInvite(undefined)
            })
            .finally(() => setIsSending(false))
        }}
      >
        <div className="space-y-1">
          <Title>{person.isMe ? t("people.me", names) : person.name}</Title>
          <p className="text-muted-foreground">{standing(person)}</p>
        </div>
        {person.isSupport && isOver(person) && remote?.state === "on" && (
          <div className="space-y-3">
            <p>{t("support.stop", names)}</p>
            <OpenTailscale />
          </div>
        )}
        <Fields
          person={changed}
          boxName={boxName}
          change={(next) => {
            setChanged(next)
            setIsSaved(false)
          }}
        />
        {hasLastKey && changed.role !== "admin" && <p>{t("ssh.last.person", names)}</p>}
        {endsSignIns && <p>{t(person.isMe ? "person.endsSignIns.me" : "person.endsSignIns", names)}</p>}
        <div className="flex items-center gap-4">
          <Button type="submit" disabled={isSending || isSame || !changed.name.trim()}>
            {t("person.save")}
          </Button>
          <p className="text-sm text-muted-foreground" role="status">
            {isSaved && isSame && t(hadInvite && person.invite === null ? "person.savedInviteEnded" : "look.saved")}
          </p>
        </div>
      </form>
      {person.isMe ? (
        <a className="block w-fit rounded-md underline decoration-input underline-offset-3 hover:decoration-current" href={links.account}>
          {t("password.title")}
        </a>
      ) : (
        <SignInOf person={person} box={box} boxName={boxName} invite={invite} setInvite={setInvite} send={send} />
      )}
      <DevicesOf person={person} box={box} />
      {person.role === "admin" && <KeysOf keys={keys} person={person} boxName={boxName} send={send} />}
      <Button variant="outline" onClick={() => setIsRemoving(true)}>
        {t("person.remove", names)}
      </Button>
      <Confirm
        isOpen={isRemoving}
        onClose={() => setIsRemoving(false)}
        title={person.isMe ? t("removePerson.me") : t("removePerson.title", names)}
        text={[
          t(person.isMe ? "removePerson.me.text" : "removePerson.text", names),
          !person.isMe && apps && t("removePerson.apps", { ...names, apps }),
          person.isSupport && remote?.state === "on" && t("support.stop", names),
          hasLastKey && t("ssh.last.person", names),
        ]
          .filter(Boolean)
          .join(" ")}
        yes={t("removePerson.yes")}
        onYes={() => void send(`people/${person.id}/remove`).then((isDone) => isDone && go(links.people))}
      />
    </div>
  )
}

export function PersonPage({ id, box, boxName, send }: { id: string; box: BoxInfo; boxName: string; send: Send }) {
  const people = usePeople(box)
  const person = people?.find((one) => one.id === id)
  return (
    <div>
      <Back href={links.people}>{t("people.title")}</Back>
      {person ? (
        <Edit person={person} box={box} boxName={boxName} send={send} />
      ) : (
        <p className="text-muted-foreground" role="status">
          {t(people ? "person.gone" : "loading")}
        </p>
      )}
    </div>
  )
}
