/**
 * Crop math. A crop is the visible part of a photo as fractions of the whole
 * picture. While cropping, the whole picture is laid out as a "full box" in
 * design pixels, and the crop rectangle is edited inside it in pixels too.
 */
import type { ImageCrop } from "@/types/presentation"
import { clampCropRect, MIN_CROP_PX } from "@/lib/image-crop"
import { HANDLE_DIR, resizeBox, type Box, type Handle } from "./geometry"

export const FULL_CROP: ImageCrop = { x: 0, y: 0, w: 1, h: 1 }

export type CropRatio = "free" | "16:9" | "1:1" | "4:5"

export const CROP_RATIOS: { id: CropRatio; label: string; value: number | null }[] = [
  { id: "free", label: "Free", value: null },
  { id: "16:9", label: "16:9", value: 16 / 9 },
  { id: "1:1", label: "1:1", value: 1 },
  { id: "4:5", label: "4:5", value: 4 / 5 },
]

/** Where the whole uncropped picture sits, given the element box and its crop. */
export function fullBox(el: Box, crop: ImageCrop | null | undefined): Box {
  const c = crop ?? FULL_CROP
  const w = el.w / c.w
  const h = el.h / c.h
  return { x: el.x - c.x * w, y: el.y - c.y * h, w, h }
}

/** The crop rectangle in pixels relative to the full box's top left. */
export function cropRect(full: Box, crop: ImageCrop | null | undefined): Box {
  const c = crop ?? FULL_CROP
  return { x: c.x * full.w, y: c.y * full.h, w: c.w * full.w, h: c.h * full.h }
}

/** Keep a crop rectangle inside the picture and at least 16 pixels each way. */
export const clampRect = clampCropRect

/** Move the crop rectangle by a pixel delta, staying inside the picture. */
export function moveRect(r: Box, dx: number, dy: number, full: Box): Box {
  return clampRect({ ...r, x: r.x + dx, y: r.y + dy }, full)
}

/** Drag one crop handle. With a ratio the rectangle keeps that shape. */
export function resizeRect(
  r: Box,
  handle: Handle,
  dx: number,
  dy: number,
  full: Box,
  ratio: number | null,
): Box {
  let next: Box
  if (ratio) {
    // Start from the rectangle reshaped to the ratio, then resize with the aspect locked.
    const shaped = fitRatio(r, ratio, full)
    next = resizeBox(shaped, handle, dx, dy, { keepAspect: true, min: MIN_CROP_PX })
    if (
      next.x < 0 ||
      next.y < 0 ||
      next.x + next.w > full.w + 0.5 ||
      next.y + next.h > full.h + 0.5
    ) {
      return largestFromAnchor(shaped, handle, next.w, full, ratio)
    }
    return next
  }
  next = resizeBox(r, handle, dx, dy, { min: MIN_CROP_PX })
  // Pin the edges that hit the picture border instead of sliding the rectangle.
  const x1 = Math.max(0, next.x)
  const y1 = Math.max(0, next.y)
  const x2 = Math.min(full.w, next.x + next.w)
  const y2 = Math.min(full.h, next.y + next.h)
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 }
}

/**
 * A ratio drag that ran past the picture: the largest rectangle of that ratio,
 * no wider than `w`, that grows from the same anchor as the drag and still
 * fits. The anchor is the corner or edge middle opposite the handle.
 */
function largestFromAnchor(r: Box, handle: Handle, w: number, full: Box, ratio: number): Box {
  const [sx, sy] = HANDLE_DIR[handle]
  const ax = sx > 0 ? r.x : sx < 0 ? r.x + r.w : r.x + r.w / 2
  const ay = sy > 0 ? r.y : sy < 0 ? r.y + r.h : r.y + r.h / 2
  const room = (a: number, size: number, dir: number) =>
    dir > 0 ? size - a : dir < 0 ? a : 2 * Math.min(a, size - a)
  const fitW = Math.min(w, room(ax, full.w, sx), room(ay, full.h, sy) * ratio)
  const fitH = fitW / ratio
  const from = (a: number, size: number, dir: number) =>
    dir > 0 ? a : dir < 0 ? a - size : a - size / 2
  return { x: from(ax, fitW, sx), y: from(ay, fitH, sy), w: fitW, h: fitH }
}

