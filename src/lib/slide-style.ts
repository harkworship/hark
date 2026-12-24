import type { CSSProperties } from "react"
import type { SlideBackground, SlideElement, SlideGradient } from "@/types/presentation"
import { mediaUrl } from "@/lib/media-ref"

export function gradientCss(g: SlideGradient): string {
  const stops = (g.stops ?? []).map((s) => `${s.color} ${s.position}%`).join(", ")
  if (g.type === "radial") {
    const cx = g.cx ?? 50
    const cy = g.cy ?? 50
    const r = g.radius ?? 50
    // A true circle can't take a % size in CSS, so let it auto-size (farthest-corner).
    return g.shape === "circle"
      ? `radial-gradient(circle at ${cx}% ${cy}%, ${stops})`
      : `radial-gradient(ellipse ${r}% ${r}% at ${cx}% ${cy}%, ${stops})`
  }
  return `linear-gradient(${g.angle ?? 0}deg, ${stops})`
}

/** A picture's address for CSS. Quoted, since a folder's name can hold brackets. */
const cssUrl = (src: string) => `url("${src.replace(/["\\]/g, "\\$&")}")`

/** CSS for a slide background (solid / gradient / image / none). */
export function slideBackgroundStyle(bg: SlideBackground): CSSProperties {
  switch (bg.type) {
    case "solid":
      return { background: bg.color }
    case "gradient":
      return bg.gradient && bg.gradient.stops && bg.gradient.stops.length > 0
        ? { background: gradientCss(bg.gradient) }
        : { background: bg.color }
    case "image":
      return bg.image
        ? {
            backgroundImage: cssUrl(mediaUrl(bg.image.src)),
            backgroundSize: bg.image.fit === "stretch" ? "100% 100%" : bg.image.fit,
            backgroundPosition: "center",
            backgroundRepeat: "no-repeat",
          }
        : { background: "#000" }
    case "video":
      // The video plays in a <video> child (see SlideView); behind it is black.
      return { background: "#000" }
    default:
      return { background: "transparent" }
  }
}

/** Where an element sits on the slide, with its turn and how see-through it is. */
export function elementBoxStyle(el: SlideElement): CSSProperties {
  return {
    position: "absolute",
    left: el.x,
    top: el.y,
    width: el.w,
    height: el.h,
    transform: el.rotation ? `rotate(${el.rotation}deg)` : undefined,
    opacity: el.opacity,
    zIndex: el.zIndex,
  }
}
