/** The words of a verse, in one column or two. */
import type { BroadcastTheme, VerseRenderData, VerseSegment } from "@/types/broadcast"
import {
  SECONDARY_ALPHA_FACTOR,
  resolveHorizontalAlign,
  alignX,
  lineLeft,
  columnLayout,
} from "./layout"
import { resolveTextDecoration, fontOf, wrapText, drawTextDecorationLine } from "./words"
import { composeBlockText } from "./measure"
import { verseStyleOf, drawStyledText, drawBlockPlate, drawLinePlate } from "../text-effects"

export function drawVerseText(
  ctx: CanvasRenderingContext2D,
  theme: BroadcastTheme,
  verse: VerseRenderData,
  textRectX: number,
  textRectWidth: number,
  startY: number,
  scaledFontSize?: number,
  reveal?: number,
  secondaryAlpha = SECONDARY_ALPHA_FACTOR,
): number {
  const vt = theme.verseText
  const verseAlign = resolveHorizontalAlign(vt.horizontalAlign, theme.layout.textAlign, true)
  const verseDecoration = resolveTextDecoration(vt.textDecoration)
  const actualFontSize = scaledFontSize ?? vt.fontSize

  /**
   * Draw one text block, the primary stanza or the bilingual secondary one,
   * within the rect [`blockX`, `blockWidth`] starting at `blockStartY`. Returns
   * the Y just past its last line. Both blocks take font family, weight,
   * alignment, shadow and outline from the theme. Only `fontSize` differs.
   * Wrapping, alignment, justification and decoration are relative to the
   * block's own rect, so a column lays out within its half and center
   * alignment centers within the half. `decorationFontSize` sizes the
   * underline and strike offset. The primary passes vt.fontSize. When `reveal`
   * is undefined the block draws fully.
   */
  const drawBlock = (
    segments: VerseSegment[],
    fontSize: number,
    blockStartY: number,
    decorationFontSize: number,
    blockX: number,
    blockWidth: number,
  ): number => {
    const lineHeightPx = fontSize * vt.lineHeight

    ctx.save()
    ctx.font = fontOf(vt, fontSize, "serif")
    ctx.fillStyle = vt.color
    ctx.textBaseline = "top"
    ctx.textAlign = verseAlign === "justify" ? "left" : verseAlign

    if (vt.letterSpacing > 0) {
      try {
        ctx.letterSpacing = `${vt.letterSpacing}px`
      } catch {
        /* unsupported in some WebViews */
      }
    }

    const fullText = composeBlockText(segments, theme)
    const wrappedLines = wrapText(ctx, fullText, blockWidth)

    let currentY = blockStartY
    const x = alignX(verseAlign === "justify" ? "left" : verseAlign, blockX, blockWidth)

    const style = verseStyleOf(theme, 1)
    const drawStyledLine = (line: string, drawX: number, drawY: number) =>
      drawStyledText(ctx, line, drawX, drawY, style)
    const lineWidthOf = (index: number, line: string) =>
      verseAlign === "justify" && index < wrappedLines.length - 1 && /\s+/.test(line)
        ? blockWidth
        : Math.min(blockWidth, Math.max(1, ctx.measureText(line).width))
    const plateAlign = verseAlign === "justify" ? "left" : verseAlign
    if (style.plate?.kind === "block" && wrappedLines.length > 0) {
      // One rounded plate around every line in the block. It is part of the
      // text effect, like Highlight's line plate, so it fades in with the
      // reveal and is full once the last line is in. Shade is the backdrop.
      let left = Infinity
      let right = -Infinity
      for (const [index, line] of wrappedLines.entries()) {
        const w = lineWidthOf(index, line)
        const l = lineLeft(plateAlign, x, w)
        left = Math.min(left, l)
        right = Math.max(right, l + w)
      }
      const height = (wrappedLines.length - 1) * lineHeightPx + fontSize * 1.18
      ctx.save()
      if (reveal !== undefined) ctx.globalAlpha *= Math.min(1, Math.max(0, reveal))
      drawBlockPlate(
        ctx,
        style.plate.color,
        { x: left, y: blockStartY, width: right - left, height },
        fontSize,
      )
      ctx.restore()
    }

    for (const [index, line] of wrappedLines.entries()) {
      // Reveal: lines fade in sequentially with progress (later lines still hidden).
      const lineAlpha =
        reveal === undefined ? 1 : Math.min(1, Math.max(0, reveal * wrappedLines.length - index))
      if (lineAlpha <= 0) break
      ctx.save()
      ctx.globalAlpha = ctx.globalAlpha * lineAlpha
      if (style.plate?.kind === "line") {
        const w = lineWidthOf(index, line)
        drawLinePlate(ctx, style.plate.color, lineLeft(plateAlign, x, w), currentY, w, fontSize)
      }
      const isJustifiedLine =
        verseAlign === "justify" && index < wrappedLines.length - 1 && /\s+/.test(line)
      if (isJustifiedLine) {
        const words = line.trim().split(/\s+/).filter(Boolean)
        if (words.length > 1) {
          const wordsWidth = words.reduce((sum, word) => sum + ctx.measureText(word).width, 0)
          const gap = (blockWidth - wordsWidth) / (words.length - 1)
          let cursorX = blockX
          for (const word of words) {
            drawStyledLine(word, cursorX, currentY)
            cursorX += ctx.measureText(word).width + gap
          }
        } else {
          drawStyledLine(line, blockX, currentY)
        }
        drawTextDecorationLine(
          ctx,
          verseDecoration,
          vt.color,
          "left",
          blockX,
          currentY,
          blockWidth,
          decorationFontSize,
          blockX,
        )
      } else {
        drawStyledLine(line, x, currentY)
        const lineWidth = Math.min(blockWidth, Math.max(1, ctx.measureText(line).width))
        drawTextDecorationLine(
          ctx,
          verseDecoration,
          vt.color,
          verseAlign,
          x,
          currentY,
          lineWidth,
          decorationFontSize,
          blockX,
        )
      }
      ctx.restore()
      currentY += lineHeightPx
    }

    ctx.restore()
    return currentY
  }

  if (verse.secondary) {
    // Two columns, primary left and secondary right, same font size, both
    // starting at the same Y. computeVerseLayoutMetrics already centered the
    // combined block using the taller column's height, so both draw from
    // `startY`.
    const { columnWidth, primaryX, secondaryX } = columnLayout(textRectX, textRectWidth)
    // Primary column. Decoration uses vt.fontSize, matching the single-language path.
    const primaryEndY = drawBlock(
      verse.segments,
      actualFontSize,
      startY,
      vt.fontSize,
      primaryX,
      columnWidth,
    )
    // Secondary column, muted so the primary reads first. During a line-by-line
    // reveal it draws only at the end. The reveal steps through the primary
    // stanza alone because mixing two languages mid-build looks cluttered, so
    // the secondary appears once the primary is fully on.
    let secondaryEndY = startY
    if (reveal === undefined || reveal >= 1) {
      ctx.save()
      ctx.globalAlpha = ctx.globalAlpha * secondaryAlpha
      secondaryEndY = drawBlock(
        verse.secondary.segments,
        actualFontSize,
        startY,
        actualFontSize,
        secondaryX,
        columnWidth,
      )
      ctx.restore()
    }
    return Math.max(primaryEndY, secondaryEndY) - startY
  }

  // Single-language path. Decoration uses vt.fontSize and the block spans the
  // full text rect.
  const endY = drawBlock(
    verse.segments,
    actualFontSize,
    startY,
    vt.fontSize,
    textRectX,
    textRectWidth,
  )
  return endY - startY
}
