/** How many lines a block of words takes, and how tall it is. */
import type { BroadcastTheme, VerseRenderData, VerseSegment } from "@/types/broadcast"
import {
  applyTextTransform,
  resolveTextTransform,
  fontOf,
  wrapSong,
  wrapText,
  type TextWidth,
} from "./words"
import { resolveHorizontalAlign, columnLayout, type VerseLayoutRect } from "./layout"

/** Vertical space left for the verse text after the reference and its gap. */
export function calculateMaxAvailableVerseHeight(
  theme: BroadcastTheme,
  textRect: VerseLayoutRect,
  referenceHeight: number,
): number {
  const referenceGap = Math.max(
    0,
    // 0.5 x fontSize scales naturally with different themes
    theme.layout.referenceGap ?? theme.reference.fontSize * 0.5,
  )

  switch (theme.reference.position) {
    case "above":
      return textRect.height - referenceHeight
    case "below":
      return textRect.height - referenceHeight - referenceGap
    case "inline":
    default:
      return textRect.height
  }
}

/** Binary-search the largest verse font size that fits within `maxHeight`. */
export function calculateScaledFontSize(
  ctx: CanvasRenderingContext2D,
  theme: BroadcastTheme,
  verse: VerseRenderData,
  textRectWidth: number,
  maxHeight: number,
): number {
  const originalFontSize = theme.verseText.fontSize
  const minFontSize = Math.max(8, originalFontSize * 0.3) // Don't go below 30% of original or 8px

  let low = minFontSize
  let high = originalFontSize
  // When nothing fits, the smallest size runs over least.
  let bestFit = minFontSize

  while (low <= high) {
    const mid = Math.floor((low + high) / 2)

    // Simulate a temporary theme with the test font size
    const testTheme = {
      ...theme,
      verseText: {
        ...theme.verseText,
        fontSize: mid,
      },
    }

    // If I use this font size, how tall will the verse be?
    const metrics = measureVerseHeight(ctx, testTheme, verse, textRectWidth)

    // Check if the rendered verse is still too big to fit
    if (metrics.height <= maxHeight) {
      // Increase the font size
      bestFit = mid
      low = mid + 1
    } else {
      // Doesn't fit, decrease the font size
      high = mid - 1
    }
  }

  return bestFit
}

/** Compose a block's segments into the wrapped string (verse numbers inline
 *  when visible). Shared by measurement and drawing so they stay in lockstep. */
export function composeBlockText(segments: VerseSegment[], theme: BroadcastTheme): string {
  const vt = theme.verseText
  const vn = theme.verseNumbers
  let fullText = ""
  for (const segment of segments) {
    if (vn.visible && segment.verseNumber !== undefined) fullText += `${segment.verseNumber} `
    fullText += `${segment.text} `
  }
  return applyTextTransform(fullText.trim(), resolveTextTransform(vt.textTransform))
}

/** Set a block's font on `ctx`. The caller saves and restores `ctx`. */
function setBlockFont(ctx: CanvasRenderingContext2D, theme: BroadcastTheme, fontSize: number) {
  const vt = theme.verseText
  ctx.font = fontOf(vt, fontSize, "serif")
  if (vt.letterSpacing > 0) {
    try {
      ctx.letterSpacing = `${vt.letterSpacing}px`
    } catch {
      /* unsupported in some WebViews */
    }
  }
}

/**
 * How a verse's words wrap. Measuring and drawing both ask here, so they
 * agree. Justified rows are stretched to the edge, so they fill up first.
 */
export function wrapFor(theme: BroadcastTheme, verse: VerseRenderData): typeof wrapSong {
  const align = resolveHorizontalAlign(
    theme.verseText.horizontalAlign,
    theme.layout.textAlign,
    true,
  )
  return verse.song && align !== "justify" ? wrapSong : wrapText
}

/** How wide the widest word of a block draws at `fontSize`, as {@link wrapText} splits words. */
export function widestWord(
  ctx: CanvasRenderingContext2D,
  theme: BroadcastTheme,
  segments: VerseSegment[],
  fontSize: number,
): number {
  ctx.save()
  try {
    setBlockFont(ctx, theme, fontSize)
    let widest = 0
    for (const word of composeBlockText(segments, theme).split(/[ \n]/)) {
      widest = Math.max(widest, ctx.measureText(word).width)
    }
    return widest
  } finally {
    ctx.restore()
  }
}

