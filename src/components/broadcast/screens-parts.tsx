import { useEffect, useState, type ReactNode } from "react"
import type { Monitor as DisplayInfo } from "@tauri-apps/api/window"
import { CastIcon, MonitorIcon, RefreshCwIcon } from "lucide-react"
import { Monitor, OnAirTag } from "@/components/ui/monitor"
import { CanvasVerse } from "@/components/ui/canvas-verse"
import { StagePreview, STAGE_FIT } from "@/components/ui/stage-preview"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { computeNext, currentOf, useStageStore } from "@/lib/stage-sync"
import { displayKey } from "@/engine/screen-watch"
import { isOnAir, pickThemeForKind } from "@/stores/broadcast-store"
import { useBroadcastStore, useScheduleStore } from "@/stores"
import { useOutputStore } from "@/stores/output-store"
import { useNdiFeeds, useNdiStore } from "@/stores/ndi-store"
import { cn } from "@/lib/utils"
import { displayLabel, useDisplayLabels } from "@/lib/display-labels"

/** What a display is called in the picker. A lone display is this computer's. */
function displayName(m: DisplayInfo, index: number, count: number): string {
  return count === 1 ? "This computer" : displayLabel(m.name, `Display ${index + 1}`)
}

const LOOK_AGAIN = "__look-again"

/**
 * The Display field of a screen. Its list is the connected displays
 * and a "Look for screens again" row, which reads the list again and changes
 * no choice. `value` is the chosen display's key, or empty while it is lost or
 * not in the list, and `missing` names a display to show as not found.
 */
export function DisplayPicker({
  screen,
  monitors,
  value,
  missing,
  onPick,
  onLookAgain,
}: {
  screen: string
  monitors: DisplayInfo[]
  value: string
  missing: string | null
  onPick: (key: string) => void
  onLookAgain: () => void
}) {
  useDisplayLabels() // names the backend learns redraw the list
  const index = monitors.findIndex((m) => displayKey(m) === value)
  const label =
    monitors.length === 0
      ? "No monitors detected"
      : missing
        ? `${missing} not found`
        : index >= 0
          ? `${displayName(monitors[index], index, monitors.length)} · ${monitors[index].size.width} × ${monitors[index].size.height}`
          : "Choose a display"
  const trouble = monitors.length === 0 || !!missing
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
              <span>{displayName(m, i, monitors.length)}</span>
              <span className="text-text-3 tabular-nums">
                {m.size.width}&times;{m.size.height}
              </span>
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
function LivePicture() {
  const themes = useBroadcastStore((s) => s.themes)
  const scriptureThemeId = useBroadcastStore((s) => s.scriptureThemeId)
  const songThemeId = useBroadcastStore((s) => s.songThemeId)
  const programKind = useBroadcastStore((s) => s.programKind)
  const program = useBroadcastStore((s) => s.program)
  const programMedia = useBroadcastStore((s) => s.programMedia)
  const programSlide = useBroadcastStore((s) => s.programSlide)
  const programCountdown = useBroadcastStore((s) => s.programCountdown)
  const theme = pickThemeForKind(themes, scriptureThemeId, songThemeId, programKind)
  return (
    <StagePreview
      className={STAGE_FIT}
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
  const themes = useBroadcastStore((s) => s.themes)
  const scriptureThemeId = useBroadcastStore((s) => s.scriptureThemeId)
  const songThemeId = useBroadcastStore((s) => s.songThemeId)
  const programKind = useBroadcastStore((s) => s.programKind)
  const program = useBroadcastStore((s) => s.program)
  const other = useBroadcastStore((s) => !!(s.programMedia || s.programSlide || s.programCountdown))
  const seeThrough = useNdiStore((s) => s.audience.alphaMode !== "noneOpaque")
  const theme = pickThemeForKind(themes, scriptureThemeId, songThemeId, programKind)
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

/**
 * The Main screen: what the room sees, ringed red while it is on air and
 * amber while its display is lost. A thumbnail drops the tag and the words.
 */
export function MainPreview({
  open,
  waitingFor = null,
  thumb = false,
}: {
  open: boolean
  /** The name of the lost display, while Main waits for it. */
  waitingFor?: string | null
  thumb?: boolean
}) {
  const onAir = useOnAir()
  const live = open && onAir && !waitingFor
  return (
    <Monitor
      live={live}
      warn={!!waitingFor}
      tag={
        !thumb &&
        (live ? (
          <OnAirTag />
        ) : (
          waitingFor && (
            <span className="inline-flex h-6 items-center rounded-full bg-warning px-2.5 text-sm font-semibold text-ink">
              Waiting for {waitingFor}
            </span>
          )
        ))
      }
      className={SHRINK}
    >
      <LivePicture />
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
export function StagePicture({ open, thumb = false }: { open: boolean; thumb?: boolean }) {
  const themes = useBroadcastStore((s) => s.themes)
  const scriptureThemeId = useBroadcastStore((s) => s.scriptureThemeId)
  const songThemeId = useBroadcastStore((s) => s.songThemeId)
  const programKind = useBroadcastStore((s) => s.programKind)
  const program = useBroadcastStore((s) => s.program)
  const media = useBroadcastStore((s) => s.programMedia)
  const slide = useBroadcastStore((s) => s.programSlide)
  const countdown = useBroadcastStore((s) => s.programCountdown)
  const message = useStageStore((s) => s.message)
  // The next slide follows the schedule's cursor.
  useScheduleStore((s) => s.liveItem)
  useScheduleStore((s) => s.liveSlideIndex)
  const now = useClock()
  const theme = pickThemeForKind(themes, scriptureThemeId, songThemeId, programKind)
  const current = currentOf({ theme, verse: program, media, slide, countdown }, now)
  const next = computeNext()
  const clock = new Date(now).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
  return (
    <Monitor className={SHRINK}>
      {/* Sizes follow the width, capped by the height for the short monitor of a
          short window, so the words never run into Next. */}
      <div className="absolute inset-0 flex flex-col justify-between gap-1 px-[5cqw] py-[min(4cqw,7cqh)] text-left text-white">
        <div className="flex items-baseline justify-between text-[min(4.2cqw,8cqh)] font-semibold">
          <span>Now</span>
          <span className="tabular-nums">{clock}</span>
        </div>
        <div className="flex min-h-0 flex-col gap-[min(2cqw,3cqh)] overflow-hidden">
          <p className="line-clamp-3 font-display text-[min(6.4cqw,12cqh)] leading-[1.1] font-medium">
            {current.text || <span className="text-white/50">Nothing on screen</span>}
          </p>
          {message && (
            <p className="w-fit max-w-full truncate rounded-sm bg-white/15 px-[2.4cqw] py-[1cqw] text-[min(4.2cqw,8cqh)]">
              {message}
            </p>
          )}
        </div>
        <p className="shrink-0 truncate text-[min(4.2cqw,8cqh)] font-semibold">
          Next{"  "}
          <span className="font-normal text-white/70">{next ? next.label : "End of plan"}</span>
        </p>
      </div>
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
 * wrong. On a selected card, which is white, "on" takes the card's text colour.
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
        selected && dot === "on" ? "bg-sel-text" : DOT[dot],
      )}
    />
  )
}
