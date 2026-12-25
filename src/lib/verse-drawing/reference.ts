/** The reference line and the theme's label. */
import type { ThemeLabel, BroadcastTheme } from "@/types/broadcast"
import {
  fontOf,
  applyTextTransform,
  resolveTextTransform,
  resolveTextDecoration,
  drawTextDecorationLine,
} from "./words"
import { resolveHorizontalAlign, alignX, lineLeft, type VerseLayoutRect } from "./layout"
import { referenceStyleOf, drawLinePlate, drawBlockPlate, drawStyledText } from "../text-effects"

/** The box a theme label covers, in the same units as the label. */
export function labelRect(ctx: CanvasRenderingContext2D, label: ThemeLabel): VerseLayoutRect {
  ctx.save()
  ctx.font = fontOf(label, label.fontSize, "sans-serif")
  const width = Math.max(1, ctx.measureText(label.text).width)
  ctx.restore()
  return { x: label.x, y: label.y, width, height: label.fontSize * 1.25 }
}

export function drawLabel(ctx: CanvasRenderingContext2D, label: ThemeLabel): void {
  ctx.save()
  ctx.font = fontOf(label, label.fontSize, "sans-serif")
  ctx.fillStyle = label.color
  ctx.textBaseline = "top"
  ctx.textAlign = "left"
  ctx.fillText(label.text, label.x, label.y)
  ctx.restore()
}

export function drawReference(
  ctx: CanvasRenderingContext2D,
  theme: BroadcastTheme,
  text: string,
  textRectX: number,
  textRectWidth: number,
  y: number,
  reveal?: number,
): number {
  const ref = theme.reference
  const transformed = applyTextTransform(
    ref.uppercase ? text.toUpperCase() : text,
    resolveTextTransform(ref.textTransform),
  )
  const refAlign = resolveHorizontalAlign(ref.horizontalAlign, theme.layout.textAlign, false)
  const refDecoration = resolveTextDecoration(ref.textDecoration)

  ctx.save()
  // Reveal: the reference arrives during the second half of the build.
  if (reveal !== undefined) {
    ctx.globalAlpha = ctx.globalAlpha * Math.min(1, Math.max(0, reveal * 2 - 1))
  }
  ctx.font = fontOf(ref, ref.fontSize, "sans-serif")
  ctx.fillStyle = ref.color
  ctx.textBaseline = "top"

  if (ref.letterSpacing > 0) {
    try {
      ctx.letterSpacing = `${ref.letterSpacing}px`
    } catch {
      /* unsupported in some WebViews */
    }
  }

  const canvasAlign = refAlign === "justify" ? "left" : refAlign
  ctx.textAlign = canvasAlign
  const x = alignX(canvasAlign, textRectX, textRectWidth)
  const drawnWidth = Math.min(textRectWidth, Math.max(1, ctx.measureText(transformed).width))
  const style = referenceStyleOf(theme, 1)
  if (style.plate) {
    const left = lineLeft(canvasAlign, x, drawnWidth)
    if (style.plate.kind === "line")
      drawLinePlate(ctx, style.plate.color, left, y, drawnWidth, ref.fontSize)
    else
      drawBlockPlate(
        ctx,
        style.plate.color,
        { x: left, y, width: drawnWidth, height: ref.fontSize * 1.18 },
        ref.fontSize,
      )
  }
  drawStyledText(ctx, transformed, x, y, style)
  drawTextDecorationLine(
    ctx,
    refDecoration,
    ref.color,
    refAlign,
    x,
    y,
    drawnWidth,
    ref.fontSize,
    textRectX,
  )
  ctx.restore()

  return ref.fontSize * 1.5
}
