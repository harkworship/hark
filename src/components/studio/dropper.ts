/**
 * Pick from slide where the webview has no eyedropper (WebKitGTK on Linux and
 * WKWebView on macOS). The Studio on show says how to read a colour off its
 * slide, and the picker covers the window while you choose one
 * (dropper-overlay.tsx).
 */
import type { SlideGradient } from "@/types/presentation"
import { colourAt } from "./gradient"

/**
 * What a look at one point found: a colour, `null` when nothing is drawn
 * there, or `false` when something is there whose colour Hark can't read,
 * such as a picture still loading or one another site won't share. A pixel
 * of a picture or video that is partly see-through comes as `#rrggbbaa`.
 */
export type Sample = string | null | false

/** A sample's colour and how much of it shows. */
export function seeThrough(s: Sample): { hex: string; alpha: number } | null | false {
  if (typeof s !== "string") return s
  return s.length === 9
    ? { hex: s.slice(0, 7), alpha: parseInt(s.slice(7), 16) / 255 }
    : { hex: s, alpha: 1 }
}

/** A sample as it shows over `below`. */
export function over(s: Sample, below: string): Sample {
  const p = seeThrough(s)
  return p && (p.alpha < 1 ? mixHex(p.hex, below, p.alpha) : p.hex)
}

/** Reads the colour on the slide at a point in the window. */
export type SlideSampler = (x: number, y: number) => Sample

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

/**
 * Whether (x, y) in the window shows the slide itself, not a popover, a panel
 * or the island over it. Studios mark their slide with `data-pick-stage`.
 */
export function onSlideAt(x: number, y: number): boolean {
  if (typeof document.elementsFromPoint !== "function") return true
  const top = document.elementsFromPoint(x, y).find((e) => !e.closest("[data-dropper]"))
  return !!top?.closest("[data-pick-stage]")
}

/** The slide's colour at a point in the window. */
export function sampleSlideAt(x: number, y: number): Sample {
  return sampler ? sampler(x, y) : null
}

/** One pixel as a canvas gives it. */
type Rgba = [number, number, number, number]

const hex2 = (n: number) => Math.round(n).toString(16).padStart(2, "0")

/** `rgb()` or `rgba()` as the browser computes it, as hex. Null when it is see-through. */
export function cssColourHex(css: string): string | null {
  return cssColour(css)?.hex ?? null
}

/** A computed CSS colour and how opaque it is, or null when it's fully clear. */
export function cssColour(css: string): { hex: string; alpha: number } | null {
  const m = css.match(
    /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)/,
  )
  if (!m) return null
  const a = m[4] === undefined ? 1 : m[4].endsWith("%") ? parseFloat(m[4]) / 100 : Number(m[4])
  if (a === 0) return null
  return { hex: `#${hex2(+m[1]!)}${hex2(+m[2]!)}${hex2(+m[3]!)}`, alpha: a }
}