/**
 * The lines a block of verse words wraps to at `fontSize`, with the theme's
 * font, spacing and text case, exactly as the verse draws. Passage splitting
 * measures with it so its breaks match the screen. `textWidth`, when given,
 * measures in the font this sets, and may answer from what it measured before.
 */
export function verseLines(
  ctx: CanvasRenderingContext2D,
  theme: BroadcastTheme,
  segments: VerseSegment[],
  width: number,
  fontSize: number,
  textWidth?: TextWidth,
): string[] {
  ctx.save()
  try {
    setBlockFont(ctx, theme, fontSize)
    return wrapText(ctx, composeBlockText(segments, theme), width, textWidth)
  } finally {
    ctx.restore()
  }
}

/**
 * Measure one block of segments wrapped at an explicit `fontSize`. The theme's
 * verseText font, weight, spacing and align still apply. Only the size changes.
 * Returns its rendered height and widest line. {@link measureVerseHeight} uses
 * it for both the primary and the bilingual secondary block, so they measure
 * the same way at their own sizes.
 */
function measureBlockHeight(
  ctx: CanvasRenderingContext2D,
  theme: BroadcastTheme,
  segments: VerseSegment[],
  textRectWidth: number,
  fontSize: number,
  wrap: typeof wrapSong,
): { height: number; maxLineWidth: number } {
  const vt = theme.verseText
  const verseAlign = resolveHorizontalAlign(vt.horizontalAlign, theme.layout.textAlign, true)
  const lineHeightPx = fontSize * vt.lineHeight
  ctx.save()
  setBlockFont(ctx, theme, fontSize)
  const lines = wrap(ctx, composeBlockText(segments, theme), textRectWidth)
  let maxLineWidth = 0
  for (const [index, line] of lines.entries()) {
    const isJustifiedLine = verseAlign === "justify" && index < lines.length - 1 && /\s+/.test(line)
    const width = isJustifiedLine ? textRectWidth : ctx.measureText(line).width
    if (width > maxLineWidth) maxLineWidth = width
  }
  ctx.restore()
  return {
    height: Math.max(lineHeightPx, lines.length * lineHeightPx),
    maxLineWidth: Math.max(1, maxLineWidth),
  }
}

/**
 * Combine the primary and bilingual secondary blocks laid out as two
 * side-by-side columns, without a canvas. The columns are top-aligned, so the
 * combined height is the taller column. The gap between columns is
 * horizontal, so no vertical gap is added. The combined width is
 * `fullTextWidth` because the two columns span it, and it feeds the verse
 * bounding rect used for centering and the editor hit-box. With no secondary
 * it returns the primary unchanged. Exported for unit tests.
 */
export function combineColumnHeights(
  primary: { height: number; maxLineWidth: number },
  secondary: { height: number; maxLineWidth: number } | null,
  fullTextWidth: number,
): { height: number; maxLineWidth: number } {
  if (!secondary) return primary
  return {
    height: Math.max(primary.height, secondary.height),
    maxLineWidth: fullTextWidth,
  }
}

/**
 * Total rendered height and widest extent of a verse, including the bilingual
 * secondary block when present. In bilingual mode the two stanzas are columns
 * with the same font size, each wrapped at its own half width. The height is
 * the taller column and the extent is the full text width. The binary search
 * in {@link calculateScaledFontSize} calls this with a temporary theme set to
 * the test size, so the taller column shrinks until it fits.
 */
export function measureVerseHeight(
  ctx: CanvasRenderingContext2D,
  theme: BroadcastTheme,
  verse: VerseRenderData,
  textRectWidth: number,
  wrap = wrapFor(theme, verse),
): { height: number; maxLineWidth: number } {
  const fontSize = theme.verseText.fontSize
  if (!verse.secondary) {
    // Single-language path, measured at the full text width.
    const primary = measureBlockHeight(ctx, theme, verse.segments, textRectWidth, fontSize, wrap)
    return combineColumnHeights(primary, null, textRectWidth)
  }
  // Bilingual: each column wraps at its half-width budget, equal font size.
  const { columnWidth } = columnLayout(0, textRectWidth)
  const primary = measureBlockHeight(ctx, theme, verse.segments, columnWidth, fontSize, wrap)
  const secondary = measureBlockHeight(
    ctx,
    theme,
    verse.secondary.segments,
    columnWidth,
    fontSize,
    wrap,
  )
  return combineColumnHeights(primary, secondary, textRectWidth)
}
