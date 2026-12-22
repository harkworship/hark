/** Draws a hymn slide. */
import type { BroadcastTheme, VerseRenderData, RenderOptions } from "@/types/broadcast"
import { isLayerHidden, SECONDARY_ALPHA_FACTOR, type VerseLayoutMetrics } from "./layout"
import { referenceStyleOf, drawStyledText } from "../text-effects"
import { FOOTER_SIZE, TAG_SIZE, titleOf, computeSongMetrics } from "./song-layout"
import { songDesignOf, footerText } from "../song-style"
import { fontOf } from "./words"
import { roundRect, drawBackground, drawOverlays } from "./shapes"
import { drawVerseText } from "./verse-text"
import { drawLabel } from "./reference"

/** The title line, the credit, the split column words and the tag. */
function drawSongWords(
  ctx: CanvasRenderingContext2D,
  t: BroadcastTheme,
  verse: VerseRenderData,
  m: VerseLayoutMetrics,
  reveal: number | undefined,
): void {
  const song = m.song!
  const info = verse.song!
  const ref = t.reference
  const titleShown = !isLayerHidden(t, "reference")
  ctx.save()
  if (reveal !== undefined) {
    ctx.globalAlpha = ctx.globalAlpha * Math.min(1, Math.max(0, reveal * 2 - 1))
  }
  ctx.textBaseline = "top"
  ctx.fillStyle = ref.color
  const style = referenceStyleOf(t, 1)
  const footerSize = ref.fontSize * FOOTER_SIZE
  const design = songDesignOf(t)
  if (song.title && titleShown) {
    const c = song.title
    const small = ref.fontSize * TAG_SIZE * 1.2
    ctx.textAlign = "center"
    ctx.font = fontOf({ ...ref, fontWeight: 600 }, small, "sans-serif")
    try {
      ctx.letterSpacing = `${small * 0.16}px`
    } catch {
      /* unsupported in some WebViews */
    }
    ctx.globalAlpha *= 0.8
    drawStyledText(ctx, c.number, c.x, c.numberY, style)
    ctx.globalAlpha /= 0.8
    try {
      ctx.letterSpacing = `${ref.letterSpacing}px`
    } catch {
      /* unsupported in some WebViews */
    }
    ctx.font = fontOf(ref, c.size, "sans-serif")
    const rect = m.referenceRect!
    c.lines.forEach((line, i) => drawStyledText(ctx, line, c.x, rect.y + i * c.size * 1.15, style))
  } else if (song.columnText && titleShown) {
    const c = song.columnText
    const small = ref.fontSize * TAG_SIZE
    ctx.textAlign = "left"
    ctx.font = fontOf({ ...ref, fontWeight: 600 }, small, "sans-serif")
    try {
      ctx.letterSpacing = `${small * 0.12}px`
    } catch {
      /* unsupported in some WebViews */
    }
    ctx.globalAlpha *= 0.8
    drawStyledText(ctx, c.number, c.x, t.resolution.height * 0.1, style)
    ctx.globalAlpha /= 0.8
    try {
      ctx.letterSpacing = `${ref.letterSpacing}px`
    } catch {
      /* unsupported in some WebViews */
    }
    ctx.font = fontOf(ref, ref.fontSize, "sans-serif")
    const rect = m.referenceRect!
    c.title.forEach((line, i) =>
      drawStyledText(ctx, line, c.x, rect.y + i * ref.fontSize * 1.2, style),
    )
    ctx.font = fontOf(ref, footerSize, "sans-serif")
    drawStyledText(ctx, c.label, c.x, song.footer.y + song.footer.height - footerSize * 1.2, style)
  }
  const creditFontStyle = { ...ref, fontWeight: 400, fontStyle: "normal" as const }
  const leftFooter =
    !song.title && !song.columnText && m.referenceRect && titleShown
      ? titleOf(t, footerText(info))
      : null
  const rightFooter = info.credit && design.footer && titleShown ? info.credit : null
  // On square or 4:3 screens the footer row is narrower, so shrink both ends
  // together when needed to keep a clear gap between title and credit.
  let footerScale = 1
  if (leftFooter && rightFooter && song.footer.width > 0) {
    ctx.font = fontOf(ref, footerSize, "sans-serif")
    const lw = ctx.measureText(leftFooter).width
    ctx.font = fontOf(creditFontStyle, footerSize * 0.85, "sans-serif")
    const rw = ctx.measureText(rightFooter).width
    const gap = Math.max(24, footerSize * 1.2)
    if (lw + rw + gap > song.footer.width) {
      footerScale = Math.max(0.6, (song.footer.width - gap) / (lw + rw))
    }
  }
  const fSize = footerSize * footerScale
  if (leftFooter && m.referenceRect) {
    ctx.textAlign = "left"
    ctx.font = fontOf(ref, fSize, "sans-serif")
    const leftY =
      footerScale < 1 ? song.footer.y + song.footer.height - fSize * 1.2 : m.referenceRect.y
    drawStyledText(ctx, leftFooter, m.referenceRect.x, leftY, style)
  }
  if (rightFooter) {
    ctx.textAlign = "right"
    ctx.font = fontOf(creditFontStyle, fSize * 0.85, "sans-serif")
    ctx.globalAlpha *= 0.8
    drawStyledText(
      ctx,
      rightFooter,
      song.footer.x + song.footer.width,
      song.footer.y + song.footer.height - fSize * 1.02,
      style,
    )
    ctx.globalAlpha /= 0.8
  }
  if (song.tag) {
    const { rect, text } = song.tag
    const size = ref.fontSize * TAG_SIZE
    ctx.fillStyle = "rgba(0,0,0,0.55)"
    roundRect(ctx, rect.x, rect.y, rect.width, rect.height, rect.height / 2)
    ctx.fill()
    ctx.fillStyle = "#ffffff"
    ctx.textAlign = "center"
    ctx.font = fontOf({ ...ref, fontWeight: 600, fontStyle: "normal" }, size, "sans-serif")
    ctx.fillText(text, rect.x + rect.width / 2, rect.y + (rect.height - size) / 2)
  }
  ctx.restore()
}

