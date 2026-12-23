/** Photos with their filter already on, for a webview whose canvas has no `filter`. */
import { filterPixels, filterSteps } from "../css-filter"

/** Whether this webview's canvas can draw through a CSS filter. WebKit's can't. */
export const canvasFilters = () =>
  typeof CanvasRenderingContext2D === "undefined" || "filter" in CanvasRenderingContext2D.prototype

/** The most pixels one copy holds. A photo cropped to fill 1920 x 1080 seldom needs more. */
const MAX_PIXELS = 4_000_000

/** The most pixels held at once, 24 MB of them: a big photo for verses and one for songs. */
const KEEP_PIXELS = 6_000_000

/** A blur hides detail, so its copy is made small enough for the blur to be this many px. */
const SMALL_BLUR = 2.5

interface Copy {
  src: string
  key: string
  canvas: HTMLCanvasElement
  /** How far the canvas runs past the photo on each side, for the blur to fade into. */
  padX: number
  padY: number
}

/** The copies in use, the one drawn last at the end. */
const copies: Copy[] = []

/** Pictures from a site that won't let their pixels be read. */
const unreadable = new WeakSet<HTMLImageElement>()

/**
 * Draw `img`, which came from `src`, through a CSS filter at `at`. The copy
 * is kept, so a photo is filtered once for each size and setting, not on every
 * draw. Returns false when it can't be done, and nothing is drawn.
 */
export function drawFiltered(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  src: string,
  at: { x: number; y: number; w: number; h: number },
  filter: string,
): boolean {
  if (unreadable.has(img)) return false
  // A sharp screen has more pixels than the slide's own size.
  const density = ctx.getTransform().a
  const key = `${filter} ${Math.round(at.w * density)}x${Math.round(at.h * density)}`
  const i = copies.findIndex((c) => c.key === key && c.src === src)
  const copy = i >= 0 ? copies.splice(i, 1)[0]! : makeCopy(img, at, filter, density)
  if (!copy) return false
  copies.push({ ...copy, src, key })
  let held = copies.reduce((n, c) => n + c.canvas.width * c.canvas.height, 0)
  while (held > KEEP_PIXELS && copies.length > 1) {
    const { canvas } = copies.shift()!
    held -= canvas.width * canvas.height
    // WebKit holds on to a canvas's memory until it is made empty.
    canvas.width = canvas.height = 0
  }
  const { canvas, padX, padY } = copy
  ctx.drawImage(canvas, at.x - padX, at.y - padY, at.w + 2 * padX, at.h + 2 * padY)
  return true
}

function makeCopy(
  img: HTMLImageElement,
  at: { w: number; h: number },
  filter: string,
  density: number,
): Omit<Copy, "src" | "key"> | null {
  const steps = filterSteps(filter)
  if (!steps) return null
  const canvas = document.createElement("canvas")
  const ctx = canvas.getContext("2d", { willReadFrequently: true })
  if (!ctx) return null
  const w = at.w * density
  const h = at.h * density
  const blur = density * steps.reduce((px, s) => (s.kind === "blur" ? px + s.px : px), 0)
  const scale = Math.min(
    1,
    Math.max(img.naturalWidth / w, img.naturalHeight / h),
    Math.sqrt(MAX_PIXELS / (w * h)),
    blur > 0 ? SMALL_BLUR / blur : 1,
  )
  const photoW = Math.max(1, Math.round(w * scale))
  const photoH = Math.max(1, Math.round(h * scale))
  const pad = Math.ceil(3 * blur * scale)
  canvas.width = photoW + 2 * pad
  canvas.height = photoH + 2 * pad
  ctx.imageSmoothingQuality = "high"
  ctx.drawImage(img, pad, pad, photoW, photoH)
  let pixels: ImageData
  try {
    pixels = ctx.getImageData(0, 0, canvas.width, canvas.height)
  } catch {
    unreadable.add(img)
    return null
  }
  const sized = steps.map((s) => (s.kind === "blur" ? { ...s, px: s.px * density * scale } : s))
  filterPixels(pixels.data, canvas.width, canvas.height, sized)
  ctx.putImageData(pixels, 0, 0)
  return { canvas, padX: (pad * at.w) / photoW, padY: (pad * at.h) / photoH }
}
