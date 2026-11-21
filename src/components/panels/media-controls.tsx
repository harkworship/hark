import { useEffect, useRef, useState } from "react"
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
import { cn } from "@/lib/utils"
import { useMediaStore } from "@/stores/media-store"
import { useProgramProgress } from "@/engine/program-progress"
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

// These settings are saved on the library item so they persist across sessions.
const STICKY_KEYS = ["fit", "loop", "mute", "volume", "onEnd", "inPoint", "outPoint"] as const

const clamp01 = (n: number) => Math.min(1, Math.max(0, n))

function fmtTime(s: number): string {
  if (!Number.isFinite(s) || s < 0) s = 0
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${m}:${sec.toString().padStart(2, "0")}`
}

interface MediaControlsProps {
  media: MediaItem
  /** True for the Program stage. Enables transport, scrubbing and volume. */
  live: boolean
  /** Apply a settings patch to this stage. */
  onPatch: (patch: Partial<MediaItem>) => void
}

/**
 * Settings for the staged or live image or video. Covers transport and
 * scrubbing for live video, loop, mute, volume, end behavior and fit. Fit,
 * loop, mute, volume and end behavior are saved back to the library item.
 */
export function MediaControls({ media, live, onPatch }: MediaControlsProps) {
  const progress = useProgramProgress()

  const apply = (patch: Partial<MediaItem>) => {
    onPatch(patch)
    const sticky: Partial<MediaItem> = {}
    for (const k of STICKY_KEYS) {
      if (patch[k] !== undefined) (sticky as Record<string, unknown>)[k] = patch[k]
    }
    if (Object.keys(sticky).length > 0) {
      useMediaStore.getState().updateItem(media.id, sticky)
    }
  }

  // Trim writes skip the sticky filter, which drops undefined values, so clearing
  // a trim reaches the library entry. The live stage re-pushes on its own.
  const commitTrim = (patch: Partial<MediaItem>) => {
    onPatch(patch)
    useMediaStore.getState().updateItem(media.id, patch)
  }

  const isVideo = media.kind === "video"
  const duration = progress.duration
  const fraction = duration > 0 ? Math.min(1, progress.currentTime / duration) : 0

  // The bar spans the whole file, but a seek lands inside the trim.
  const seekFromClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (duration <= 0) return
    const rect = e.currentTarget.getBoundingClientRect()
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
    const end = Math.min(duration, media.outPoint ?? duration)
    const seekTime = Math.min(end, Math.max(media.inPoint ?? 0, ratio * duration))
    apply({ seekToken: (media.seekToken ?? 0) + 1, seekTime })
  }

  return (
    <div className="flex flex-col gap-1.5">
      {/* Scrubber, live video only */}
      {isVideo && live && (
        <div className="flex items-center gap-2">
          <span className="w-9 text-right text-[0.625rem] text-muted-foreground tabular-nums">
            {fmtTime(progress.currentTime)}
          </span>
          <div
            onClick={seekFromClick}
            className="group relative h-1.5 flex-1 cursor-pointer rounded-full bg-muted"
            title="Click to seek"
          >
            <div
              className="absolute inset-y-0 left-0 rounded-full bg-action"
              style={{ width: `${fraction * 100}%` }}
            />
          </div>
          <span className="w-9 text-[0.625rem] text-muted-foreground tabular-nums">
            {fmtTime(duration)}
          </span>
        </div>
      )}

      {isVideo && (
        <TrimControls
          media={media}
          live={live}
          liveCurrentTime={live ? progress.currentTime : 0}
          liveDuration={duration}
          onCommit={commitTrim}
        />
      )}

      <div className="flex flex-wrap items-center gap-1.5">
        {isVideo && live && (
          <>
            <Button
              variant="outline"
              size="icon-xs"
              title={media.paused ? "Play" : "Pause"}
              onClick={() => apply({ paused: !media.paused })}
            >
              {media.paused ? (
                <PlayIcon className="size-3.5" />
              ) : (
                <PauseIcon className="size-3.5" />
              )}
            </Button>
            <Button
              variant="outline"
              size="icon-xs"
              title="Restart from beginning"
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
              onClick={() => apply({ loop: !media.loop })}
            >
              <RepeatIcon className="size-3.5" />
            </Button>
            <Button
              variant="outline"
              size="icon-xs"
              title={media.mute ? "Muted" : "Audio on"}
              onClick={() => apply({ mute: !media.mute })}
            >
              {media.mute ? (
                <VolumeXIcon className="size-3.5" />
              ) : (
                <Volume2Icon className="size-3.5" />
              )}
            </Button>
            {live && (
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
            )}
            <span className="mx-0.5 h-4 w-px bg-border" />
          </>
        )}

        {/* Fit applies to images and video. */}
        <div className="flex items-center gap-0.5">
          {FITS.map((f) => (
            <button
              key={f.value}
              title={f.hint}
              aria-pressed={media.fit === f.value}
              onClick={() => apply({ fit: f.value })}
              className={cn(
                "rounded border px-2 py-1 text-[0.625rem] font-medium transition-colors",
                media.fit === f.value
                  ? "border-sel-edge bg-sel text-sel-text"
                  : "border-control-line text-muted-foreground hover:text-foreground",
              )}
            >
              {f.label}
            </button>
          ))}
        </div>

        {/* End behavior only matters for video that doesn't loop. */}
        {isVideo && live && !media.loop && (
          <>
            <span className="mx-0.5 h-4 w-px bg-border" />
            <span className="text-[0.625rem] text-muted-foreground">On end</span>
            <div className="flex items-center gap-0.5">
              {ON_END.map((o) => (
                <button
                  key={o.value}
                  title={o.hint}
                  aria-pressed={(media.onEnd ?? "hold") === o.value}
                  onClick={() => apply({ onEnd: o.value })}
                  className={cn(
                    "rounded border px-2 py-1 text-[0.625rem] font-medium transition-colors",
                    (media.onEnd ?? "hold") === o.value
                      ? "border-sel-edge bg-sel text-sel-text"
                      : "border-control-line text-muted-foreground hover:text-foreground",
                  )}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  )
}

/**
 * Trim editor for a video. A hidden video loads metadata for the duration, so
 * it works whether or not the clip is live. Two handles set the in and out
 * points, and "Set In/Out" take them from the live playhead. Clearing the trim
 * removes both points and plays the full clip.
 */
function TrimControls({
  media,
  live,
  liveCurrentTime,
  liveDuration,
  onCommit,
}: {
  media: MediaItem
  live: boolean
  liveCurrentTime: number
  liveDuration: number
  onCommit: (patch: Partial<MediaItem>) => void
}) {
  const trackRef = useRef<HTMLDivElement>(null)
  const [metaDuration, setMetaDuration] = useState(0)
  const [drag, setDrag] = useState<null | "in" | "out">(null)
  const [draft, setDraft] = useState<{ in: number; out: number } | null>(null)

  const duration = Math.max(metaDuration, liveDuration)
  const baseIn = media.inPoint ?? 0
  const baseOut = media.outPoint ?? duration
  const inPt = draft ? draft.in : baseIn
  const outPt = draft ? draft.out : baseOut
  const hasTrim = media.inPoint != null || media.outPoint != null

  useEffect(() => {
    if (!drag) return
    const move = (e: PointerEvent) => {
      const el = trackRef.current
      if (!el || duration <= 0) return
      const rect = el.getBoundingClientRect()
      const t = clamp01((e.clientX - rect.left) / rect.width) * duration
      setDraft((d) => {
        const base = d ?? { in: media.inPoint ?? 0, out: media.outPoint ?? duration }
        return drag === "in"
          ? { ...base, in: Math.min(t, base.out - 0.1) }
          : { ...base, out: Math.max(t, base.in + 0.1) }
      })
    }
    const up = () => {
      setDrag(null)
      setDraft((d) => {
        if (d) {
          onCommit({
            inPoint: d.in > 0.05 ? d.in : undefined,
            outPoint: d.out < duration - 0.05 ? d.out : undefined,
          })
        }
        return null
      })
    }
    window.addEventListener("pointermove", move)
    window.addEventListener("pointerup", up)
    return () => {
      window.removeEventListener("pointermove", move)
      window.removeEventListener("pointerup", up)
    }
  }, [drag, duration, media.inPoint, media.outPoint, onCommit])

  if (duration <= 0) {
    // Mount the hidden video anyway so the duration can load.
    return (
      <video
        src={media.src}
        muted
        preload="metadata"
        className="hidden"
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration
          if (Number.isFinite(d)) setMetaDuration(d)
        }}
      />
    )
  }

  const inFrac = clamp01(inPt / duration)
  const outFrac = clamp01(outPt / duration)
  const playFrac = live && duration > 0 ? clamp01(liveCurrentTime / duration) : null

  return (
    <div className="flex flex-col gap-1">
      <video
        src={media.src}
        muted
        preload="metadata"
        className="hidden"
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration
          if (Number.isFinite(d)) setMetaDuration(d)
        }}
      />
      <div className="flex items-center gap-2">
        <ScissorsIcon className="size-3 shrink-0 text-muted-foreground" />
        <div ref={trackRef} className="relative h-2 flex-1 rounded-full bg-muted">
          <div
            className="absolute inset-y-0 rounded-full bg-primary/30"
            style={{ left: `${inFrac * 100}%`, right: `${(1 - outFrac) * 100}%` }}
          />
          {playFrac != null && (
            <div
              className="absolute inset-y-[-2px] w-px bg-action"
              style={{ left: `${playFrac * 100}%` }}
            />
          )}
          <div
            onPointerDown={() => setDrag("in")}
            title="Drag to set the start"
            className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize rounded-full border border-background bg-primary"
            style={{ left: `${inFrac * 100}%` }}
          />
          <div
            onPointerDown={() => setDrag("out")}
            title="Drag to set the end"
            className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize rounded-full border border-background bg-primary"
            style={{ left: `${outFrac * 100}%` }}
          />
        </div>
      </div>
      <div className="flex items-center gap-1.5">
        <span className="text-[0.625rem] text-muted-foreground tabular-nums">
          {fmtTime(inPt)} – {fmtTime(outPt)}
        </span>
        {live && (
          <>
            <button
              onClick={() =>
                onCommit({ inPoint: liveCurrentTime > 0.05 ? liveCurrentTime : undefined })
              }
              className="rounded border border-control-line px-1.5 py-0.5 text-[0.625rem] text-muted-foreground hover:text-foreground"
              title="Set the start to the current playhead"
            >
              Set In
            </button>
            <button
              onClick={() => onCommit({ outPoint: liveCurrentTime })}
              className="rounded border border-control-line px-1.5 py-0.5 text-[0.625rem] text-muted-foreground hover:text-foreground"
              title="Set the end to the current playhead"
            >
              Set Out
            </button>
          </>
        )}
        {hasTrim && (
          <button
            onClick={() => onCommit({ inPoint: undefined, outPoint: undefined })}
            className="rounded border border-control-line px-1.5 py-0.5 text-[0.625rem] text-muted-foreground hover:text-foreground"
            title="Clear trim (play the full clip)"
          >
            Clear
          </button>
        )}
      </div>
    </div>
  )
}
