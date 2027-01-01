import { ChevronRight, LoaderCircle } from "lucide-react"
import { type FormEvent, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { post } from "@/lib/api"
import { aboutDrive, driveName, formatOf, isAdded, keyOf, useDrives } from "@/lib/drives"
import { placeOf, useFolders } from "@/lib/folders"
import { DiskIcon, EjectIcon, FolderIcon, RemoveIcon } from "@/lib/icons"
import { go, links } from "@/lib/route"
import { sentence, t } from "@/lib/text"
import { cn } from "@/lib/utils"
import type { BoxInfo, Drive } from "@erf/contract/request.ts"
import { Confirm } from "./Confirm.tsx"
import type { Send } from "./Devices.tsx"
import { Back, Rows, Section, Title, WaitingRows } from "./parts.tsx"

type Props = { box: BoxInfo; boxName: string; send: Send }

/** What is going on with it, or else what it is for. */
function lineOf(drive: Drive) {
  const { busy, state, place, folders, failure } = drive
  if (busy) return t(`drive.busy.${busy}`)
  if (state === "plugged" && failure) return t("drive.notAdded")
  if (state !== "plugged" && state !== "here") return t(`drive.state.${state}`)
  if (place) return t("drive.place")
  if (!isAdded(drive)) return t("drive.new")
  return folders.length > 0 ? t("drive.shares", { folders: folders.map(({ name }) => name).join(", ") }) : t("drive.unused")
}

function DriveRow({ drive }: { drive: Drive }) {
  const isNew = drive.state === "plugged" && !drive.place && !drive.busy
  const name = driveName(drive)
  const isWrong = drive.state === "failed" || drive.failure !== null
  const what = (
    <>
      <DiskIcon className="size-4.5 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <span className="block font-medium">{name}</span>
        <span className="block text-xs text-muted-foreground empty:hidden">{aboutDrive(drive)}</span>
        <span className={cn("block text-xs", isWrong ? "text-destructive" : "text-muted-foreground")}>{lineOf(drive)}</span>
      </span>
    </>
  )
  const link = links.drive(keyOf(drive)!)
  if (!isNew) {
    return (
      <li>
        <a href={link} className="flex min-h-13 items-center gap-4 rounded-md py-3">
          {what}
          <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
        </a>
      </li>
    )
  }
  return (
    <li className="flex min-h-13 items-center gap-4 py-3">
      {what}
      <Button variant="outline" asChild>
        <a href={link} aria-label={t("drive.addOne", { drive: name })}>
          {t("drive.add")}
        </a>
      </Button>
    </li>
  )
}

const canBeUsed = ({ trouble, place }: Drive) => trouble === undefined || place !== undefined

export function Drives({ box, boxName }: Omit<Props, "send">) {
  const { drives, hasFailed } = useDrives(box)
  const usable = drives?.filter(canBeUsed) ?? []
  const others = drives?.filter((drive) => !canBeUsed(drive)) ?? []
  return (
    <div>
      <Back href={links.settings}>{t("settings.title")}</Back>
      <div className="space-y-10">
        <div className="space-y-6">
          <div className="space-y-1">
            <Title>{t("drives.title")}</Title>
            <p className="text-muted-foreground">{t("drives.text")}</p>
          </div>
          {!drives && (hasFailed ? <p role="status">{t("drives.failed")}</p> : <WaitingRows count={3} />)}
          {drives?.every(({ trouble }) => trouble === "not-usb") && <p>{t("drives.none", { box: boxName })}</p>}
          {usable.length > 0 && (
            <Rows>
              {usable.map((drive) => (
                <DriveRow key={keyOf(drive)} drive={drive} />
              ))}
            </Rows>
          )}
        </div>
        {others.length > 0 && (
          <Section title={t("drives.bad")}>
            <Rows>
              {others.map((drive, i) => (
                // Two can have the same UUID, and one without a format has none.
                <li key={i} className="flex min-h-13 items-center gap-4 py-3">
                  <DiskIcon className="size-4.5 shrink-0 text-muted-foreground" aria-hidden />
                  <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                    <p className="font-medium">{driveName(drive)}</p>
                    <p className="text-xs text-muted-foreground">{aboutDrive(drive)}</p>
                    <p className="text-xs">{t(`drive.trouble.${drive.trouble!}`, { box: boxName })}</p>
                  </div>
                </li>
              ))}
            </Rows>
            {others.some(({ trouble }) => trouble === "format" || trouble === "empty") && <p className="text-xs text-muted-foreground">{t("drives.formats")}</p>}
          </Section>
        )}
      </div>
    </div>
  )
}

function AddDrive({ drive, load }: { drive: Drive; load: () => Promise<unknown> }) {
  const [name, setName] = useState(() => (drive.name ?? drive.label ?? drive.model ?? "").replaceAll("/", " ").slice(0, 60))
  const [problem, setProblem] = useState<string>()
  const [isSending, setIsSending] = useState(false)
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (/[/\p{C}]/u.test(name) || [".", ".."].includes(name.trim())) return setProblem(t("folder.name.wrong"))
    setIsSending(true)
    setProblem(undefined)
    post("drives/add", { uuid: drive.uuid, name: name.trim() })
      .then(load, (cause: Error) => setProblem(cause.message))
      .finally(() => setIsSending(false))
  }
  return (
    <Section title={t("drive.add.title")}>
      <form className="space-y-4" onSubmit={submit}>
        <p>{t("drive.add.text")}</p>
        <label className="block max-w-64 space-y-1.5">
          <span className="block text-sm font-medium">{t("drive.name")}</span>
          <Input value={name} maxLength={60} autoComplete="off" onChange={(e) => setName(e.target.value)} />
        </label>
        {problem && (
          <p className="text-destructive" role="alert">
            {problem}
          </p>
        )}
        <Button type="submit" disabled={isSending || !name.trim()}>
          {t("drive.add")}
        </Button>
      </form>
    </Section>
  )
}

