import type {
  BroadcastTheme,
  VerseRenderData,
  VerseSegment,
  RenderOptions,
  ThemeOverlay,
  ThemeShapeOverlay,
  ThemeImageOverlay,
  ThemeLabel,
  SongLayoutId,
} from "@/types/broadcast"
import type { SlideGradient } from "@/types/presentation"
import {
  adjustOf,
  drawAdjustFills,
  filterOf,
  focusOf,
  imageFilter,
  placePicture,
} from "./background-adjust"
import {
  drawBlockPlate,
  drawLinePlate,
  drawStyledText,
  referenceStyleOf,
  verseStyleOf,
} from "./text-effects"
import {
  fitFontSize,
  footerText,
  isChorusKind,
  layoutFor,
  SONG_MIN_PT,
  songBoxes,
  songBoxesFor,
  songDesignOf,
  songSlideTheme,
  splitColumns,
  titleCase,
  type SongFit,
  type SongRect,
} from "./song-style"

/** True when the operator hid this layer in the Theme Studio. */
export function isLayerHidden(theme: BroadcastTheme, id: string): boolean {
  return theme.layers?.[id]?.hidden === true
}

/** The canvas font for a text role at a given size. */
function fontOf(
  style: { fontWeight: number; fontFamily: string; fontStyle?: string },
  size: number,
  fallback: "serif" | "sans-serif",
): string {
  const italic = style.fontStyle === "italic" ? "italic " : ""
  return `${italic}${style.fontWeight} ${size}px "${style.fontFamily}", ${fallback}`
}

export interface VerseLayoutRect {
  x: number
  y: number
  width: number
  height: number
}

export interface VerseLayoutMetrics {
  scaledTheme: BroadcastTheme
  textAreaRect: VerseLayoutRect
  textRect: VerseLayoutRect
  referenceRect: VerseLayoutRect | null
  verseRect: VerseLayoutRect | null
  /** The size the verse draws at, in render pixels, after shrinking to fit. */
  verseFontSize?: number
  /** Set on a passage whose words run past their box even at the smallest size. */
  verseOverflow?: boolean
  /** Set on a hymn slide. */
  song?: SongMetrics
}

/** Where a hymn slide's parts sit, in render pixels, and how its words were fitted. */
export interface SongMetrics {
  layout: SongLayoutId
  /** Sizes in design points, the same at every render scale. Null on the title slide. */
  fit: SongFit | null
  /** The words as drawn, with a two column split filled in. */
  lyrics: VerseRenderData
  band: VerseLayoutRect | null
  column: VerseLayoutRect | null
  bar: VerseLayoutRect | null
  footer: VerseLayoutRect
  /** The title, number and section label in the Split with title column. */
  columnText: { number: string; title: string[]; label: string; x: number; width: number } | null
  tag: { text: string; rect: VerseLayoutRect } | null
  /** The title slide's "HYMN 633" and wrapped title, centred at `x`. */
  title: { number: string; numberY: number; lines: string[]; size: number; x: number } | null
  /** The theme the slide drew with: the chorus style on a chorus. */
  theme: BroadcastTheme
}

// When `VerseRenderData.secondary` is set (an English stanza beside a Twi one,
// say) the two stanzas render as columns, primary on the left and secondary on
// the right, at the same font size so neither language looks lesser. Each
// column wraps at its own half width. The secondary is slightly muted so the
// primary still reads first. The columns are top-aligned, and the combined
// block, as tall as the taller column, centers by the theme's alignY like a
// single block. Without `secondary` the single-language path runs.
/** Horizontal gap between the two columns, as a fraction of the full text width.
 *  Each column then gets (textWidth − gap) / 2. */
const COLUMN_GAP_RATIO = 0.05
/** Secondary column opacity relative to the primary (multiplies current alpha). */
const SECONDARY_ALPHA_FACTOR = 0.8

/**
 * Split the full text width into the two bilingual columns. Returns the per-
 * column width and the left x-origin of each column relative to `textRectX`.
 * Shared by measurement and drawing so the two stay in lockstep.
 */
function columnLayout(
  textRectX: number,
  textRectWidth: number,
): {
  columnWidth: number
  primaryX: number
  secondaryX: number
} {
  const gap = textRectWidth * COLUMN_GAP_RATIO
  const columnWidth = Math.max(1, (textRectWidth - gap) / 2)
  return {
    columnWidth,
    primaryX: textRectX,
    secondaryX: textRectX + columnWidth + gap,
  }
}

/** How wide a run of text draws in the font set on the canvas. */
export type TextWidth = (text: string) => number

