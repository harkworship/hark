import { useRef, useState } from "react"
import { PauseIcon, PlayIcon, RotateCcwIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { clockText } from "@/lib/clock-text"
import { focusHoldsKeys, keepFocus } from "@/engine/key-focus"
import { notify } from "@/engine/notify"
import {
  focusTimer,
  sermonTimer,
  subscribeSermonClock,
  UNDO_MS,
  useSermonClock,
} from "@/engine/sermon-timer"
import {
  isFresh,
  isRunning,
  msToNextChange,
  type Phase,
  phaseAnnouncement,
  phaseAt,
  progress,
  standingText,
} from "@/lib/sermon-timer"
import { cn, TALL_HIT } from "@/lib/utils"
import { clampSermonMinutes, useSettingsStore } from "@/stores/settings-store"

const PRESETS = [20, 25, 30, 35, 40, 45]

/**
 * Paint the running time straight into the DOM, once a second while the clock
 * runs and not at all while it is paused. React only renders when the clock
 * starts, pauses or resets, or the target changes. When the piece is hidden
 * its refs detach, which stops the ticking.
 */
function bindTimer(root: HTMLDivElement | null) {
  if (!root) return
  const digits = root.querySelector<HTMLElement>("[data-part=digits]")!
  const bar = root.querySelector<HTMLElement>("[data-part=bar]")!
  const standing = root.querySelector<HTMLElement>("[data-part=standing]")!
  const announce = root.querySelector<HTMLElement>("[data-part=announce]")!
  let timer: ReturnType<typeof setTimeout> | undefined
  let last: Phase | undefined

  const paint = () => {
    clearTimeout(timer)
    const clock = sermonTimer.get()
    const target = useSettingsStore.getState().sermonTargetMinutes * 60_000
    const time = sermonTimer.elapsed()
    const phase = phaseAt(time, target)
    digits.textContent = clockText(time)
    bar.style.transform = `scaleX(${progress(time, target)})`
    standing.textContent = isFresh(clock)
      ? "Starts when Sermon starts listening"
      : standingText(time, target)
    root.dataset.phase = phase
    // Past an hour the count gains a place, so a narrow strip sets it smaller.
    root.toggleAttribute("data-hours", time >= 3_600_000)
    // Say it once when the phase moves on, not when the piece first shows.
    if (last !== undefined && phase !== last)
      announce.textContent = phaseAnnouncement(phase, target, time)
    last = phase
    // A few ms past the second, so the next paint lands after it flips.
    if (isRunning(clock)) timer = setTimeout(paint, msToNextChange(time) + 5)
  }

  paint()
  const offClock = subscribeSermonClock(paint)
  const offTarget = useSettingsStore.subscribe((s, prev) => {
    if (s.sermonTargetMinutes !== prev.sermonTargetMinutes) paint()
  })
  return () => {
    clearTimeout(timer)
    offClock()
    offTarget()
  }
}

const RESET_ID = "sermon-timer-reset"

/**
 * Reset can be undone, since a slip mid-sermon would lose the count. Reset
 * and Undo both hide themselves, so focus moves to Start or Pause. Once a new
 * count starts, Undo would throw it away, so it goes.
 */
function resetTimer() {
  const was = sermonTimer.reset()
  focusTimer()
  notify.info("Sermon timer reset", {
    id: RESET_ID,
    ms: UNDO_MS,
    action: {
      label: "Undo",
      run: () => {
        sermonTimer.restore(was)
        focusTimer()
      },
    },
  })
  const off = subscribeSermonClock(() => {
    if (isFresh(sermonTimer.get())) return
    off()
    notify.clear(RESET_ID)
  })
}

/**
 * A timer button in a slim strip: a circle with its name kept for screen
 * readers. In a strip two side columns wide or less the circles shrink to
 * 32px so two fit beside the count, and to 24px only in a short strip one
 * side column wide. The area you can press stays at least 36px each way: it
 * runs over the padding and the gap around the circle, never over the other
 * button. The insets count from inside the button's 1px border.
 */
const SLIM_CIRCLE =
  "relative piece-slim:size-9 piece-slim:px-0! piece-slim:after:absolute piece-slim:after:-inset-y-[7px] [@container_piece_(max-height:128px)_and_(160px<width<=240px)]:size-8! [@container_piece_(128px<height<=176px)_and_(max-width:240px)]:size-8! [@container_piece_(max-height:128px)_and_(max-width:160px)]:size-6!"

/** Start or Pause reaches left, over the end of the count. Reset takes the gap and the padding. */
const SLIM_REACH = {
  run: "piece-slim:after:-left-[13px] piece-slim:after:-right-px",
  reset: "piece-slim:after:-left-[5px] piece-slim:after:-right-[9px]",
}

/** In a small narrow box Reset is a circle, so it stays on one line with Start, in view. */
const BOX_CIRCLE =
  "[@container_piece_(176px<height<=288px)_and_(max-width:240px)]:size-8 [@container_piece_(176px<height<=288px)_and_(max-width:240px)]:px-0! [@container_piece_(176px<height<=288px)_and_(max-width:240px)]:after:absolute [@container_piece_(176px<height<=288px)_and_(max-width:240px)]:after:-inset-[3px]"

/**
 * The Sermon timer piece: how long the sermon has run against the target the
 * operator sets. Amber as the target nears and once it passes, never red,
 * since red means on air. At strip height it lays out in one line and lets
 * go of parts as the strip narrows: the title first, then the standing, then
 * the target and bar, so the count and its buttons always fit. A slim strip
 * tall enough keeps the target on a line of its own, since nowhere else sets it.
 */
export function TimerPiece() {
  const clock = useSermonClock()
  const minutes = useSettingsStore((s) => s.sermonTargetMinutes)
  const running = isRunning(clock)
  const fresh = isFresh(clock)

  return (
    <div
      ref={bindTimer}
      data-slot="timer-piece"
      data-phase="under"
      className="group/timer @container relative flex min-h-0 flex-col gap-3 overflow-y-auto rounded-card bg-surface p-4 shadow-card inset-ring-1 inset-ring-card-edge piece-strip:flex-row piece-strip:items-center piece-strip:gap-4 piece-strip:overflow-hidden piece-strip:py-3 piece-band:piece-slim:flex-wrap piece-band:piece-slim:content-center piece-band:piece-slim:gap-y-1 piece-tiny:gap-2 piece-thin:py-1.5 [@container_piece_(176px<height<=256px)]:gap-2 [@container_piece_(max-height:176px)_and_(384px<width<=416px)]:gap-2 [@container_piece_(max-height:176px)_and_(max-width:160px)]:gap-1 [@container_piece_(max-height:176px)_and_(max-width:160px)]:px-2"
    >
      {/* A short strip under 320px wide has no room for the target beside the
          count. A box under 256px tall drops what the count and bar already
          say, the title when narrow and the standing line, so Start stays in view. */}
      <div className="flex shrink-0 items-center justify-between gap-2 piece-band:piece-slim:basis-full [@container_piece_(max-height:104px)_and_(max-width:320px)]:hidden [@container_piece_(max-width:192px)]:flex-wrap">
        <h2 className="font-display text-xl leading-[1.1] font-medium text-text [@container_piece_(max-height:176px)_and_(max-width:832px)]:hidden [@container_piece_(max-height:256px)_and_(max-width:256px)]:hidden">
          Sermon timer
        </h2>
        <TargetPicker minutes={minutes} />
      </div>

      <div className="flex shrink-0 flex-wrap items-baseline gap-x-2">
        <span
          data-part="digits"
          className="font-display text-5xl leading-none font-semibold text-text tabular-nums group-data-[phase=near]/timer:text-warning group-data-[phase=over]/timer:text-warning @[288px]:text-6xl piece-strip:text-4xl piece-tiny:text-3xl [@container_piece_(max-height:176px)_and_(160px<width<=240px)]:group-data-hours/timer:text-2xl [@container_piece_(max-height:176px)_and_(max-width:160px)]:group-data-hours/timer:text-xl piece-tiny:[@container_piece_(max-width:160px)]:text-2xl"
        >
          0:00
        </span>
        <span className="text-sm text-text-3 [@container_piece_(max-height:176px)_and_(max-width:544px)]:hidden">
          of {clockText(minutes * 60_000)}
        </span>
      </div>

      <div className="h-1.5 shrink-0 overflow-hidden rounded-full bg-inset piece-strip:min-w-12 piece-strip:flex-1 [@container_piece_(max-height:176px)_and_(max-width:544px)]:hidden">
        {/* No scale class here: Tailwind's scale-x-* sets the CSS scale
            property, which multiplies with the transform the paint sets. */}
        <div
          data-part="bar"
          className="h-full origin-left rounded-full bg-text group-data-[phase=near]/timer:bg-warning group-data-[phase=over]/timer:bg-warning"
        />
      </div>

      <p
        data-part="standing"
        className="text-sm text-text-2 tabular-nums group-data-[phase=near]/timer:text-warning group-data-[phase=over]/timer:text-warning piece-strip:max-w-64 piece-strip:min-w-0 piece-strip:truncate [@container_piece_(176px<height<=256px)]:hidden [@container_piece_(max-height:176px)_and_(max-width:704px)]:hidden [@container_piece_(max-height:288px)_and_(max-width:160px)]:hidden"
      />
      <p data-part="announce" role="status" className="sr-only" />

      <div className="mt-auto flex flex-wrap gap-2 piece-strip:mt-0 piece-strip:shrink-0 piece-strip:flex-nowrap [@container_piece_(max-height:128px)_and_(max-width:240px)]:gap-1">
        {running ? (
          <Button
            data-part="run"
            variant="secondary"
            size="sm"
            title="Pause"
            className={cn(SLIM_CIRCLE, SLIM_REACH.run)}
            onClick={sermonTimer.pause}
          >
            <PauseIcon />
            <span className="piece-slim:sr-only">Pause</span>
          </Button>
        ) : (
          <Button
            data-part="run"
            size="sm"
            title={fresh ? "Start" : "Resume"}
            className={cn(SLIM_CIRCLE, SLIM_REACH.run)}
            onClick={sermonTimer.start}
          >
            <PlayIcon />
            <span className="piece-slim:sr-only">{fresh ? "Start" : "Resume"}</span>
          </Button>
        )}
        {!fresh && (
          <Button
            variant="outline"
            size="sm"
            title="Reset"
            className={cn(SLIM_CIRCLE, SLIM_REACH.reset, BOX_CIRCLE)}
            onClick={resetTimer}
          >
            <RotateCcwIcon />
            <span className="piece-slim:sr-only [@container_piece_(176px<height<=288px)_and_(max-width:240px)]:sr-only">
              Reset
            </span>
          </Button>
        )}
      </div>
    </div>
  )
}

/** The target, set in whole minutes. Presets for the usual lengths, or type one. */
function TargetPicker({ minutes }: { minutes: number }) {
  const setMinutes = useSettingsStore((s) => s.setSermonTargetMinutes)
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  // Enter in the field or Escape closes the popover. Focus goes back to the
  // trigger, and if the keys were the operator's it keeps them, so the next
  // Space or Enter does not reach Take.
  const fromKeys = useRef(false)
  // The field keeps its node while the target changes, so it never loses
  // focus to a remount. A preset or a clamped value is written into it.
  const field = useRef<HTMLInputElement>(null)
  const choose = (m: number) => {
    setMinutes(m)
    if (field.current) field.current.value = String(m)
  }
  const commit = (value: string) => {
    if (value.trim() !== "") choose(clampSermonMinutes(Number(value)))
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button ref={trigger} variant="outline" size="xs" className={TALL_HIT}>
          {/* A strip keeps the minutes; the word stays for screen readers. */}
          <span className="piece-strip:sr-only">Target</span> {minutes} min
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-64 gap-3"
        onEscapeKeyDown={() => (fromKeys.current = focusHoldsKeys())}
        onCloseAutoFocus={(e) => {
          if (!fromKeys.current || !trigger.current) return
          fromKeys.current = false
          e.preventDefault()
          keepFocus(trigger.current, true)
        }}
      >
        <form
          className="flex flex-col gap-1.5"
          onSubmit={(e) => {
            e.preventDefault()
            fromKeys.current = focusHoldsKeys()
            commit(new FormData(e.currentTarget).get("minutes") as string)
            setOpen(false)
          }}
        >
          <label htmlFor="sermon-target" className="text-xs font-semibold text-text-2">
            Target in minutes
          </label>
          <Input
            ref={field}
            id="sermon-target"
            name="minutes"
            type="number"
            inputMode="numeric"
            min={1}
            max={240}
            defaultValue={minutes}
            onBlur={(e) => commit(e.currentTarget.value)}
          />
        </form>
        <div role="group" aria-label="Usual lengths" className="flex flex-wrap gap-1">
          {PRESETS.map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={m === minutes}
              aria-label={`${m} minutes`}
              onClick={() => choose(m)}
              className={
                m === minutes
                  ? "h-8 rounded-full bg-sel px-3 text-compact font-semibold text-sel-text outline-none focus-visible:shadow-focus"
                  : "h-8 rounded-full bg-control px-3 text-compact font-semibold text-text-2 outline-none hover:text-text focus-visible:shadow-focus"
              }
            >
              {m}
            </button>
          ))}
        </div>
        <p className="text-xs text-text-3">
          The timer turns amber 5 minutes before the target, or for the last fifth of a shorter
          sermon.
        </p>
      </PopoverContent>
    </Popover>
  )
}