/**
 * The largest rectangle of the given width to height ratio that fits in the
 * picture, centred on the current rectangle.
 */
export function fitRatio(r: Box, ratio: number, full: Box): Box {
  let w = r.w
  let h = w / ratio
  if (h > r.h) {
    h = r.h
    w = h * ratio
  }
  // Grow to fill as much of the old rectangle's area as the picture allows.
  const scale = Math.min(full.w / w, full.h / h, Math.max(r.w / w, r.h / h))
  w *= scale
  h *= scale
  const cx = r.x + r.w / 2
  const cy = r.y + r.h / 2
  return clampRect({ x: cx - w / 2, y: cy - h / 2, w, h }, full)
}

/**
 * Commit a crop: the element box becomes the crop rectangle on the page and
 * the crop is stored as fractions. The picture doesn't move or change scale.
 */
export function applyCrop(
  full: Box,
  rect: Box,
  el?: Box & { rotation?: number },
): { box: Box; crop: ImageCrop } {
  const crop: ImageCrop = {
    x: rect.x / full.w,
    y: rect.y / full.h,
    w: rect.w / full.w,
    h: rect.h / full.h,
  }
  const near = (v: number, t: number) => Math.abs(v - t) < 1e-4
  const isFull = near(crop.x, 0) && near(crop.y, 0) && near(crop.w, 1) && near(crop.h, 1)
  let box: Box = { x: full.x + rect.x, y: full.y + rect.y, w: rect.w, h: rect.h }
  const deg = el?.rotation ?? 0
  if (el && deg) {
    // A rotated photo turns around its own centre, so carry the new centre
    // through that rotation to keep the picture still on the page.
    const cx0 = el.x + el.w / 2
    const cy0 = el.y + el.h / 2
    const lx = box.x + box.w / 2 - cx0
    const ly = box.y + box.h / 2 - cy0
    const r = (deg * Math.PI) / 180
    const cx = cx0 + lx * Math.cos(r) - ly * Math.sin(r)
    const cy = cy0 + lx * Math.sin(r) + ly * Math.cos(r)
    box = { x: cx - box.w / 2, y: cy - box.h / 2, w: box.w, h: box.h }
  }
  return { box, crop: isFull ? FULL_CROP : crop }
}

/**
 * The full box and crop rectangle to start a crop from. A photo that was never
 * cropped shows with its fit, so the boxes follow what is on screen: a
 * contained photo starts as its visible picture, and a covered one starts
 * with the hidden overflow outside the rectangle.
 */
export function startCropBoxes(
  el: Box & {
    fit: "cover" | "contain" | "stretch"
    natural?: { w: number; h: number }
    crop?: ImageCrop | null
  },
): { full: Box; rect: Box } {
  const n = el.natural
  if (el.crop || !n || !(n.w > 0 && n.h > 0) || el.fit === "stretch") {
    const full = fullBox(el, el.crop)
    return { full, rect: cropRect(full, el.crop) }
  }
  const ratio = n.w / n.h
  const cover = el.fit === "cover"
  let w = el.w
  let h = w / ratio
  if (cover ? h < el.h : h > el.h) {
    h = el.h
    w = h * ratio
  }
  const full = { x: el.x + (el.w - w) / 2, y: el.y + (el.h - h) / 2, w, h }
  if (!cover) return { full, rect: { x: 0, y: 0, w, h } }
  return { full, rect: { x: el.x - full.x, y: el.y - full.y, w: el.w, h: el.h } }
}
