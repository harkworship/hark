import type { Presentation, Slide, SlideMaster, TextElement } from "@/types"
import { SLIDE_W, SLIDE_H } from "@/types/presentation"

/**
 * Build the presentable summary deck: one prose slide per paragraph, themed by
 * the operator's presentation master. The id is the caller's STABLE deck id so
 * re-presenting updates the same presentation/schedule item instead of
 * duplicating.
 *
 * Pure: no store imports, no `Date.now()` — the caller supplies `now` and the
 * `dateLabel`.
 */
export function summaryToPresentation(
  presentationId: string,
  paragraphs: string[],
  master: SlideMaster,
  now: number,
  dateLabel: string,
): Presentation {
  // Never produce a zero-slide deck — an empty summary still presents one blank.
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
 * The single prose text box on a summary slide. Mirrors the full `TextElement`
 * shape the presentation `makeText` factory builds, sized for body prose. Theme
 * typography/color (`master.textDefaults`) overrides the prose base — matching
 * how `makeText`/`addText` apply textDefaults last — but the paragraph `text`
 * always wins (textDefaults can never clobber the content).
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