/** What this kind of drive can't do, or this one. */
const limitsOf = ({ format, isReadOnly, ...drive }: Drive) => [
  ...(isReadOnly ? [t(format === "ntfs" ? "drive.about.windows" : "drive.about.readOnly")] : []),
  t("drive.about.safe"),
  ...(format === "exfat" || format === "vfat" ? [t("drive.about.copies", { format: formatOf({ ...drive, format }) })] : []),
  ...(format === "vfat" ? [t("drive.about.large")] : []),
]

function DriveState({ drive, doing }: { drive: Drive; doing?: "eject" | "back" }) {
  const { state, failure } = drive
  const busy = doing ?? drive.busy
  if (busy || state === "starting") {
    return (
      <div role="status">
        <p className="flex items-center gap-2 text-muted-foreground">
          <LoaderCircle className="size-4 shrink-0 animate-spin" />
          {t(busy ? `drive.busy.${busy}` : "drive.state.starting")}
        </p>
        {!busy && <p className="text-xs text-muted-foreground">{t("drive.state.starting.text")}</p>}
      </div>
    )
  }
  if (state === "ejected") {
    return (
      <p className="font-medium" role="status">
        {t("drive.state.ejected")}
      </p>
    )
  }
  return (
    <>
      {state === "away" && (
        <div role="status">
          <p>{t("drive.state.away")}</p>
          <p className="text-sm text-muted-foreground">{t("drive.state.away.lost")}</p>
        </div>
      )}
      {state === "failed" && (
        <p className="text-destructive" role="alert">
          {sentence(t("drive.state.failed"))} {t("drive.state.failed.text")}
        </p>
      )}
      {failure && state !== "failed" && (
        <p className="text-destructive" role="alert">
          {t(isAdded(drive) ? "drive.notRemoved" : "drive.notAdded")} {sentence(failure)}
        </p>
      )}
    </>
  )
}

