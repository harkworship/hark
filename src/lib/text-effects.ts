/**
 * Text effects for verse and song themes. The live output, the Theme Studio
 * canvas and the Effects panel tiles all draw through `drawStyledText`, so
 * what the operator picks is what the screen shows.
 */
import type { BroadcastTheme, TextEffectKind, ThemeTextEffect } from "@/types/broadcast"
import { pixelsPerUnit } from "./verse-drawing/scale"

export const EFFECT_KINDS: TextEffectKind[] = [
  "none",
  "shadow",
  "lift",
  "outline",
  "hollow",
  "glow",
  "highlight",
  "box",
  "echo",
]

export const EFFECT_LABELS: Record<TextEffectKind, string> = {
  none: "None",
  shadow: "Shadow",
  lift: "Lift",
  outline: "Outline",
  hollow: "Hollow",
  glow: "Glow",
  highlight: "Highlight",
  box: "Box",
  echo: "Echo",
}

type EffectValues = Pick<ThemeTextEffect, "color" | "intensity" | "softness" | "distance">

/** Starting values when an effect is first picked. */
export const EFFECT_DEFAULTS: Record<TextEffectKind, EffectValues> = {
  none: { color: "#000000", intensity: 0, softness: 0, distance: 0 },
  shadow: { color: "#000000", intensity: 40, softness: 12, distance: 6 },
  lift: { color: "#000000", intensity: 70, softness: 32, distance: 14 },
  outline: { color: "#000000", intensity: 100, softness: 3, distance: 0 },
  hollow: { color: "#ffffff", intensity: 100, softness: 2, distance: 0 },
  glow: { color: "#ffffff", intensity: 60, softness: 18, distance: 0 },
  highlight: { color: "#000000", intensity: 70, softness: 0, distance: 0 },
  box: { color: "#000000", intensity: 60, softness: 0, distance: 0 },
  echo: { color: "#ffffff", intensity: 100, softness: 0, distance: 6 },
}

/** Which sliders each effect uses. The panel shows only these. */
export const EFFECT_CONTROLS: Record<
  TextEffectKind,
  { intensity?: boolean; softness?: "Softness" | "Thickness"; distance?: boolean; color?: boolean }
> = {
  none: {},
  shadow: { intensity: true, softness: "Softness", distance: true, color: true },
  lift: { intensity: true, softness: "Softness", distance: true, color: true },
  outline: { softness: "Thickness", color: true },
  hollow: { softness: "Thickness" },
  glow: { intensity: true, softness: "Softness", color: true },
  highlight: { intensity: true, color: true },
  box: { intensity: true, color: true },
  echo: { distance: true },
}

/** A fresh effect of `kind`, keeping the reference switch from the old one. */
export function makeEffect(kind: TextEffectKind, prev?: ThemeTextEffect | null): ThemeTextEffect {
  return { kind, ...EFFECT_DEFAULTS[kind], reference: prev?.reference ?? false }
}

/** The effect the operator sees picked. Older themes map their shadow or outline. */
export function effectKindOf(
  theme: Pick<BroadcastTheme, "textEffect" | "verseText">,
): TextEffectKind {
  if (theme.textEffect) return theme.textEffect.kind
  if (theme.verseText.outline) return "outline"
  if (theme.verseText.shadow) return "shadow"
  return "none"
}

