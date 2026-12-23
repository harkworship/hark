import { useEffect, useEffectEvent, useRef } from "react"
import {
  ContrastIcon,
  FlipHorizontal2Icon,
  SunIcon,
  Undo2Icon,
  ZoomInIcon,
  ZoomOutIcon,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  frameOf,
  isFramed,
  MAX_ZOOM,
  MIN_ZOOM,
  NO_FRAME,
  stepZoom,
  zoomLabel,
  mediaStyle,
} from "@/lib/media-frame"
import { MOD } from "@/lib/keys"
import { playable } from "@/lib/playable"
import { cn, TALL_HIT } from "@/lib/utils"
import { useOutputStore } from "@/stores/output-store"
import { isNonWide } from "@/lib/screen-geometry"
import type { MediaFrame, MediaItem } from "@/types"

const clamp01 = (n: number) => Math.min(1, Math.max(0, n))
/** How far to scroll for one step of zoom, in pixels. A pinch sends many small moves. */
const WHEEL_STEP = 40
const RANGE = "h-1 min-w-0 flex-1 cursor-pointer accent-action"

interface FrameProps {
  media: MediaItem
  /** Apply and save a patch. */
  apply: (patch: Partial<MediaItem>) => void
}

/** A change to the item's framing, keeping the rest of it. */
function framePatch(media: MediaItem, change: Partial<MediaFrame>): Partial<MediaItem> {
  return { frame: { ...frameOf(media), ...change } }
}

/** Zoom out, the zoom, zoom in. The bar and the full controls both use it. */
export function ZoomButtons({ media, apply, className }: FrameProps & { className?: string }) {
  const { zoom } = frameOf(media)
  return (
    <div className={cn("flex shrink-0 items-center gap-0.5", className)}>
      <Button
        variant="outline"
        size="icon-xs"
        title="Zoom out"
        disabled={zoom <= MIN_ZOOM}
        className={TALL_HIT}
        onClick={() => apply(framePatch(media, { zoom: stepZoom(zoom, -1) }))}
      >
        <ZoomOutIcon className="size-3.5" />
      </Button>
      <button
        title="Zoom back to 100%"
        disabled={zoom === 1}
        onClick={() => apply(framePatch(media, { zoom: 1 }))}
        className="w-11 rounded text-center text-2xs text-text-2 tabular-nums enabled:hover:text-text disabled:cursor-default"
      >
        {zoomLabel(zoom)}
      </button>
      <Button
        variant="outline"
        size="icon-xs"
        title="Zoom in"
        disabled={zoom >= MAX_ZOOM}
        className={TALL_HIT}
        onClick={() => apply(framePatch(media, { zoom: stepZoom(zoom, 1) }))}
      >
        <ZoomInIcon className="size-3.5" />
      </Button>
    </div>
  )
}

/**
 * Framing for the image or video on screen: zoom, which part shows, mirror,
 * brightness and contrast. The picture on the left marks what the room sees.
 * Drag the mark to move it, hold Ctrl and scroll to zoom, or use the arrow
 * keys and plus and minus.
 */