/** `wanted`: as in its address. */
export function DrivePage({ wanted, box, boxName, send }: Props & { wanted: string }) {
  const { drives, hasFailed, load } = useDrives(box)
  const { folders } = useFolders(box)
  const [doing, setDoing] = useState<"eject" | "back">()
  const [asking, setAsking] = useState<"eject" | "remove">()
  const drive = drives?.find((one) => one.uuid === wanted || one.id === wanted)
  if (!drives || !drive) {
    return (
      <div>
        <Back href={links.drives}>{t("drives.title")}</Back>
        <div className="space-y-6">
          <Title>{t(drives ? "drive.missing" : "drives.title")}</Title>
          {!drives && (hasFailed ? <p role="status">{t("drives.failed")}</p> : <WaitingRows count={3} />)}
        </div>
      </div>
    )
  }
  const { state, place } = drive
  const names = { drive: driveName(drive), box: boxName }
  const isMine = isAdded(drive)
  const isBusy = doing !== undefined || drive.busy !== null
  const along = drives.filter(({ uuid }) => uuid !== null && drive.with?.includes(uuid))
  const ids = [drive, ...along].map(({ id }) => id)
  const users = new Set(folders?.flatMap(({ on, uses }) => (on && ids.includes(on.drive) ? uses.map(({ app }) => app) : [])))
  const stops = [...users].flatMap((id) => (box.apps[id]?.running ? [box.apps[id].name] : []))
  const hasPlace = [drive, ...along].some((one) => one.place)
  const change = (what: "eject" | "back") => {
    setDoing(what)
    void send(`drives/${drive.uuid}/${what}`, {}, t(what === "eject" ? "cant.eject" : "cant.driveBack", names))
      .then(load)
      .finally(() => setDoing(undefined))
  }
  const warnings = [
    stops.length > 0 && t("drive.eject.stops", { count: stops.length, apps: stops.join(", ") }),
    hasPlace && t("drive.eject.place"),
    along.length > 0 && t("drive.eject.with", { count: along.length, drives: along.map(driveName).join(", ") }),
  ].filter(Boolean)
  const canEject = state === "here" || state === "failed" || (state === "plugged" && place !== undefined)
  return (
    <div>
      <Back href={links.drives}>{t("drives.title")}</Back>
      <div className="space-y-10">
        <div className="space-y-2">
          <Title>{names.drive}</Title>
          <p className="text-muted-foreground empty:hidden">{aboutDrive(drive)}</p>
          <DriveState drive={drive} doing={doing} />
        </div>
        {state === "plugged" && !place && !isBusy && <AddDrive drive={drive} load={load} />}
        {place && (
          <p>
            {t("drive.place.text")}{" "}
            <a className="rounded-md underline decoration-input underline-offset-3 hover:decoration-current" href={links.backups}>
              {t("backup.title")}
            </a>
          </p>
        )}
        {isMine && (
          <>
            <Section title={t("drive.folders")}>
              {drive.folders.length === 0 && <p>{t("drive.unused")}</p>}
              {drive.folders.length > 0 && (
                <Rows>
                  {drive.folders.map(({ id, name, path }) => (
                    <li key={id}>
                      <a href={links.folder(id)} className="flex min-h-13 items-center gap-4 rounded-md py-3">
                        <FolderIcon className="size-4.5 shrink-0 text-muted-foreground" aria-hidden />
                        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                          <span className="block font-medium">{name}</span>
                          <span className="block text-xs text-muted-foreground">{placeOf({ path, name: names.drive })}</span>
                        </span>
                        <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                      </a>
                    </li>
                  ))}
                </Rows>
              )}
              {state === "here" && !isBusy && drive.folders.every(({ path }) => path !== null) && (
                <Button variant={drive.folders.length === 0 ? "default" : "outline"} asChild>
                  <a href={links.addFolderOn(drive.id!)}>{t("drive.share")}</a>
                </Button>
              )}
            </Section>
            <Section title={t("drive.about")}>
              <ul className="list-disc space-y-1 pl-5 text-sm">
                {limitsOf(drive).map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </Section>
          </>
        )}
        {!isBusy && (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              {canEject && (
                // Until then nobody knows which apps stop.
                <Button variant="outline" disabled={!folders} onClick={() => (warnings.length > 0 ? setAsking("eject") : change("eject"))}>
                  <EjectIcon />
                  {t("drive.eject")}
                </Button>
              )}
              {state === "ejected" && <Button onClick={() => change("back")}>{t("drive.back")}</Button>}
              {isMine && (
                <Button variant="outline" disabled={drive.folders.length > 0} aria-describedby={drive.folders.length > 0 ? "remove-first" : undefined} onClick={() => setAsking("remove")}>
                  <RemoveIcon />
                  {t("drive.remove", names)}
                </Button>
              )}
            </div>
            {isMine && drive.folders.length > 0 && (
              <p id="remove-first" className="text-xs text-muted-foreground">
                {t("drive.removeFirst")}
              </p>
            )}
          </div>
        )}
      </div>
      <Confirm isCalm isOpen={asking === "eject"} onClose={() => setAsking(undefined)} title={t("drive.eject.title", names)} text={warnings.join("\n")} yes={t("drive.eject")} onYes={() => change("eject")} />
      <Confirm
        isOpen={asking === "remove"}
        onClose={() => setAsking(undefined)}
        title={t("drive.remove.title", names)}
        text={t("drive.remove.text")}
        yes={t("drive.remove.yes")}
        onYes={() => void send(`drives/${drive.id}/remove`, {}, t("cant.removeDrive", names)).then((isTaken) => isTaken && go(links.drives))}
      />
    </div>
  )
}
