import { useEffect, useState, type ReactNode } from "react"
import type { Monitor as DisplayInfo } from "@tauri-apps/api/window"
import { CastIcon, MonitorIcon, RefreshCwIcon } from "lucide-react"
import { Monitor, OnAirTag } from "@/components/ui/monitor"
import { CanvasVerse } from "@/components/ui/canvas-verse"
import { StagePreview, STAGE_FIT } from "@/components/ui/stage-preview"
import { EdgeGuide } from "@/components/ui/edge-guide"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  fitScreen,
  isNonWide,
  SCREEN_SHAPES,
  screenShape,
  screenSize,
  type ScreenSize,
} from "@/lib/screen-geometry"
import { SampleSlide } from "./sample-slide"
import { StageLayout } from "./stage-layout"
import { TransitionCompositor } from "./transition-compositor"
import type { Trial } from "./use-transition-trial"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { comingUp, useStageStore } from "@/lib/stage-sync"
import { currentOf } from "@/lib/stage-text"
import type { LostWhy } from "@/engine/island"
import { displayKey } from "@/engine/screen-watch"
import { isOnAir, pickThemeForKind, programTheme } from "@/stores/broadcast-store"
import { useBroadcastStore, usePreviewHolds, useScheduleStore } from "@/stores"
import { useOutputStore } from "@/stores/output-store"
import { useNdiFeeds, useNdiStore } from "@/stores/ndi-store"
import { cn } from "@/lib/utils"
import { displayLabel, useDisplayLabels } from "@/lib/display-labels"

/**
 * What each display is called in the picker. A lone display is this computer's.
 * Displays of one model can share a name, so those are numbered.
 */
function displayNames(list: DisplayInfo[]): string[] {
  if (list.length === 1) return ["This computer"]
  const names = list.map((m, i) => displayLabel(m.name, `Display ${i + 1}`))
  return names.map((name, i) => {
    const nth = names.slice(0, i + 1).filter((n) => n === name).length
    return nth > 1 || names.includes(name, i + 1) ? `${name} ${nth}` : name
  })
}

const LOOK_AGAIN = "__look-again"

/**
 * The Display field of a screen. Its list is the connected displays
 * and a "Look for screens again" row, which reads the list again and changes
 * no choice. `value` is the chosen display's key, or empty while it is lost or
 * not in the list. `missing` names a display to show as not found, or as not
 * confirmed when `why` says it may be there. `marks` says what else is on a
 * display, by its key.
 */
export function DisplayPicker({
  screen,
  monitors,
  looking,
  unread,
  value,
  missing,
  why = "missing",
  marks,
  onPick,
  onLookAgain,
}: {
  screen: string
  monitors: DisplayInfo[]
  /** The list hasn't been read yet, so an empty one is no trouble. */
  looking: boolean
  /** The list couldn't be read, so it says nothing about what is plugged in. */
  unread: boolean
  value: string
  missing: string | null
  why?: LostWhy
  marks: Record<string, string>
  onPick: (key: string) => void
  onLookAgain: () => void
}) {
  useDisplayLabels() // names the backend learns redraw the list
  const index = monitors.findIndex((m) => displayKey(m) === value)
  const names = displayNames(monitors)
  const none = monitors.length === 0 && !looking
  const label = none
    ? unread
      ? "Couldn't read the displays"
      : "No monitors detected"
    : missing
      ? `${missing} not ${why === "missing" ? "found" : "confirmed"}`
      : looking
        ? "Looking for screens"
        : index >= 0
          ? `${names[index]} · ${screenSize(monitors[index]!.size)}`
          : "Choose a display"
  const trouble = none || !!missing
  return (
    <Select
      value={value}
      onValueChange={(key) => (key === LOOK_AGAIN ? onLookAgain() : onPick(key))}
    >
      <SelectTrigger
        aria-label={`Display for ${screen}`}
        className={cn("w-full", trouble && "border-warning text-warning")}
      >
        <SelectValue placeholder={label}>{label}</SelectValue>
      </SelectTrigger>
      <SelectContent position="popper" className="min-w-80">
        {monitors.map((m, i) => (
          <SelectItem key={i} value={displayKey(m)} className="*:[span]:last:flex-1">
            <span className="flex w-full items-center justify-between gap-6">
              <span>
                <span title={m.name ?? undefined}>{names[i]}</span>
                {marks[displayKey(m)] && (
                  <span className="ml-2 text-text-3">{marks[displayKey(m)]}</span>
                )}
              </span>
              <span className="text-text-3 tabular-nums">{screenSize(m.size)}</span>
            </span>
          </SelectItem>
        ))}
        {monitors.length > 0 && <SelectSeparator />}
        <SelectItem value={LOOK_AGAIN}>
          <RefreshCwIcon aria-hidden />
          Look for screens again
        </SelectItem>
      </SelectContent>
    </Select>
  )
}