/** `top` laid over `below` at opacity `a`, as the screen shows it. */
export function mixHex(top: string, below: string, a: number): string {
  const mix = (i: number) =>
    parseInt(top.slice(1 + i * 2, 3 + i * 2), 16) * a +
    parseInt(below.slice(1 + i * 2, 3 + i * 2), 16) * (1 - a)
  return `#${hex2(mix(0))}${hex2(mix(1))}${hex2(mix(2))}`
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

type Box = { left: number; top: number; width: number; height: number }
type Flip = { x?: boolean; y?: boolean }

/** One side of a computed object-position, as a share of the free space or in px. */
function along(token: string | undefined, free: number) {
  if (!token) return free / 2
  return token.endsWith("%") ? (parseFloat(token) / 100) * free : parseFloat(token) || 0
}

/**
 * Where (x, y) in the window lands on a picture nw by nh that CSS laid into box
 * r with object-fit and object-position. Null when the point misses it.
 */
export function fitPoint(
  nw: number,
  nh: number,
  r: Box,
  fit: string,
  position: string,
  x: number,
  y: number,
  flip: Flip = {},
): { u: number; v: number } | null {
  if (!nw || !nh) return null
  let sx = r.width / nw
  let sy = r.height / nh
  if (fit === "cover") sx = sy = Math.max(sx, sy)
  else if (fit === "contain") sx = sy = Math.min(sx, sy)
  else if (fit === "scale-down") sx = sy = Math.min(1, sx, sy)
  else if (fit === "none") sx = sy = 1
  const [px, py] = position.trim().split(/\s+/)
  let u = (x - r.left - along(px, r.width - nw * sx)) / sx
  let v = (y - r.top - along(py, r.height - nh * sy)) / sy
  if (flip.x) u = nw - u
  if (flip.y) v = nh - v
  if (u < 0 || v < 0 || u >= nw || v >= nh) return null
  return { u, v }
}

let dot: CanvasRenderingContext2D | null = null

/**
 * A CSS filter of brightness and contrast, as a sum on one pixel's red, green
 * and blue (0 to 255). Null when the filter has anything else in it. For a
 * webview whose canvas has no `filter`, so a picture made brighter still
 * reads as it shows.
 */
export function filterByHand(filter: string): ((c: number) => number) | null {
  const steps: ((c: number) => number)[] = []
  const rest = filter.replace(/(brightness|contrast)\(\s*([\d.]+)(%?)\s*\)/g, (_, fn, n, pc) => {
    const k = Number(n) / (pc ? 100 : 1)
    steps.push(fn === "brightness" ? (c) => c * k : (c) => (c - 127.5) * k + 127.5)
    return ""
  })
  if (rest.trim() && rest.trim() !== "none") return null
  return (c) =>
    Math.min(
      255,
      Math.max(
        0,
        steps.reduce((v, step) => step(v), c),
      ),
    )
}

/**
 * The colour of one pixel of a picture or video frame, through the filters
 * that change each pixel on its own (brightness, contrast and the like). A
 * blur is left out, because one pixel can't show it.
 */
function dotHex(source: CanvasImageSource, u: number, v: number, filter = "none"): Sample {
  if (!dot) {
    const c = document.createElement("canvas")
    c.width = c.height = 1
    dot = c.getContext("2d", { willReadFrequently: true })
    if (!dot) return false
    dot.imageSmoothingEnabled = false
  }
  dot.clearRect(0, 0, 1, 1)
  const wanted = filter.replace(/(blur|drop-shadow)\([^)]*\)/g, "").trim() || "none"
  // Some webviews' canvases have no filter, and setting one does nothing there.
  const own = "filter" in dot
  const hand = own || wanted === "none" ? (c: number) => c : filterByHand(wanted)
  // A filter Hark can't work out by hand would give the wrong colour.
  if (!hand) return false
  if (own) dot.filter = wanted
  try {
    dot.drawImage(source, Math.floor(u), Math.floor(v), 1, 1, 0, 0, 1, 1)
    const [R, G, B, A] = dot.getImageData(0, 0, 1, 1).data as unknown as Rgba
    if (A === 0) return null
    return `#${hex2(hand(R))}${hex2(hand(G))}${hex2(hand(B))}${A === 255 ? "" : hex2(A)}`
  } catch {
    // A picture another origin sent without leave to read it.
    return false
  }
}

/**
 * Pictures are read through copies of their own. The one on the page came from
 * asset: without asking for leave to be read, so WebKit won't hand over its
 * pixels. A copy that asks with crossOrigin gets them.
 */
const copies = new Map<string, HTMLImageElement>()

function copyOf(src: string): HTMLImageElement | null {
  let img = copies.get(src)
  if (!img) {
    img = new Image()
    img.crossOrigin = "anonymous"
    img.src = src
    if (copies.size >= 6) copies.delete(copies.keys().next().value!)
    copies.set(src, img)
  }
  // Still loading: the loupe asks again on the next move.
  return img.complete && img.naturalWidth > 0 ? img : null
}

/** The picture's colour under (x, y) in the window, through its object-fit, object-position, filters and a flip. */
export function imageHexAt(img: HTMLImageElement, x: number, y: number, flip: Flip = {}): Sample {
  const css = getComputedStyle(img)
  const src = img.currentSrc || img.src
  return pictureHexAt(src, img.getBoundingClientRect(), css.objectFit, x, y, {
    flip,
    position: css.objectPosition,
    filter: css.filter,
  })
}

/** The colour of a picture laid into a box in the window. `fit` is an object-fit value. */
export function pictureHexAt(
  src: string,
  r: Box,
  fit: string,
  x: number,
  y: number,
  { flip = {}, position = "", filter }: { flip?: Flip; position?: string; filter?: string } = {},
): Sample {
  const img = src ? copyOf(src) : null
  if (!img) return false
  const p = fitPoint(img.naturalWidth, img.naturalHeight, r, fit, position, x, y, flip)
  return p && dotHex(img, p.u, p.v, filter)
}

