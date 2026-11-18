import type { Slide, SlideMaster } from "@/types"

/**
 * Merge a deck's master overlay into a slide for read-only rendering: master
 * elements are drawn BEHIND the slide's own elements. The slide keeps its own
 * background (new slides copy the master background, so it shows through).
 * Used by thumbnails, library cards, and the live output (baked at schedule time).
 */
export function flattenForDisplay(slide: Slide, master?: SlideMaster | null): Slide {
  if (!master || master.elements.length === 0) return slide
  return { ...slide, elements: [...master.elements, ...slide.elements] }
}
