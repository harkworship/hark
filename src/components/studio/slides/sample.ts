/**
 * Reads a colour off the Slides designer's page for Pick from slide. Text and
 * plain shapes give the colour the browser drew them in, a gradient gives its
 * colour at that point, a photo gives its pixel, and anywhere else gives the
 * slide background.
 */
import { usePresentationStore } from "@/stores/presentation-store"
import type { Slide, SlideElement, SlideGradient } from "@/types/presentation"
import { colourAt } from "../gradient"
import { cssColourHex, gradientHexAt, imageHexAt, pictureHexAt } from "../dropper"

function editingSlide(): Pick<Slide, "background" | "elements"> | null {
  const s = usePresentationStore.getState()
  if (!s.draft) return null
  if (s.masterMode) return s.draft.master
  return s.draft.slides.find((x) => x.id === s.activeSlideId) ?? null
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
function itemHex(el: SlideElement, node: HTMLElement, hit: Element, x: number, y: number) {
  if (el.type === "image") {
    const img = node.querySelector("img")
    return img ? imageHexAt(img, x, y, { x: el.flipX, y: el.flipY }) : null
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

/** The page's colour under (x, y) in the window, or null off the page. */
export function sampleSlide(x: number, y: number): string | null {
  const slide = editingSlide()
  if (!slide || typeof document.elementsFromPoint !== "function") return null
  const hits = document.elementsFromPoint(x, y)
  const page = hits.find((e) => e.matches("[data-studio-canvas]"))
  if (!page) return null
  for (const hit of hits) {
    if (hit === page) break
    const node = hit.closest<HTMLElement>("[data-eid]")
    const el = node && slide.elements.find((e) => e.id === node.dataset.eid)
    if (!node || !el) continue
    const hex = itemHex(el, node, hit, x, y)
    if (hex) return hex
  }
  const bg = slide.background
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
    return pictureHexAt(pictureOf(bg.image.src), r, fit, x, y)
  }
  return null
}

let picture: { src: string; img: HTMLImageElement } | null = null

/** A background photo is CSS, so it's read through an image of its own, kept for the next look. */
function pictureOf(src: string): HTMLImageElement {
  if (picture?.src !== src) {
    const img = new Image()
    img.src = src
    picture = { src, img }
  }
  return picture.img
}
