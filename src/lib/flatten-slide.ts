import type { Slide, SlideMaster } from "@/types"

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
