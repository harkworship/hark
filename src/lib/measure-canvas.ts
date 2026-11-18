import type { BroadcastTheme, VerseSegment } from "@/types/broadcast"
import type { LineMeasurer, ReflowConfig } from "./passage-reflow"
import { wrapText } from "./verse-renderer"

/** Verse font as a fraction of the theme size below which we split rather than shrink. */
const MIN_FONT_RATIO = 0.6

let cachedCtx: CanvasRenderingContext2D | null | undefined

function measuringCtx(): CanvasRenderingContext2D | null {
  if (cachedCtx === undefined) {
    cachedCtx =
      typeof document === "undefined"
        ? null
        : document.createElement("canvas").getContext("2d")
  }
  return cachedCtx
}

/**
 * The verse-text box (1920×1080 design px) a passage must reflow within: the
 * text rect minus the reference line + gap. Mirrors the layout math in
 * `computeVerseLayoutMetrics`, kept ctx-free so it runs without a canvas.
 */
function verseBox(theme: BroadcastTheme): { width: number; height: number } {
  const { layout: L, resolution: res } = theme
  const bgW = (L.backgroundWidth / 100) * res.width
  const bgH = (L.backgroundHeight / 100) * res.height
  const areaW = (L.textAreaWidth / 100) * bgW
  const areaH = (L.textAreaHeight / 100) * bgH
  const width = areaW - L.padding.left - L.padding.right
  const innerH = areaH - L.padding.top - L.padding.bottom
  const referenceHeight = theme.reference.fontSize * 1.5
  const referenceGap = Math.max(0, L.referenceGap ?? theme.reference.fontSize * 0.5)
  return {
    width: Math.max(1, width),
    height: Math.max(1, innerH - referenceHeight - referenceGap),
  }
}

/** Reflow geometry + font bounds derived from a scripture/song broadcast theme. */
export function verseReflowConfig(theme: BroadcastTheme): ReflowConfig {
  const box = verseBox(theme)
  const targetFontSize = theme.verseText.fontSize
  return {
    targetFontSize,
    minFontSize: Math.max(8, Math.round(targetFontSize * MIN_FONT_RATIO)),
    lineHeight: theme.verseText.lineHeight,
    boxWidth: box.width,
    boxHeight: box.height,
  }
}

/** Compose a page's segments into the string the renderer wraps (verse numbers
 *  inline when visible). Mirrors `drawVerseText` / `measureVerseHeight`. */
function composePageText(segments: VerseSegment[], showVerseNumbers: boolean): string {
  let text = ""
  for (const s of segments) {
    if (showVerseNumbers && s.verseNumber !== undefined) text += `${s.verseNumber} `
    text += `${s.text} `
  }
  return text.trim()
}

/**
 * A wrapped-line-count measurer over an offscreen canvas using the renderer's
 * own `wrapText`, so pagination breaks match the drawn layout. Falls back to a
 * proportional estimate where no canvas exists (tests / SSR).
 */
export function makeVerseMeasurer(theme: BroadcastTheme, boxWidth: number): LineMeasurer {
  const vt = theme.verseText
  const showNumbers = theme.verseNumbers.visible
  return (segments, fontSize) => {
    const text = composePageText(segments, showNumbers)
    const ctx = measuringCtx()
    if (ctx) {
      ctx.font = `${vt.fontWeight} ${fontSize}px "${vt.fontFamily}", serif`
      return Math.max(1, wrapText(ctx, text, boxWidth).length)
    }
    const charsPerLine = Math.max(1, Math.floor(boxWidth / (fontSize * 0.5)))
    return Math.max(1, Math.ceil(text.length / charsPerLine))
  }
}
