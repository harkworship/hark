/** Draws a slide. */
import type { BroadcastTheme, VerseRenderData, RenderOptions } from "@/types/broadcast"
import { renderSong } from "./song"
import { computeVerseLayoutMetrics } from "./verse"
import { drawBackground, roundRect, drawOverlays } from "./shapes"
import { isLayerHidden, type VerseLayoutMetrics } from "./layout"
import { drawVerseText } from "./verse-text"
import { drawReference, drawLabel } from "./reference"

export function renderVerse(
  ctx: CanvasRenderingContext2D,
  theme: BroadcastTheme,
  verse: VerseRenderData | null,
  options?: RenderOptions,
): VerseLayoutMetrics | null {
  try {
    return renderVerseImpl(ctx, theme, verse, options)
  } catch (e) {
    console.error("[verse-renderer] render error:", e)
    return null
  }
}

function renderVerseImpl(
  ctx: CanvasRenderingContext2D,
  theme: BroadcastTheme,
  verse: VerseRenderData | null,
  options?: RenderOptions,
): VerseLayoutMetrics {
  if (verse?.song) return renderSong(ctx, theme, verse, options)
  const metrics = computeVerseLayoutMetrics(ctx, theme, verse, options)
  const scaledTheme = metrics.scaledTheme

  ctx.save()

  // Apply global opacity
  if (options?.opacity !== undefined) {
    ctx.globalAlpha = options.opacity
  }

  // Foreground/background split: a transition can render the background ahead of
  // the verse text by drawing each layer separately (default draws both).
  const layer = options?.layer ?? "all"
  const drawBg = layer !== "foreground"
  const drawFg = layer !== "background"

  // Draw background
  if (drawBg) drawBackground(ctx, scaledTheme, options?.imageCache, options?.scale ?? 1)

  // Draw the text box if enabled. Its backdrop belongs to the foreground layer
  // with the text, so it stays with the verse during transitions and bg motion.
  if (drawFg && scaledTheme.textBox.enabled && !isLayerHidden(scaledTheme, "shade")) {
    ctx.save()
    ctx.globalAlpha = (options?.opacity ?? 1) * scaledTheme.textBox.opacity
    ctx.fillStyle = scaledTheme.textBox.color
    roundRect(
      ctx,
      metrics.textAreaRect.x,
      metrics.textAreaRect.y,
      metrics.textAreaRect.width,
      metrics.textAreaRect.height,
      scaledTheme.textBox.borderRadius,
    )
    ctx.fill()
    ctx.restore()
  }

  // Behind overlays (decorative shapes/images under the verse text).
  if (drawBg)
    drawOverlays(
      ctx,
      scaledTheme.overlays,
      "behind",
      options?.imageCache,
      options?.opacity ?? 1,
      scaledTheme.layers,
    )

  if (drawFg && verse) {
    const referenceRect = metrics.referenceRect
    const verseRect = metrics.verseRect
    if (verseRect && !isLayerHidden(scaledTheme, "verse")) {
      drawVerseText(
        ctx,
        scaledTheme,
        verse,
        metrics.textRect.x,
        metrics.textRect.width,
        verseRect.y,
        metrics.verseFontSize,
        options?.reveal?.progress,
      )
    }
    if (referenceRect && !isLayerHidden(scaledTheme, "reference")) {
      drawReference(
        ctx,
        scaledTheme,
        verse.reference,
        metrics.textRect.x,
        metrics.textRect.width,
        referenceRect.y,
        options?.reveal?.progress,
      )
    }
  }

  if (drawFg && scaledTheme.label?.text && !isLayerHidden(scaledTheme, "label"))
    drawLabel(ctx, scaledTheme.label)

  // Front overlays (logos / watermarks) on top of the text.
  if (drawFg)
    drawOverlays(
      ctx,
      scaledTheme.overlays,
      "front",
      options?.imageCache,
      options?.opacity ?? 1,
      scaledTheme.layers,
    )

  ctx.restore()
  return metrics
}
