import { useRef, useState } from "react"
import {
  PlayIcon,
  PauseIcon,
  RotateCcwIcon,
  RepeatIcon,
  Volume2Icon,
  VolumeXIcon,
  ScissorsIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn, TALL_HIT } from "@/lib/utils"
import { stickyPatch } from "@/lib/media-patch"
import { playable } from "@/lib/playable"
import { FrameControls } from "./frame-controls"
import { useMediaStore } from "@/stores/media-store"
import { notify } from "@/engine/notify"
import {
  getProgress,
  useProgramDuration,
  useProgramEnded,
  useProgramProgress,
  type Progress,
} from "@/engine/program-progress"
import type { MediaItem } from "@/types"

const FITS: { value: MediaItem["fit"]; label: string; hint: string }[] = [
  { value: "contain", label: "Fit", hint: "Fit inside (letterbox)" },
  { value: "cover", label: "Fill", hint: "Fill screen (crop)" },
  { value: "stretch", label: "Stretch", hint: "Stretch to fill (distort)" },
]

const ON_END: { value: NonNullable<MediaItem["onEnd"]>; label: string; hint: string }[] = [
  { value: "hold", label: "Hold", hint: "Hold the last frame" },
  { value: "next", label: "Next", hint: "Advance to the next schedule item" },
  { value: "black", label: "Black", hint: "Go to black" },
]

const clamp01 = (n: number) => Math.min(1, Math.max(0, n))