export function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  width: TextWidth = (t) => ctx.measureText(t).width,
): string[] {
  // Honor explicit line breaks (`\n`) as hard breaks, then word-wrap each
  // segment to fit. Bible verses contain no newlines, so their wrapping is
  // unchanged; hymn stanzas use `\n` to preserve their original line layout.
  const lines: string[] = []

  for (const paragraph of text.split("\n")) {
    const words = paragraph.split(" ")
    let currentLine = ""

    for (const word of words) {
      const testLine = currentLine ? `${currentLine} ${word}` : word

      if (width(testLine) > maxWidth && currentLine) {
        lines.push(currentLine)
        currentLine = word
      } else {
        currentLine = testLine
      }
    }

    lines.push(currentLine)
  }

  return lines
}

function alignX(textAlign: "left" | "center" | "right", rectX: number, rectWidth: number): number {
  switch (textAlign) {
    case "left":
      return rectX
    case "center":
      return rectX + rectWidth / 2
    case "right":
      return rectX + rectWidth
  }
}

/** The left edge of a line of `width` drawn at `x` with this alignment. */
function lineLeft(align: "left" | "center" | "right", x: number, width: number): number {
  if (align === "center") return x - width / 2
  if (align === "right") return x - width
  return x
}

function alignY(
  verticalAlign: "top" | "middle" | "bottom",
  rectY: number,
  rectHeight: number,
  contentHeight: number,
): number {
  switch (verticalAlign) {
    case "middle":
      return rectY + (rectHeight - contentHeight) / 2
    case "bottom":
      return rectY + rectHeight - contentHeight
    case "top":
    default:
      return rectY
  }
}

function resolveHorizontalAlign(
  value:
    | BroadcastTheme["verseText"]["horizontalAlign"]
    | BroadcastTheme["reference"]["horizontalAlign"]
    | undefined,
  fallback: BroadcastTheme["layout"]["textAlign"],
  allowJustify: boolean,
): "left" | "center" | "right" | "justify" {
  if (!value) return fallback
  if (value === "justify" && !allowJustify) return fallback
  return value
}

function resolveVerticalAlign(
  value:
    | BroadcastTheme["verseText"]["verticalAlign"]
    | BroadcastTheme["reference"]["verticalAlign"]
    | undefined,
): "top" | "middle" | "bottom" {
  return value ?? "top"
}

function resolveTextTransform(
  value:
    | BroadcastTheme["verseText"]["textTransform"]
    | BroadcastTheme["reference"]["textTransform"]
    | undefined,
): "none" | "uppercase" | "lowercase" | "capitalize" {
  return value ?? "none"
}

function resolveTextDecoration(
  value:
    | BroadcastTheme["verseText"]["textDecoration"]
    | BroadcastTheme["reference"]["textDecoration"]
    | undefined,
): "none" | "underline" | "line-through" {
  return value ?? "none"
}

function applyTextTransform(
  text: string,
  transform: "none" | "uppercase" | "lowercase" | "capitalize",
): string {
  switch (transform) {
    case "uppercase":
      return text.toUpperCase()
    case "lowercase":
      return text.toLowerCase()
    case "capitalize":
      return titleCase(text)
    case "none":
    default:
      return text
  }
}

function drawTextDecorationLine(
  ctx: CanvasRenderingContext2D,
  decoration: "none" | "underline" | "line-through",
  color: string,
  align: "left" | "center" | "right" | "justify",
  x: number,
  y: number,
  width: number,
  fontSize: number,
  fallbackLeftX?: number,
): void {
  if (decoration === "none" || width <= 0) return
  const startX =
    align === "left"
      ? x
      : align === "center"
        ? x - width / 2
        : align === "right"
          ? x - width
          : (fallbackLeftX ?? x)
  const lineY = decoration === "underline" ? y + fontSize * 0.92 : y + fontSize * 0.52
  ctx.save()
  ctx.strokeStyle = color
  ctx.lineWidth = Math.max(1, fontSize * 0.06)
  ctx.beginPath()
  ctx.moveTo(startX, lineY)
  ctx.lineTo(startX + width, lineY)
  ctx.stroke()
  ctx.restore()
}

