/** Draws a slide. */
import type { BroadcastTheme, VerseRenderData, RenderOptions } from "@/types/broadcast"
import { renderSong } from "./song"
import { layOutVerse } from "./verse"
import { scaleMetrics } from "./scale"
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
  const scale = options?.scale ?? 1
  try {
    ctx.save()
    ctx.scale(scale, scale)
    const metrics = renderVerseImpl(ctx, theme, verse, options)
    ctx.restore()
    return scaleMetrics(metrics, scale)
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
  const metrics = layOutVerse(ctx, theme, verse)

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
  if (drawBg) drawBackground(ctx, theme, options?.imageCache)

  // Draw the text box if enabled. Its backdrop belongs to the foreground layer
  // with the text, so it stays with the verse during transitions and bg motion.
  if (drawFg && theme.textBox.enabled && !isLayerHidden(theme, "shade")) {
    ctx.save()
    ctx.globalAlpha = (options?.opacity ?? 1) * theme.textBox.opacity
    ctx.fillStyle = theme.textBox.color
    roundRect(
      ctx,
      metrics.textAreaRect.x,
      metrics.textAreaRect.y,
      metrics.textAreaRect.width,
      metrics.textAreaRect.height,
      theme.textBox.borderRadius,
    )
    ctx.fill()
    ctx.restore()
  }

  // Behind overlays (decorative shapes/images under the verse text).
  if (drawBg)
    drawOverlays(
      ctx,
      theme.overlays,
      "behind",
      options?.imageCache,
      options?.opacity ?? 1,
      theme.layers,
    )

  if (drawFg && verse) {
    const referenceRect = metrics.referenceRect
    const verseRect = metrics.verseRect
    if (verseRect && !isLayerHidden(theme, "verse")) {
      drawVerseText(
        ctx,
        theme,
        verse,
        metrics.textRect.x,
        metrics.textRect.width,
        verseRect.y,
        metrics.verseFontSize,
        options?.reveal?.progress,
      )
    }
    if (referenceRect && !isLayerHidden(theme, "reference")) {
      drawReference(
        ctx,
        theme,
        verse.reference,
        metrics.textRect.x,
        metrics.textRect.width,
        referenceRect.y,
        options?.reveal?.progress,
      )
    }
  }

  if (drawFg && theme.label?.text && !isLayerHidden(theme, "label")) drawLabel(ctx, theme.label)

  // Front overlays (logos / watermarks) on top of the text.
  if (drawFg)
    drawOverlays(
      ctx,
      theme.overlays,
      "front",
      options?.imageCache,
      options?.opacity ?? 1,
      theme.layers,
    )

  ctx.restore()
  return metrics
}
