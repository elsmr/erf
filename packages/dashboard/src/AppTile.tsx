import { Popover } from "radix-ui"
import { useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { t } from "@/lib/text"
import { type AppInfo, TILE_SIDE as SIDE, type TileChange, type TilePicture } from "@erf/contract/request.ts"
import type { Send } from "./Devices.tsx"
import type { IconPicker } from "./IconPicker.tsx"
import { Colors } from "./LookPage.tsx"
import { AppIcon, Section } from "./parts.tsx"

const MAX_FILE = 50_000_000

const load = (src: string) =>
  new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = reject
    image.src = src
  })

function hasOpaqueEdges({ data }: ImageData) {
  const last = SIDE - 1
  const alpha = (x: number, y: number) => data[(y * SIDE + x) * 4 + 3]!
  return Array.from({ length: SIDE }, (_, i) => Math.min(alpha(i, 0), alpha(i, last), alpha(0, i), alpha(last, i))).every((least) => least > 250)
}

/** A square PNG of whatever the browser can show. A photo loses what sticks out; anything else is in there whole. */
async function pictureOf(file: Blob): Promise<TilePicture> {
  const url = URL.createObjectURL(file)
  try {
    const image = await load(url)
    const context = Object.assign(document.createElement("canvas"), { width: SIDE, height: SIDE }).getContext("2d", { willReadFrequently: true })!
    context.imageSmoothingQuality = "high"
    context.drawImage(image, 0, 0, SIDE, SIDE)
    const isFilling = hasOpaqueEdges(context.getImageData(0, 0, SIDE, SIDE))
    // An SVG doesn't always say how large it is.
    const [width, height] = [image.naturalWidth || SIDE, image.naturalHeight || SIDE]
    const scale = SIDE / (isFilling ? Math.min(width, height) : Math.max(width, height))
    context.clearRect(0, 0, SIDE, SIDE)
    context.drawImage(image, (SIDE - width * scale) / 2, (SIDE - height * scale) / 2, width * scale, height * scale)
    return { png: context.canvas.toDataURL("image/png").split(",")[1]!, shape: isFilling ? "fills" : "fits" }
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** Black, as an SVG on its own has no colour to take over from a page. */
async function linesOf(icon: SVGSVGElement): Promise<TilePicture> {
  const { png } = await pictureOf(new Blob([new XMLSerializer().serializeToString(icon)], { type: "image/svg+xml" }))
  return { png, shape: "lines" }
}

function PickIcon({ choose, fail }: { choose: (icon: SVGSVGElement) => void; fail: () => void }) {
  const [isOpen, setIsOpen] = useState(false)
  // All the icons take as much as the rest of the dashboard, so they come when someone wants to see them.
  const [Picker, setPicker] = useState<typeof IconPicker>()
  const open = async (isWanted: boolean) => {
    setIsOpen(isWanted)
    if (!isWanted || Picker) return
    try {
      const loaded = await import("./IconPicker.tsx")
      setPicker(() => loaded.IconPicker)
    } catch {
      setIsOpen(false)
      fail()
    }
  }
  return (
    <Popover.Root open={isOpen} onOpenChange={(isWanted) => void open(isWanted)}>
      <Popover.Trigger asChild>
        {/* Not disabled while saving: it gets the focus back. */}
        <Button variant="outline">{t("tile.pick")}</Button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          aria-label={t("tile.icons")}
          align="start"
          sideOffset={6}
          collisionPadding={12}
          className="z-50 flex h-90 max-h-(--radix-popover-content-available-height) w-82 max-w-(--radix-popover-content-available-width) flex-col overflow-hidden rounded-lg border bg-popover shadow-lg outline-none"
        >
          {Picker ? (
            <Picker
              choose={(icon) => {
                setIsOpen(false)
                choose(icon)
              }}
            />
          ) : (
            <p className="m-auto text-sm text-muted-foreground" role="status">
              {t("loading")}
            </p>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

/** Every change is saved at once. */
export function TileSection({ id, app, boxName, send }: { id: string; app: AppInfo; boxName: string; send: Send }) {
  const [color, setColor] = useState<string | null>()
  const [isSaving, setIsSaving] = useState(false)
  const [problem, setProblem] = useState<string>()
  const input = useRef<HTMLInputElement>(null)
  const shown = color === undefined ? app : { ...app, tile: { ...app.tile, color: color ?? undefined } }

  const save = async (change: TileChange) => {
    setProblem(undefined)
    setColor(change.color)
    setIsSaving(true)
    await send(`apps/${id}/tile`, change, t("cant.tile", { app: app.name }))
    setColor(undefined)
    setIsSaving(false)
  }
  const choose = async (making: Promise<TilePicture>) => {
    const picture = await making.catch(() => null)
    if (picture) await save({ picture })
    else setProblem(t("tile.noPicture"))
  }

  return (
    <Section title={t("tile.title")} help={t("tile.help", { box: boxName })}>
      <div className="flex items-start gap-5">
        <AppIcon app={shown} className="size-20" />
        <div className="min-w-0 space-y-4">
          <div className="flex flex-wrap gap-2">
            <input
              ref={input}
              type="file"
              accept="image/*"
              hidden
              onChange={(e) => {
                const [file] = e.target.files ?? []
                // Or choosing the same one again would do nothing.
                e.target.value = ""
                if (file && file.size > MAX_FILE) setProblem(t("tile.large"))
                else if (file) void choose(pictureOf(file))
              }}
            />
            <Button variant="outline" disabled={isSaving} onClick={() => input.current?.click()}>
              {t("tile.choose")}
            </Button>
            <PickIcon choose={(icon) => void choose(linesOf(icon))} fail={() => setProblem(t("tile.noIcons"))} />
            {app.tile && (
              <Button variant="ghost" disabled={isSaving} onClick={() => void save({ picture: null, color: null })}>
                {t("tile.reset")}
              </Button>
            )}
          </div>
          {/* Behind a photo nobody would see it. */}
          {app.tile?.picture !== "fills" && <Colors color={shown.tile?.color ?? null} change={(color) => void save({ color })} />}
          {problem && (
            <p className="text-sm text-destructive" role="alert">
              {problem}
            </p>
          )}
        </div>
      </div>
    </Section>
  )
}
