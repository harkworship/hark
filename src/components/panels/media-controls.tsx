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
import { useBroadcastStore } from "@/stores/broadcast-store"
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

// Settings that belong on the library item (persist across sessions).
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
  /** True for the live Program stage — enables transport, scrubbing, volume. */
  live: boolean
  /** Apply a settings patch to the relevant stage (program or preview). */
  onPatch: (patch: Partial<MediaItem>) => void
}

/**
 * Per-item media settings for the staged/live image or video: playback transport
 * + scrubber (video, live only), loop/mute/volume, end behavior, and how it fills
 * the screen. Sticky settings (fit/loop/mute/volume/onEnd) are written back to the
 * library so they're remembered.
 */
export function MediaControls({ media, live, onPatch }: MediaControlsProps) {
  const progress = useBroadcastStore((s) => s.mediaProgress)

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

  // Trim writes (incl. clearing to `undefined`) bypass the sticky-undefined filter
  // so the library entry is updated directly while the live stage re-pushes.
  const commitTrim = (patch: Partial<MediaItem>) => {
    onPatch(patch)
    useMediaStore.getState().updateItem(media.id, patch)
  }

  const isVideo = media.kind === "video"
  const duration = progress.duration
  const fraction = duration > 0 ? Math.min(1, progress.currentTime / duration) : 0

  const seekFromClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (duration <= 0) return
    const rect = e.currentTarget.getBoundingClientRect()
    const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
    apply({ seekToken: (media.seekToken ?? 0) + 1, seekTime: ratio * duration })
  }

  return (
    <div className="flex flex-col gap-1.5">
      {/* Scrubber — live video only */}
      {isVideo && live && (
        <div className="flex items-center gap-2">
          <span className="w-9 text-right text-[0.625rem] tabular-nums text-muted-foreground">
            {fmtTime(progress.currentTime)}
          </span>
          <div
            onClick={seekFromClick}
            className="group relative h-1.5 flex-1 cursor-pointer rounded-full bg-muted"
            title="Click to seek"
          >
            <div
              className="absolute inset-y-0 left-0 rounded-full bg-glacier-500"
              style={{ width: `${fraction * 100}%` }}
            />
          </div>
          <span className="w-9 text-[0.625rem] tabular-nums text-muted-foreground">
            {fmtTime(duration)}
          </span>
        </div>
      )}

      {/* Trim — set in/out points so only a segment of the video plays. */}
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
              onClick={() =>
                apply({ restartToken: (media.restartToken ?? 0) + 1, paused: false })
              }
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
                onChange={(e) =>
                  apply({ volume: Number(e.target.value), mute: false })
                }
                className="h-1 w-16 cursor-pointer accent-glacier-500 disabled:opacity-40"
              />
            )}
            <span className="mx-0.5 h-4 w-px bg-border" />
          </>
        )}

        {/* Fit / properties — applies to images and video alike. */}
        <div className="flex items-center gap-0.5">
          {FITS.map((f) => (
            <button
              key={f.value}
              title={f.hint}
              onClick={() => apply({ fit: f.value })}
              className={cn(
                "rounded border px-2 py-1 text-[0.625rem] font-medium transition-colors",
                media.fit === f.value
                  ? "border-primary/50 bg-primary/15 text-foreground"
                  : "border-border text-muted-foreground hover:text-foreground",
              )}
            >
              {f.label}
            </button>
          ))}
        </div>

        {/* On-end behavior — video, only meaningful when not looping. */}
        {isVideo && live && !media.loop && (
          <>
            <span className="mx-0.5 h-4 w-px bg-border" />
            <span className="text-[0.625rem] text-muted-foreground">On end</span>
            <div className="flex items-center gap-0.5">
              {ON_END.map((o) => (
                <button
                  key={o.value}
                  title={o.hint}
                  onClick={() => apply({ onEnd: o.value })}
                  className={cn(
                    "rounded border px-2 py-1 text-[0.625rem] font-medium transition-colors",
                    (media.onEnd ?? "hold") === o.value
                      ? "border-primary/50 bg-primary/15 text-foreground"
                      : "border-border text-muted-foreground hover:text-foreground",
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
 * In/out trim editor for a video. A hidden metadata video supplies the duration
 * (works whether or not the clip is live), two draggable handles set the in/out
 * points, and "Set In/Out" capture the live playhead. Cleared trim removes the
 * points entirely (full clip).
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
    // Still mount the hidden video so metadata (duration) can load.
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
          {/* Selected segment */}
          <div
            className="absolute inset-y-0 rounded-full bg-primary/30"
            style={{ left: `${inFrac * 100}%`, right: `${(1 - outFrac) * 100}%` }}
          />
          {/* Playhead (live) */}
          {playFrac != null && (
            <div
              className="absolute inset-y-[-2px] w-px bg-glacier-400"
              style={{ left: `${playFrac * 100}%` }}
            />
          )}
          {/* In handle */}
          <div
            onPointerDown={() => setDrag("in")}
            title="Drag to set the start"
            className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize rounded-full border border-background bg-primary"
            style={{ left: `${inFrac * 100}%` }}
          />
          {/* Out handle */}
          <div
            onPointerDown={() => setDrag("out")}
            title="Drag to set the end"
            className="absolute top-1/2 size-3 -translate-x-1/2 -translate-y-1/2 cursor-ew-resize rounded-full border border-background bg-primary"
            style={{ left: `${outFrac * 100}%` }}
          />
        </div>
      </div>
      <div className="flex items-center gap-1.5">
        <span className="text-[0.625rem] tabular-nums text-muted-foreground">
          {fmtTime(inPt)} – {fmtTime(outPt)}
        </span>
        {live && (
          <>
            <button
              onClick={() =>
                onCommit({ inPoint: liveCurrentTime > 0.05 ? liveCurrentTime : undefined })
              }
              className="rounded border border-border px-1.5 py-0.5 text-[0.625rem] text-muted-foreground hover:text-foreground"
              title="Set the start to the current playhead"
            >
              Set In
            </button>
            <button
              onClick={() => onCommit({ outPoint: liveCurrentTime })}
              className="rounded border border-border px-1.5 py-0.5 text-[0.625rem] text-muted-foreground hover:text-foreground"
              title="Set the end to the current playhead"
            >
              Set Out
            </button>
          </>
        )}
        {hasTrim && (
          <button
            onClick={() => onCommit({ inPoint: undefined, outPoint: undefined })}
            className="rounded border border-border px-1.5 py-0.5 text-[0.625rem] text-muted-foreground hover:text-foreground"
            title="Clear trim (play the full clip)"
          >
            Clear
          </button>
        )}
      </div>
    </div>
  )
}