/** `#rgb` or `#rrggbb` with an alpha, as rgba(). Other colours pass through. */
export function withAlpha(color: string, alpha: number): string {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim())
  if (!m) return color
  let h = m[1]!
  if (h.length === 3) h = [...h].map((c) => c + c).join("")
  const n = parseInt(h, 16)
  const a = Math.round(Math.max(0, Math.min(1, alpha)) * 1000) / 1000
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`
}

/**
 * What one effect does to the canvas, in drawing order: echo copies, a fill
 * with a shadow, a stroke, a plain fill, and a plate behind the words.
 */
export interface EffectStyle {
  echoes: { x: number; y: number; alpha: number }[]
  shadow: { color: string; blur: number; x: number; y: number } | null
  stroke: { color: string; width: number } | null
  fill: boolean
  /** Raise the letters this far, for Lift. */
  lift: number
  plate: { kind: "line" | "block"; color: string } | null
}

const PLAIN: EffectStyle = {
  echoes: [],
  shadow: null,
  stroke: null,
  fill: true,
  lift: 0,
  plate: null,
}

/**
 * The canvas style for an effect, at the size it draws. `scale` is the theme's
 * render scale. `textColor` is used by Hollow and Echo, which draw in the
 * text's own colour.
 */
export function effectStyle(fx: ThemeTextEffect, textColor: string, scale = 1): EffectStyle {
  const a = fx.intensity / 100
  const soft = fx.softness * scale
  const dist = fx.distance * scale
  switch (fx.kind) {
    case "shadow":
      return { ...PLAIN, shadow: { color: withAlpha(fx.color, a), blur: soft, x: dist, y: dist } }
    case "lift":
      return {
        ...PLAIN,
        shadow: { color: withAlpha(fx.color, a), blur: soft, x: 0, y: dist },
        lift: dist * 0.15,
      }
    case "outline":
      // The stroke is centred on the letter edge and the fill covers its inner half.
      return { ...PLAIN, stroke: { color: fx.color, width: soft * 2 } }
    case "hollow":
      return { ...PLAIN, fill: false, stroke: { color: textColor, width: Math.max(1, soft) } }
    case "glow":
      return { ...PLAIN, shadow: { color: withAlpha(fx.color, a), blur: soft, x: 0, y: 0 } }
    case "highlight":
      return { ...PLAIN, plate: { kind: "line", color: withAlpha(fx.color, a) } }
    case "box":
      return { ...PLAIN, plate: { kind: "block", color: withAlpha(fx.color, a) } }
    case "echo":
      return {
        ...PLAIN,
        echoes: [
          { x: dist * 2, y: dist * 2, alpha: 0.22 },
          { x: dist, y: dist, alpha: 0.5 },
        ],
      }
    case "none":
    default:
      return PLAIN
  }
}

/** The same effect for the reference, a little lighter. Null when it stays plain. */
export function referenceEffect(fx: ThemeTextEffect | null | undefined): ThemeTextEffect | null {
  if (!fx || !fx.reference || fx.kind === "none") return null
  return {
    ...fx,
    intensity: fx.intensity * 0.7,
    softness: fx.softness * 0.6,
    distance: fx.distance * 0.6,
  }
}

/**
 * The verse style for a theme already scaled to its render size. Themes from
 * before the Theme Studio keep their shadow and outline exactly as they drew.
 */
export function verseStyleOf(theme: BroadcastTheme, scale: number): EffectStyle {
  if (theme.textEffect) return effectStyle(theme.textEffect, theme.verseText.color, scale)
  const { shadow, outline } = theme.verseText
  if (!shadow && !outline) return PLAIN
  return {
    ...PLAIN,
    shadow: shadow ? { ...shadow } : null,
    stroke: outline ? { ...outline } : null,
  }
}

export function referenceStyleOf(theme: BroadcastTheme, scale: number): EffectStyle {
  const fx = referenceEffect(theme.textEffect)
  return fx ? effectStyle(fx, theme.reference.color, scale) : PLAIN
}

/**
 * Draw one line of text with its effect. The fill colour, font, alignment and
 * baseline come from the context. Plates are drawn by the caller, which knows
 * the line and block extents.
 */
export function drawStyledText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  style: EffectStyle,
): void {
  const ty = y - style.lift
  for (const echo of style.echoes) {
    ctx.save()
    ctx.globalAlpha = ctx.globalAlpha * echo.alpha
    ctx.fillText(text, x + echo.x, ty + echo.y)
    ctx.restore()
  }
  let filled = false
  if (style.shadow && style.fill) {
    ctx.save()
    const px = pixelsPerUnit(ctx)
    ctx.shadowColor = style.shadow.color
    ctx.shadowBlur = style.shadow.blur * px
    ctx.shadowOffsetX = style.shadow.x * px
    ctx.shadowOffsetY = style.shadow.y * px
    ctx.fillText(text, x, ty)
    ctx.restore()
    filled = true
  }
  if (style.stroke) {
    ctx.save()
    ctx.lineJoin = "round"
    ctx.strokeStyle = style.stroke.color
    ctx.lineWidth = style.stroke.width
    ctx.strokeText(text, x, ty)
    ctx.restore()
  }
  if (style.fill && !filled) ctx.fillText(text, x, ty)
}

/** The plate behind one line, for Highlight. `left` is the line's left edge. */
export function drawLinePlate(
  ctx: CanvasRenderingContext2D,
  color: string,
  left: number,
  top: number,
  width: number,
  fontSize: number,
): void {
  const padX = fontSize * 0.2
  const padY = fontSize * 0.04
  ctx.save()
  ctx.fillStyle = color
  ctx.fillRect(left - padX, top - padY, width + padX * 2, fontSize * 1.18 + padY * 2)
  ctx.restore()
}

/** The rounded plate behind a whole block of lines, for Box. */
export function drawBlockPlate(
  ctx: CanvasRenderingContext2D,
  color: string,
  rect: { x: number; y: number; width: number; height: number },
  fontSize: number,
): void {
  const pad = fontSize * 0.35
  const r = fontSize * 0.18
  const x = rect.x - pad
  const y = rect.y - pad
  const w = rect.width + pad * 2
  const h = rect.height + pad * 2
  ctx.save()
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
  ctx.fill()
  ctx.restore()
}
