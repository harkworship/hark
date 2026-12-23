/**
 * Photo and video adjustments for verse and song theme backgrounds. The output
 * and the Theme Studio both use these, so the photo looks the same in both.
 * The filter preset, blur, brightness and contrast are CSS filters. A <video>
 * takes them everywhere, and a canvas only on Windows: WebKit's, on macOS and
 * Linux, draws a copy of the photo with the filter already on
 * (verse-drawing/filtered-photo.ts). Darken, vignette and warmth are fills
 * over the picture, so they also work over a playing video.
 */
import type {
  BroadcastTheme,
  ThemeBackgroundAdjust,
  ThemeBackgroundFilter,
  ThemeBackgroundFocus,
} from "@/types/broadcast"
import { filterCss } from "./element-look"

export const NO_ADJUST: ThemeBackgroundAdjust = {
  blur: 0,
  darken: 0,
  vignette: 0,
  brightness: 0,
  contrast: 0,
  warmth: 0,
}

/** Blur at 100 %, in px at 1920 wide. */
export const MAX_BLUR_PX = 30

/** The adjustments that apply, or null for colours, gradients and none set. */
export function adjustOf(theme: BroadcastTheme): ThemeBackgroundAdjust | null {
  const bg = theme.background
  if (bg.type !== "image" && bg.type !== "video") return null
  return bg.adjust ?? null
}

/** The filter preset that applies, or null for colours, gradients and none set. */
export function filterOf(theme: BroadcastTheme): ThemeBackgroundFilter | null {
  const bg = theme.background
  if (bg.type !== "image" && bg.type !== "video") return null
  const f = bg.filter
  return f && f.type !== "none" && f.strength > 0 ? f : null
}

export const CENTRE: ThemeBackgroundFocus = { x: 0.5, y: 0.5 }

/** Where the photo or video sits in the frame. Centred unless the operator moved it. */
export function focusOf(theme: BroadcastTheme): ThemeBackgroundFocus {
  return theme.background.focus ?? CENTRE
}

/** CSS object-position for a focus, such as "30% 50%". */
export function objectPosition(f: ThemeBackgroundFocus): string {
  return `${round(f.x * 100)}% ${round(f.y * 100)}%`
}

/**
 * Where a picture of `iw` x `ih` draws in a `w` x `h` frame, the way CSS
 * object-fit and object-position place it. The focus moves the picture only
 * along an axis where it overflows (cover) or leaves a gap (contain).
 */
export function placePicture(
  iw: number,
  ih: number,
  w: number,
  h: number,
  fit: "cover" | "contain" | "stretch",
  focus: ThemeBackgroundFocus = CENTRE,
): { x: number; y: number; w: number; h: number } {
  if (fit === "stretch" || iw <= 0 || ih <= 0) return { x: 0, y: 0, w, h }
  const k = fit === "cover" ? Math.max(w / iw, h / ih) : Math.min(w / iw, h / ih)
  const dw = iw * k
  const dh = ih * k
  return { x: (w - dw) * focus.x, y: (h - dh) * focus.y, w: dw, h: dh }
}

export function isAdjusted(a: ThemeBackgroundAdjust | null | undefined): boolean {
  if (!a) return false
  return (Object.keys(NO_ADJUST) as (keyof ThemeBackgroundAdjust)[]).some((k) => a[k] !== 0)
}

/**
 * The canvas filter for a background image. `legacyBlur` and
 * `legacyBrightness` are the older image fields, kept so old themes look the
 * same. `scale` is the render scale. The preset comes first, as on a slide photo.
 */
export function imageFilter(
  legacyBlur: number,
  legacyBrightness: number,
  adjust: ThemeBackgroundAdjust | null,
  scale: number,
  preset: ThemeBackgroundFilter | null = null,
): string | null {
  const a = adjust ?? NO_ADJUST
  const blur = legacyBlur + (a.blur / 100) * MAX_BLUR_PX * scale
  const brightness = (legacyBrightness / 100) * (1 + a.brightness / 200)
  const contrast = 1 + a.contrast / 200
  const parts: string[] = []
  if (preset) parts.push(filterCss(preset.type, preset.strength))
  if (blur > 0) parts.push(`blur(${round(blur)}px)`)
  if (brightness !== 1) parts.push(`brightness(${round(brightness)})`)
  if (contrast !== 1) parts.push(`contrast(${round(contrast)})`)
  return parts.length ? parts.join(" ") : null
}

/**
 * The CSS filter for a video background. The blur is in container width units
 * so it matches the canvas at any size. The element's parent must be a size
 * container.
 */
export function videoFilter(
  adjust: ThemeBackgroundAdjust | null,
  preset: ThemeBackgroundFilter | null = null,
): string | undefined {
  const parts: string[] = []
  if (preset) parts.push(filterCss(preset.type, preset.strength))
  if (!adjust) return parts.length ? parts.join(" ") : undefined
  // 1cqw is 1 % of the width, and 1 % of 1920 is 19.2 px.
  const blurCqw = ((adjust.blur / 100) * MAX_BLUR_PX) / 19.2
  if (blurCqw > 0) parts.push(`blur(${round(blurCqw)}cqw)`)
  if (adjust.brightness) parts.push(`brightness(${round(1 + adjust.brightness / 200)})`)
  if (adjust.contrast) parts.push(`contrast(${round(1 + adjust.contrast / 200)})`)
  return parts.length ? parts.join(" ") : undefined
}

/** Warmth, darken and vignette, drawn over the picture. */
export function drawAdjustFills(
  ctx: CanvasRenderingContext2D,
  adjust: ThemeBackgroundAdjust | null,
  width: number,
  height: number,
): void {
  if (!adjust) return
  ctx.save()
  if (adjust.warmth) {
    ctx.fillStyle = adjust.warmth > 0 ? "#ff8a2a" : "#2a7bff"
    ctx.globalAlpha = (Math.abs(adjust.warmth) / 100) * 0.18
    ctx.fillRect(0, 0, width, height)
  }
  if (adjust.darken) {
    ctx.fillStyle = "#000000"
    ctx.globalAlpha = adjust.darken / 100
    ctx.fillRect(0, 0, width, height)
  }
  if (adjust.vignette) {
    const r = Math.hypot(width, height) / 2
    const g = ctx.createRadialGradient(width / 2, height / 2, r * 0.45, width / 2, height / 2, r)
    g.addColorStop(0, "rgba(0,0,0,0)")
    g.addColorStop(1, `rgba(0,0,0,${round((adjust.vignette / 100) * 0.85)})`)
    ctx.globalAlpha = 1
    ctx.fillStyle = g
    ctx.fillRect(0, 0, width, height)
  }
  ctx.restore()
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000
}
