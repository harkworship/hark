/** Works out where a passage's words go. */
import type { BroadcastTheme, VerseRenderData, RenderOptions } from "@/types/broadcast"
import { computeSongMetrics } from "./song-layout"
import { scaleMetrics } from "./scale"
import {
  anchorPosition,
  resolveHorizontalAlign,
  resolveVerticalAlign,
  alignX,
  alignY,
  rectForAlignedText,
  type VerseLayoutMetrics,
  type VerseLayoutRect,
} from "./layout"
import {
  calculateMaxAvailableVerseHeight,
  measureVerseHeight,
  calculateScaledFontSize,
} from "./measure"
import { applyTextTransform, resolveTextTransform, fontOf } from "./words"

export function computeVerseLayoutMetrics(
  ctx: CanvasRenderingContext2D,
  theme: BroadcastTheme,
  verse: VerseRenderData | null,
  options?: RenderOptions,
): VerseLayoutMetrics {
  const metrics = verse?.song
    ? computeSongMetrics(ctx, theme, verse)
    : layOutVerse(ctx, theme, verse)
  return scaleMetrics(metrics, options?.scale ?? 1)
}

/** Where a passage's words go at the theme's full size. */
export function layOutVerse(
  ctx: CanvasRenderingContext2D,
  theme: BroadcastTheme,
  verse: VerseRenderData | null,
): VerseLayoutMetrics {
  const canvasW = theme.resolution.width
  const canvasH = theme.resolution.height
  const layout = theme.layout

  const bgW = (layout.backgroundWidth / 100) * canvasW
  const bgH = (layout.backgroundHeight / 100) * canvasH
  const textAreaW = (layout.textAreaWidth / 100) * bgW
  const textAreaH = (layout.textAreaHeight / 100) * bgH
  const pos = anchorPosition(
    layout.anchor,
    textAreaW,
    textAreaH,
    canvasW,
    canvasH,
    layout.offsetX,
    layout.offsetY,
  )

  const pad = layout.padding
  const textRectX = pos.x + pad.left
  const textRectY = pos.y + pad.top
  const textRectW = textAreaW - pad.left - pad.right
  const textRectH = textAreaH - pad.top - pad.bottom
  const textAreaRect: VerseLayoutRect = {
    x: pos.x,
    y: pos.y,
    width: textAreaW,
    height: textAreaH,
  }
  const textRect: VerseLayoutRect = {
    x: textRectX,
    y: textRectY,
    width: textRectW,
    height: textRectH,
  }

  if (!verse) {
    return {
      theme,
      textAreaRect,
      textRect,
      referenceRect: null,
      verseRect: null,
    }
  }

  const referenceHeight = theme.reference.fontSize * 1.5
  const verseAlign = resolveHorizontalAlign(
    theme.verseText.horizontalAlign,
    theme.layout.textAlign,
    true,
  )
  const referenceAlign = resolveHorizontalAlign(
    theme.reference.horizontalAlign,
    theme.layout.textAlign,
    false,
  )
  const blockVerticalAlign = resolveVerticalAlign(
    theme.reference.position === "above"
      ? (theme.reference.verticalAlign ?? theme.verseText.verticalAlign)
      : (theme.verseText.verticalAlign ?? theme.reference.verticalAlign),
  )
  const referenceGap = Math.max(0, theme.layout.referenceGap ?? theme.reference.fontSize * 0.5)
  // A verse too tall for its room shrinks, and the block is placed by its
  // shrunk height, so a middle or bottom aligned verse stays inside the box.
  const room = calculateMaxAvailableVerseHeight(
    theme,
    textRect,
    Math.min(referenceHeight, textRectH),
  )
  // Words start at the size their slide was split for: the Word size, or the
  // size part of a long verse was cut at. So they keep the lines they were given.
  const atSize = (fontSize: number): BroadcastTheme => ({
    ...theme,
    verseText: { ...theme.verseText, fontSize },
  })
  let verseFontSize = theme.verseText.fontSize * (verse.textScale ?? 1)
  let verseMetrics = measureVerseHeight(ctx, atSize(verseFontSize), verse, textRectW)
  if (verseMetrics.height > room) {
    verseFontSize = calculateScaledFontSize(ctx, atSize(verseFontSize), verse, textRectW, room)
    verseMetrics = measureVerseHeight(ctx, atSize(verseFontSize), verse, textRectW)
  }
  // One word wider than the box, such as a long name at a big Word size on a
  // square screen, shrinks the words until it fits across.
  for (let i = 0; i < 3 && verseMetrics.maxLineWidth > textRectW + 0.5; i++) {
    verseFontSize = Math.floor((verseFontSize * textRectW) / verseMetrics.maxLineWidth)
    verseMetrics = measureVerseHeight(ctx, atSize(verseFontSize), verse, textRectW)
  }
  const verseHeight = verseMetrics.height
  const verseDrawX = alignX(verseAlign === "justify" ? "left" : verseAlign, textRectX, textRectW)
  const referenceDrawX = alignX(
    referenceAlign === "justify" ? "left" : referenceAlign,
    textRectX,
    textRectW,
  )

  const refText = applyTextTransform(
    theme.reference.uppercase ? verse.reference.toUpperCase() : verse.reference,
    resolveTextTransform(theme.reference.textTransform),
  )
  ctx.save()
  ctx.font = fontOf(theme.reference, theme.reference.fontSize, "sans-serif")
  const referenceWidth = Math.max(1, Math.min(textRectW, ctx.measureText(refText).width))
  ctx.restore()

  const blockHeight =
    theme.reference.position === "above"
      ? referenceHeight + verseHeight
      : theme.reference.position === "below"
        ? verseHeight + referenceGap + referenceHeight
        : verseHeight + referenceHeight
  const blockStartY = alignY(blockVerticalAlign, textRectY, textRectH, blockHeight)

  let referenceRect: VerseLayoutRect
  let verseRect: VerseLayoutRect
  if (theme.reference.position === "above") {
    const refY = blockStartY
    const verseY = blockStartY + referenceHeight
    referenceRect = rectForAlignedText(
      referenceAlign === "justify" ? "left" : referenceAlign,
      referenceDrawX,
      refY,
      referenceWidth,
      referenceHeight,
      textRect,
    )
    verseRect = rectForAlignedText(
      verseAlign === "justify" ? "left" : verseAlign,
      verseDrawX,
      verseY,
      verseMetrics.maxLineWidth,
      verseHeight,
      textRect,
    )
  } else if (theme.reference.position === "below") {
    const verseY = blockStartY
    const refY = blockStartY + verseHeight + referenceGap
    verseRect = rectForAlignedText(
      verseAlign === "justify" ? "left" : verseAlign,
      verseDrawX,
      verseY,
      verseMetrics.maxLineWidth,
      verseHeight,
      textRect,
    )
    referenceRect = rectForAlignedText(
      referenceAlign === "justify" ? "left" : referenceAlign,
      referenceDrawX,
      refY,
      referenceWidth,
      referenceHeight,
      textRect,
    )
  } else {
    const verseY = blockStartY
    const refY = blockStartY + verseHeight
    verseRect = rectForAlignedText(
      verseAlign === "justify" ? "left" : verseAlign,
      verseDrawX,
      verseY,
      verseMetrics.maxLineWidth,
      verseHeight,
      textRect,
    )
    referenceRect = rectForAlignedText(
      referenceAlign === "justify" ? "left" : referenceAlign,
      referenceDrawX,
      refY,
      referenceWidth,
      referenceHeight,
      textRect,
    )
  }

  const verseOverflow = verseHeight > room + 0.5
  return {
    theme,
    textAreaRect,
    textRect,
    referenceRect,
    verseRect,
    verseFontSize,
    verseOverflow,
  }
}
