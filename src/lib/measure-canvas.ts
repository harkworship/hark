import type { BroadcastTheme, VerseRenderData } from "@/types/broadcast"
import type { AcrossSize, LineMeasurer, ReflowConfig } from "./passage-reflow"
import type { SongSlideFits } from "./song-slides"
import { computeVerseLayoutMetrics, songWordsReach, verseLines, widestWord } from "./verse-renderer"

/**
 * When words may shrink to fit, they stay at least this share of the theme's
 * size. Below it, a passage or a hymn section goes onto more slides rather
 * than shrinking further.
 */
export const READABLE_RATIO = 0.75

/**
 * The smallest share of the theme's size words may shrink to. With `large`
 * on (Keep words large in Settings) they never shrink: what doesn't fit goes
 * to the next slide instead.
 */
export function wordFloor(large: boolean): number {
  return large ? 1 : READABLE_RATIO
}

let cachedCtx: CanvasRenderingContext2D | null | undefined

export function measuringCtx(): CanvasRenderingContext2D | null {
  if (cachedCtx === undefined) {
    cachedCtx =
      typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d")
  }
  return cachedCtx
}

let fontsLoaded = 0
let watchingFonts = false
const fontListeners = new Set<() => void>()

/**
 * Counts web fonts that finished loading. Text measured before a font loads
 * used a stand-in font, so a cache of measurements starts again when it moves.
 */
export function fontGeneration(): number {
  if (!watchingFonts && typeof document !== "undefined" && document.fonts?.addEventListener) {
    watchingFonts = true
    document.fonts.addEventListener("loadingdone", () => {
      fontsLoaded++
      for (const listener of [...fontListeners]) listener()
    })
  }
  return fontsLoaded
}

/**
 * Call `listener` each time web fonts finish loading, after measurements made
 * before then are dropped. Passages and hymns may split differently then.
 */
export function onFontsLoaded(listener: () => void): () => void {
  fontGeneration()
  fontListeners.add(listener)
  return () => {
    fontListeners.delete(listener)
  }
}

/**
 * The verse-text box (design px) a passage must reflow within: the text rect
 * minus the room the reference takes. Mirrors `computeVerseLayoutMetrics`,
 * kept ctx-free so it runs without a canvas.
 */
function verseBox(theme: BroadcastTheme): { width: number; height: number } {
  const { layout: L, resolution: res } = theme
  const bgW = (L.backgroundWidth / 100) * res.width
  const bgH = (L.backgroundHeight / 100) * res.height
  const areaW = (L.textAreaWidth / 100) * bgW
  const areaH = (L.textAreaHeight / 100) * bgH
  const width = areaW - L.padding.left - L.padding.right
  const innerH = areaH - L.padding.top - L.padding.bottom
  const referenceHeight = Math.min(theme.reference.fontSize * 1.5, Math.max(0, innerH))
  const referenceGap = Math.max(0, L.referenceGap ?? theme.reference.fontSize * 0.5)
  // A reference above sits right on the words. Below, the gap comes between.
  const room =
    theme.reference.position === "below"
      ? innerH - referenceHeight - referenceGap
      : innerH - referenceHeight
  return { width: Math.max(1, width), height: Math.max(1, room) }
}

/**
 * Reflow geometry + font bounds derived from a scripture/song broadcast theme.
 * With `large` the smallest size is the theme's own.
 */
export function verseReflowConfig(theme: BroadcastTheme, large: boolean): ReflowConfig {
  const box = verseBox(theme)
  const targetFontSize = theme.verseText.fontSize
  return {
    targetFontSize,
    minFontSize: large ? targetFontSize : Math.max(8, Math.round(targetFontSize * READABLE_RATIO)),
    lineHeight: theme.verseText.lineHeight,
    boxWidth: box.width,
    boxHeight: box.height,
  }
}

/**
 * The lines a page wraps to, over an offscreen canvas using the renderer's
 * own wrapping, so pagination breaks match the drawn layout. Falls back to a
 * proportional estimate where no canvas exists (tests / SSR).
 */
