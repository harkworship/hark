/**
 * Every slide is laid out at its theme's full size, whatever size it draws at,
 * and the canvas shrinks it. So a tile on the desk breaks its lines and leaves
 * its gaps where the room does.
 */
import type { VerseLayoutMetrics, VerseLayoutRect } from "./layout"

/** Canvas pixels in one unit of drawing, for shadows and blurs, which ignore the canvas's own scale. */
export function pixelsPerUnit(ctx: CanvasRenderingContext2D): number {
  const { a, b } = ctx.getTransform()
  return Math.hypot(a, b)
}

/** The places in `m` at the size the slide is drawn. */
export function scaleMetrics(m: VerseLayoutMetrics, k: number): VerseLayoutMetrics {
  const rect = (r: VerseLayoutRect) => ({
    x: r.x * k,
    y: r.y * k,
    width: r.width * k,
    height: r.height * k,
  })
  return {
    ...m,
    textAreaRect: rect(m.textAreaRect),
    textRect: rect(m.textRect),
    referenceRect: m.referenceRect && rect(m.referenceRect),
    verseRect: m.verseRect && rect(m.verseRect),
    verseFontSize: m.verseFontSize === undefined ? undefined : m.verseFontSize * k,
  }
}