function anchorPosition(
  anchor: BroadcastTheme["layout"]["anchor"],
  areaWidth: number,
  areaHeight: number,
  canvasWidth: number,
  canvasHeight: number,
  offsetX: number,
  offsetY: number,
): { x: number; y: number } {
  let x: number
  let y: number

  switch (anchor) {
    case "top-left":
      x = 0
      y = 0
      break
    case "top-center":
      x = (canvasWidth - areaWidth) / 2
      y = 0
      break
    case "top-right":
      x = canvasWidth - areaWidth
      y = 0
      break
    case "center":
      x = (canvasWidth - areaWidth) / 2
      y = (canvasHeight - areaHeight) / 2
      break
    case "bottom-left":
      x = 0
      y = canvasHeight - areaHeight
      break
    case "bottom-center":
      x = (canvasWidth - areaWidth) / 2
      y = canvasHeight - areaHeight
      break
    case "bottom-right":
      x = canvasWidth - areaWidth
      y = canvasHeight - areaHeight
      break
  }

  return { x: x + offsetX, y: y + offsetY }
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.lineTo(x + width - radius, y)
  ctx.arcTo(x + width, y, x + width, y + radius, radius)
  ctx.lineTo(x + width, y + height - radius)
  ctx.arcTo(x + width, y + height, x + width - radius, y + height, radius)
  ctx.lineTo(x + radius, y + height)
  ctx.arcTo(x, y + height, x, y + height - radius, radius)
  ctx.lineTo(x, y + radius)
  ctx.arcTo(x, y, x + radius, y, radius)
  ctx.closePath()
}

// Overlay elements (shapes and images)

/** Build a canvas gradient from a SlideGradient within the box [x,y,w,h]. */
function overlayGradient(
  ctx: CanvasRenderingContext2D,
  g: SlideGradient,
  x: number,
  y: number,
  w: number,
  h: number,
): CanvasGradient {
  let grad: CanvasGradient
  if (g.type === "radial") {
    const cx = x + ((g.cx ?? 50) / 100) * w
    const cy = y + ((g.cy ?? 50) / 100) * h
    const r = Math.max(1, (Math.max(w, h) / 2) * ((g.radius ?? 50) / 50))
    grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r)
  } else {
    const angle = ((g.angle ?? 0) * Math.PI) / 180
    const cx = x + w / 2
    const cy = y + h / 2
    const len = Math.sqrt(w * w + h * h) / 2
    grad = ctx.createLinearGradient(
      cx - Math.cos(angle) * len,
      cy - Math.sin(angle) * len,
      cx + Math.cos(angle) * len,
      cy + Math.sin(angle) * len,
    )
  }
  for (const s of g.stops ?? []) addStop(grad, s.position, s.color)
  return grad
}

/**
 * Add a stop at a 0 to 100 position. A colour the canvas cannot read, which
 * only a hand-edited theme file has, is skipped rather than failing the frame.
 */
function addStop(grad: CanvasGradient, position: number, color: string): void {
  try {
    grad.addColorStop(Math.min(1, Math.max(0, position / 100)), color)
  } catch {
    // Skip it. The other stops still draw.
  }
}

function drawOverlayShape(ctx: CanvasRenderingContext2D, o: ThemeShapeOverlay): void {
  const fillStyle =
    o.fillType === "gradient" && o.fillGradient
      ? overlayGradient(ctx, o.fillGradient, o.x, o.y, o.w, o.h)
      : o.fill

  ctx.save()
  if (o.shadow) {
    ctx.shadowColor = o.shadow.color
    ctx.shadowBlur = o.shadow.blur
    ctx.shadowOffsetX = o.shadow.x
    ctx.shadowOffsetY = o.shadow.y
  }

  if (o.shape === "line") {
    ctx.strokeStyle = o.stroke
    ctx.lineWidth = Math.max(1, o.strokeWidth)
    ctx.lineCap = o.lineCap ?? "round"
    ctx.beginPath()
    ctx.moveTo(o.x, o.y + o.h / 2)
    ctx.lineTo(o.x + o.w, o.y + o.h / 2)
    ctx.stroke()
    ctx.restore()
    return
  }

  if (o.shape === "ellipse") {
    ctx.beginPath()
    ctx.ellipse(o.x + o.w / 2, o.y + o.h / 2, o.w / 2, o.h / 2, 0, 0, Math.PI * 2)
  } else {
    roundRect(ctx, o.x, o.y, o.w, o.h, o.radius)
  }
  ctx.fillStyle = fillStyle
  ctx.fill()
  if (o.strokeWidth > 0) {
    ctx.shadowColor = "transparent" // shadow already cast by the fill
    ctx.strokeStyle = o.stroke
    ctx.lineWidth = o.strokeWidth
    ctx.stroke()
  }
  ctx.restore()
}

