import { useRef, useState } from "react"
import { ScissorsIcon } from "lucide-react"
import { notify } from "@/engine/notify"
import { getProgress, useProgramDuration, useProgramProgress } from "@/engine/program-progress"
import { playable } from "@/lib/playable"
import { cn, TALL_HIT } from "@/lib/utils"
import type { MediaItem } from "@/types"
import { clamp01, fmtTime, timeForKey } from "./media-time"

/** The line on the trim track where the video is now. */
function Playhead({ duration }: { duration: number }) {
  const { currentTime } = useProgramProgress()
  return (
    <div
      className="absolute inset-y-[-2px] w-px bg-action"
      style={{ left: `${clamp01(currentTime / duration) * 100}%` }}
    />
  )
}

/** The least room the trim keeps between In and Out, in seconds. */
const MIN_TRIM = 0.1
const CROSSED_IN = "Set In before the Out point."
const CROSSED_OUT = "Set Out after the In point."
const TRIM_BUTTON = cn(
  TALL_HIT,
  "h-6 rounded border border-control-line px-1.5 text-2xs text-text-3 hover:text-text",
)
/**
 * A trim handle. Each can be grabbed from further out than its dot, but only
 * on the side away from the other handle, so two close together stay apart.
 */
const TRIM_HANDLE =
  "absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize touch-none rounded-full border border-surface bg-action after:absolute after:-top-2 after:-bottom-1"

/** A trim handle being moved, and where the two points are while it is. */
interface HeldHandle {
  which: "in" | "out"
  in: number
  out: number
}

/**
 * The keyboard's side of a trim handle. A press on the handle passes through
 * it, so a drag never moves focus here and Space after one still takes.
 */
function TrimSlider({
  ref,
  label,
  time,
  min,
  max,
  onKeyDown,
  onRelease,
}: {
  ref: React.Ref<HTMLDivElement>
  label: string
  time: number
  min: number
  max: number
  onKeyDown: (e: React.KeyboardEvent) => void
  /** The key was let go, or focus left while it was down. */
  onRelease: () => void
}) {
  return (
    <div
      ref={ref}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={Math.round(min)}
      aria-valuemax={Math.round(max)}
      aria-valuenow={Math.round(time)}
      aria-valuetext={fmtTime(time)}
      onKeyDown={onKeyDown}
      onKeyUp={onRelease}
      onBlur={onRelease}
      className="pointer-events-none absolute -inset-px rounded-full outline-none focus-visible:shadow-focus"
    />
  )
}

/**
 * Trim editor for a video. A hidden video loads metadata for the duration, so
 * it works before the clip goes live. Two handles set the in and out points,
 * by dragging or with the arrows, and Set In and Set Out take them from the
 * live playhead. Clearing the trim removes both points and plays the full clip.
 */
