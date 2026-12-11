/**
 * Pick from slide where the webview has no eyedropper (WebKitGTK on Linux and
 * WKWebView on macOS). The Studio on show says how to read a colour off its
 * slide, and the picker covers the window while you choose one
 * (dropper-overlay.tsx).
 */
import type { SlideGradient } from "@/types/presentation"
import { colourAt } from "./gradient"

/** Reads the colour on the slide at a point in the window, or null when there is none to read. */
export type SlideSampler = (x: number, y: number) => string | null

let sampler: SlideSampler | null = null

/** Let the picker read this Studio's slide. Returns the way to stop. */
export function setSlideSampler(fn: SlideSampler): () => void {
  sampler = fn
  return () => {
    if (sampler === fn) sampler = null
  }
}

export function canSampleSlide(): boolean {
  return sampler !== null
}

/** The slide's colour at a point in the window, or null. */
export function sampleSlideAt(x: number, y: number): string | null {
  return sampler?.(x, y) ?? null
}

const hex2 = (n: number) => Math.round(n).toString(16).padStart(2, "0")

/** `rgb()` or `rgba()` as the browser computes it, as hex. Null when it is see-through. */
export function cssColourHex(css: string): string | null {
  const m = css.match(
    /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/,
  )
  if (!m) return null
  const a = m[4] === undefined ? 1 : m[4].endsWith("%") ? parseFloat(m[4]) / 100 : Number(m[4])
  if (a === 0) return null
  return `#${hex2(+m[1])}${hex2(+m[2])}${hex2(+m[3])}`
}

/**
 * The colour of a gradient at (x, y) in a box w by h, read the way CSS draws
 * it. `circle` is the radius a circular gradient reaches.
 */
export function gradientHexAt(
  g: SlideGradient,
  x: number,
  y: number,
  w: number,
  h: number,
  circle: number,
): string {
  let t: number
  if (g.type === "radial") {
    const dx = x - ((g.cx ?? 50) / 100) * w
    const dy = y - ((g.cy ?? 50) / 100) * h
    if (g.shape === "circle") t = Math.hypot(dx, dy) / Math.max(1, circle)
    else {
      const r = (g.radius ?? 50) / 100
      t = Math.hypot(dx / Math.max(1, r * w), dy / Math.max(1, r * h))
    }
  } else {
    const a = ((g.angle ?? 0) * Math.PI) / 180
    const len = Math.abs(w * Math.sin(a)) + Math.abs(h * Math.cos(a))
    t = ((x - w / 2) * Math.sin(a) - (y - h / 2) * Math.cos(a)) / Math.max(1, len) + 0.5
  }
  return colourAt(g, t * 100)
}

/** Pixels of pictures read so far, drawn at most this wide or tall. */
const PIXEL_MAX = 1024
const pixels = new Map<string, { ctx: CanvasRenderingContext2D; k: number } | null>()

function pixelsOf(img: HTMLImageElement) {
  const src = img.currentSrc || img.src
  if (pixels.has(src)) return pixels.get(src)!
  let out: { ctx: CanvasRenderingContext2D; k: number } | null = null
  const k = Math.min(1, PIXEL_MAX / Math.max(img.naturalWidth, img.naturalHeight))
  const canvas = document.createElement("canvas")
  canvas.width = Math.max(1, Math.round(img.naturalWidth * k))
  canvas.height = Math.max(1, Math.round(img.naturalHeight * k))
  const ctx = canvas.getContext("2d", { willReadFrequently: true })
  if (ctx) {
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    try {
      ctx.getImageData(0, 0, 1, 1)
      out = { ctx, k }
    } catch {
      // A picture from another origin can't be read. Remember that too.
    }
  }
  if (pixels.size >= 6) pixels.delete(pixels.keys().next().value!)
  pixels.set(src, out)
  return out
}

/**
 * The picture's colour under (x, y) in the window, through its object-fit and
 * a flip. Null when the point misses the picture or it can't be read.
 */
export function imageHexAt(
  img: HTMLImageElement,
  x: number,
  y: number,
  flip: { x?: boolean; y?: boolean } = {},
): string | null {
  return pictureHexAt(img, img.getBoundingClientRect(), getComputedStyle(img).objectFit, x, y, flip)
}

/**
 * The colour of a picture laid into a box in the window. `fit` is an
 * object-fit value. The picture needn't be on the page.
 */
export function pictureHexAt(
  img: HTMLImageElement,
  r: DOMRect,
  fit: string,
  x: number,
  y: number,
  flip: { x?: boolean; y?: boolean } = {},
): string | null {
  if (!img.complete || img.naturalWidth === 0) return null
  const nw = img.naturalWidth
  const nh = img.naturalHeight
  let sx = r.width / nw
  let sy = r.height / nh
  if (fit === "cover" || fit === "contain") {
    sx = sy = fit === "cover" ? Math.max(sx, sy) : Math.min(sx, sy)
  } else if (fit === "none") {
    sx = sy = 1
  }
  let u = (x - r.left - (r.width - nw * sx) / 2) / sx
  let v = (y - r.top - (r.height - nh * sy) / 2) / sy
  if (flip.x) u = nw - u
  if (flip.y) v = nh - v
  if (u < 0 || v < 0 || u >= nw || v >= nh) return null
  const p = pixelsOf(img)
  if (!p) return null
  const [R, G, B, A] = p.ctx.getImageData(Math.floor(u * p.k), Math.floor(v * p.k), 1, 1).data
  return A === 0 ? null : `#${hex2(R)}${hex2(G)}${hex2(B)}`
}

/** Reads a canvas's colour under (x, y) in the window. */
export function canvasHexAt(canvas: HTMLCanvasElement, x: number, y: number): string | null {
  const r = canvas.getBoundingClientRect()
  if (x < r.left || y < r.top || x >= r.right || y >= r.bottom) return null
  const ctx = canvas.getContext("2d")
  if (!ctx) return null
  try {
    const px = Math.floor(((x - r.left) / r.width) * canvas.width)
    const py = Math.floor(((y - r.top) / r.height) * canvas.height)
    const [R, G, B, A] = ctx.getImageData(px, py, 1, 1).data
    return A === 0 ? null : `#${hex2(R)}${hex2(G)}${hex2(B)}`
  } catch {
    // A canvas that drew a picture from another origin can't be read.
    return null
  }
}
