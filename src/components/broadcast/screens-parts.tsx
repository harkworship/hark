import { useEffect, useState, type ReactNode } from "react"
import type { Monitor as DisplayInfo } from "@tauri-apps/api/window"
import { CastIcon, MonitorIcon, RefreshCwIcon } from "lucide-react"
import { Monitor, OnAirTag } from "@/components/ui/monitor"
import { StageLayout } from "./stage-layout"
import { EdgeGuide } from "@/components/ui/edge-guide"
import { Button } from "@/components/ui/button"
import {
  fitScreen,
  isNonWide,
  SCREEN_SHAPES,
  screenShape,
  screenSize,
  type ScreenSize,
} from "@/lib/screen-geometry"
import { isHardwareId } from "@/lib/screens"
import { StagePreview } from "@/components/ui/stage-preview"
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
import { cn } from "@/lib/utils"

/** What a display is called in the picker. A lone display is this computer's. */
function displayName(monitors: DisplayInfo[], index: number) {
  if (monitors.length === 1) return "This computer"
  const name = monitors[index].name
  if (!name || isHardwareId(name)) return `Display ${index + 1}`
  return monitors.some((m, i) => i !== index && m.name === name) ? `${index + 1} · ${name}` : name
}

const LOOK_AGAIN = "__look-again"

/**
 * The display chip under a screen's name. Its list is the connected displays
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
  const index = monitors.findIndex((m) => displayKey(m) === value)
  const label =
    monitors.length === 0
      ? "No monitors detected"
      : missing
        ? `${missing} not found`
        : index >= 0
          ? displayName(monitors, index)
          : "Choose a display"
  const trouble = monitors.length === 0 || !!missing
  return (
    <Select
      value={value}
      onValueChange={(key) => (key === LOOK_AGAIN ? onLookAgain() : onPick(key))}
    >
      <SelectTrigger
        aria-label={`Display for ${screen}`}
        className={cn(
          "h-9 w-full border-hairline bg-raised px-2.5 text-compact",
          trouble && "text-warning",
        )}
      >
        <MonitorIcon className="size-4" aria-hidden />
        <SelectValue placeholder={label}>
          <span className="truncate">{label}</span>
        </SelectValue>
        {index >= 0 && (
          <span className="ml-auto shrink-0 text-xs text-text-2 tabular-nums">
            {screenSize(monitors[index].size)}
          </span>
        )}
      </SelectTrigger>
      <SelectContent position="popper" className="min-w-80">
        {monitors.map((m, i) => (
          <SelectItem key={i} value={displayKey(m)} className="*:[span]:last:flex-1">
            <span className="flex w-full items-center justify-between gap-6">
              <span title={m.name ?? undefined}>{displayName(monitors, i)}</span>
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

/** One column: a preview, the name row with its switch, then the settings. */
export function ScreenColumn({
  index,
  selected,
  onSelect,
  preview,
  titleId,
  number,
  name,
  toggle,
  sub,
  children,
}: {
  index: number
  selected: boolean
  onSelect: () => void
  preview: ReactNode
  titleId: string
  number?: number
  name: string
  toggle: ReactNode
  sub: ReactNode
  children: ReactNode
}) {
  return (
    <section
      data-screen={index}
      data-selected={selected || undefined}
      aria-labelledby={titleId}
      onFocusCapture={onSelect}
      onPointerDownCapture={onSelect}
      className={cn(
        "flex min-w-0 flex-1 flex-col gap-3 rounded-lg border-2 bg-inset p-3 short:gap-2.5 short:p-2.5 tight:gap-2",
        selected ? "border-sel-edge" : "border-transparent",
      )}
    >
      {preview}
      <div className="flex flex-col gap-1.5 short:gap-1">
        <div className="flex items-center gap-3">
          {number !== undefined && (
            <span
              aria-hidden
              className="grid size-7 shrink-0 place-items-center rounded-full border-[1.5px] border-text-dim text-sm font-semibold text-text-2"
            >
              {number}
            </span>
          )}
          <h3
            id={titleId}
            className="min-w-0 flex-1 truncate font-display text-[22px] leading-tight font-medium text-text"
          >
            {name}
          </h3>
          {toggle}
        </div>
        <div className="flex min-h-9 items-center">{sub}</div>
      </div>
      <hr className="border-card-edge" />
      {children}
    </section>
  )
}

/** The picture a monitor shows: the live frame the Program piece shows. */
function LivePicture({ ndi = false, size }: { ndi?: boolean; size?: ScreenSize }) {
  const themes = useBroadcastStore((s) => s.themes)
  const scriptureThemeId = useBroadcastStore((s) => s.scriptureThemeId)
  const songThemeId = useBroadcastStore((s) => s.songThemeId)
  const programKind = useBroadcastStore((s) => s.programKind)
  const program = useBroadcastStore((s) => s.program)
  const programMedia = useBroadcastStore((s) => s.programMedia)
  const programSlide = useBroadcastStore((s) => s.programSlide)
  const programCountdown = useBroadcastStore((s) => s.programCountdown)
  const theme = pickThemeForKind(themes, scriptureThemeId, songThemeId, programKind)
  const verseOnly = program && !programMedia && !programSlide && !programCountdown
  if (ndi && !verseOnly) return null
  return (
    <StagePreview
      className="size-full rounded-none"
      screenSize={ndi ? undefined : size}
      theme={theme}
      verse={program}
      media={programMedia}
      slide={programSlide}
      countdown={programCountdown}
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

/** Dark cover over a monitor, with an icon and a word. */
function Cover({ icon: Icon, children }: { icon: typeof MonitorIcon; children: ReactNode }) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-[#050508] text-sm text-text-2">
      <Icon className="size-6" aria-hidden />
      {children}
    </div>
  )
}

interface ScreenPreviewProps {
  open: boolean
  size?: ScreenSize
}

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

/** A short window narrows the monitor, as it does in Preview and On screen. */
const SHRINK = "short:max-h-[132px] tight:max-h-[104px]"

export function MainPreview({ open, size }: ScreenPreviewProps) {
  const onAir = useOnAir()
  const live = open && onAir
  return (
    <Monitor live={live} tag={live && <OnAirTag />} className={SHRINK}>
      {live ? (
        <ScreenFrame size={size}>
          <LivePicture size={size} />
        </ScreenFrame>
      ) : (
        <Cover icon={MonitorIcon}>{open ? "Nothing on screen" : "Off"}</Cover>
      )}
    </Monitor>
  )
}

export function NdiPreview({ sending }: { sending: boolean }) {
  return (
    <Monitor className={SHRINK}>
      {sending ? (
        <ScreenFrame>
          <LivePicture ndi />
        </ScreenFrame>
      ) : (
        <Cover icon={CastIcon}>Not sending</Cover>
      )}
    </Monitor>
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
export function StagePicture({ open, size }: ScreenPreviewProps) {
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
      <ScreenFrame size={size}>
        <StageLayout current={current} clock={clock} next={next} message={message} />
      </ScreenFrame>
      {!open && <Cover icon={MonitorIcon}>Off</Cover>}
    </Monitor>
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
