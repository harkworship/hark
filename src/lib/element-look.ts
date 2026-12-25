/**
 * How photo filters, adjustments, frames, crops and text effects turn into
 * CSS. The live output, thumbnails and the Studio canvas all use these, so
 * what the operator sees while designing is what airs.
 */
import type { CSSProperties } from "react"
import type {
  ImageAdjust,
  ImageElement,
  ImageFilterType,
  TextEffect,
  TextEffectType,
} from "@/types/presentation"

/** Each filter at full strength, as CSS filter steps. Strength scales them toward none. */
const FILTERS: Record<Exclude<ImageFilterType, "none">, Record<string, number>> = {
  warm: { sepia: 0.35, saturate: 1.25, "hue-rotate": -8, brightness: 1.03 },
  cool: { saturate: 0.9, "hue-rotate": 12, brightness: 1.02, contrast: 1.05 },
  mono: { grayscale: 1, contrast: 1.1 },
  fade: { contrast: 0.8, brightness: 1.1, saturate: 0.75 },
  vivid: { saturate: 1.6, contrast: 1.12 },
  dusk: { sepia: 0.25, "hue-rotate": -25, saturate: 1.3, brightness: 0.92 },
  film: { sepia: 0.2, contrast: 1.15, saturate: 0.85, brightness: 0.98 },
  bright: { brightness: 1.2, contrast: 1.05 },
}

export const FILTER_NAMES: { id: ImageFilterType; label: string }[] = [
  { id: "none", label: "Original" },
  { id: "warm", label: "Warm" },
  { id: "cool", label: "Cool" },
  { id: "mono", label: "Mono" },
  { id: "fade", label: "Fade" },
  { id: "vivid", label: "Vivid" },
  { id: "dusk", label: "Dusk" },
  { id: "film", label: "Film" },
  { id: "bright", label: "Bright" },
]

/** The neutral value each CSS filter step blends from. */
const NEUTRAL: Record<string, number> = {
  sepia: 0,
  grayscale: 0,
  "hue-rotate": 0,
  saturate: 1,
  brightness: 1,
  contrast: 1,
}

function step(name: string, v: number): string {
  const r = Math.round(v * 1000) / 1000
  return name === "hue-rotate" ? `hue-rotate(${r}deg)` : `${name}(${r})`
}

/** The CSS `filter` for a preset at a strength from 0 to 100. */
export function filterCss(type: ImageFilterType, strength: number): string {
  if (type === "none" || strength <= 0) return ""
  const t = Math.min(1, strength / 100)
  return Object.entries(FILTERS[type])
    .map(([name, full]) => step(name, NEUTRAL[name]! + (full - NEUTRAL[name]!) * t))
    .join(" ")
}

export const DEFAULT_ADJUST: ImageAdjust = { brightness: 0, contrast: 0, blur: 0, vignette: 0 }

/** The CSS `filter` for brightness, contrast and blur. Vignette is an overlay. */
export function adjustCss(a: ImageAdjust | null | undefined): string {
  if (!a) return ""
  const parts: string[] = []
  if (a.brightness) parts.push(step("brightness", 1 + a.brightness / 100))
  if (a.contrast) parts.push(step("contrast", 1 + a.contrast / 100))
  // 100 on the slider is a 24 px blur on the 1920 wide slide.
  if (a.blur > 0) parts.push(`blur(${Math.round((a.blur / 100) * 24 * 10) / 10}px)`)
  return parts.join(" ")
}

/** Every filter on a photo, preset first, then the quick adjustments. */
export function imageFilter(el: Pick<ImageElement, "filter" | "adjust">): string | undefined {
  const css = [el.filter ? filterCss(el.filter.type, el.filter.strength) : "", adjustCss(el.adjust)]
    .filter(Boolean)
    .join(" ")
  return css || undefined
}

/** A dark radial overlay for the vignette, or nothing. */
export function vignetteBackground(a: ImageAdjust | null | undefined): string | undefined {
  if (!a || a.vignette <= 0) return undefined
  const alpha = Math.min(1, a.vignette / 100) * 0.85
  return `radial-gradient(ellipse at center, rgba(0,0,0,0) 45%, rgba(0,0,0,${alpha}) 100%)`
}

/** The clip for a photo frame. */
export function frameRadius(frame: ImageElement["frame"]): string | undefined {
  if (frame === "circle") return "50%"
  if (frame === "rounded") return "12%"
  if (frame === "arch") return "50% 50% 0 0 / 35% 35% 0 0"
  return undefined
}

