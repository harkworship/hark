/**
 * The frame keys for a slide on the output. The live output and the Studio
 * preview both key their layered transition with these, so a slide that keeps
 * its background only animates its elements in both.
 */
import type { ImageElement, Slide, SlideBackground, SlideElement } from "@/types/presentation"
import { SLIDE_H, SLIDE_W } from "@/types/presentation"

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

/** Whether a picture or video covers the slide from edge to edge, give or take 1%. */
export function hidesBackground(el: SlideElement, slideW: number, slideH: number): boolean {
  return (
    (el.type === "image" || el.type === "video") &&
    !el.hidden &&
    el.opacity === 1 &&
    el.rotation === 0 &&
    el.x <= slideW * 0.01 &&
    el.y <= slideH * 0.01 &&
    el.x + el.w >= slideW * 0.99 &&
    el.y + el.h >= slideH * 0.99
  )
}

/**
 * The picture a slide lays over its whole background, under everything else.
 * It is drawn and faded with the background, so the room sees one picture
 * fade into the next and never the bare paper between them. Over a picture, a
 * video or a moving background it stays with the items: it may be a see-through
 * frame, and what's behind it must carry on from slide to slide.
 */
export function coveringPicture(slide: Slide): ImageElement | undefined {
  const { type, motion } = slide.background
  if (type === "image" || type === "video" || (motion && motion.type !== "none")) return undefined
  let lowest: SlideElement | undefined
  for (const el of slide.elements) {
    if (!el.hidden && (!lowest || el.zIndex < lowest.zIndex)) lowest = el
  }
  if (lowest?.type !== "image" || (lowest.animation && lowest.animation.type !== "none")) {
    return undefined
  }
  const { w, h } = slide.size ?? { w: SLIDE_W, h: SLIDE_H }
  return hidesBackground(lowest, w, h) ? lowest : undefined
}

/** Whether a slide has anything over its background, so clearing it leaves something behind. */
export function hasWordsOver(slide: Slide): boolean {
  const { w, h } = slide.size ?? { w: SLIDE_W, h: SLIDE_H }
  return slide.elements.some((el) => !el.hidden && !hidesBackground(el, w, h))
}

/** What tells one covering picture from another: the file, and how it is laid and treated. */
function coverSig(el: ImageElement): string {
  const laid = [el.x, el.y, el.w, el.h, el.fit, el.crop, el.flipX, el.flipY, el.frame]
  return `${pictureSig(el.src)}:${JSON.stringify([...laid, el.filter, el.adjust])}`
}

export function slideFrameKeys(slide: Slide): { backgroundKey: string; foregroundKey: string } {
  const cover = coveringPicture(slide)
  return {
    backgroundKey: `slidebg:${slideBackgroundSig(slide.background)}${cover ? `|${coverSig(cover)}` : ""}`,
    foregroundKey: `slidefg:${slide.id}`,
  }
}
