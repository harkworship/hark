import type { Slide, SlideMaster } from "@/types"
import { SLIDE_H, SLIDE_W } from "@/types/presentation"
import { visibleSlides } from "@/lib/presentation-migrate"

const isCustomSize = (size?: { w: number; h: number } | null) =>
  !!size && size.w > 0 && size.h > 0 && (size.w !== SLIDE_W || size.h !== SLIDE_H)

/**
 * Merge a deck's master overlay into a slide for read-only rendering. Master
 * elements draw behind the slide's own elements. The slide keeps its own
 * background, and new slides copy the master background so it shows through.
 * Thumbnails, library cards and the live output use this. The live output
 * bakes it in at schedule time.
 */
export function flattenForDisplay(
  slide: Slide,
  master?: SlideMaster | null,
  size?: { w: number; h: number } | null,
): Slide {
  const hasMaster = !!master && master.elements.length > 0
  const stamp = isCustomSize(size) ? size! : undefined
  if (!hasMaster && !stamp) return slide
  return {
    ...slide,
    ...(stamp && { size: stamp }),
    ...(hasMaster && { elements: [...master!.elements, ...slide.elements] }),
  }
}

/**
 * A deck's slides as they air: hidden slides left out, the master merged in,
 * and the master's transition as each slide's fallback. The schedule and the
 * Studio preview both use this, so the preview shows what the output will.
 */
export function outputSlides(
  slides: Slide[],
  master: SlideMaster,
  size?: { w: number; h: number } | null,
): Slide[] {
  return visibleSlides(slides).map((slide) => ({
    ...flattenForDisplay(slide, master, size),
    transition: slide.transition ?? master.transition,
  }))
}
