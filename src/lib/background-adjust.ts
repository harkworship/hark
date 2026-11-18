/**
 * Photo and video adjustments for verse and song theme backgrounds. The output
 * and the Theme Studio both use these, so the photo looks the same in both.
 * Blur, brightness and contrast are filters. Darken, vignette and warmth are
 * fills over the picture, so they also work over a playing video.
 */
import type { BroadcastTheme, ThemeBackgroundAdjust } from "@/types/broadcast"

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

export function isAdjusted(a: ThemeBackgroundAdjust | null | undefined): boolean {
  if (!a) return false
  return (Object.keys(NO_ADJUST) as (keyof ThemeBackgroundAdjust)[]).some((k) => a[k] !== 0)
}

/**
 * The canvas filter for a background image. `legacyBlur` and
 * `legacyBrightness` are the older image fields, kept so old themes look the
 * same. `scale` is the render scale.
 */
export function imageFilter(
  legacyBlur: number,
  legacyBrightness: number,
  adjust: ThemeBackgroundAdjust | null,
  scale: number,
): string | null {
  const a = adjust ?? NO_ADJUST
  const blur = legacyBlur + (a.blur / 100) * MAX_BLUR_PX * scale
  const brightness = (legacyBrightness / 100) * (1 + a.brightness / 200)
  const contrast = 1 + a.contrast / 200
  const parts: string[] = []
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
export function videoFilter(adjust: ThemeBackgroundAdjust | null): string | undefined {
  if (!adjust) return undefined
  const parts: string[] = []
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