/** The picture a monitor shows: the live frame the Program piece shows. */
function LivePicture({ size }: { size?: ScreenSize }) {
  const theme = useBroadcastStore(programTheme)
  const program = useBroadcastStore((s) => s.program)
  const programMedia = useBroadcastStore((s) => s.programMedia)
  const programSlide = useBroadcastStore((s) => s.programSlide)
  const programCountdown = useBroadcastStore((s) => s.programCountdown)
  return (
    <StagePreview
      className="size-full rounded-none"
      screenSize={size}
      theme={theme}
      verse={program}
      media={programMedia}
      slide={programSlide}
      countdown={programCountdown}
    />
  )
}

/** A checkerboard, for the parts of a see-through feed that are clear. */
const SEE_THROUGH =
  "bg-black bg-[repeating-conic-gradient(rgb(255_255_255/0.1)_0_25%,transparent_0_50%)] bg-size-[16px_16px]"

/**
 * What the NDI stream sends: the verse or lyric layer only. Slides, media and
 * countdowns never reach NDI, and with no verse up it sends black, or nothing
 * at all on a see-through feed, as here. A see-through feed has no theme
 * background either.
 */
function NdiPicture() {
  const theme = useBroadcastStore(programTheme)
  const program = useBroadcastStore((s) => s.program)
  const other = useBroadcastStore((s) => !!(s.programMedia || s.programSlide || s.programCountdown))
  const seeThrough = useNdiStore((s) => s.audience.alphaMode !== "noneOpaque")
  const backdrop = seeThrough ? SEE_THROUGH : "bg-black"
  if (other || !program)
    return <div className={cn("aspect-video w-full rounded-md", backdrop, STAGE_FIT)} />
  return (
    <CanvasVerse
      className={cn(STAGE_FIT, seeThrough && SEE_THROUGH)}
      theme={theme}
      verse={program}
      video={false}
      layer={seeThrough ? "foreground" : "all"}
    />
  )
}

function useOnAir() {
  const program = useBroadcastStore((s) => s.program)
  const programMedia = useBroadcastStore((s) => s.programMedia)
  const programSlide = useBroadcastStore((s) => s.programSlide)
  const programCountdown = useBroadcastStore((s) => s.programCountdown)
  return isOnAir({ program, programMedia, programSlide, programCountdown })
}

/** Dark cover over a monitor, with an icon and a word. A thumbnail has the icon alone. */
function Cover({
  icon: Icon,
  thumb,
  children,
}: {
  icon: typeof MonitorIcon
  thumb?: boolean
  children: ReactNode
}) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[#050508] text-sm text-text-2">
      <Icon className={thumb ? "size-4" : "size-6"} aria-hidden />
      {!thumb && children}
    </div>
  )
}

/** A screen's picture at the shape of its display, outlined when it is not wide. */
function ScreenFrame({
  size,
  outlined = isNonWide(size),
  children,
}: {
  size?: ScreenSize
  outlined?: boolean
  children: ReactNode
}) {
  return (
    <div
      className={cn(
        "[container-type:size] relative flex shrink-0 items-center justify-center overflow-hidden bg-black",
        outlined && "ring-1 ring-white/25",
      )}
      style={fitScreen(size)}
    >
      {children}
    </div>
  )
}

/**
 * The Main screen: what the room sees, ringed red while it is on air and
 * amber while its display is lost. A thumbnail drops the tag and the words.
 * While a transition is tried out it shows that between two sample slides, with
 * no red, because the room doesn't see them.
 */
