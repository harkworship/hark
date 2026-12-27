/** The logo in the Logo window: its picture, how it plays, and what can be done with it. */
import { useEffect, useState, type ReactNode } from "react"
import {
  ArrowUpRightIcon,
  CheckIcon,
  ImageIcon,
  InfoIcon,
  PlayIcon,
  PresentationIcon,
  Trash2Icon,
  TriangleAlertIcon,
} from "lucide-react"
import { fmtTime } from "@/components/panels/media-time"
import { Button } from "@/components/ui/button"
import { DialogClose } from "@/components/ui/dialog"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Kbd } from "@/components/ui/kbd"
import { Switch } from "@/components/ui/switch"
import {
  logoTrouble,
  logoWaits,
  nameOf,
  removeLogo,
  showNewLogo,
  type LogoItem,
  type LogoTrouble,
} from "@/engine/logo"
import { usePresentations } from "@/hooks/use-presentations"
import { useKeyLabel } from "@/lib/hotkeys-live"
import { LOGO_SECONDS, type Logo } from "@/lib/logo"
import { visibleSlides } from "@/lib/presentation-migrate"
import { useBroadcastStore } from "@/stores/broadcast-store"
import { usePresentationStore } from "@/stores/presentation-store"
import { useSettingsStore } from "@/stores/settings-store"
import { useUiStore } from "@/stores/ui-store"
import type { MediaItem, Presentation } from "@/types"
import { LogoPicture } from "./logo-picture"

/** A file that is there can still fail to show, and only its picture finds that out. */
type Trouble = LogoTrouble | "unplayable"

const TROUBLE: Record<Trouble, { what: string; why: string }> = {
  missing: {
    what: "Hark can't find this file.",
    why: "It may have been moved, renamed or deleted.",
  },
  empty: {
    what: "This presentation has no slides to show.",
    why: "Every slide in it is hidden, or it has none yet.",
  },
  unplayable: {
    what: "Hark can't show this file.",
    why: "It may be damaged, or a kind this computer can't play.",
  },
}

/** What is wrong with the item, looked at again whenever it changes. */
function useTrouble(item: LogoItem) {
  const { deck, media } = item
  const [found, setFound] = useState<LogoTrouble | null | undefined>()
  const [broken, setBroken] = useState(false)
  useEffect(() => {
    let current = true
    void logoTrouble(deck ? { deck } : { media }).then((t) => current && setFound(t))
    return () => void (current = false)
  }, [deck, media])
  const trouble: Trouble | null = found ?? (found === null && broken ? "unplayable" : null)
  return { trouble, onBroken: () => setBroken(true) }
}

const setLogo = (logo: Logo) => useSettingsStore.getState().setLogo(logo)

export function LogoView({
  logo,
  item,
  onChange,
}: {
  logo: Logo
  item: LogoItem
  onChange: () => void
}) {
  const { trouble, onBroken } = useTrouble(item)
  const [length, setLength] = useState<number>()
  const { deck, media } = item
  return (
    <>
      <Waiting logo={logo} trouble={trouble !== null} />
      <div className="flex min-h-0 gap-6 overflow-y-auto p-6 short:py-4">
        <div className="aspect-video w-[352px] shrink-0 self-start overflow-hidden rounded-xl bg-black">
          {trouble ? (
            <div className="grid size-full place-items-center bg-control">
              <TriangleAlertIcon aria-hidden className="size-7 text-warning" />
            </div>
          ) : (
            <LogoPicture {...item} onLength={setLength} onBroken={onBroken} />
          )}
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-4">
          <div className="flex flex-col gap-1">
            <h3 className="truncate pb-0.5 font-display text-[26px] leading-tight font-semibold">
              {nameOf(item)}
            </h3>
            {trouble ? (
              <p role="status" className="text-sm text-warning">
                {TROUBLE[trouble].what}
              </p>
            ) : deck ? (
              <Kind icon={<PresentationIcon />}>
                {`Presentation · ${slideCount(visibleSlides(deck.slides).length)}`}
              </Kind>
            ) : media.kind === "image" ? (
              <Kind icon={<ImageIcon />}>Picture</Kind>
            ) : (
              <Kind icon={<PlayIcon />}>
                {["Video", length && fmtTime(length), "loops"].filter(Boolean).join(" · ")}
              </Kind>
            )}
          </div>
          {trouble ? (
            <p className="text-sm text-text-2">{TROUBLE[trouble].why}</p>
          ) : deck ? (
            <SlideTime deck={deck} logo={logo} />
          ) : (
            <MediaPlay media={media} logo={logo} />
          )}
          <div className="mt-auto flex flex-wrap gap-2">
            {trouble ? (
              <Button onClick={onChange}>Choose another</Button>
            ) : (
              <Button variant="secondary" onClick={onChange}>
                Change
              </Button>
            )}
            {deck && trouble !== "missing" && <EditSlides deck={deck} />}
            <Button variant="secondary" onClick={removeLogo}>
              <Trash2Icon />
              Remove
            </Button>
          </div>
        </div>
      </div>
      <footer className="flex shrink-0 items-center justify-between gap-4 border-t border-card-edge py-3 pr-4 pl-6 short:py-2 tight:py-1.5">
        <HowToShow logo={logo} trouble={trouble !== null} />
        <DialogClose asChild>
          {/* One Glacier button at a time: with trouble it is Choose another. */}
          <Button autoFocus variant={trouble ? "secondary" : "default"}>
            {!trouble && <CheckIcon />}
            Done
          </Button>
        </DialogClose>
      </footer>
    </>
  )
}