function fmtTime(s: number): string {
  if (!Number.isFinite(s) || s < 0) s = 0
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${m}:${sec.toString().padStart(2, "0")}`
}

interface MediaControlsProps {
  media: MediaItem
  /** Apply a settings patch to this stage. */
  onPatch: (patch: Partial<MediaItem>) => void
  /**
   * Which stage holds the media. Preview has no playhead, so it drops the
   * seek bar, play and restart, and trims by dragging alone.
   */
  stage?: "program" | "preview"
  /** Leave out the seek bar, play and restart, for a bar that already has them. */
  noTransport?: boolean
}

/**
 * Settings for the staged or live image or video. Covers transport and
 * scrubbing for live video, loop, mute, volume, end behavior, fit and
 * framing. All but transport and trim are saved back to the library item.
 */
export function MediaControls({
  media,
  onPatch,
  stage = "program",
  noTransport = false,
}: MediaControlsProps) {
  const apply = stickyPatch(media, onPatch)

  // Trim writes skip the sticky filter, which drops undefined values, so clearing
  // a trim reaches the library entry. The live stage re-pushes on its own.
  const commitTrim = (patch: Partial<MediaItem>) => {
    onPatch(patch)
    useMediaStore.getState().updateItem(media.id, patch)
  }

  const isVideo = media.kind === "video"
  const live = stage === "program"
  const transport = isVideo && live && !noTransport

  return (
    <div className="flex flex-col gap-1.5">
      {/* Kept off the trim handles below, so missing one never seeks on air. */}
      {transport && <Scrubber media={media} apply={apply} trackClassName="after:-bottom-[3px]" />}

      {isVideo && <TrimControls media={media} onCommit={commitTrim} live={live} />}

      <div className="flex flex-wrap items-center gap-1.5">
        {transport && (
          <>
            <PlayPauseButton media={media} apply={apply} />
            <Button
              variant="outline"
              size="icon-xs"
              title="Restart from beginning"
              className={TALL_HIT}
              onClick={() => apply({ restartToken: (media.restartToken ?? 0) + 1, paused: false })}
            >
              <RotateCcwIcon className="size-3.5" />
            </Button>
          </>
        )}

        {isVideo && (
          <>
            <Button
              variant={media.loop ? "secondary" : "outline"}
              size="icon-xs"
              title={media.loop ? "Looping" : "Loop off"}
              className={TALL_HIT}
              onClick={() => apply({ loop: !media.loop })}
            >
              <RepeatIcon className="size-3.5" />
            </Button>
            <Button
              variant="outline"
              size="icon-xs"
              title={media.mute ? "Muted" : "Audio on"}
              className={TALL_HIT}
              onClick={() => apply({ mute: !media.mute })}
            >
              {media.mute ? (
                <VolumeXIcon className="size-3.5" />
              ) : (
                <Volume2Icon className="size-3.5" />
              )}
            </Button>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              value={media.volume ?? 1}
              title="Volume"
              disabled={media.mute}
              onChange={(e) => apply({ volume: Number(e.target.value), mute: false })}
              className="h-1 w-16 cursor-pointer accent-action disabled:opacity-40"
            />
            <span className="mx-0.5 h-4 w-px bg-hairline" />
          </>
        )}

        {/* Fit applies to images and video. */}
        <div className="flex items-center gap-0.5">
          {FITS.map((f) => (
            <SegmentButton
              key={f.value}
              title={f.hint}
              pressed={media.fit === f.value}
              onClick={() => apply({ fit: f.value })}
            >
              {f.label}
            </SegmentButton>
          ))}
        </div>

        {/* End behavior only matters for video that doesn't loop. */}
        {isVideo && !media.loop && (
          <>
            <span className="mx-0.5 h-4 w-px bg-hairline" />
            <span className="text-2xs text-text-3">On end</span>
            <div className="flex items-center gap-0.5">
              {ON_END.map((o) => (
                <SegmentButton
                  key={o.value}
                  title={o.hint}
                  pressed={(media.onEnd ?? "hold") === o.value}
                  onClick={() => apply({ onEnd: o.value })}
                >
                  {o.label}
                </SegmentButton>
              ))}
            </div>
          </>
        )}
      </div>

      <div className="mt-1 border-t border-hairline pt-2">
        <FrameControls media={media} apply={apply} />
      </div>
    </div>
  )
}

/** One choice in a row of segment buttons. */
function SegmentButton({
  title,
  pressed,
  onClick,
  children,
}: {
  title: string
  pressed: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      title={title}
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        TALL_HIT,
        "rounded border px-2 py-1 text-2xs font-medium transition-colors",
        pressed
          ? "border-sel-edge bg-sel text-sel-text"
          : "border-control-line text-text-3 hover:text-text",
      )}
    >
      {children}
    </button>
  )
}

/**
 * Play or pause the live video. A clip that played to its end and is holding
 * its last frame offers Play, which starts it again from its trim start.
 */
export function PlayPauseButton({
  media,
  apply,
  className,
}: {
  media: MediaItem
  apply: (patch: Partial<MediaItem>) => void
  className?: string
}) {
  const ended = useProgramEnded()
  const showPlay = media.paused || ended
  return (
    <Button
      variant="outline"
      size="icon-xs"
      title={ended ? "Play again" : media.paused ? "Play" : "Pause"}
      onClick={() =>
        apply(
          ended
            ? { restartToken: (media.restartToken ?? 0) + 1, paused: false }
            : { paused: !media.paused },
        )
      }
      className={cn(TALL_HIT, className)}
    >
      {showPlay ? <PlayIcon className="size-3.5" /> : <PauseIcon className="size-3.5" />}
    </Button>
  )
}

/** How far one press of an arrow moves the live video, in seconds. */
const SEEK_STEP = 5

/**
 * The playback bar for live video: the time, a track to click to seek, and the
 * length. The arrows move it too once Tab reaches it.
 */
export function Scrubber({
  media,
  apply,
  timesClassName,
  trackClassName,
}: {
  media: MediaItem
  apply: (patch: Partial<MediaItem>) => void
  /** Classes for both times, so a narrow bar can hide them. */
  timesClassName?: string
  /** Classes for the track, to change how far around it a click counts. */
  trackClassName?: string
}) {
  const progress = useProgramProgress()
  const { currentTime, duration } = progress
  const fraction = duration > 0 ? Math.min(1, currentTime / duration) : 0

  // The bar spans the whole file, but a seek lands inside the trim.
  const seekTo = (time: number) => {
    const end = Math.min(duration, media.outPoint ?? duration)
    const seekTime = Math.min(end, Math.max(media.inPoint ?? 0, time))
    apply({ seekToken: (media.seekToken ?? 0) + 1, seekTime })
    return seekTime
  }
  const seekFromClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (duration <= 0) return
    const rect = e.currentTarget.getBoundingClientRect()
    seekTo(clamp01((e.clientX - rect.left) / rect.width) * duration)
  }

  // Where the last key sent the video, and the progress it was pressed at.
  // Until the video reports back, the next press counts on from there, and a
  // held key waits, so it can't flood the screens with seeks.
  const sent = useRef<{ at: Progress; to: number } | null>(null)
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return
    const waiting = sent.current?.at === progress ? sent.current : null
    const from = waiting?.to ?? currentTime
    const to = {
      ArrowLeft: from - SEEK_STEP,
      ArrowDown: from - SEEK_STEP,
      ArrowRight: from + SEEK_STEP,
      ArrowUp: from + SEEK_STEP,
      Home: 0,
      End: duration,
    }[e.key]
    if (to === undefined) return
    e.preventDefault()
    if (duration <= 0 || (e.repeat && waiting)) return
    sent.current = { at: progress, to: seekTo(to) }
  }

  return (
    <div className="flex items-center gap-2">
      <span className={cn("w-10 text-right text-2xs text-text-3 tabular-nums", timesClassName)}>
        {fmtTime(currentTime)}
      </span>
      <div
        onClick={seekFromClick}
        className={cn(
          "group relative h-1.5 flex-1 cursor-pointer rounded-full bg-control after:absolute after:inset-x-0 after:-inset-y-[15px]",
          trackClassName,
        )}
        title="Click to seek"
      >
        <div
          className="absolute inset-y-0 left-0 rounded-full bg-action"
          style={{ width: `${fraction * 100}%` }}
        />
        {/* Clicks pass through it to the track, so they never move focus here
            and Space after one still takes. */}
        <div
          role="slider"
          tabIndex={0}
          aria-label="Playback position"
          aria-disabled={duration <= 0}
          aria-valuemin={0}
          aria-valuemax={Math.round(duration)}
          aria-valuenow={Math.round(currentTime)}
          aria-valuetext={`${fmtTime(currentTime)} of ${fmtTime(duration)}`}
          onKeyDown={onKeyDown}
          className="pointer-events-none absolute inset-0 rounded-full outline-none focus-visible:shadow-focus"
        />
      </div>
      <span className={cn("w-10 text-2xs text-text-3 tabular-nums", timesClassName)}>
        {fmtTime(duration)}
      </span>
    </div>
  )
}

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
const TRIM_BUTTON =
  "rounded border border-control-line px-1.5 py-0.5 text-2xs text-text-3 hover:text-text"
/**
 * A trim handle. Each can be grabbed from further out than its dot, but only
 * on the side away from the other handle, so two close together stay apart.
 */
const TRIM_HANDLE =
  "absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize touch-none rounded-full border border-surface bg-action after:absolute after:-top-2 after:-bottom-1"

/**
 * Trim editor for a video. A hidden video loads metadata for the duration, so
 * it works before the clip goes live. Two handles set the in and out
 * points, and "Set In/Out" take them from the live playhead. Clearing the trim
 * removes both points and plays the full clip.
 */
function TrimControls({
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
  const timesRef = useRef<HTMLSpanElement>(null)
  // The handle being dragged and where it has been dragged to. Lives outside
  // React state so a drag moves the elements without rendering.
  // `grab` is how far from the handle's middle it was pressed, in px.
  const dragRef = useRef<{ which: "in" | "out"; in: number; out: number; grab: number } | null>(
    null,
  )
  const [metaDuration, setMetaDuration] = useState(0)
  // Program's playhead belongs to another clip while this one is in Preview.
  const programDuration = useProgramDuration()
  const liveDuration = live ? programDuration : 0

  const duration = Math.max(metaDuration, liveDuration)
  const baseIn = media.inPoint ?? 0
  const baseOut = media.outPoint ?? duration
  const hasTrim = media.inPoint != null || media.outPoint != null

  /** Put the handles, the range and the times at these points. */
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
    const t = clamp01((e.clientX - d.grab - rect.left) / rect.width) * duration
    if (d.which === "in") d.in = Math.min(t, d.out - MIN_TRIM)
    else d.out = Math.max(t, d.in + MIN_TRIM)
    paint(d.in, d.out)
  }
  const endDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = dragRef.current
    dragRef.current = null
    if (!d) return
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    const inPoint = d.in > 0.05 ? d.in : undefined
    const outPoint = d.out < duration - 0.05 ? d.out : undefined
    // Leave the elements where the saved trim will put them.
    paint(inPoint ?? 0, outPoint ?? duration)
    onCommit({ inPoint, outPoint })
  }
  const cancelDrag = () => {
    if (!dragRef.current) return
    dragRef.current = null
    paint(baseIn, baseOut)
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
    <div className="flex flex-col gap-1">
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
          />
          <div
            ref={outHandleRef}
            onPointerDown={startDrag("out")}
            onPointerMove={moveDrag}
            onPointerUp={endDrag}
            onPointerCancel={cancelDrag}
            title="Drag to set the end"
            className={`${TRIM_HANDLE} after:-right-6 after:left-0`}
            style={{ left: `${outFrac * 100}%` }}
          />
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
