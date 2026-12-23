/**
 * Reads a colour off the Slides designer's page for Pick from slide. Text and
 * plain shapes give the colour the browser drew them in, a gradient gives its
 * colour at that point, a photo or video gives its pixel, and anywhere else
 * gives the slide background. Master items, a text box being typed in and a
 * template on trial count too, and a see-through item is mixed with what's
 * behind it.
 */
import { usePresentationStore } from "@/stores/presentation-store"
import { flattenForDisplay } from "@/lib/flatten-slide"
import { mediaUrl } from "@/lib/media-ref"
import type { Slide, SlideElement, SlideGradient } from "@/types/presentation"
import { colourAt } from "../gradient"
import {
  cssColour,
  gradientHexAt,
  imageHexAt,
  mixHex,
  over,
  pictureHexAt,
  seeThrough,
  videoHexAt,
  type Sample,
} from "../dropper"
import { studioUi } from "./studio-ui"

type Page = Pick<Slide, "background" | "elements">

/** The slide on the page and, behind it, the master's items. A template on trial is the page. */
function editingSlide(): { slide: Page; master: SlideElement[]; trial: boolean } | null {
  const s = usePresentationStore.getState()
  if (!s.draft) return null
  const master = s.draft.master
  if (s.masterMode) return master ? { slide: master, master: [], trial: false } : null
  // The canvas shows a trial only with a master to merge, so this matches it.
  const trial = studioUi.get().templatePreview
  if (trial && master && trial.slideId === s.activeSlideId) {
    const shown = flattenForDisplay({ id: trial.slideId, ...trial.content }, master)
    return { slide: shown, master: [], trial: true }
  }
  const slide = s.draft.slides.find((x) => x.id === s.activeSlideId)
  return slide ? { slide, master: master?.elements ?? [], trial: false } : null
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

/** A colour and how much of it shows; null to look at what's under it, false when unreadable. */
type Paint = { hex: string; alpha: number } | null | false

/** The colour of one item under the point. */
function itemPaint(el: SlideElement, node: HTMLElement, hit: Element, x: number, y: number): Paint {
  // A picture counts only where it's hit itself, not in the corners its frame clips off.
  if (el.type === "image") {
    const img = node.querySelector("img")
    return img && hit === img
      ? seeThrough(imageHexAt(img, x, y, { x: el.flipX, y: el.flipY }))
      : null
  }
  if (el.type === "video") {
    const video = node.querySelector("video")
    return video && hit === video ? seeThrough(videoHexAt(video, x, y)) : null
  }
  if (el.type === "text") return wordsAt(hit, x, y)
  // A shape: only its drawn part counts, so a click in an ellipse's corner falls through.
  if (el.type !== "shape" || !(hit instanceof SVGGeometryElement)) return null
  const style = getComputedStyle(hit)
  // A line is all border, and a shape's border is drawn over its fill.
  if (el.shape === "line" || onStroke(hit, x, y)) {
    const stroke = cssColour(style.stroke)
    if (stroke || el.shape === "line") return stroke
  }
  if (
    el.fillType === "gradient" &&
    el.fillGradient?.stops?.length &&
    style.fill.startsWith("url(")
  ) {
    const r = node.getBoundingClientRect()
    return seeThrough(shapeGradientHex(el.fillGradient, x - r.left, y - r.top, r.width, r.height))
  }
  return cssColour(style.fill) ?? cssColour(style.stroke)
}

/**
 * The colour of the words drawn at (x, y), rich text included, or null where
 * the box is empty, such as above a short line in a tall box.
 */
function wordsAt(hit: Element, x: number, y: number): Paint {
  const walk = document.createTreeWalker(hit, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  for (let t = walk.nextNode(); t; t = walk.nextNode()) {
    if (!t.textContent?.trim() || !t.parentElement) continue
    range.selectNodeContents(t)
    for (const r of range.getClientRects()) {
      if (x >= r.left && x < r.right && y >= r.top && y < r.bottom) {
        return cssColour(getComputedStyle(t.parentElement).color)
      }
    }
  }
  return null
}

/** Whether (x, y) in the window lands on the border the shape draws. */
function onStroke(shape: SVGGeometryElement, x: number, y: number): boolean {
  try {
    const screen = shape.getScreenCTM()
    if (!screen || typeof shape.isPointInStroke !== "function") return false
    const m = screen.inverse()
    return shape.isPointInStroke({ x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f })
  } catch {
    return false
  }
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
  read: (x: number, y: number) => Paint,
): Paint {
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
 * Everything under (x, y), top first. Master items and a template on trial
 * ignore the mouse so they can't be dragged by mistake, so they take it for
 * this one look.
 */
function hitsAt(x: number, y: number) {
  const layers = [
    ...document.querySelectorAll<HTMLElement>("[data-master-eid], [data-template-trial]"),
  ]
  for (const m of layers) m.style.pointerEvents = "auto"
  try {
    return document.elementsFromPoint(x, y)
  } finally {
    for (const m of layers) m.style.pointerEvents = "none"
  }
}

/** The item a hit belongs to, and the box that draws it. */
function itemOf(
  hit: Element,
  on: NonNullable<ReturnType<typeof editingSlide>>,
): { el: SlideElement; node: HTMLElement } | null {
  if (on.trial) {
    const node = hit.closest<HTMLElement>("[data-view-eid]")
    const el = node && on.slide.elements.find((e) => e.id === node.dataset.viewEid)
    return el ? { el, node } : null
  }
  // A text box being typed in draws in an editor; the box itself is hidden.
  const node = hit.closest<HTMLElement>("[data-eid], [data-master-eid], [data-studio-text-editor]")
  if (!node) return null
  const id = node.dataset.eid ?? node.dataset.masterEid ?? studioUi.get().editingTextId
  const el = node.dataset.masterEid
    ? on.master.find((e) => e.id === id)
    : on.slide.elements.find((e) => e.id === id)
  return el ? { el, node } : null
}

/** The page's colour under (x, y) in the window, or null off the page. */
export function sampleSlide(x: number, y: number): Sample {
  const on = editingSlide()
  if (!on || typeof document.elementsFromPoint !== "function") return null
  const hits = hitsAt(x, y)
  const page = hits.find((e) => e.matches("[data-studio-canvas]"))
  if (!page) return null
  // A template on trial covers the slide, so only what it draws counts.
  const trial = on.trial ? page.querySelector("[data-template-trial]") : null
  const above = hits.slice(0, hits.indexOf(page)).filter((hit) => !on.trial || trial?.contains(hit))
  const read = new Set<HTMLElement>()

  const from = (start: number): Sample => {
    for (let i = start; i < above.length; i++) {
      const item = itemOf(above[i]!, on)
      if (!item || read.has(item.node)) continue
      const { el, node } = item
      const paint = straightened(el, node, x, y, (ux, uy) => itemPaint(el, node, above[i]!, ux, uy))
      // An item Hark can't read stops the look, so it never gives the colour behind it.
      if (paint === false) return false
      if (paint === null) continue
      read.add(node)
      // The editor draws a box being typed in at full strength.
      const strength = node.matches("[data-studio-text-editor]") ? 1 : (el.opacity ?? 1)
      const alpha = paint.alpha * strength
      if (alpha >= 1) return paint.hex
      const below = from(i + 1)
      if (below === false) return false
      return below ? mixHex(paint.hex, below, alpha) : paint.hex
    }
    return backgroundHex(on.slide.background, trial ?? page, x, y)
  }
  return from(0)
}

/**
 * The screens show black behind the background, where it's see-through and
 * around a photo or video that doesn't fill the page.
 */
const onBlack = (s: Sample): Sample => over(s, "#000000") ?? "#000000"

/** The slide background under (x, y). An imported deck's colour can be see-through. */
function backgroundHex(bg: Page["background"], page: Element, x: number, y: number): Sample {
  const r = page.getBoundingClientRect()
  if (bg.type === "solid") return onBlack(bg.color)
  if (bg.type === "gradient") {
    const g = bg.gradient
    if (!g?.stops?.length) return onBlack(bg.color)
    // CSS sizes a circle to the corner farthest from its centre.
    const cx = ((g.cx ?? 50) / 100) * r.width
    const cy = ((g.cy ?? 50) / 100) * r.height
    const circle = Math.hypot(Math.max(cx, r.width - cx), Math.max(cy, r.height - cy))
    return onBlack(gradientHexAt(g, x - r.left, y - r.top, r.width, r.height, circle))
  }
  if (bg.type === "image" && bg.image) {
    const fit = bg.image.fit === "stretch" ? "fill" : bg.image.fit
    // An imported deck names its photo by a path inside its media folder.
    return onBlack(pictureHexAt(mediaUrl(bg.image.src), r, fit, x, y))
  }
  if (bg.type === "video") {
    const video = page.querySelector<HTMLVideoElement>("[data-background-video]")
    return video && onBlack(videoHexAt(video, x, y))
  }
  return null
}
