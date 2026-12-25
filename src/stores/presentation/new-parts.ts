/** New decks, slides and elements, as the editor adds them. */
import type {
  Presentation,
  Slide,
  SlideMaster,
  SlideElement,
  TextElement,
  ImageElement,
  VideoElement,
} from "@/types"
import { SLIDE_W, SLIDE_H } from "@/types/presentation"

export function uid(): string {
  return crypto.randomUUID()
}

export function defaultMaster(): SlideMaster {
  return {
    background: { type: "solid", color: "#000000", gradient: null, image: null },
    elements: [],
    textDefaults: {},
    shapeDefaults: {},
  }
}

export function blankSlide(master?: SlideMaster): Slide {
  return {
    id: uid(),
    background: master
      ? structuredClone(master.background)
      : { type: "solid", color: "#000000", gradient: null, image: null },
    elements: [],
  }
}

/** A new, empty deck with a master and a single slide inheriting it. */
export function blankPresentation(): Presentation {
  const now = Date.now()
  const master = defaultMaster()
  return {
    id: uid(),
    title: "Untitled Presentation",
    size: { w: SLIDE_W, h: SLIDE_H },
    master,
    createdAt: now,
    updatedAt: now,
    slides: [blankSlide(master)],
  }
}

export function nextZ(elements: SlideElement[]): number {
  return elements.reduce((m, e) => Math.max(m, e.zIndex), 0) + 1
}

export const DEFAULT_SIZE = { w: SLIDE_W, h: SLIDE_H }

function centered(w: number, h: number, size: { w: number; h: number } = DEFAULT_SIZE) {
  return { x: Math.round((size.w - w) / 2), y: Math.round((size.h - h) / 2) }
}

/** The step between an item and the next one added beside it. */
export const GAP = 24

/** A new item a step aside of each one with the same box, so one added twice shows as two. */
export function aside<T extends SlideElement>(el: T, there: SlideElement[]): T {
  let { x, y } = el
  while (there.some((e) => e.x === x && e.y === y && e.w === el.w && e.h === el.h)) {
    x += GAP
    y += GAP
  }
  return { ...el, x, y }
}

export function makeText(
  elements: SlideElement[],
  defaults: Partial<TextElement> = {},
  size: { w: number; h: number } = DEFAULT_SIZE,
): TextElement {
  const w = Math.min(1000, Math.round(size.w * 0.85))
  const h = Math.min(200, Math.round(size.h * 0.25))
  return {
    id: uid(),
    type: "text",
    ...centered(w, h, size),
    w,
    h,
    rotation: 0,
    opacity: 1,
    zIndex: nextZ(elements),
    text: "New text",
    fontFamily: "Inter, sans-serif",
    fontSize: 72,
    fontWeight: 600,
    color: "#ffffff",
    italic: false,
    underline: false,
    align: "center",
    vAlign: "middle",
    lineHeight: 1.2,
    letterSpacing: 0,
    list: "none",
    shadow: null,
    outline: null,
    ...defaults,
  }
}

export function makeImage(
  elements: SlideElement[],
  src: string,
  naturalW: number,
  naturalH: number,
  size: { w: number; h: number } = DEFAULT_SIZE,
): ImageElement {
  const maxW = size.w * 0.7
  const maxH = size.h * 0.7
  const ratio = Math.min(maxW / naturalW, maxH / naturalH, 1)
  const w = Math.round(naturalW * ratio) || Math.min(600, Math.round(size.w * 0.55))
  const h = Math.round(naturalH * ratio) || Math.min(400, Math.round(size.h * 0.4))
  const el: ImageElement = {
    id: uid(),
    type: "image",
    ...centered(w, h, size),
    w,
    h,
    rotation: 0,
    opacity: 1,
    zIndex: nextZ(elements),
    src,
    fit: "contain",
    natural: naturalW > 0 && naturalH > 0 ? { w: naturalW, h: naturalH } : undefined,
  }
  return aside(el, elements)
}

export function makeVideo(
  elements: SlideElement[],
  src: string,
  path?: string,
  size: { w: number; h: number } = DEFAULT_SIZE,
): VideoElement {
  const w = Math.round(size.w * 0.5)
  const h = Math.round((w * 9) / 16)
  const el: VideoElement = {
    id: uid(),
    type: "video",
    ...centered(w, h, size),
    w,
    h,
    rotation: 0,
    opacity: 1,
    zIndex: nextZ(elements),
    src,
    path,
    fit: "contain",
    loop: true,
    mute: true,
  }
  return aside(el, elements)
}