export function FrameControls({ media, apply }: FrameProps) {
  const f = frameOf(media)
  const set = (change: Partial<MediaFrame>) => apply(framePatch(media, change))

  return (
    <div data-slot="frame-controls" className="flex items-start gap-3">
      <FramePad media={media} frame={f} onChange={set} />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <div className="flex items-center gap-1.5">
          <span className="w-16 shrink-0 text-2xs text-text-3">Zoom</span>
          <input
            type="range"
            min={MIN_ZOOM * 100}
            max={MAX_ZOOM * 100}
            step={5}
            value={Math.round(f.zoom * 100)}
            aria-label="Zoom"
            onChange={(e) => set({ zoom: Number(e.target.value) / 100 })}
            className={RANGE}
          />
          <ZoomButtons media={media} apply={apply} />
        </div>
        <Adjust
          icon={<SunIcon className="size-3" />}
          label="Brightness"
          value={f.brightness}
          onChange={(brightness) => set({ brightness })}
        />
        <Adjust
          icon={<ContrastIcon className="size-3" />}
          label="Contrast"
          value={f.contrast}
          onChange={(contrast) => set({ contrast })}
        />
        <div className="flex items-center gap-1.5">
          <Button
            variant={f.flip ? "secondary" : "outline"}
            size="xs"
            aria-pressed={f.flip}
            title="Mirror left to right"
            onClick={() => set({ flip: !f.flip })}
          >
            <FlipHorizontal2Icon className="size-3.5" />
            Mirror
          </Button>
          {isFramed(media) && (
            <Button
              variant="outline"
              size="xs"
              title="Back to the picture as fitted"
              onClick={() => apply({ frame: undefined })}
            >
              <Undo2Icon className="size-3.5" />
              Reset
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}

function Adjust({
  icon,
  label,
  value,
  onChange,
}: {
  icon: React.ReactNode
  label: string
  value: number
  onChange: (v: number) => void
}) {
  return (
    <div className="flex items-center gap-1.5">
      <span className="flex w-16 shrink-0 items-center gap-1 text-2xs text-text-3">
        {icon}
        {label}
      </span>
      <input
        type="range"
        min={-100}
        max={100}
        step={5}
        value={value}
        aria-label={label}
        onChange={(e) => onChange(Number(e.target.value))}
        onDoubleClick={() => onChange(0)}
        title="Double-click for none"
        className={RANGE}
      />
      <span className="w-8 text-right text-2xs text-text-3 tabular-nums">
        {value > 0 ? `+${value}` : value}
      </span>
    </div>
  )
}

/**
 * The whole picture as fitted, with a box over the part on screen. The box
 * fills the picture at 100% and shrinks as it zooms.
 */
function FramePad({
  media,
  frame,
  onChange,
}: {
  media: MediaItem
  frame: MediaFrame
  onChange: (change: Partial<MediaFrame>) => void
}) {
  const padRef = useRef<HTMLDivElement>(null)
  const grab = useRef<{ dx: number; dy: number } | null>(null)
  const monitorSize = useOutputStore((s) => s.monitor?.size)
  const nonWide = isNonWide(monitorSize)
  const padAspect = nonWide && monitorSize ? monitorSize.width / monitorSize.height : undefined
  const size = 100 / frame.zoom
  const left = frame.x * (100 - size)
  const top = frame.y * (100 - size)
  // The pad shows the whole picture: no zoom, no move.
  const look = mediaStyle({ fit: media.fit, frame: { ...frame, zoom: 1, x: 0.5, y: 0.5 } })

  /** The x, y that put the box's middle at this pointer, less the grab offset. */
  const at = (e: React.PointerEvent) => {
    const el = padRef.current
    if (!el || frame.zoom <= 1) return null
    const r = el.getBoundingClientRect()
    const g = grab.current ?? { dx: 0, dy: 0 }
    const span = 1 - 1 / frame.zoom
    const cx = (e.clientX - r.left) / r.width - g.dx
    const cy = (e.clientY - r.top) / r.height - g.dy
    return {
      x: clamp01((cx - 1 / frame.zoom / 2) / span),
      y: clamp01((cy - 1 / frame.zoom / 2) / span),
    }
  }

  // A plain scroll belongs to the box around the pad. A pinch on a touchpad
  // arrives as a scroll with Ctrl held.
  const travel = useRef(0)
  const onWheel = useEffectEvent((e: WheelEvent) => {
    if (!e.ctrlKey && !e.metaKey) return
    e.preventDefault()
    travel.current += e.deltaY
    if (Math.abs(travel.current) < WHEEL_STEP) return
    onChange({ zoom: stepZoom(frame.zoom, travel.current < 0 ? 1 : -1) })
    travel.current = 0
  })
  useEffect(() => {
    const pad = padRef.current
    // React listens for the wheel passively, which could not stop the window zooming.
    pad?.addEventListener("wheel", onWheel, { passive: false })
    return () => pad?.removeEventListener("wheel", onWheel)
  }, [])

  const onKeyDown = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 0.2 : 0.05
    const keys: Record<string, Partial<MediaFrame>> = {
      ArrowLeft: { x: clamp01(frame.x - step) },
      ArrowRight: { x: clamp01(frame.x + step) },
      ArrowUp: { y: clamp01(frame.y - step) },
      ArrowDown: { y: clamp01(frame.y + step) },
      "+": { zoom: stepZoom(frame.zoom, 1) },
      "=": { zoom: stepZoom(frame.zoom, 1) },
      "-": { zoom: stepZoom(frame.zoom, -1) },
      "0": { zoom: 1, x: NO_FRAME.x, y: NO_FRAME.y },
    }
    const change = keys[e.key]
    if (!change) return
    e.preventDefault()
    e.stopPropagation()
    onChange(change)
  }

  return (
    <div
      ref={padRef}
      role="group"
      tabIndex={0}
      aria-label={`Framing, ${zoomLabel(frame.zoom)}. Arrow keys move, plus and minus zoom, 0 resets.`}
      title={`Drag the box to choose what shows. Hold ${MOD.trim()} and scroll to zoom.`}
      onKeyDown={onKeyDown}
      onPointerDown={(e) => {
        if (frame.zoom <= 1) return
        const r = e.currentTarget.getBoundingClientRect()
        const px = (e.clientX - r.left) / r.width
        const py = (e.clientY - r.top) / r.height
        const inside =
          px >= left / 100 &&
          px <= (left + size) / 100 &&
          py >= top / 100 &&
          py <= (top + size) / 100
        // Grabbing the box keeps the hold point under the pointer. A press
        // outside it centres the box there.
        grab.current = inside
          ? { dx: px - (left + size / 2) / 100, dy: py - (top + size / 2) / 100 }
          : { dx: 0, dy: 0 }
        e.currentTarget.setPointerCapture(e.pointerId)
        const next = at(e)
        if (next && !inside) onChange(next)
      }}
      onPointerMove={(e) => {
        if (!grab.current) return
        const next = at(e)
        if (next) onChange(next)
      }}
      onPointerUp={(e) => {
        grab.current = null
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
          e.currentTarget.releasePointerCapture(e.pointerId)
        }
      }}
      onPointerCancel={() => (grab.current = null)}
      className={cn(
        "relative shrink-0 touch-none overflow-hidden rounded-md bg-black outline-none",
        nonWide ? "h-24" : "aspect-video w-36",
        "focus-visible:ring-2 focus-visible:ring-action",
        frame.zoom > 1 && "cursor-move",
      )}
      style={padAspect ? { aspectRatio: padAspect } : undefined}
    >
      {media.kind === "image" ? (
        <img src={media.src} alt="" draggable={false} className="h-full w-full" style={look} />
      ) : (
        <video
          src={playable(media.src)}
          muted
          playsInline
          preload="metadata"
          className="h-full w-full"
          style={look}
        />
      )}
      {frame.zoom > 1 && (
        // The shade around the box dims what the room does not see.
        <div
          data-slot="frame-window"
          className="pointer-events-none absolute rounded-sm border-2 border-action shadow-[0_0_0_9999px_rgb(0_0_0/0.5)]"
          style={{ left: `${left}%`, top: `${top}%`, width: `${size}%`, height: `${size}%` }}
        />
      )}
    </div>
  )
}