export function TrimControls({
  media,
  onCommit,
  live,
}: {
  media: MediaItem
  onCommit: (patch: Partial<MediaItem>) => void
  /** On air, so the playhead shows and Set In and Set Out can read it. */
  live: boolean
}) {
  const trackRef = useRef<HTMLDivElement>(null)
  const rangeRef = useRef<HTMLDivElement>(null)
  const inHandleRef = useRef<HTMLDivElement>(null)
  const outHandleRef = useRef<HTMLDivElement>(null)
  const inSliderRef = useRef<HTMLDivElement>(null)
  const outSliderRef = useRef<HTMLDivElement>(null)
  const timesRef = useRef<HTMLSpanElement>(null)
  // The handle being dragged and where it has been dragged to. Lives outside
  // React state so a drag moves the elements without rendering.
  // `grab` is how far from the handle's middle it was pressed, in px.
  const dragRef = useRef<(HeldHandle & { grab: number }) | null>(null)
  // The same for a handle an arrow key is moving, so a held key saves once too.
  const keyRef = useRef<HeldHandle | null>(null)
  const [metaDuration, setMetaDuration] = useState(0)
  // Program's playhead belongs to another clip while this one is in Preview.
  const programDuration = useProgramDuration()
  const liveDuration = live ? programDuration : 0

  const duration = Math.max(metaDuration, liveDuration)
  const baseIn = media.inPoint ?? 0
  const baseOut = media.outPoint ?? duration
  const hasTrim = media.inPoint != null || media.outPoint != null

  /**
   * Put the handles, the range and the times at these points, and what a
   * screen reader says of the handles.
   */
  const paint = (inT: number, outT: number) => {
    const inF = clamp01(inT / duration)
    const outF = clamp01(outT / duration)
    if (rangeRef.current) {
      rangeRef.current.style.left = `${inF * 100}%`
      rangeRef.current.style.right = `${(1 - outF) * 100}%`
    }
    if (inHandleRef.current) inHandleRef.current.style.left = `${inF * 100}%`
    if (outHandleRef.current) outHandleRef.current.style.left = `${outF * 100}%`
    if (timesRef.current) timesRef.current.textContent = `${fmtTime(inT)} – ${fmtTime(outT)}`
    const spoken = [
      [inSliderRef.current, inT],
      [outSliderRef.current, outT],
    ] as const
    for (const [slider, t] of spoken) {
      slider?.setAttribute("aria-valuenow", `${Math.round(t)}`)
      slider?.setAttribute("aria-valuetext", fmtTime(t))
    }
  }

  /** Take a held handle to a time, as far as the clip and the other handle allow. */
  const moveTo = (held: HeldHandle, t: number) => {
    if (held.which === "in") held.in = Math.max(0, Math.min(t, held.out - MIN_TRIM))
    else held.out = Math.min(duration, Math.max(t, held.in + MIN_TRIM))
    paint(held.in, held.out)
  }
  const save = (held: HeldHandle) => {
    const inPoint = held.in > 0.05 ? held.in : undefined
    const outPoint = held.out < duration - 0.05 ? held.out : undefined
    // Leave the elements where the saved trim will put them.
    paint(inPoint ?? 0, outPoint ?? duration)
    onCommit({ inPoint, outPoint })
  }

  const startDrag = (which: "in" | "out") => (e: React.PointerEvent<HTMLDivElement>) => {
    const rect = trackRef.current!.getBoundingClientRect()
    const handle = clamp01((which === "in" ? baseIn : baseOut) / duration) * rect.width
    e.currentTarget.setPointerCapture(e.pointerId)
    dragRef.current = { which, in: baseIn, out: baseOut, grab: e.clientX - rect.left - handle }
  }
  const moveDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current
    const el = trackRef.current
    if (!d || !el || duration <= 0) return
    const rect = el.getBoundingClientRect()
    moveTo(d, clamp01((e.clientX - d.grab - rect.left) / rect.width) * duration)
  }
  const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current
    dragRef.current = null
    if (!d) return
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    save(d)
  }
  const cancelDrag = () => {
    if (!dragRef.current) return
    dragRef.current = null
    paint(baseIn, baseOut)
  }

  const moveByKey = (which: "in" | "out") => (e: React.KeyboardEvent) => {
    const held = keyRef.current ?? { which, in: baseIn, out: baseOut }
    const to = timeForKey(e, held[which], duration)
    if (to === undefined) return
    e.preventDefault()
    keyRef.current = held
    moveTo(held, to)
  }
  const releaseKey = () => {
    const held = keyRef.current
    keyRef.current = null
    if (held) save(held)
  }

  // Read when the button is pressed, so the trim does not render per tick.
  const setIn = () => {
    const t = getProgress().currentTime
    if (baseOut - t < MIN_TRIM) return notify.warn(CROSSED_IN)
    onCommit({ inPoint: t > 0.05 ? t : undefined })
  }
  const setOut = () => {
    const t = getProgress().currentTime
    if (t - baseIn < MIN_TRIM) return notify.warn(CROSSED_OUT)
    onCommit({ outPoint: t })
  }

  // Hidden, and only here to load the duration.
  const meter = (
    <video
      src={playable(media.src)}
      muted
      preload="metadata"
      className="hidden"
      onLoadedMetadata={(e) => {
        const d = e.currentTarget.duration
        if (Number.isFinite(d)) setMetaDuration(d)
      }}
    />
  )
  if (duration <= 0) return meter

  const inFrac = clamp01(baseIn / duration)
  const outFrac = clamp01(baseOut / duration)

  return (
    // The room under the track and under the buttons keeps their press areas apart.
    <div className="mb-1.5 flex flex-col gap-2.5">
      {meter}
      <div className="flex items-center gap-2">
        <ScissorsIcon className="size-3 shrink-0 text-text-3" />
        <div ref={trackRef} className="relative h-2 flex-1 rounded-full bg-control">
          <div
            ref={rangeRef}
            className="absolute inset-y-0 rounded-full bg-action/30"
            style={{ left: `${inFrac * 100}%`, right: `${(1 - outFrac) * 100}%` }}
          />
          {live && <Playhead duration={duration} />}
          <div
            ref={inHandleRef}
            onPointerDown={startDrag("in")}
            onPointerMove={moveDrag}
            onPointerUp={endDrag}
            onPointerCancel={cancelDrag}
            title="Drag to set the start"
            className={`${TRIM_HANDLE} after:right-0 after:-left-6`}
            style={{ left: `${inFrac * 100}%` }}
          >
            <TrimSlider
              ref={inSliderRef}
              label="Trim start"
              time={baseIn}
              min={0}
              max={baseOut}
              onKeyDown={moveByKey("in")}
              onRelease={releaseKey}
            />
          </div>
          <div
            ref={outHandleRef}
            onPointerDown={startDrag("out")}
            onPointerMove={moveDrag}
            onPointerUp={endDrag}
            onPointerCancel={cancelDrag}
            title="Drag to set the end"
            className={`${TRIM_HANDLE} after:-right-6 after:left-0`}
            style={{ left: `${outFrac * 100}%` }}
          >
            <TrimSlider
              ref={outSliderRef}
              label="Trim end"
              time={baseOut}
              min={baseIn}
              max={duration}
              onKeyDown={moveByKey("out")}
              onRelease={releaseKey}
            />
          </div>
        </div>
      </div>
      <div className="flex items-center gap-1.5">
        <span ref={timesRef} className="text-2xs text-text-3 tabular-nums">
          {`${fmtTime(baseIn)} – ${fmtTime(baseOut)}`}
        </span>
        {live && (
          <>
            <button
              onClick={setIn}
              className={TRIM_BUTTON}
              title="Set the start to the current playhead"
            >
              Set In
            </button>
            <button
              onClick={setOut}
              className={TRIM_BUTTON}
              title="Set the end to the current playhead"
            >
              Set Out
            </button>
          </>
        )}
        {hasTrim && (
          <button
            onClick={() => onCommit({ inPoint: undefined, outPoint: undefined })}
            className={TRIM_BUTTON}
            title="Clear trim (play the full clip)"
          >
            Clear
          </button>
        )}
      </div>
    </div>
  )
}