export function MainPreview({
  open,
  size,
  trouble = null,
  thumb = false,
  trial = null,
}: {
  open: boolean
  size?: ScreenSize
  /** What to say about its display while that is lost. */
  trouble?: string | null
  thumb?: boolean
  trial?: Trial | null
}) {
  const onAir = useOnAir()
  const live = open && onAir && !trouble
  if (trial)
    return (
      <Monitor tag={<Badge data-slot="monitor-tag">Sample</Badge>} className={SHRINK}>
        <ScreenFrame size={size}>
          <TransitionCompositor contentKey={`sample-${trial.turn}`} transition={trial.transition}>
            <SampleSlide variant={trial.turn % 2} />
          </TransitionCompositor>
        </ScreenFrame>
      </Monitor>
    )
  return (
    <Monitor
      live={live}
      warn={!!trouble}
      tag={
        !thumb &&
        (live ? (
          <OnAirTag />
        ) : (
          trouble && (
            <span className="inline-flex h-6 items-center rounded-full bg-warning px-2.5 text-sm font-semibold text-ink">
              {trouble}
            </span>
          )
        ))
      }
      className={SHRINK}
    >
      <ScreenFrame size={size}>
        <LivePicture size={size} />
      </ScreenFrame>
      {open && !onAir && (
        <Cover icon={MonitorIcon} thumb={thumb}>
          Nothing on screen
        </Cover>
      )}
      {!open && (
        <Cover icon={MonitorIcon} thumb={thumb}>
          Off
        </Cover>
      )}
    </Monitor>
  )
}

/**
 * The picture NDI sends, or a dashed box while it is not sending. `trouble`
 * says why it is not, in place of the usual line.
 */
export function NdiPreview({
  sending,
  thumb = false,
  trouble,
}: {
  sending: boolean
  thumb?: boolean
  trouble?: { title: string; line: string }
}) {
  if (sending) {
    return (
      <Monitor className={SHRINK}>
        <NdiPicture />
      </Monitor>
    )
  }
  return (
    <div
      className={cn(
        "flex aspect-[11/6] w-full flex-col items-center justify-center gap-2 rounded-md border border-dashed text-center",
        trouble ? "border-warning" : "border-hairline",
        // A thumbnail is dark like a screen, so it reads on the selected card too.
        thumb && "bg-[#050508]",
        SHRINK,
      )}
    >
      <CastIcon className={thumb ? "size-4 text-text-2" : "size-6 text-text-2"} aria-hidden />
      {!thumb && (
        <>
          <p className="text-sm font-semibold text-text">{trouble?.title ?? "Not sending"}</p>
          <p className="max-w-[80%] text-compact text-text-2">
            {trouble?.line ?? "Turn it on to send verses and lyrics to the stream PC."}
          </p>
        </>
      )}
    </div>
  )
}

/** A short window narrows the monitor, as it does in the Preview and On screen pieces. */
const SHRINK = "short:max-h-[132px] tight:max-h-[104px]"

/**
 * The 96 by 54 picture beside a screen's name in the menu and the setup rail.
 * A screen in trouble is an amber dashed box with its icon.
 */
export function ScreenThumb({
  screen,
  problem,
}: {
  screen: "main" | "stage" | "ndi"
  problem: boolean
}) {
  const mainOpen = useOutputStore((s) => s.outputOpen)
  const stageOpen = useOutputStore((s) => s.stageOpen)
  const sending = useNdiFeeds((s) => s.audience.on)
  const Icon = screen === "ndi" ? CastIcon : MonitorIcon
  return (
    <div aria-hidden className="pointer-events-none w-24 shrink-0">
      {problem ? (
        <div className="grid aspect-[11/6] w-full place-items-center rounded-md border border-dashed border-warning bg-[#050508]">
          <Icon className="size-4 text-text-2" />
        </div>
      ) : screen === "main" ? (
        <MainPreview open={mainOpen} thumb />
      ) : screen === "stage" ? (
        <StagePicture open={stageOpen} thumb />
      ) : (
        <NdiPreview sending={sending} thumb />
      )}
    </div>
  )
}

function useClock() {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000)
    return () => clearInterval(t)
  }, [])
  return now
}

