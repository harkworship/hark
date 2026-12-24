/**
 * The frame keys for a slide on the output. The live output and the Studio
 * preview both key their layered transition with these, so a slide that keeps
 * its background only animates its elements in both.
 */
import type { Slide, SlideBackground } from "@/types/presentation"

/**
 * What tells one picture from another: its address, or for one held in the
 * deck itself, its length and both ends. Slides PowerPoint drew differ only at
 * the end of theirs.
 */
function pictureSig(src: string): string {
  return src.length <= 512 ? src : `${src.length}:${src.slice(0, 32)}:${src.slice(-64)}`
}

/** A cheap, stable signature of a slide background so a shared master bg keeps the same key. */
function slideBackgroundSig(bg: SlideBackground): string {
  switch (bg.type) {
    case "solid":
      return `solid:${bg.color}`
    case "gradient":
      return `grad:${JSON.stringify(bg.gradient)}`
    case "image":
      return `img:${pictureSig(bg.image?.src ?? "")}`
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