function drawOverlayImage(
  ctx: CanvasRenderingContext2D,
  o: ThemeImageOverlay,
  imageCache?: Map<string, HTMLImageElement>,
): void {
  const img = imageCache?.get(o.src)
  if (!img || !img.complete || img.naturalWidth === 0) return
  let dx = o.x
  let dy = o.y
  let dw = o.w
  let dh = o.h
  const imgRatio = img.naturalWidth / img.naturalHeight
  const boxRatio = o.w / o.h
  if (o.fit === "cover") {
    if (imgRatio > boxRatio) {
      dh = o.h
      dw = o.h * imgRatio
      dx = o.x + (o.w - dw) / 2
    } else {
      dw = o.w
      dh = o.w / imgRatio
      dy = o.y + (o.h - dh) / 2
    }
  } else if (o.fit === "contain") {
    if (imgRatio > boxRatio) {
      dw = o.w
      dh = o.w / imgRatio
      dy = o.y + (o.h - dh) / 2
    } else {
      dh = o.h
      dw = o.h * imgRatio
      dx = o.x + (o.w - dw) / 2
    }
  }
  ctx.save()
  if (o.fit === "cover") {
    ctx.beginPath()
    ctx.rect(o.x, o.y, o.w, o.h)
    ctx.clip()
  }
  if (o.flip) {
    ctx.translate(o.x * 2 + o.w, 0)
    ctx.scale(-1, 1)
  }
  ctx.drawImage(img, dx, dy, dw, dh)
  ctx.restore()
}

/** Draw the overlays of one layer ("behind" or "front"), ordered by zIndex. */
function drawOverlays(
  ctx: CanvasRenderingContext2D,
  overlays: ThemeOverlay[] | undefined,
  layer: "behind" | "front",
  imageCache?: Map<string, HTMLImageElement>,
  baseOpacity = 1,
  layers?: BroadcastTheme["layers"],
): void {
  if (!overlays || overlays.length === 0) return
  const items = overlays
    .filter((o) => o.layer === layer && !layers?.[o.id]?.hidden)
    .sort((a, b) => a.zIndex - b.zIndex)
  for (const o of items) {
    ctx.save()
    ctx.globalAlpha = baseOpacity * o.opacity
    if (o.rotation) {
      const cx = o.x + o.w / 2
      const cy = o.y + o.h / 2
      ctx.translate(cx, cy)
      ctx.rotate((o.rotation * Math.PI) / 180)
      ctx.translate(-cx, -cy)
    }
    if (o.type === "image") drawOverlayImage(ctx, o, imageCache)
    else drawOverlayShape(ctx, o)
    ctx.restore()
  }
}

/** Scale an overlay's geometry into the render's display space. */
function scaleOverlay(o: ThemeOverlay, scale: number): ThemeOverlay {
  const base = { ...o, x: o.x * scale, y: o.y * scale, w: o.w * scale, h: o.h * scale }
  if (base.type === "shape") {
    return {
      ...base,
      strokeWidth: base.strokeWidth * scale,
      radius: base.radius * scale,
      shadow: base.shadow
        ? {
            ...base.shadow,
            blur: base.shadow.blur * scale,
            x: base.shadow.x * scale,
            y: base.shadow.y * scale,
          }
        : base.shadow,
    }
  }
  return base
}

function drawBackground(
  ctx: CanvasRenderingContext2D,
  theme: BroadcastTheme,
  imageCache?: Map<string, HTMLImageElement>,
  scale = 1,
): void {
  const { width, height } = theme.resolution
  const bg = theme.background
  if (isLayerHidden(theme, "background")) {
    ctx.clearRect(0, 0, width, height)
    return
  }
  const adjust = adjustOf(theme)

  switch (bg.type) {
    case "solid":
      ctx.fillStyle = bg.color
      ctx.fillRect(0, 0, width, height)
      break

    case "gradient": {
      if (!bg.gradient) break
      let grad: CanvasGradient

      if (bg.gradient.type === "linear") {
        const angle = (bg.gradient.angle * Math.PI) / 180
        const cx = width / 2
        const cy = height / 2
        const len = Math.sqrt(width * width + height * height) / 2
        grad = ctx.createLinearGradient(
          cx - Math.cos(angle) * len,
          cy - Math.sin(angle) * len,
          cx + Math.cos(angle) * len,
          cy + Math.sin(angle) * len,
        )
      } else {
        grad = ctx.createRadialGradient(
          width / 2,
          height / 2,
          0,
          width / 2,
          height / 2,
          Math.max(width, height) / 2,
        )
      }

      for (const stop of bg.gradient.stops) addStop(grad, stop.position, stop.color)

      ctx.fillStyle = grad
      ctx.fillRect(0, 0, width, height)
      break
    }

    case "image": {
      if (!bg.image) {
        ctx.fillStyle = "#000"
        ctx.fillRect(0, 0, width, height)
        break
      }
      const img = imageCache?.get(bg.image.url)
      if (!img || !img.complete || img.naturalWidth === 0) {
        // Use a deterministic fallback while image is still loading.
        ctx.fillStyle = bg.image.tint ?? "#000"
        ctx.fillRect(0, 0, width, height)
        break
      }

      ctx.save()

      const filter = imageFilter(bg.image.blur, bg.image.brightness, adjust, scale, filterOf(theme))
      if (filter) ctx.filter = filter

      const at = placePicture(
        img.naturalWidth,
        img.naturalHeight,
        width,
        height,
        bg.image.fit,
        focusOf(theme),
      )

      ctx.drawImage(img, at.x, at.y, at.w, at.h)
      ctx.restore()

      if (bg.image.tint) {
        ctx.fillStyle = bg.image.tint
        ctx.fillRect(0, 0, width, height)
      }
      drawAdjustFills(ctx, adjust, width, height)
      break
    }

    case "transparent":
      ctx.clearRect(0, 0, width, height)
      break
    case "video":
      // Video plays in a DOM <video> sibling behind the canvas (see
      // ThemeVideoBackground). Clear so it shows through. Darken, vignette
      // and warmth draw over it here; its filters are set on the element.
      ctx.clearRect(0, 0, width, height)
      drawAdjustFills(ctx, adjust, width, height)
      break
  }
}