/** The room keeps the logo it has until the operator shows the new one. */
function Waiting({ logo, trouble }: { logo: Logo; trouble: boolean }) {
  const up = useBroadcastStore((s) => s.logoUp)
  if (!up || !logoWaits(up, logo)) return null
  const same = up.id === logo.id
  return (
    <div
      role="status"
      className="mx-4 mt-4 flex shrink-0 items-center gap-3 rounded-xl border border-card-edge bg-control py-2.5 pr-2.5 pl-4 text-sm short:mt-3"
    >
      <InfoIcon aria-hidden className="size-4 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="truncate font-semibold">
          {same ? "The room has it the way it was" : `The room still sees ${up.name}`}
        </p>
        <p className="text-text-2">
          {same ? "Your change waits until you show it." : "Your new logo waits until you show it."}
        </p>
      </div>
      {!trouble && (
        <Button variant="secondary" onClick={() => void showNewLogo()}>
          <ArrowUpRightIcon />
          {same ? "Show the change" : "Show new logo"}
        </Button>
      )}
    </div>
  )
}

function HowToShow({ logo, trouble }: { logo: Logo; trouble: boolean }) {
  const up = useBroadcastStore((s) => s.logoUp)
  const key = useKeyLabel("logo")
  if (trouble || logoWaits(up, logo)) return <span />
  if (up) return <p className="text-sm text-text-2">The room sees it now.</p>
  return (
    <p className="flex flex-wrap items-center gap-2 text-sm text-text-2">
      Press {key ? <Kbd>{key}</Kbd> : "Logo"} to show it in the room.
    </p>
  )
}

const slideCount = (n: number) => `${n} ${n === 1 ? "slide" : "slides"}`

function Kind({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <p className="flex items-center gap-2 text-sm text-text-2 [&_svg]:size-4 [&_svg]:shrink-0">
      {icon}
      {children}
    </p>
  )
}

/** How long each slide stays. A deck with one slide has none to move on to. */
function SlideTime({ deck, logo }: { deck: Presentation; logo: Logo }) {
  if (visibleSlides(deck.slides).length === 1) {
    return <p className="text-sm text-text-2">It has one slide, so that one stays up.</p>
  }
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor="logo-seconds" className="text-sm font-semibold">
        The slides loop. Each one stays for
      </label>
      <Select
        value={String(logo.slideSeconds)}
        onValueChange={(v) => setLogo({ ...logo, slideSeconds: Number(v) })}
      >
        <SelectTrigger id="logo-seconds" className="w-full">
          <SelectValue />
        </SelectTrigger>
        {/* Set up screens may be open under this window and shrunk; this list isn't. */}
        <SelectContent position="popper" className="scale-100">
          {LOGO_SECONDS.map((s) => (
            <SelectItem key={s} value={String(s)}>
              {s === 60 ? "1 minute" : `${s} seconds`}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

function MediaPlay({ media, logo }: { media: MediaItem; logo: Logo }) {
  if (media.kind === "image") {
    return (
      <div className="flex flex-col gap-0.5 text-sm">
        <p className="font-semibold">Fills the whole screen</p>
        <p className="text-text-2">Shown the same way as your other pictures.</p>
      </div>
    )
  }
  return (
    <div className="flex items-center gap-3 text-sm">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <label htmlFor="logo-sound" className="font-semibold">
          Play its sound
        </label>
        <p id="logo-sound-about" className="text-text-2">
          {logo.sound ? "On, as loud as the video is set." : "Off, so it never talks over anyone."}
        </p>
      </div>
      <Switch
        id="logo-sound"
        aria-describedby="logo-sound-about"
        checked={logo.sound}
        onCheckedChange={(sound) => setLogo({ ...logo, sound })}
      />
    </div>
  )
}

/** Opens the deck where it is edited. The Studio takes the window's place. */
function EditSlides({ deck }: { deck: Presentation }) {
  const { edit, editInPowerPoint } = usePresentations()
  if (deck.source?.kind === "pptx") {
    return (
      <Button variant="secondary" onClick={() => editInPowerPoint(deck)}>
        Edit in PowerPoint
      </Button>
    )
  }
  return (
    <Button
      variant="secondary"
      onClick={() => {
        edit(deck.id)
        // Today's sermon summary isn't edited there, and a notice says so.
        if (!usePresentationStore.getState().isEditorOpen) return
        useUiStore.getState().closeLogo()
        useUiStore.getState().closeScreens()
      }}
    >
      Edit slides
    </Button>
  )
}
