import type { Presentation, Slide, SlideMaster, TextElement } from "@/types"
import { SLIDE_W, SLIDE_H } from "@/types/presentation"
import { reflowSlideElements } from "@/lib/screen-geometry"
import {
  deckMaster,
  fillRoles,
  hasSummaryRoles,
  pointSizeOf,
  roleElement,
} from "@/lib/summary-theme"

const BASE_FONT = 52
/** The smallest a long sentence is shrunk to, as a share of the point size. */
const MIN_RATIO = 36 / 52
const BOX_W = 1600
const BOX_H = 800
const LINE_HEIGHT = 1.3
/** Average glyph width as a share of the font size, generous so wide text still fits. */
const GLYPH_W = 0.6
/** Leave a third of the box empty. Real text is uneven and fonts vary. */
const FILL = 0.7

/** How many characters fit the text box at a font size, with a margin. */
export function charsThatFit(fontSize: number, boxW = BOX_W, boxH = BOX_H): number {
  const lines = Math.floor(boxH / (fontSize * LINE_HEIGHT))
  const perLine = Math.floor(boxW / (fontSize * GLYPH_W))
  return Math.floor(lines * perLine * FILL)
}

interface Part {
  text: string
  fontSize: number
}

/** Cut at the last word break that leaves room for the ellipsis. */
function clip(text: string, max: number): string {
  if (text.length <= max) return text
  const room = text.slice(0, max - 1)
  const space = room.lastIndexOf(" ")
  return `${(space > 0 ? room.slice(0, space) : room).trimEnd()}\u2026`
}

/**
 * Split one point into the slides it needs. Sentences are packed onto a slide
 * while they fit at the base size. One sentence too long for that gets its own
 * slide at the largest smaller size that fits, down to the minimum, and is cut
 * at a word break with an ellipsis if it still does not.
 */
export function fitPoint(
  text: string,
  base: number = BASE_FONT,
  boxW = BOX_W,
  boxH = BOX_H,
): Part[] {
  const limit = charsThatFit(base, boxW, boxH)
  const minSize = Math.min(Math.round(base * MIN_RATIO), base)
  const body = text.trim()
  if (body.length <= limit) return [{ text, fontSize: base }]
  const sentences = body.match(/[^.!?]+(?:[.!?]+["')\]]*)?\s*/g)?.map((x) => x.trim()) ?? [body]
  const parts: Part[] = []
  let run = ""
  const flush = () => {
    if (run) parts.push({ text: run, fontSize: base })
    run = ""
  }
  for (const sentence of sentences.filter(Boolean)) {
    if (sentence.length > limit) {
      flush()
      let size = base
      while (size > minSize && charsThatFit(size, boxW, boxH) < sentence.length)
        size = Math.max(size - 2, minSize)
      parts.push({ text: clip(sentence, charsThatFit(size, boxW, boxH)), fontSize: size })
    } else if (run && run.length + 1 + sentence.length > limit) {
      flush()
      run = sentence
    } else {
      run = run ? `${run} ${sentence}` : sentence
    }
  }
  flush()
  return parts
}

/**
 * Build the summary deck, one prose slide per paragraph, themed by the
 * operator's presentation master. The id is the caller's stable deck id, so
 * re-presenting updates the same presentation and schedule item instead of
 * adding another. `ids` lines up with `paragraphs` and gives each slide the
 * id its point keeps, so presenting again leaves the live point's slide with
 * the same id however the points around it changed.
 *
 * This is pure. It imports no stores and never calls `Date.now()`. The caller
 * passes `now` and the `dateLabel`.
 */
export function summaryToPresentation(
  presentationId: string,
  paragraphs: string[],
  ids: string[],
  master: SlideMaster,
  now: number,
  dateLabel: string,
  title = "",
  size: { w: number; h: number } = { w: SLIDE_W, h: SLIDE_H },
): Presentation {
  // Never return an empty deck. An empty summary still presents one blank slide.
  const bodies = paragraphs.length > 0 ? paragraphs : [""]
  const roles = hasSummaryRoles(master)
  const point = roleElement(master, "summaryPoint")
  // Split and size from the theme's own size, so the text fits the box it is drawn at.
  const themeFontSize = pointSizeOf(master, BASE_FONT)
  const box = point
    ? { x: point.x, y: point.y, w: point.w, h: point.h }
    : {
        x: Math.round((size.w * 160) / SLIDE_W),
        y: Math.round((size.h * 140) / SLIDE_H),
        w: Math.round((size.w * BOX_W) / SLIDE_W),
        h: Math.round((size.h * BOX_H) / SLIDE_H),
      }

  // A long point runs over several slides. The first keeps the point's id, so
  // presenting again still finds it. The rest are numbered after it. Every
  // part says the same Point N.
  const slides: Slide[] = bodies.flatMap((paragraph, i) =>
    fitPoint(paragraph, themeFontSize, box.w, box.h).map((part, n) => {
      const id = `${presentationId}-${ids[i] ?? "blank"}${n === 0 ? "" : `-part${n + 1}`}`
      return {
        id,
        background: structuredClone(master.background),
        elements: roles
          ? reflowSlideElements(
              fillRoles(master, id, {
                text: part.text,
                fontSize: part.fontSize,
                number: i + 1,
                title: title.trim(),
              }),
              { w: SLIDE_W, h: SLIDE_H },
              size,
            )
          : [summarySlideText(`${id}-text`, part.text, master.textDefaults, part.fontSize, box)],
      }
    }),
  )

  const clonedMaster = structuredClone(deckMaster(master))
  clonedMaster.elements = reflowSlideElements(
    clonedMaster.elements,
    { w: SLIDE_W, h: SLIDE_H },
    size,
  )

  return {
    id: presentationId,
    title: `${title.trim() || "Sermon Summary"} · ${dateLabel}`,
    size: { w: size.w, h: size.h },
    master: clonedMaster,
    slides,
    createdAt: now,
    updatedAt: now,
  }
}

/**
 * The single prose text box on a summary slide. It has the same `TextElement`
 * shape the presentation `makeText` factory builds, sized for body prose.
 * Theme typography and color (`master.textDefaults`) override the prose base,
 * the same way `makeText` and `addText` apply textDefaults last. The paragraph
 * `text` always wins, so textDefaults can't overwrite the content.
 */
function summarySlideText(
  id: string,
  paragraph: string,
  textDefaults: Partial<TextElement>,
  fontSize: number,
  box: { x: number; y: number; w: number; h: number },
): TextElement {
  return {
    id,
    type: "text",
    x: box.x,
    y: box.y,
    w: box.w,
    h: box.h,
    rotation: 0,
    opacity: 1,
    zIndex: 1,
    fontFamily: "Inter, sans-serif",
    fontWeight: 400,
    color: "#ffffff",
    italic: false,
    underline: false,
    align: "left",
    vAlign: "middle",
    lineHeight: 1.3,
    letterSpacing: 0,
    list: "none",
    shadow: null,
    outline: null,
    // Theme defaults win over the prose base (typography/color)…
    ...textDefaults,
    // …and the size the slide was split for wins over the theme's.
    fontSize,
    // …but the paragraph text always wins over any default `text`.
    text: paragraph,
  }
}
