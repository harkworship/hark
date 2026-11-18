/**
 * Readability check for verse themes. It renders the theme without its words
 * onto a small canvas, reads the pixels under the verse and the reference, and
 * measures each pixel's contrast against the text colour with the WCAG
 * formula. A bright patch of sky under white words counts, because the check
 * uses the worst tenth of the pixels, not the average.
 */
import type { BroadcastTheme, VerseRenderData } from "@/types/broadcast"
import { computeVerseLayoutMetrics, renderVerse, type VerseLayoutRect } from "./verse-renderer"

/** WCAG AA for body text. Verse text is large, so this leaves a margin. */
export const READABLE_RATIO = 4.5

/** The share of darkest-contrast pixels the verdict rests on. */
const WORST_SHARE = 0.1

/** The readability canvas is the theme at this scale (192 x 108 for 1080p). */
export const SAMPLE_SCALE = 0.1

function channel(c: number): number {
  const s = c / 255
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
}

/** Relative luminance of an sRGB colour, 0 for black to 1 for white. */
export function luminance(r: number, g: number, b: number): number {
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

/** WCAG contrast ratio between two luminances, from 1 to 21. */
export function contrastRatio(a: number, b: number): number {
  const hi = Math.max(a, b)
  const lo = Math.min(a, b)
  return (hi + 0.05) / (lo + 0.05)
}

/** Parse `#rgb`, `#rrggbb`, `rgb()` or `rgba()`. Unknown colours read as white. */
export function parseColour(colour: string): [number, number, number] {
  const c = colour.trim()
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(c)
  if (hex) {
    let h = hex[1]
    if (h.length === 3) h = [...h].map((x) => x + x).join("")
    const n = parseInt(h, 16)
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
  }
  const rgb = /^rgba?\(([^)]+)\)$/i.exec(c)
  if (rgb) {
    const [r, g, b] = rgb[1].split(",").map((v) => parseFloat(v))
    if ([r, g, b].every((v) => Number.isFinite(v))) return [r, g, b]
  }
  return [255, 255, 255]
}

export function colourLuminance(colour: string): number {
  const [r, g, b] = parseColour(colour)
  return luminance(r, g, b)
}

/**
 * The contrast of text of luminance `textLum` over a block of RGBA pixels,
 * taken at the worst tenth. Fully transparent pixels read as black, which is
 * what the output shows behind a transparent theme.
 */
export function pixelsContrast(data: ArrayLike<number>, textLum: number): number {
  const ratios: number[] = []
  for (let i = 0; i + 3 < data.length; i += 4) {
    const a = data[i + 3] / 255
    const lum = luminance(data[i] * a, data[i + 1] * a, data[i + 2] * a)
    ratios.push(contrastRatio(textLum, lum))
  }
  if (ratios.length === 0) return 21
  ratios.sort((x, y) => x - y)
  return ratios[Math.floor((ratios.length - 1) * WORST_SHARE)]
}

export interface Readability {
  ratio: number
  ok: boolean
}

export function verdict(ratio: number): Readability {
  return { ratio: Math.round(ratio * 10) / 10, ok: ratio >= READABLE_RATIO }
}

function region(
  ctx: CanvasRenderingContext2D,
  rect: VerseLayoutRect,
  width: number,
  height: number,
): ArrayLike<number> | null {
  const x = Math.max(0, Math.floor(rect.x))
  const y = Math.max(0, Math.floor(rect.y))
  const w = Math.min(width - x, Math.ceil(rect.width))
  const h = Math.min(height - y, Math.ceil(rect.height))
  if (w <= 0 || h <= 0) return null
  return ctx.getImageData(x, y, w, h).data
}

/**
 * Measure how readable `verse` is in `theme`. Draws the theme with the words
 * left out (background, shade, overlays and any Box or Highlight plate) and
 * compares the pixels under each text role with that role's colour. Returns
 * null when there is no canvas to draw on.
 */
export function measureReadability(
  theme: BroadcastTheme,
  verse: VerseRenderData,
  imageCache?: Map<string, HTMLImageElement>,
): Readability | null {
  if (typeof document === "undefined") return null
  const width = Math.round(theme.resolution.width * SAMPLE_SCALE)
  const height = Math.round(theme.resolution.height * SAMPLE_SCALE)
  const canvas = document.createElement("canvas")
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext("2d", { willReadFrequently: true })
  if (!ctx) return null
  // The words are drawn see-through, so only what sits behind them is read.
  // Plates for Box and Highlight still draw, because they are behind the words.
  const behind: BroadcastTheme = {
    ...theme,
    verseText: { ...theme.verseText, color: "rgba(0,0,0,0)", shadow: null, outline: null },
    reference: { ...theme.reference, color: "rgba(0,0,0,0)" },
    textEffect:
      theme.textEffect && (theme.textEffect.kind === "box" || theme.textEffect.kind === "highlight")
        ? theme.textEffect
        : null,
  }
  const opts = { scale: SAMPLE_SCALE, imageCache }
  renderVerse(ctx, behind, verse, opts)
  const metrics = computeVerseLayoutMetrics(ctx, theme, verse, opts)
  let worst = 21
  const hidden = theme.layers ?? {}
  if (metrics.verseRect && !hidden.verse?.hidden) {
    const px = region(ctx, metrics.verseRect, width, height)
    if (px) worst = Math.min(worst, pixelsContrast(px, colourLuminance(theme.verseText.color)))
  }
  if (metrics.referenceRect && !hidden.reference?.hidden) {
    const px = region(ctx, metrics.referenceRect, width, height)
    if (px) worst = Math.min(worst, pixelsContrast(px, colourLuminance(theme.reference.color)))
  }
  return verdict(worst)
}