export function renderSong(
  ctx: CanvasRenderingContext2D,
  theme: BroadcastTheme,
  verse: VerseRenderData,
  options?: RenderOptions,
): VerseLayoutMetrics {
  const m = computeSongMetrics(ctx, theme, verse, options)
  const t = m.scaledTheme
  const song = m.song!
  const opacity = options?.opacity ?? 1
  const layer = options?.layer ?? "all"
  const drawBg = layer !== "foreground"
  const drawFg = layer !== "background"

  ctx.save()
  if (options?.opacity !== undefined) ctx.globalAlpha = options.opacity
  if (drawBg) drawBackground(ctx, t, options?.imageCache, options?.scale ?? 1)

  // The band, the title column or the text box sit behind the words, with them.
  if (drawFg && !isLayerHidden(t, "shade")) {
    const box = t.textBox
    ctx.save()
    if (song.band || song.column) {
      const r = (song.band ?? song.column)!
      ctx.fillStyle = box.enabled ? box.color : "#000000"
      ctx.globalAlpha =
        opacity * (box.enabled ? Math.max(box.opacity, 0.5) : song.column ? 0.9 : 0.6)
      ctx.fillRect(r.x, r.y, r.width, r.height)
    } else if (box.enabled && m.verseRect) {
      const r = m.verseRect
      ctx.globalAlpha = opacity * box.opacity
      ctx.fillStyle = box.color
      roundRect(
        ctx,
        r.x - box.padding,
        r.y - box.padding,
        r.width + box.padding * 2,
        r.height + box.padding * 2,
        box.borderRadius,
      )
      ctx.fill()
    }
    ctx.restore()
  }

  if (drawBg) drawOverlays(ctx, t.overlays, "behind", options?.imageCache, opacity, t.layers)

  if (drawFg) {
    if (m.verseRect && !isLayerHidden(t, "verse")) {
      if (song.bar) {
        ctx.save()
        // The bar fades in with the lines beside it, full once the last is in.
        const reveal = options?.reveal?.progress
        if (reveal !== undefined) ctx.globalAlpha *= Math.min(1, Math.max(0, reveal))
        ctx.fillStyle = t.reference.color
        ctx.fillRect(song.bar.x, song.bar.y, song.bar.width, song.bar.height)
        ctx.restore()
      }
      drawVerseText(
        ctx,
        t,
        song.lyrics,
        m.textRect.x,
        m.textRect.width,
        m.verseRect.y,
        t.verseText.fontSize,
        options?.reveal?.progress,
        // A real second language is muted. Two columns of one hymn are not.
        verse.secondary ? SECONDARY_ALPHA_FACTOR : 1,
      )
    }
    drawSongWords(ctx, t, verse, m, options?.reveal?.progress)
    if (t.label?.text && !isLayerHidden(t, "label")) drawLabel(ctx, t.label)
    drawOverlays(ctx, t.overlays, "front", options?.imageCache, opacity, t.layers)
  }
  ctx.restore()
  return m
}