export function makeVerseMeasurer(theme: BroadcastTheme, boxWidth: number): LineMeasurer {
  const showNumbers = theme.verseNumbers.visible
  // Splitting a long verse wraps the same line starts many times over, so
  // each width is measured once. The theme is fixed, so the size and the
  // words are the whole key.
  const widths = new Map<string, number>()
  return (segments, fontSize) => {
    const ctx = measuringCtx()
    if (ctx) {
      const textWidth = (text: string) => {
        const key = `${fontSize}\u0000${text}`
        let w = widths.get(key)
        if (w === undefined) widths.set(key, (w = ctx.measureText(text).width))
        return w
      }
      return verseLines(ctx, theme, segments, boxWidth, fontSize, textWidth)
    }
    // About half the font size a character.
    const charsPerLine = Math.max(1, Math.floor(boxWidth / (fontSize * 0.5)))
    const lines: string[] = []
    let line = ""
    for (const s of segments) {
      const number = showNumbers && s.verseNumber !== undefined ? [String(s.verseNumber)] : []
      for (const word of [...number, ...s.text.split(/\s+/).filter(Boolean)]) {
        const next = line ? `${line} ${word}` : word
        if (next.length > charsPerLine && line) {
          lines.push(line)
          line = word
        } else line = next
      }
    }
    lines.push(line)
    return lines
  }
}

/**
 * The size a verse's widest word fits across the box at, found the way the
 * renderer shrinks a word that runs past the edge, so both land on one size.
 * Without a canvas every word is taken to fit.
 */
export function makeAcrossSize(theme: BroadcastTheme, boxWidth: number): AcrossSize {
  return (seg, fontSize) => {
    const ctx = measuringCtx()
    if (!ctx) return fontSize
    let size = fontSize
    for (let i = 0; i < 3; i++) {
      const widest = widestWord(ctx, theme, [seg], size)
      if (widest <= boxWidth + 0.5) break
      size = Math.floor((size * boxWidth) / widest)
    }
    return size
  }
}

const runsOver = new WeakMap<
  VerseRenderData,
  { theme: BroadcastTheme; fonts: number; runs: boolean }
>()

/**
 * Whether a hymn's or passage's frame runs past its box when `theme`, shaped
 * for the screen, draws it, even at the smallest size the words shrink to. A
 * frame split for a much smaller theme or a wider screen can. False for a
 * title slide and where no canvas exists.
 */
export function frameRunsOver(theme: BroadcastTheme, frame: VerseRenderData): boolean {
  if (frame.song?.kind === "title") return false
  const ctx = measuringCtx()
  if (!ctx) return false
  const fonts = fontGeneration()
  const hit = runsOver.get(frame)
  if (hit?.theme === theme && hit.fonts === fonts) return hit.runs
  const metrics = computeVerseLayoutMetrics(ctx, theme, frame)
  const runs = (frame.song ? metrics.song?.fit?.overflow : metrics.verseOverflow) ?? false
  runsOver.set(frame, { theme, fonts, runs })
  return runs
}

/** Which slides have already been measured against a theme, by their words. */
const songFitCache = new WeakMap<BroadcastTheme, { fonts: number; known: Map<string, boolean> }>()

function songFitKey(render: VerseRenderData, large: boolean, size: number): string {
  const words = (segments: { text: string }[] | undefined) =>
    (segments ?? []).map((s) => s.text).join("\n")
  return `${large ? "L" : ""}${size}\u0000${render.song?.kind ?? ""}\u0000${words(render.segments)}\u0000${words(render.secondary?.segments)}`
}

/**
 * Whether a hymn slide's words fit `theme` (already shaped for the screen)
 * at a readable size: not running over, and at least {@link wordFloor} of
 * the layout's size. With `large` that is the full size. `size` is the Word
 * size setting as a share, so the words are tried as big as they will draw.
 * Undefined where no canvas exists, so sections stay whole there.
 */
export function makeSongFits(
  theme: BroadcastTheme,
  large: boolean,
  size = 1,
): SongSlideFits | undefined {
  const ctx = measuringCtx()
  if (!ctx) return undefined
  const fonts = fontGeneration()
  let seen = songFitCache.get(theme)
  if (seen?.fonts !== fonts) songFitCache.set(theme, (seen = { fonts, known: new Map() }))
  const known = seen.known
  const floor = wordFloor(large)
  return (render) => {
    const key = songFitKey(render, large, size)
    const hit = known.get(key)
    if (hit !== undefined) return hit
    const words = size === 1 ? render : { ...render, textScale: size }
    const ok = songWordsReach(ctx, theme, words, floor) ?? true
    known.set(key, ok)
    return ok
  }
}
