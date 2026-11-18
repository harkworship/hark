import type {
  Presentation,
  Slide,
  SlideBackground,
  SlideElement,
  SlideMaster,
  ImageElement,
} from "@/types/presentation"
import { PRESENTATION_VERSION } from "@/types/presentation"

function num(v: unknown, fallback: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v))
}

function blankBackground(): SlideBackground {
  return { type: "solid", color: "#000000" }
}

function migrateImage(el: ImageElement): ImageElement {
  const next = { ...el }
  // A crop must stay inside the picture and keep some area, or the photo vanishes.
  if (next.crop) {
    const x = clamp01(num(next.crop.x, 0))
    const y = clamp01(num(next.crop.y, 0))
    const w = Math.min(1 - x, Math.max(0.01, num(next.crop.w, 1)))
    const h = Math.min(1 - y, Math.max(0.01, num(next.crop.h, 1)))
    next.crop = w >= 0.01 && h >= 0.01 ? { x, y, w, h } : null
  }
  if (!next.fit) next.fit = "contain"
  return next
}

/**
 * Bring one saved element up to date. Older builds could leave rotation,
 * opacity or stacking unset, and the Studio relies on all three being numbers.
 */
export function migrateElement(el: SlideElement, index: number): SlideElement {
  const base = {
    ...el,
    x: num(el.x, 0),
    y: num(el.y, 0),
    w: Math.max(1, num(el.w, 100)),
    h: Math.max(1, num(el.h, 100)),
    rotation: num(el.rotation, 0),
    opacity: clamp01(num(el.opacity, 1)),
    zIndex: num(el.zIndex, index + 1),
  } as SlideElement
  if (typeof base.locked !== "boolean") delete base.locked
  if (typeof base.hidden !== "boolean") delete base.hidden
  return base.type === "image" ? migrateImage(base) : base
}

function migrateElements(elements: unknown): SlideElement[] {
  if (!Array.isArray(elements)) return []
  return (elements as SlideElement[])
    .filter((e) => e && typeof e === "object" && typeof e.id === "string")
    .map(migrateElement)
}

function migrateSlide(s: Slide): Slide {
  const slide: Slide = {
    ...s,
    background: s.background ?? blankBackground(),
    elements: migrateElements(s.elements),
  }
  if (typeof slide.hidden !== "boolean") delete slide.hidden
  return slide
}

function migrateMaster(m: SlideMaster | undefined, fallback: () => SlideMaster): SlideMaster {
  if (!m) return fallback()
  return {
    ...m,
    background: m.background ?? blankBackground(),
    elements: migrateElements(m.elements),
    textDefaults: m.textDefaults ?? {},
    shapeDefaults: m.shapeDefaults ?? {},
  }
}

/**
 * Upgrade a deck saved by an older version of the app. Safe to run on a deck
 * that is already current, so hydration runs it on every load.
 */
export function migratePresentation(
  p: Presentation,
  defaultMaster: () => SlideMaster,
): Presentation {
  const slides = Array.isArray(p.slides) ? p.slides.map(migrateSlide) : []
  return {
    ...p,
    title: typeof p.title === "string" ? p.title : "Untitled",
    master: migrateMaster(p.master, defaultMaster),
    slides,
    version: PRESENTATION_VERSION,
  }
}

/** Slides that should reach the service and the output. Hidden slides stay in the deck only. */
export function visibleSlides(slides: Slide[]): Slide[] {
  const shown = slides.filter((s) => !s.hidden)
  // A deck with every slide hidden would vanish from the service. Send all of them instead.
  return shown.length > 0 ? shown : slides
}