/**
 * Size and place the <img> inside its box so only the cropped part shows.
 * With no crop it simply fills the box with the element's fit. The crop is
 * measured on the picture as it shows, after any flip, as the crop editor
 * draws it.
 */
export function imageCropStyle(
  el: Pick<ImageElement, "crop" | "fit" | "flipX" | "flipY">,
): CSSProperties {
  const flip =
    el.flipX || el.flipY ? `scale(${el.flipX ? -1 : 1}, ${el.flipY ? -1 : 1})` : undefined
  const c = el.crop
  if (!c || (c.x === 0 && c.y === 0 && c.w === 1 && c.h === 1)) {
    return {
      width: "100%",
      height: "100%",
      objectFit: el.fit === "stretch" ? "fill" : el.fit,
      transform: flip,
    }
  }
  return {
    position: "absolute",
    left: `${(-c.x / c.w) * 100}%`,
    top: `${(-c.y / c.h) * 100}%`,
    width: `${100 / c.w}%`,
    height: `${100 / c.h}%`,
    maxWidth: "none",
    // A cropped photo always fills its box. The crop already set the shape.
    objectFit: "fill",
    transform: flip,
  }
}

/**
 * Flip a photo across one axis. The crop is measured on the flipped picture,
 * so it mirrors too and the box keeps the same part of the photo, mirrored.
 */
export function flipPatch(
  el: Pick<ImageElement, "crop" | "flipX" | "flipY">,
  axis: "x" | "y",
): Pick<ImageElement, "crop" | "flipX" | "flipY"> {
  const c = el.crop
  if (axis === "x") return { flipX: !el.flipX, ...(c && { crop: { ...c, x: 1 - c.x - c.w } }) }
  return { flipY: !el.flipY, ...(c && { crop: { ...c, y: 1 - c.y - c.h } }) }
}

// Text effects

export const TEXT_EFFECTS: { id: TextEffectType; label: string }[] = [
  { id: "none", label: "None" },
  { id: "shadow", label: "Shadow" },
  { id: "lift", label: "Lift" },
  { id: "glow", label: "Glow" },
  { id: "outline", label: "Outline" },
  { id: "hollow", label: "Hollow" },
  { id: "echo", label: "Echo" },
  { id: "neon", label: "Neon" },
]

/**
 * CSS for a text effect. `fontSize` scales the effect so a big title and a
 * small caption look alike at the same intensity.
 */
export function textEffectStyle(
  effect: TextEffect | null | undefined,
  textColor: string,
  fontSize: number,
): CSSProperties {
  if (!effect || effect.type === "none") return {}
  const t = Math.max(0, Math.min(100, effect.intensity)) / 100
  const u = Math.max(8, fontSize) / 72
  const px = (n: number) => `${Math.round(n * u * 10) / 10}px`
  switch (effect.type) {
    case "shadow": {
      const c = effect.color ?? "rgba(0,0,0,0.75)"
      return { textShadow: `${px(4 + 6 * t)} ${px(4 + 6 * t)} ${px(2 + 10 * t)} ${c}` }
    }
    case "lift":
      return { textShadow: `0 ${px(6 + 10 * t)} ${px(16 + 30 * t)} rgba(0,0,0,${0.35 + 0.45 * t})` }
    case "glow": {
      const c = effect.color ?? textColor
      return { textShadow: `0 0 ${px(8 + 30 * t)} ${c}, 0 0 ${px(2 + 8 * t)} ${c}` }
    }
    case "outline": {
      const c = effect.color ?? "#000000"
      return { WebkitTextStroke: `${px(1 + 5 * t)} ${c}`, paintOrder: "stroke fill" }
    }
    case "hollow":
      return {
        color: "transparent",
        WebkitTextStroke: `${px(1 + 4 * t)} ${effect.color ?? textColor}`,
      }
    case "echo": {
      const c = effect.color ?? textColor
      const d = 4 + 10 * t
      return {
        textShadow: `${px(d)} ${px(d)} 0 color-mix(in srgb, ${c} 50%, transparent), ${px(d * 2)} ${px(d * 2)} 0 color-mix(in srgb, ${c} 25%, transparent)`,
      }
    }
    case "neon": {
      const c = effect.color ?? "#38d6ff"
      return {
        color: "#ffffff",
        textShadow: `0 0 ${px(4)} #fff, 0 0 ${px(10 + 20 * t)} ${c}, 0 0 ${px(20 + 40 * t)} ${c}`,
      }
    }
  }
}
