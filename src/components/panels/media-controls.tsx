import { useRef } from "react"
import {
  PlayIcon,
  PauseIcon,
  RotateCcwIcon,
  RepeatIcon,
  Volume2Icon,
  VolumeXIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn, TALL_HIT } from "@/lib/utils"
import { stickyPatch } from "@/lib/media-patch"
import { FrameControls } from "./frame-controls"
import { clamp01, fmtTime, timeForKey } from "./media-time"
import { TrimControls } from "./trim-controls"
import { useMediaStore } from "@/stores/media-store"
import { useProgramEnded, useProgramProgress, type Progress } from "@/engine/program-progress"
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

interface MediaControlsProps {
  media: MediaItem
  /** Apply a settings patch to this stage. */
  onPatch: (patch: Partial<MediaItem>) => void
  /**
   * Which stage holds the media. Preview has no playhead, so it drops the
   * seek bar, play and restart, and trims by its handles alone.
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
              aria-label="Loop"
              aria-pressed={media.loop}
              title={media.loop ? "Looping" : "Loop off"}
              className={TALL_HIT}
              onClick={() => apply({ loop: !media.loop })}
            >
              <RepeatIcon className="size-3.5" />
            </Button>
            <MuteButton media={media} apply={apply} />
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

/** Turn a video's sound off or on. */
export function MuteButton({
  media,
  apply,
  className,
}: {
  media: MediaItem
  apply: (patch: Partial<MediaItem>) => void
  className?: string
}) {
  const Icon = media.mute ? VolumeXIcon : Volume2Icon
  return (
    <Button
      variant="outline"
      size="icon-xs"
      aria-label="Mute"
      aria-pressed={media.mute}
      title={media.mute ? "Muted" : "Audio on"}
      onClick={() => apply({ mute: !media.mute })}
      className={cn(TALL_HIT, className)}
    >
      <Icon className="size-3.5" />
    </Button>
  )
}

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
    const waiting = sent.current?.at === progress ? sent.current : null
    const to = timeForKey(e, waiting?.to ?? currentTime, duration)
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
