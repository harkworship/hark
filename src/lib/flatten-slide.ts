import type { Slide, SlideMaster } from "@/types"
import { visibleSlides } from "@/lib/presentation-migrate"

/**
 * Merge a deck's master overlay into a slide for read-only rendering. Master
 * elements draw behind the slide's own elements. The slide keeps its own
 * background, and new slides copy the master background so it shows through.
 * Thumbnails, library cards and the live output use this. The live output
 * bakes it in at schedule time.
 */
export function flattenForDisplay(slide: Slide, master?: SlideMaster | null): Slide {
  if (!master || master.elements.length === 0) return slide
  return { ...slide, elements: [...master.elements, ...slide.elements] }
}

/**
 * A deck's slides as they air: hidden slides left out, the master merged in,
 * and the master's transition as each slide's fallback. The schedule and the
 * Studio preview both use this, so the preview shows what the output will.
 */
export function outputSlides(slides: Slide[], master: SlideMaster): Slide[] {
  return visibleSlides(slides).map((slide) => ({
    ...flattenForDisplay(slide, master),
    transition: slide.transition ?? master.transition,
  }))
}
