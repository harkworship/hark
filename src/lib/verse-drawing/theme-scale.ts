/** A theme at the size it draws at. */
import type { ThemeOverlay, BroadcastTheme } from "@/types/broadcast"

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

export function buildScaledTheme(theme: BroadcastTheme, scale: number): BroadcastTheme {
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
