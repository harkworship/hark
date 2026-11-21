import type { Slide, SlideElement, TextElement } from "@/types/presentation"

const NEWLINE = String.fromCharCode(10)

/** Paragraph count of a text element (rich paragraphs, else newline-split text). */
export function paragraphCount(el: TextElement): number {
  if (el.paragraphs && el.paragraphs.length > 0) return el.paragraphs.length
  return el.text.split(NEWLINE).length
}

/**
 * Page Down steps this element consumes (0 = not click-driven). A by-paragraph
 * text element consumes one click per paragraph; any other click build is one.
 */
export function clickStepsFor(el: SlideElement): number {
  // A hidden element never shows, so it takes no click.
  if (el.hidden) return 0
  const a = el.animation
  if (!a || a.type === "none" || (a.trigger ?? "auto") !== "click") return 0
  if (a.byParagraph && el.type === "text") return Math.max(1, paragraphCount(el))
  return 1
}

/** Click-build elements in build order (`animation.order`, stable on ties). */
export function clickBuildSequence(elements: SlideElement[]): SlideElement[] {
  return elements
    .filter((e) => clickStepsFor(e) > 0)
    .sort((a, b) => (a.animation?.order ?? 0) - (b.animation?.order ?? 0))
}

/** Total Page Down steps a slide consumes before it advances to the next slide. */
export function totalClickSteps(slide: Pick<Slide, "elements"> | null | undefined): number {
  if (!slide) return 0
  return clickBuildSequence(slide.elements).reduce((n, e) => n + clickStepsFor(e), 0)
}

/**
 * Per-element reveal state at `buildStep`: how many of the element's units
 * (1, or its paragraphs when building by paragraph) are currently shown.
 */
export function clickRevealMap(
  elements: SlideElement[],
  buildStep: number,
): Map<string, { revealed: number; steps: number }> {
  const map = new Map<string, { revealed: number; steps: number }>()
  let consumed = 0
  for (const e of clickBuildSequence(elements)) {
    const steps = clickStepsFor(e)
    map.set(e.id, { revealed: Math.max(0, Math.min(steps, buildStep - consumed)), steps })
    consumed += steps
  }
  return map
}

/**
 * The build step after one press forward or back, or null when the slide has
 * no build left that way and the press should move to another slide. The
 * live output and the Studio preview both step with this.
 */
export function nextBuildStep(
  slide: Pick<Slide, "elements"> | null | undefined,
  step: number,
  delta: 1 | -1,
): number | null {
  const total = totalClickSteps(slide)
  const next = step + delta
  return total === 0 || next < 0 || next > total ? null : next
}
