/**
 * The limits on a photo crop. The Studio's crop tool and the deck loader both
 * use these, so a crop that can be made can also be opened again.
 */
import type { ImageCrop } from "@/types/presentation"

/** The smallest crop, in design pixels of the whole picture, each way. */
export const MIN_CROP_PX = 16

interface Rect {
  x: number
  y: number
  w: number
  h: number
}

/** Keep a crop rectangle inside the picture and at least `min` pixels each way. */
export function clampCropRect(r: Rect, full: Rect, min = MIN_CROP_PX): Rect {
  const w = Math.min(full.w, Math.max(min, r.w))
  const h = Math.min(full.h, Math.max(min, r.h))
  const x = Math.min(full.w - w, Math.max(0, r.x))
  const y = Math.min(full.h - h, Math.max(0, r.y))
  return { x, y, w, h }
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v)

/**
 * Bring a saved crop inside the same limits the crop tool keeps. `box` is the
 * element's size on the page, which is the crop's size in design pixels.
 * Returns null when the crop can't describe any picture at all.
 */
export function limitCrop(crop: ImageCrop, box: { w: number; h: number }): ImageCrop | null {
  const { x, y, w, h } = crop
  if (![x, y, w, h].every(finite) || !(w > 0 && h > 0) || !(box.w > 0 && box.h > 0)) return null
  // The whole picture in design pixels, as the crop tool lays it out.
  const full = { x: 0, y: 0, w: box.w / w, h: box.h / h }
  // The crop is as big as the element, which may be resized below the tool's minimum.
  const min = Math.min(MIN_CROP_PX, box.w, box.h)
  const r = clampCropRect({ x: x * full.w, y: y * full.h, w: box.w, h: box.h }, full, min)
  const next = { x: r.x / full.w, y: r.y / full.h, w: r.w / full.w, h: r.h / full.h }
  const same = (a: number, b: number) => Math.abs(a - b) < 1e-9
  // An unchanged crop comes back as it was, without rounding drift.
  return same(next.x, x) && same(next.y, y) && same(next.w, w) && same(next.h, h) ? crop : next
}
