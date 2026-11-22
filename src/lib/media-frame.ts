import { objectFitOf, type MediaFrame, type MediaItem } from "@/types/media"

export const MIN_ZOOM = 1
export const MAX_ZOOM = 4

export const NO_FRAME: MediaFrame = {
  zoom: 1,
  x: 0.5,
  y: 0.5,
  flip: false,
  brightness: 0,
  contrast: 0,
}

const clamp = (n: unknown, lo: number, hi: number, fallback: number) =>
  typeof n === "number" && Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback

/** The item's framing with every value in range. A bad saved value falls back to none. */
export function frameOf(media: Pick<MediaItem, "frame">): MediaFrame {
  const f = media.frame
  if (!f) return NO_FRAME
  return {
    zoom: clamp(f.zoom, MIN_ZOOM, MAX_ZOOM, 1),
    x: clamp(f.x, 0, 1, 0.5),
    y: clamp(f.y, 0, 1, 0.5),
    flip: f.flip === true,
    brightness: clamp(f.brightness, -100, 100, 0),
    contrast: clamp(f.contrast, -100, 100, 0),
  }
}

export function isFramed(media: Pick<MediaItem, "frame">): boolean {
  const f = frameOf(media)
  return (Object.keys(NO_FRAME) as (keyof MediaFrame)[]).some((k) => f[k] !== NO_FRAME[k])
}

export interface MediaStyle {
  objectFit: "cover" | "contain" | "fill"
  objectPosition: string
  transform: string
  filter: string
}

/**
 * The style that fits and frames an image or video filling its box. The box
 * must clip. A zoom keeps the point at x, y where it is, so x 0 shows the left
 * edge, and the mirror turns the picture about its middle first. Every key is
 * set, so assigning it to an element's style clears an earlier frame.
 */
export function mediaStyle(media: Pick<MediaItem, "fit" | "frame">): MediaStyle {
  const f = frameOf(media)
  const parts: string[] = []
  if (f.zoom !== 1) {
    // Scaling about the middle, then moving by (p - 0.5)(1 - zoom) of the box,
    // is the same as scaling about p.
    const tx = round((f.x - 0.5) * (1 - f.zoom) * 100)
    const ty = round((f.y - 0.5) * (1 - f.zoom) * 100)
    if (tx || ty) parts.push(`translate(${tx}%, ${ty}%)`)
    parts.push(`scale(${round(f.zoom)})`)
  }
  if (f.flip) parts.push("scaleX(-1)")
  const filter: string[] = []
  if (f.brightness) filter.push(`brightness(${round(1 + f.brightness / 100)})`)
  if (f.contrast) filter.push(`contrast(${round(1 + f.contrast / 100)})`)
  return {
    objectFit: objectFitOf(media.fit),
    // The mirror comes after layout, so a mirrored picture sits from the other side.
    objectPosition: `${round((f.flip ? 1 - f.x : f.x) * 100)}% ${round(f.y * 100)}%`,
    transform: parts.length ? parts.join(" ") : "none",
    filter: filter.length ? filter.join(" ") : "none",
  }
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000
}

/** The next zoom stop up (1) or down (-1), in quarter steps. */
export function stepZoom(zoom: number, dir: 1 | -1): number {
  const next =
    dir > 0 ? Math.floor(zoom * 4 + 1e-6) / 4 + 0.25 : Math.ceil(zoom * 4 - 1e-6) / 4 - 0.25
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next))
}

/** A zoom as the percentage the controls show, such as "150%". */
export function zoomLabel(zoom: number): string {
  return `${Math.round(zoom * 100)}%`
}
