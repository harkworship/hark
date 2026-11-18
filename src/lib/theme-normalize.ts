/**
 * Bring a saved or imported verse theme up to the current shape. Themes from
 * before the Theme Studio have no text effect, layer states or photo
 * adjustments, and they keep drawing as they did. Values the Studio can't use
 * (an unknown effect, a half-written adjustment, a font style it doesn't know)
 * are dropped or filled in so they can't break the output.
 */
import type {
  BroadcastTheme,
  TextEffectKind,
  ThemeBackgroundAdjust,
  ThemeLayerState,
  ThemeTextEffect,
} from "@/types/broadcast"
import { EFFECT_DEFAULTS, EFFECT_KINDS } from "./text-effects"
import { NO_ADJUST } from "./background-adjust"

function num(v: unknown, fallback: number, min: number, max: number): number {
  return typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback
}

function normalizeEffect(fx: unknown): ThemeTextEffect | null {
  if (!fx || typeof fx !== "object") return null
  const e = fx as Partial<ThemeTextEffect>
  if (!EFFECT_KINDS.includes(e.kind as TextEffectKind)) return null
  const kind = e.kind as TextEffectKind
  const d = EFFECT_DEFAULTS[kind]
  return {
    kind,
    color: typeof e.color === "string" ? e.color : d.color,
    intensity: num(e.intensity, d.intensity, 0, 100),
    softness: num(e.softness, d.softness, 0, 100),
    distance: num(e.distance, d.distance, 0, 100),
    reference: e.reference === true,
  }
}

function normalizeAdjust(a: unknown): ThemeBackgroundAdjust | null {
  if (!a || typeof a !== "object") return null
  const v = a as Partial<ThemeBackgroundAdjust>
  return {
    blur: num(v.blur, NO_ADJUST.blur, 0, 100),
    darken: num(v.darken, NO_ADJUST.darken, 0, 100),
    vignette: num(v.vignette, NO_ADJUST.vignette, 0, 100),
    brightness: num(v.brightness, NO_ADJUST.brightness, -100, 100),
    contrast: num(v.contrast, NO_ADJUST.contrast, -100, 100),
    warmth: num(v.warmth, NO_ADJUST.warmth, -100, 100),
  }
}

function normalizeLayers(layers: unknown): Record<string, ThemeLayerState> | undefined {
  if (!layers || typeof layers !== "object") return undefined
  const out: Record<string, ThemeLayerState> = {}
  for (const [k, v] of Object.entries(layers as Record<string, unknown>)) {
    if (!v || typeof v !== "object") continue
    const s = v as ThemeLayerState
    out[k] = { hidden: s.hidden === true, locked: s.locked === true }
  }
  return out
}

function fontStyle(v: unknown): "normal" | "italic" | undefined {
  return v === "italic" ? "italic" : v === "normal" ? "normal" : undefined
}

export function normalizeTheme(theme: BroadcastTheme): BroadcastTheme {
  const out: BroadcastTheme = {
    ...theme,
    background: { ...theme.background, adjust: normalizeAdjust(theme.background.adjust) },
    verseText: { ...theme.verseText, fontStyle: fontStyle(theme.verseText.fontStyle) },
    reference: { ...theme.reference, fontStyle: fontStyle(theme.reference.fontStyle) },
  }
  if ("textEffect" in theme) out.textEffect = normalizeEffect(theme.textEffect)
  const layers = normalizeLayers(theme.layers)
  if (layers) out.layers = layers
  else delete out.layers
  return out
}