/** The box a theme label covers, in the same units as the label. */
export function labelRect(ctx: CanvasRenderingContext2D, label: ThemeLabel): VerseLayoutRect {
  ctx.save()
  ctx.font = fontOf(label, label.fontSize, "sans-serif")
  const width = Math.max(1, ctx.measureText(label.text).width)
  ctx.restore()
  return { x: label.x, y: label.y, width, height: label.fontSize * 1.25 }
}

function drawLabel(ctx: CanvasRenderingContext2D, label: ThemeLabel): void {
  ctx.save()
  ctx.font = fontOf(label, label.fontSize, "sans-serif")
  ctx.fillStyle = label.color
  ctx.textBaseline = "top"
  ctx.textAlign = "left"
  ctx.fillText(label.text, label.x, label.y)
  ctx.restore()
}

function drawReference(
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

function drawVerseText(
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

function buildScaledTheme(theme: BroadcastTheme, scale: number): BroadcastTheme {
  const layout = {
    ...theme.layout,
    offsetX: theme.layout.offsetX * scale,
    offsetY: theme.layout.offsetY * scale,
    padding: {
      top: theme.layout.padding.top * scale,
      right: theme.layout.padding.right * scale,
      bottom: theme.layout.padding.bottom * scale,
      left: theme.layout.padding.left * scale,
    },
  }
  return {
    ...theme,
    layout,
    resolution: {
      width: theme.resolution.width * scale,
      height: theme.resolution.height * scale,
    },
    verseText: {
      ...theme.verseText,
      fontSize: theme.verseText.fontSize * scale,
      letterSpacing: theme.verseText.letterSpacing * scale,
      shadow: theme.verseText.shadow
        ? {
            ...theme.verseText.shadow,
            blur: theme.verseText.shadow.blur * scale,
            x: theme.verseText.shadow.x * scale,
            y: theme.verseText.shadow.y * scale,
          }
        : null,
      outline: theme.verseText.outline
        ? {
            ...theme.verseText.outline,
            width: theme.verseText.outline.width * scale,
          }
        : null,
    },
    verseNumbers: {
      ...theme.verseNumbers,
      fontSize: theme.verseNumbers.fontSize * scale,
    },
    reference: {
      ...theme.reference,
      fontSize: theme.reference.fontSize * scale,
      letterSpacing: theme.reference.letterSpacing * scale,
    },
    textBox: {
      ...theme.textBox,
      borderRadius: theme.textBox.borderRadius * scale,
      padding: theme.textBox.padding * scale,
    },
    overlays: theme.overlays?.map((o) => scaleOverlay(o, scale)),
    label: theme.label
      ? {
          ...theme.label,
          fontSize: theme.label.fontSize * scale,
          x: theme.label.x * scale,
          y: theme.label.y * scale,
        }
      : theme.label,
    textEffect: theme.textEffect
      ? {
          ...theme.textEffect,
          softness: theme.textEffect.softness * scale,
          distance: theme.textEffect.distance * scale,
        }
      : theme.textEffect,
  }
}

/** Vertical space left for the verse text after the reference and its gap. */
function calculateMaxAvailableVerseHeight(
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
function calculateScaledFontSize(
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
function composeBlockText(segments: VerseSegment[], theme: BroadcastTheme): string {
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

/** Set a block's font on `ctx` and wrap its words. The caller saves and restores `ctx`. */
function wrapBlock(
  ctx: CanvasRenderingContext2D,
  theme: BroadcastTheme,
  segments: VerseSegment[],
  width: number,
  fontSize: number,
  textWidth?: TextWidth,
): string[] {
  setBlockFont(ctx, theme, fontSize)
  return wrapText(ctx, composeBlockText(segments, theme), width, textWidth)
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
    return wrapBlock(ctx, theme, segments, width, fontSize, textWidth)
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
): { height: number; maxLineWidth: number } {
  const vt = theme.verseText
  const verseAlign = resolveHorizontalAlign(vt.horizontalAlign, theme.layout.textAlign, true)
  const lineHeightPx = fontSize * vt.lineHeight
  ctx.save()
  const lines = wrapBlock(ctx, theme, segments, textRectWidth, fontSize)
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
function measureVerseHeight(
  ctx: CanvasRenderingContext2D,
  theme: BroadcastTheme,
  verse: VerseRenderData,
  textRectWidth: number,
): { height: number; maxLineWidth: number } {
  const fontSize = theme.verseText.fontSize
  if (!verse.secondary) {
    // Single-language path, measured at the full text width.
    const primary = measureBlockHeight(ctx, theme, verse.segments, textRectWidth, fontSize)
    return combineColumnHeights(primary, null, textRectWidth)
  }
  // Bilingual: each column wraps at its half-width budget, equal font size.
  const { columnWidth } = columnLayout(0, textRectWidth)
  const primary = measureBlockHeight(ctx, theme, verse.segments, columnWidth, fontSize)
  const secondary = measureBlockHeight(ctx, theme, verse.secondary.segments, columnWidth, fontSize)
  return combineColumnHeights(primary, secondary, textRectWidth)
}

function rectForAlignedText(
  align: BroadcastTheme["layout"]["textAlign"],
  drawX: number,
  drawY: number,
  width: number,
  height: number,
  textRect: VerseLayoutRect,
): VerseLayoutRect {
  let x = drawX
  if (align === "center") x = drawX - width / 2
  if (align === "right") x = drawX - width
  const clampedX = Math.max(textRect.x, Math.min(x, textRect.x + textRect.width - width))
  const clampedY = Math.max(textRect.y, drawY)
  return {
    x: clampedX,
    y: clampedY,
    width: Math.min(width, textRect.width),
    height: Math.min(height, textRect.height),
  }
}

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

// Hymn slides
//
// A hymn slide draws through the song look in the theme: the layout places
// the words, a chorus can take its own style, long verses shrink to fit
// (never below SONG_MIN_PT), and the title runs along the bottom. Fitting is
// worked out on the design size, so the Song designer and the output pick the
// same size at any scale.

/** The title line runs at this share of the title size. */
const FOOTER_SIZE = 0.6
/** The section tag runs at this share of the title size. */
const TAG_SIZE = 0.5

function scaleRect(r: SongRect, k: number): VerseLayoutRect {
  return { x: r.x * k, y: r.y * k, width: r.width * k, height: r.height * k }
}

/** The words to draw: with Two columns, the second half of the lines becomes the right column. */
function songLyrics(verse: VerseRenderData, columns: 1 | 2): VerseRenderData {
  if (columns === 1 || verse.secondary) return verse
  const text = verse.segments.map((s) => s.text).join("\n")
  const [left, right] = splitColumns(text)
  if (!right) return verse
  return { ...verse, segments: [{ text: left }], secondary: { segments: [{ text: right }] } }
}

function titleOf(theme: BroadcastTheme, text: string): string {
  const ref = theme.reference
  return applyTextTransform(
    ref.uppercase ? text.toUpperCase() : text,
    resolveTextTransform(ref.textTransform),
  )
}

/** The title slide's title runs at this many times the title size. */
const TITLE_SLIDE_SIZE = 2.2

/**
 * The title slide: "HYMN 633" over the title, centred, in the title style.
 * It keeps its own layout whatever layout the verses use.
 */
function computeTitleMetrics(
  ctx: CanvasRenderingContext2D,
  theme: BroadcastTheme,
  verse: VerseRenderData,
  options?: RenderOptions,
): VerseLayoutMetrics {
  const info = verse.song!
  const design = songDesignOf(theme)
  const k = options?.scale ?? 1
  const { width: W, height: H } = theme.resolution
  const boxes = songBoxes("centred", W, H, design.footer)
  const scaledTheme = buildScaledTheme(theme, k)
  const dx = (options?.offsetX ?? 0) + scaledTheme.layout.offsetX
  const dy = (options?.offsetY ?? 0) + scaledTheme.layout.offsetY
  const area = scaleRect(boxes.lyrics, k)
  area.x += dx
  area.y += dy
  const ref = scaledTheme.reference
  const size = ref.fontSize * TITLE_SLIDE_SIZE
  const small = ref.fontSize * TAG_SIZE * 1.2
  ctx.save()
  ctx.font = fontOf(ref, size, "sans-serif")
  const lines = wrapText(ctx, titleOf(scaledTheme, info.title), area.width * 0.85)
  let widest = 1
  for (const line of lines) widest = Math.max(widest, ctx.measureText(line).width)
  ctx.restore()
  const lineH = size * 1.15
  const gap = small * 1.6
  const blockH = small + gap + lines.length * lineH
  const top = area.y + Math.max(0, (area.height - blockH) / 2)
  const cx = area.x + area.width / 2
  const width = Math.min(area.width, widest)
  const referenceRect: VerseLayoutRect = {
    x: cx - width / 2,
    y: top + small + gap,
    width,
    height: lines.length * lineH,
  }
  return {
    scaledTheme,
    textAreaRect: area,
    textRect: area,
    referenceRect,
    verseRect: null,
    song: {
      layout: "centred",
      fit: null,
      lyrics: verse,
      band: null,
      column: null,
      bar: null,
      footer: scaleRect(boxes.footer, k),
      columnText: null,
      tag: null,
      title: {
        number: info.number != null ? `HYMN ${info.number}` : "HYMN",
        numberY: top,
        lines,
        size,
        x: cx,
      },
      theme,
    },
  }
}

/** A hymn slide's words placed in its layout, on the design size, and a test of a size. */
function placeSongWords(
  ctx: CanvasRenderingContext2D,
  original: BroadcastTheme,
  verse: VerseRenderData,
) {
  const theme = songSlideTheme(original, verse)
  const design = songDesignOf(theme)
  const boxes = songBoxesFor(theme, verse)
  const lyrics = songLyrics(verse, boxes.columns)
  const align = theme.verseText.horizontalAlign ?? boxes.align
  const placed: BroadcastTheme = {
    ...theme,
    layout: { ...theme.layout, textAlign: boxes.align },
    verseText: { ...theme.verseText, horizontalAlign: align },
  }
  const at = (size: number) => ({ ...placed, verseText: { ...placed.verseText, fontSize: size } })
  // A line wraps between words, so only a word wider than its column runs
  // past the edge. Two columns each get half the box.
  const across = lyrics.secondary
    ? columnLayout(0, boxes.lyrics.width).columnWidth
    : boxes.lyrics.width
  const widest = (size: number) =>
    Math.max(
      widestWord(ctx, at(size), lyrics.segments, size),
      lyrics.secondary ? widestWord(ctx, at(size), lyrics.secondary.segments, size) : 0,
    )
  const fitsDown = (size: number) =>
    measureVerseHeight(ctx, at(size), lyrics, boxes.lyrics.width).height <= boxes.lyrics.height
  // Height first. At a big size it is the one that fails, and it spares
  // measuring every word.
  const fits = (size: number) => fitsDown(size) && widest(size) <= across + 0.5
  /** `size`, or smaller where a word would run past the edge, such as a long word at a big Word size. */
  const acrossSize = (size: number) => {
    for (let i = 0; i < 3; i++) {
      const w = widest(size)
      if (w <= across + 0.5) break
      size = Math.floor((size * across) / w)
    }
    return size
  }
  // Word size in Settings makes the words bigger than the theme's own.
  const want = Math.round(theme.verseText.fontSize * boxes.sizeFactor * (verse.textScale ?? 1))
  return { theme, design, boxes, lyrics, align, placed, fits, fitsDown, acrossSize, want }
}

/** A hymn slide's words placed in its layout and fitted, on the design size. */
function fitSongWords(
  ctx: CanvasRenderingContext2D,
  original: BroadcastTheme,
  verse: VerseRenderData,
) {
  const placed = placeSongWords(ctx, original, verse)
  const { design, fits, acrossSize, want } = placed
  let fit: SongFit
  if (design.autoFit) fit = fitFontSize(want, SONG_MIN_PT, fits)
  else {
    // A fixed size still gives way to a word too wide to draw whole, and to
    // words too tall for the box that no further slide could take, such as
    // one line in a lower third at a big Word size.
    const size = acrossSize(want)
    fit = fits(size)
      ? { layout: want, size, overflow: false }
      : { ...fitFontSize(size, SONG_MIN_PT, fits), layout: want }
  }
  return { ...placed, fit }
}

/**
 * Whether a hymn slide's words fit `theme` at `share` of their full size or
 * bigger, measured once on the design size. The renderer shrinks words to the
 * largest size that fits, down to {@link SONG_MIN_PT}, so they land at that
 * share or more exactly when it fits. Null on a title slide or anything that
 * isn't a hymn. Song slides use it to decide when a section needs another
 * slide.
 */
export function songWordsReach(
  ctx: CanvasRenderingContext2D,
  theme: BroadcastTheme,
  verse: VerseRenderData,
  share: number,
): boolean | null {
  if (!verse.song || verse.song.kind === "title") return null
  const { design, fitsDown, want } = placeSongWords(ctx, theme, verse)
  // Only the height counts here. A word too wide for the box draws smaller
  // on any slide it lands on, so splitting around it gains nothing, and
  // judging it would cut a line into tiny pieces at a very big size.
  if (!design.autoFit) return fitsDown(want)
  return fitsDown(Math.max(Math.round(want * share), Math.min(want, Math.round(SONG_MIN_PT))))
}

function computeSongMetrics(
  ctx: CanvasRenderingContext2D,
  original: BroadcastTheme,
  verse: VerseRenderData,
  options?: RenderOptions,
): VerseLayoutMetrics {
  const info = verse.song!
  if (info.kind === "title") return computeTitleMetrics(ctx, original, verse, options)
  // Fit on the design size.
  const { theme, design, boxes, lyrics, align, placed, fit } = fitSongWords(ctx, original, verse)
  const layout = layoutFor(design, verse)
  const k = options?.scale ?? 1
  const { width: W, height: H } = theme.resolution

  const scaledTheme = buildScaledTheme(
    { ...placed, verseText: { ...placed.verseText, fontSize: fit.size } },
    k,
  )
  const dx = (options?.offsetX ?? 0) + scaledTheme.layout.offsetX
  const dy = (options?.offsetY ?? 0) + scaledTheme.layout.offsetY
  const area = scaleRect(boxes.lyrics, k)
  area.x += dx
  area.y += dy

  const block = measureVerseHeight(ctx, scaledTheme, lyrics, area.width)
  const anchor = theme.layout.anchor
  const room = area.height - block.height
  // The theme's own area places the words the way it always did.
  const top =
    room <= 0
      ? area.y
      : design.ownArea
        ? alignY(
            resolveVerticalAlign(theme.verseText.verticalAlign ?? theme.reference.verticalAlign),
            area.y,
            area.height,
            block.height,
          )
        : anchor.startsWith("top")
          ? area.y
          : anchor.startsWith("bottom")
            ? area.y + room
            : area.y + room / 2
  const blockW = Math.min(area.width, block.maxLineWidth)
  const left =
    align === "center"
      ? area.x + (area.width - blockW) / 2
      : align === "right"
        ? area.x + area.width - blockW
        : area.x
  const verseRect: VerseLayoutRect = { x: left, y: top, width: blockW, height: block.height }

  const ref = scaledTheme.reference
  const footer = scaleRect(boxes.footer, k)
  const footerSize = ref.fontSize * FOOTER_SIZE
  let referenceRect: VerseLayoutRect | null = null
  let columnText: SongMetrics["columnText"] = null
  const column = boxes.column ? scaleRect(boxes.column, k) : null
  ctx.save()
  if (column) {
    const pad = W * 0.05 * k
    const x = column.x + pad
    const width = column.width - pad * 2
    ctx.font = fontOf(ref, ref.fontSize, "sans-serif")
    const title = wrapText(ctx, titleOf(scaledTheme, info.title), width)
    const lineH = ref.fontSize * 1.2
    const numberSize = ref.fontSize * TAG_SIZE
    const titleY = H * 0.05 * k * 2 + numberSize * 1.8
    columnText = {
      number: info.number != null ? `HYMN ${info.number}` : "HYMN",
      title,
      label: info.label,
      x,
      width,
    }
    let widest = 1
    for (const line of title) widest = Math.max(widest, ctx.measureText(line).width)
    referenceRect = {
      x,
      y: titleY,
      width: Math.min(width, widest),
      height: title.length * lineH,
    }
  } else if (design.footer) {
    ctx.font = fontOf(ref, footerSize, "sans-serif")
    const text = titleOf(scaledTheme, footerText(info))
    const width = Math.min(footer.width * 0.6, Math.max(1, ctx.measureText(text).width))
    referenceRect = {
      x: footer.x,
      y: footer.y + footer.height - footerSize * 1.2,
      width,
      height: footerSize * 1.2,
    }
  }
  let tag: SongMetrics["tag"] = null
  const chorus = isChorusKind(info.kind)
  if (chorus ? design.chorusTag : design.verseTag) {
    const size = ref.fontSize * TAG_SIZE
    ctx.font = fontOf({ ...ref, fontWeight: 600 }, size, "sans-serif")
    const w = ctx.measureText(info.label).width + size * 1.2
    const h = size * 1.7
    tag = {
      text: info.label,
      rect: { x: W * k * 0.95 - w, y: H * k * 0.05, width: w, height: h },
    }
  }
  ctx.restore()

  const bar = boxes.bar
    ? { x: area.x - W * 0.03 * k, y: verseRect.y, width: Math.max(2, 6 * k), height: block.height }
    : null

  return {
    scaledTheme,
    textAreaRect: area,
    textRect: area,
    referenceRect,
    verseRect,
    song: {
      layout,
      fit,
      lyrics,
      band: boxes.band ? scaleRect(boxes.band, k) : null,
      column,
      bar,
      footer,
      columnText,
      tag,
      title: null,
      theme,
    },
  }
}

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

function renderSong(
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
