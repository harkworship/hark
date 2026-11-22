import { useEffect, useState, type ReactNode } from "react"
import type { Monitor as DisplayInfo } from "@tauri-apps/api/window"
import { CastIcon, MonitorIcon, RefreshCwIcon } from "lucide-react"
import { Monitor, OnAirTag } from "@/components/ui/monitor"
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
import { cn } from "@/lib/utils"

/** What a display is called in the picker. A lone display is this computer's. */
function displayName(m: DisplayInfo, index: number, count: number): string {
  return count === 1 ? "This computer" : (m.name ?? `Display ${index + 1}`)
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
          ? displayName(monitors[index], index, monitors.length)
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
          "h-7 w-auto max-w-full rounded-md border-hairline bg-raised px-2.5 text-compact",
          trouble && "text-warning",
        )}
      >
        <MonitorIcon className="size-4" aria-hidden />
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
        <div className={cn("flex min-h-7 items-center", number !== undefined && "pl-10")}>
          {sub}
        </div>
      </div>
      <hr className="border-card-edge" />
      {children}
    </section>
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

/** The Main screen: what the room sees, ringed red while it is on air. */
export function MainPreview({ open }: { open: boolean }) {
  const onAir = useOnAir()
  const live = open && onAir
  return (
    <Monitor live={live} tag={live && <OnAirTag />} className={SHRINK}>
      <LivePicture />
      {open && !onAir && <Cover icon={MonitorIcon}>Nothing on screen</Cover>}
      {!open && <Cover icon={MonitorIcon}>Off</Cover>}
    </Monitor>
  )
}

/** The picture NDI sends, or "Not sending". */
export function NdiPreview({ sending }: { sending: boolean }) {
  return (
    <Monitor className={SHRINK}>
      <LivePicture />
      {!sending && <Cover icon={CastIcon}>Not sending</Cover>}
    </Monitor>
  )
}

/** A short window narrows the monitor, as it does in the Preview and On screen pieces. */
const SHRINK = "short:max-h-[132px] tight:max-h-[104px]"

function useClock() {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000)
    return () => clearInterval(t)
  }, [])
  return now
}

/** The stage view: Now, the clock, the live words, the message and Next. */
export function StagePicture({ open }: { open: boolean }) {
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
      {!open && <Cover icon={MonitorIcon}>Off</Cover>}
    </Monitor>
  )
}
