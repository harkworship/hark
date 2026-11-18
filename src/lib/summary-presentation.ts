import type { Presentation, Slide, SlideMaster, TextElement } from "@/types"
import { SLIDE_W, SLIDE_H } from "@/types/presentation"

/**
 * Build the summary deck, one prose slide per paragraph, themed by the
 * operator's presentation master. The id is the caller's stable deck id, so
 * re-presenting updates the same presentation and schedule item instead of
 * adding another.
 *
 * This is pure. It imports no stores and never calls `Date.now()`. The caller
 * passes `now` and the `dateLabel`.
 */
export function summaryToPresentation(
  presentationId: string,
  paragraphs: string[],
  master: SlideMaster,
  now: number,
  dateLabel: string,
): Presentation {
  // Never return an empty deck. An empty summary still presents one blank slide.
  const bodies = paragraphs.length > 0 ? paragraphs : [""]

  const slides: Slide[] = bodies.map((paragraph) => ({
    id: crypto.randomUUID(),
    background: structuredClone(master.background),
    elements: [summarySlideText(paragraph, master.textDefaults)],
  }))

  return {
    id: presentationId,
    title: `Sermon Summary · ${dateLabel}`,
    size: { w: SLIDE_W, h: SLIDE_H },
    master: structuredClone(master),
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
function summarySlideText(paragraph: string, textDefaults: Partial<TextElement>): TextElement {
  return {
    id: crypto.randomUUID(),
    type: "text",
    x: 160,
    y: 140,
    w: 1600,
    h: 800,
    rotation: 0,
    opacity: 1,
    zIndex: 1,
    fontFamily: "Inter, sans-serif",
    fontSize: 52,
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
    // …but the paragraph text always wins over any default `text`.
    text: paragraph,
  }
}