/**
 * Copies of the videos being read, the one read last at the end. Two cover a
 * see-through video over a video background, without one reader throwing
 * away the other's copy on every look.
 */
const clips: { src: string; video: HTMLVideoElement }[] = []
const MAX_CLIPS = 2

function copyOfVideo(src: string): HTMLVideoElement {
  const i = clips.findIndex((c) => c.src === src)
  if (i >= 0) {
    const [c] = clips.splice(i, 1)
    clips.push(c!)
    return c!.video
  }
  while (clips.length >= MAX_CLIPS) drop(clips.shift()!.video)
  const video = document.createElement("video")
  video.crossOrigin = "anonymous"
  video.muted = true
  video.loop = true
  video.preload = "auto"
  video.setAttribute("aria-hidden", "true")
  video.style.cssText =
    "position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none"
  video.src = src
  document.body.appendChild(video)
  clips.push({ src, video })
  return video
}

/** Stops a copy so it lets go of its decoder. */
function drop(video: HTMLVideoElement) {
  video.removeAttribute("src")
  video.load()
  video.remove()
}

/**
 * The video's colour under (x, y) in the window. It reads a copy that asks
 * for leave to be read, as photos do. The copy plays along with the clip on
 * show and jumps to it when they drift apart, so a moving clip reads within
 * a frame or so. A video still seeking has no frame to give, so it isn't
 * sent after the clip on every look.
 *
 * The copy sits in the page as one invisible pixel. WebKitGTK never plays a
 * video outside the page and draws it as clear, and it also draws one hidden
 * with visibility or display, or placed off screen, as clear.
 */
export function videoHexAt(shown: HTMLVideoElement, x: number, y: number, flip: Flip = {}): Sample {
  const src = shown.currentSrc || shown.src
  if (!src) return null
  const v = copyOfVideo(src)
  v.playbackRate = shown.playbackRate
  if (shown.paused !== v.paused) {
    if (shown.paused) v.pause()
    else void v.play().catch(() => {})
  }
  const drift = Math.abs(v.currentTime - shown.currentTime)
  if (!v.seeking && drift > (shown.paused ? 0.04 : 0.3)) v.currentTime = shown.currentTime
  // HAVE_CURRENT_DATA: a frame is there to draw.
  if (v.readyState < 2) return false
  const css = getComputedStyle(shown)
  const r = shown.getBoundingClientRect()
  const p = fitPoint(v.videoWidth, v.videoHeight, r, css.objectFit, css.objectPosition, x, y, flip)
  return p && dotHex(v, p.u, p.v, css.filter)
}

/** Lets go of the copies Pick from slide read through, once picking ends. */
export function stopReading() {
  stopReadingVideo()
  copies.clear()
}

/** Lets go of the video copies, so they stop holding decoders. */
export function stopReadingVideo() {
  for (const c of clips.splice(0)) drop(c.video)
}

/**
 * Reads a canvas's colour under (x, y) in the window. Where the canvas is
 * see-through, `under` gives what shows beneath it, and the two are mixed.
 */
export function canvasHexAt(
  canvas: HTMLCanvasElement,
  x: number,
  y: number,
  under?: () => Sample,
): Sample {
  const r = canvas.getBoundingClientRect()
  if (x < r.left || y < r.top || x >= r.right || y >= r.bottom) return null
  const ctx = canvas.getContext("2d")
  if (!ctx) return false
  let px: Uint8ClampedArray
  try {
    const cx = Math.floor(((x - r.left) / r.width) * canvas.width)
    const cy = Math.floor(((y - r.top) / r.height) * canvas.height)
    px = ctx.getImageData(cx, cy, 1, 1).data
  } catch {
    // A canvas that drew a picture from another origin can't be read.
    return false
  }
  const [R, G, B, A] = px as unknown as Rgba
  const below = A < 255 && under ? under() : null
  // What shows through can't be read, so neither can the mix.
  if (below === false) return false
  const top = `#${hex2(R)}${hex2(G)}${hex2(B)}`
  if (!below) return A === 0 ? null : top
  return mixHex(top, below, A / 255)
}
