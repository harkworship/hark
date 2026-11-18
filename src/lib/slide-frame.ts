/**
 * The frame keys for a slide on the output. The live output and the Studio
 * preview both key their layered transition with these, so a slide that keeps
 * its background only animates its elements in both.
 */
import type { Slide, SlideBackground } from "@/types/presentation"

/** A cheap, stable signature of a slide background so a shared master bg keeps the same key. */
function slideBackgroundSig(bg: SlideBackground): string {
  switch (bg.type) {
    case "solid":
      return `solid:${bg.color}`
    case "gradient":
      return `grad:${JSON.stringify(bg.gradient)}`
    case "image":
      return `img:${bg.image?.src?.length ?? 0}:${bg.image?.src?.slice(0, 32) ?? ""}`
    case "video":
      return `vid:${bg.video?.path ?? bg.video?.src ?? ""}`
    default:
      return bg.type
  }
}

export function slideFrameKeys(slide: Slide): { backgroundKey: string; foregroundKey: string } {
  return {
    backgroundKey: `slidebg:${slideBackgroundSig(slide.background)}`,
    foregroundKey: `slidefg:${slide.id}`,
  }
}