/** The stage view: Now, the clock, the live words, the message and Next. */
export function StagePicture({
  open,
  size,
  thumb = false,
}: {
  open: boolean
  size?: ScreenSize
  thumb?: boolean
}) {
  const theme = useBroadcastStore(programTheme)
  const program = useBroadcastStore((s) => s.program)
  const media = useBroadcastStore((s) => s.programMedia)
  const slide = useBroadcastStore((s) => s.programSlide)
  const countdown = useBroadcastStore((s) => s.programCountdown)
  const message = useStageStore((s) => s.message)
  // The next slide follows the schedule's cursor, or what Preview holds.
  useScheduleStore((s) => s.liveItem)
  useScheduleStore((s) => s.liveSlideIndex)
  useScheduleStore((s) => s.cuedItem)
  useScheduleStore((s) => s.cuedIndex)
  usePreviewHolds()
  const now = useClock()
  const current = currentOf({ theme, verse: program, media, slide, countdown }, now)
  const clock = new Date(now).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
  return (
    <Monitor className={SHRINK}>
      <ScreenFrame size={size}>
        <StageLayout current={current} clock={clock} coming={comingUp()} message={message} />
      </ScreenFrame>
      {!open && (
        <Cover icon={MonitorIcon} thumb={thumb}>
          Off
        </Cover>
      )}
    </Monitor>
  )
}

const DOT: Record<"live" | "on" | "off" | "warn", string> = {
  live: "bg-live",
  on: "bg-text",
  off: "bg-text-3",
  warn: "bg-warning",
}

/**
 * The dot beside a status: red is on air, white is on, grey is off, amber is
 * wrong. On a selected card, which is white, "on" takes the card's text colour,
 * and a dark ring keeps the others, amber most of all, plain to see.
 */
export function StatusDot({
  dot,
  selected = false,
}: {
  dot: "live" | "on" | "off" | "warn"
  selected?: boolean
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "size-2 shrink-0 rounded-full",
        selected && "ring-1 ring-sel-text",
        selected && dot === "on" ? "bg-sel-text" : DOT[dot],
      )}
    />
  )
}

/** Try a shape against Preview without changing the display choice or Program. */
export function FitPreview({ display }: { display?: ScreenSize }) {
  const [shape, setShape] = useState<string | null>(null)
  const selected = shape ?? (display ? "Display" : "16:9")
  const size = SCREEN_SHAPES.find((s) => s.label === selected)?.size ?? display
  const theme = useBroadcastStore((s) =>
    pickThemeForKind(s.themes, s.scriptureThemeId, s.songThemeId, s.previewKind),
  )
  const verse = useBroadcastStore((s) => s.preview)
  const slide = useBroadcastStore((s) => s.previewSlide)
  const media = useBroadcastStore((s) => s.previewMedia)
  const activeShape = size ? screenShape(size) : "16:9"

  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="font-semibold">Main screen fit</h3>
          {selected === "Display" && display && (
            <p className="text-xs text-text-2 tabular-nums">{screenSize(display)}</p>
          )}
        </div>
        <div role="group" aria-label="Try a display shape" className="flex gap-1">
          {["Display", ...SCREEN_SHAPES.map((s) => s.label)].map((label) => (
            <Button
              key={label}
              size="sm"
              variant="ghost"
              className="h-9 aria-pressed:bg-chalk aria-pressed:text-ink"
              disabled={label === "Display" && !display}
              aria-pressed={label === selected}
              onClick={() => setShape(label)}
            >
              {label}
            </Button>
          ))}
        </div>
      </div>
      <div className="[container-type:size] flex h-[min(38vh,320px)] items-center justify-center rounded-md bg-inset p-2">
        <ScreenFrame size={size} outlined>
          {verse || media || slide ? (
            <StagePreview
              className="size-full rounded-none"
              screenSize={size}
              theme={theme}
              verse={verse}
              media={media}
              slide={slide}
            />
          ) : (
            <div className="absolute inset-0 grid place-items-center bg-action/15 font-semibold text-action">
              {activeShape} screen
            </div>
          )}
          <EdgeGuide />
        </ScreenFrame>
      </div>
      <p className="text-compact text-text-2">
        {verse || slide || media ? "Showing Preview." : "Put an item in Preview to check its fit."}{" "}
        The dashed line marks a 5% safe margin. Trying a shape here leaves the room unchanged.
      </p>
    </>
  )
}
