/**
 * Readability check for verse themes. It renders the theme without its words
 * onto a small canvas, reads the pixels under the verse and the reference, and
 * measures each pixel's contrast against the text colour with the WCAG
 * formula. A bright patch of sky under white words counts, because the check
 * uses the worst tenth of the pixels, not the average. The maths takes plain
 * pixel data, so it can be tested without a canvas.
 */
import type { BroadcastTheme, VerseRenderData } from "@/types/broadcast"
import {
  computeVerseLayoutMetrics,
  isLayerHidden,
  labelRect,
  renderVerse,
  type VerseLayoutRect,
} from "./verse-renderer"
import { songDesignOf, songSlideTheme } from "./song-style"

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
    let h = hex[1]!
    if (h.length === 3) h = [...h].map((x) => x + x).join("")
    const n = parseInt(h, 16)
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
  }
  const rgb = /^rgba?\(([^)]+)\)$/i.exec(c)
  if (rgb) {
    const [r, g, b] = rgb[1]!.split(",").map((v) => parseFloat(v))
    if ([r, g, b].every((v) => Number.isFinite(v))) return [r!, g!, b!]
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
    const a = data[i + 3]! / 255
    const lum = luminance(data[i]! * a, data[i + 1]! * a, data[i + 2]! * a)
    ratios.push(contrastRatio(textLum, lum))
  }
  if (ratios.length === 0) return 21
  ratios.sort((x, y) => x - y)
  return ratios[Math.floor((ratios.length - 1) * WORST_SHARE)]!
}

export interface Readability {
  ratio: number
  ok: boolean
}

export function verdict(ratio: number): Readability {
  return { ratio: Math.round(ratio * 10) / 10, ok: ratio >= READABLE_RATIO }
}

/** Pixels as a canvas ImageData holds them: RGBA, row by row. */
export interface PixelImage {
  data: ArrayLike<number>
  width: number
  height: number
}

/** A box on the image and the colour of the text drawn in it. */
export interface TextArea {
  rect: VerseLayoutRect
  colour: string
}

/** The RGBA pixels of `image` inside `rect`, clipped to the image. Empty when it misses. */
export function sampleRect(image: PixelImage, rect: VerseLayoutRect): number[] {
  const x0 = Math.max(0, Math.floor(rect.x))
  const y0 = Math.max(0, Math.floor(rect.y))
  const x1 = Math.min(image.width, Math.ceil(rect.x + rect.width))
  const y1 = Math.min(image.height, Math.ceil(rect.y + rect.height))
  const out: number[] = []
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const i = (y * image.width + x) * 4
      out.push(image.data[i]!, image.data[i + 1]!, image.data[i + 2]!, image.data[i + 3]!)
    }
  }
  return out
}

/**
 * How readable each text area is over the pixels behind it. The verdict is
 * the worst area, each taken at its worst tenth of pixels.
 */
export function judgeReadability(image: PixelImage, areas: TextArea[]): Readability {
  let worst = 21
  for (const a of areas) {
    const px = sampleRect(image, a.rect)
    if (px.length) worst = Math.min(worst, pixelsContrast(px, colourLuminance(a.colour)))
  }
  return verdict(worst)
}

/**
 * Measure how readable `verse` is in `theme`. Draws the theme with the words
 * left out (background, shade, overlays and any Box or Highlight plate), reads
 * the pixels once, and judges the verse, the reference and the label against
 * their colours. Returns null when there is no canvas to draw on.
 */
export function measureReadability(
  slideTheme: BroadcastTheme,
  verse: VerseRenderData,
  imageCache?: Map<string, HTMLImageElement>,
): Readability | null {
  if (typeof document === "undefined") return null
  // A chorus is judged in the chorus style. The resolved theme keeps its song
  // look but drops the chorus style, so drawing it again changes nothing.
  const resolved = songSlideTheme(slideTheme, verse)
  const theme: BroadcastTheme = verse.song
    ? { ...resolved, song: { ...songDesignOf(resolved), chorus: null } }
    : resolved
  const width = Math.round(theme.resolution.width * SAMPLE_SCALE)
  const height = Math.round(theme.resolution.height * SAMPLE_SCALE)
  const canvas = document.createElement("canvas")
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext("2d", { willReadFrequently: true })
  if (!ctx) return null
  const clear = "rgba(0,0,0,0)"
  // The words are drawn see-through, so only what sits behind them is read.
  // Plates for Box and Highlight still draw, because they are behind the words.
  const behind: BroadcastTheme = {
    ...theme,
    verseText: { ...theme.verseText, color: clear, shadow: null, outline: null },
    reference: { ...theme.reference, color: clear },
    label: theme.label ? { ...theme.label, color: clear } : theme.label,
    textEffect:
      theme.textEffect && (theme.textEffect.kind === "box" || theme.textEffect.kind === "highlight")
        ? theme.textEffect
        : null,
  }
  const opts = { scale: SAMPLE_SCALE, imageCache }
  renderVerse(ctx, behind, verse, opts)
  const metrics = computeVerseLayoutMetrics(ctx, theme, verse, opts)
  const areas: TextArea[] = []
  if (metrics.verseRect && !isLayerHidden(theme, "verse"))
    areas.push({ rect: metrics.verseRect, colour: theme.verseText.color })
  if (metrics.referenceRect && !isLayerHidden(theme, "reference"))
    areas.push({ rect: metrics.referenceRect, colour: theme.reference.color })
  const l = theme.label
  if (l?.text && !isLayerHidden(theme, "label")) {
    const k = SAMPLE_SCALE
    const rect = labelRect(ctx, { ...l, fontSize: l.fontSize * k, x: l.x * k, y: l.y * k })
    areas.push({ rect, colour: l.color })
  }
  return judgeReadability(ctx.getImageData(0, 0, width, height), areas)
}
