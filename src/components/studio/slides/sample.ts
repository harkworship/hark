/**
 * Reads a colour off the Slides designer's page for Pick from slide. Text and
 * plain shapes give the colour the browser drew them in, a gradient gives its
 * colour at that point, a photo or video gives its pixel, and anywhere else
 * gives the slide background. Master items count too.
 */
import { usePresentationStore } from "@/stores/presentation-store"
import type { Slide, SlideElement, SlideGradient } from "@/types/presentation"
import { colourAt } from "../gradient"
import {
  cssColourHex,
  gradientHexAt,
  imageHexAt,
  pictureHexAt,
  videoHexAt,
  type Sample,
} from "../dropper"

type Page = Pick<Slide, "background" | "elements">

/** The slide on the page and, behind it, the master's items. */
function editingSlide(): { slide: Page; master: SlideElement[] } | null {
  const s = usePresentationStore.getState()
  if (!s.draft) return null
  const master = s.draft.master
  if (s.masterMode) return master ? { slide: master, master: [] } : null
  const slide = s.draft.slides.find((x) => x.id === s.activeSlideId)
  return slide ? { slide, master: master?.elements ?? [] } : null
}

/**
 * A shape's gradient at (x, y) in its w by h box. SVG turns a linear gradient
 * inside the unit box, so it runs a little differently from CSS on a long shape.
 */
function shapeGradientHex(g: SlideGradient, x: number, y: number, w: number, h: number) {
  if (g.type === "radial") {
    return gradientHexAt(g, x, y, w, h, (Math.min(w, h) / 2) * ((g.radius ?? 50) / 50))
  }
  const a = ((g.angle ?? 0) * Math.PI) / 180
  const t = (x / w - 0.5) * Math.sin(a) - (y / h - 0.5) * Math.cos(a) + 0.5
  return colourAt(g, t * 100)
}

/** The colour of one item under the point, or null to look at what's under it. */
function itemHex(el: SlideElement, node: HTMLElement, hit: Element, x: number, y: number): Sample {
  if (el.type === "image") {
    const img = node.querySelector("img")
    return img ? imageHexAt(img, x, y, { x: el.flipX, y: el.flipY }) : null
  }
  if (el.type === "video") {
    const video = node.querySelector("video")
    return video ? videoHexAt(video, x, y) : null
  }
  if (el.type === "text") {
    // The run under the point has the colour it was drawn in, rich text included.
    return hit !== node ? cssColourHex(getComputedStyle(hit).color) : null
  }
  // A shape: only its drawn part counts, so a click in an ellipse's corner falls through.
  if (el.type !== "shape" || !(hit instanceof SVGGeometryElement)) return null
  const style = getComputedStyle(hit)
  if (
    el.fillType === "gradient" &&
    el.fillGradient?.stops.length &&
    style.fill.startsWith("url(")
  ) {
    const r = node.getBoundingClientRect()
    return shapeGradientHex(el.fillGradient, x - r.left, y - r.top, r.width, r.height)
  }
  return cssColourHex(style.fill) ?? cssColourHex(style.stroke)
}

/**
 * Reads a rotated item as if it stood straight. The point turns back around
 * the item's centre, and the item drops its turn while it's measured. Both
 * happen inside one task, so nothing on screen moves.
 */
function straightened(
  el: SlideElement,
  node: HTMLElement,
  x: number,
  y: number,
  read: (x: number, y: number) => Sample,
): Sample {
  if (!el.rotation) return read(x, y)
  const r = node.getBoundingClientRect()
  const cx = r.left + r.width / 2
  const cy = r.top + r.height / 2
  const a = (-el.rotation * Math.PI) / 180
  const ux = cx + (x - cx) * Math.cos(a) - (y - cy) * Math.sin(a)
  const uy = cy + (x - cx) * Math.sin(a) + (y - cy) * Math.cos(a)
  const turn = node.style.transform
  node.style.transform = turn.replace(/rotate\([^)]*\)/, "rotate(0deg)")
  try {
    return read(ux, uy)
  } finally {
    node.style.transform = turn
  }
}

/**
 * Everything under (x, y), top first. Master items ignore the mouse so they
 * can't be dragged by mistake, so they take it for this one look.
 */
function hitsAt(x: number, y: number) {
  const masters = [...document.querySelectorAll<HTMLElement>("[data-master-eid]")]
  for (const m of masters) m.style.pointerEvents = "auto"
  try {
    return document.elementsFromPoint(x, y)
  } finally {
    for (const m of masters) m.style.pointerEvents = "none"
  }
}

/** The page's colour under (x, y) in the window, or null off the page. */
export function sampleSlide(x: number, y: number): Sample {
  const on = editingSlide()
  if (!on || typeof document.elementsFromPoint !== "function") return null
  const hits = hitsAt(x, y)
  const page = hits.find((e) => e.matches("[data-studio-canvas]"))
  if (!page) return null
  for (const hit of hits) {
    if (hit === page) break
    const node = hit.closest<HTMLElement>("[data-eid], [data-master-eid]")
    if (!node) continue
    const el = node.dataset.eid
      ? on.slide.elements.find((e) => e.id === node.dataset.eid)
      : on.master.find((e) => e.id === node.dataset.masterEid)
    if (!el) continue
    // An item Hark can't read stops the look, so it never gives the colour behind it.
    const hex = straightened(el, node, x, y, (ux, uy) => itemHex(el, node, hit, ux, uy))
    if (hex !== null) return hex
  }
  const bg = on.slide.background
  const r = page.getBoundingClientRect()
  if (bg.type === "solid") return bg.color
  if (bg.type === "gradient") {
    const g = bg.gradient
    if (!g?.stops.length) return bg.color
    // CSS sizes a circle to the corner farthest from its centre.
    const cx = ((g.cx ?? 50) / 100) * r.width
    const cy = ((g.cy ?? 50) / 100) * r.height
    const circle = Math.hypot(Math.max(cx, r.width - cx), Math.max(cy, r.height - cy))
    return gradientHexAt(g, x - r.left, y - r.top, r.width, r.height, circle)
  }
  if (bg.type === "image" && bg.image) {
    const fit = bg.image.fit === "stretch" ? "fill" : bg.image.fit
    return pictureHexAt(bg.image.src, r, fit, x, y)
  }
  if (bg.type === "video") {
    const video = page.querySelector<HTMLVideoElement>("[data-background-video]")
    return video && videoHexAt(video, x, y)
  }
  return null
}
