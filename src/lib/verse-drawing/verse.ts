/** Works out where a passage's words go. */
import type { BroadcastTheme, VerseRenderData, RenderOptions } from "@/types/broadcast"
import { computeSongMetrics } from "./song-layout"
import { buildScaledTheme } from "./theme-scale"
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
  if (verse?.song) return computeSongMetrics(ctx, theme, verse, options)
  const scale = options?.scale ?? 1
  const scaledTheme = buildScaledTheme(theme, scale)
  const canvasW = scaledTheme.resolution.width
  const canvasH = scaledTheme.resolution.height
  const layout = scaledTheme.layout

  const bgW = (layout.backgroundWidth / 100) * canvasW
  const bgH = (layout.backgroundHeight / 100) * canvasH
  const textAreaW = (layout.textAreaWidth / 100) * bgW
  const textAreaH = (layout.textAreaHeight / 100) * bgH
  const globalOffsetX = (options?.offsetX ?? 0) + layout.offsetX
  const globalOffsetY = (options?.offsetY ?? 0) + layout.offsetY
  const pos = anchorPosition(
    layout.anchor,
    textAreaW,
    textAreaH,
    canvasW,
    canvasH,
    globalOffsetX,
    globalOffsetY,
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
      scaledTheme,
      textAreaRect,
      textRect,
      referenceRect: null,
      verseRect: null,
    }
  }

  const referenceHeight = scaledTheme.reference.fontSize * 1.5
  const verseAlign = resolveHorizontalAlign(
    scaledTheme.verseText.horizontalAlign,
    scaledTheme.layout.textAlign,
    true,
  )
  const referenceAlign = resolveHorizontalAlign(
    scaledTheme.reference.horizontalAlign,
    scaledTheme.layout.textAlign,
    false,
  )
  const blockVerticalAlign = resolveVerticalAlign(
    scaledTheme.reference.position === "above"
      ? (scaledTheme.reference.verticalAlign ?? scaledTheme.verseText.verticalAlign)
      : (scaledTheme.verseText.verticalAlign ?? scaledTheme.reference.verticalAlign),
  )
  const referenceGap = Math.max(
    0,
    scaledTheme.layout.referenceGap ?? scaledTheme.reference.fontSize * 0.5,
  )
  // A verse too tall for its room shrinks, and the block is placed by its
  // shrunk height, so a middle or bottom aligned verse stays inside the box.
  const room = calculateMaxAvailableVerseHeight(
    scaledTheme,
    textRect,
    Math.min(referenceHeight, textRectH),
  )
  // Words start at the size their slide was split for: the Word size, or the
  // size part of a long verse was cut at. So they keep the lines they were given.
  const atSize = (fontSize: number): BroadcastTheme => ({
    ...scaledTheme,
    verseText: { ...scaledTheme.verseText, fontSize },
  })
  let verseFontSize = scaledTheme.verseText.fontSize * (verse.textScale ?? 1)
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
    scaledTheme.reference.uppercase ? verse.reference.toUpperCase() : verse.reference,
    resolveTextTransform(scaledTheme.reference.textTransform),
  )
  ctx.save()
  ctx.font = fontOf(scaledTheme.reference, scaledTheme.reference.fontSize, "sans-serif")
  const referenceWidth = Math.max(1, Math.min(textRectW, ctx.measureText(refText).width))
  ctx.restore()

  const blockHeight =
    scaledTheme.reference.position === "above"
      ? referenceHeight + verseHeight
      : scaledTheme.reference.position === "below"
        ? verseHeight + referenceGap + referenceHeight
        : verseHeight + referenceHeight
  const blockStartY = alignY(blockVerticalAlign, textRectY, textRectH, blockHeight)

  let referenceRect: VerseLayoutRect
  let verseRect: VerseLayoutRect
  if (scaledTheme.reference.position === "above") {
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
  } else if (scaledTheme.reference.position === "below") {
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
    scaledTheme,
    textAreaRect,
    textRect,
    referenceRect,
    verseRect,
    verseFontSize,
    verseOverflow,
  }
}
