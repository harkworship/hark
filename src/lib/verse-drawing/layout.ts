/** Where a slide's parts sit. */
import type { BroadcastTheme, SongLayoutId, VerseRenderData } from "@/types/broadcast"
import type { SongFit } from "../song-style"

/** True when the operator hid this layer in the Theme Studio. */
export function isLayerHidden(theme: BroadcastTheme, id: string): boolean {
  return theme.layers?.[id]?.hidden === true
}

export interface VerseLayoutRect {
  x: number
  y: number
  width: number
  height: number
}

export interface VerseLayoutMetrics {
  /** The theme the slide drew with, at its full size. */
  theme: BroadcastTheme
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

/** Where a hymn slide's parts sit at the theme's full size, and how its words were fitted. */
export interface SongMetrics {
  layout: SongLayoutId
  /** Null on the title slide. */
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
export const SECONDARY_ALPHA_FACTOR = 0.8

/**
 * Split the full text width into the two bilingual columns. Returns the per-
 * column width and the left x-origin of each column relative to `textRectX`.
 * Shared by measurement and drawing so the two stay in lockstep.
 */
export function columnLayout(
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

export function alignX(
  textAlign: "left" | "center" | "right",
  rectX: number,
  rectWidth: number,
): number {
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
export function lineLeft(align: "left" | "center" | "right", x: number, width: number): number {
  if (align === "center") return x - width / 2
  if (align === "right") return x - width
  return x
}

export function alignY(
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

export function resolveHorizontalAlign(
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

export function resolveVerticalAlign(
  value:
    | BroadcastTheme["verseText"]["verticalAlign"]
    | BroadcastTheme["reference"]["verticalAlign"]
    | undefined,
): "top" | "middle" | "bottom" {
  return value ?? "top"
}

export function anchorPosition(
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

export function rectForAlignedText(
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
