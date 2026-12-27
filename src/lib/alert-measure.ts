import { fontOf, planAlert, tidyWords, type AlertLook } from "@/lib/alert"
import { measuringCtx } from "@/lib/measure-canvas"
import { reducedMotion } from "@/lib/motion"
import { loadFaces } from "@/lib/theme-fonts"

/** The face an alert draws with, asked for before measuring. A canvas never asks by itself. */
export const loadAlertFont = (look: AlertLook) => loadFaces([fontOf(look, 40)])

/** How these words run on a screen of this shape. Moving words stay still when the computer asks for less motion. */
export function measureAlert(words: string, look: AlertLook, aspect: number) {
  const line = tidyWords(words)
  const widthOf = (size: number) => {
    const ctx = measuringCtx()
    if (!ctx) return line.length * size * 0.45
    ctx.font = fontOf(look, size)
    return ctx.measureText(line).width
  }
  return planAlert(look, aspect, widthOf, reducedMotion())
}
