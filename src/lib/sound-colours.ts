/** Four colours for the sound background, picked from what the church uses. */
import { parseColour } from "@/lib/readability"

/** The light always mixes this many colours. */
export const SOUND_COLOURS = 4

export const DEFAULT_SOUND_COLOURS = ["#38a0ff", "#7b5cff", "#2fe0c8", "#ff7ac0"]

/** How far each new colour turns from the one it is made from, in degrees. */
const TURNS = [0, 30, -28, 55]

interface Hsl {
  h: number
  s: number
  l: number
}

function toHsl(colour: string): Hsl {
  const [r, g, b] = parseColour(colour).map((v) => v / 255) as [number, number, number]
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min
  const l = (max + min) / 2
  if (d === 0) return { h: 0, s: 0, l }
  const s = d / (1 - Math.abs(2 * l - 1))
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
  return { h: (h * 60 + 360) % 360, s, l }
}

function toHex({ h, s, l }: Hsl): string {
  const a = s * Math.min(l, 1 - l)
  const part = (n: number) => {
    const k = (n + h / 30) % 12
    const v = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))
    return Math.round(v * 255)
      .toString(16)
      .padStart(2, "0")
  }
  return `#${part(0)}${part(8)}${part(4)}`
}

const within = (v: number, low: number, high: number) => Math.min(high, Math.max(low, v))
const nearBlack = (c: Hsl) => c.l < 0.04
const hasHue = (c: Hsl) => c.s >= 0.12 && !nearBlack(c) && c.l < 0.97

/**
 * Bright cousins of the background's own colours. A dark navy gives a clear
 * blue, since navy light over navy would not show. Greys and black have no
 * colour to follow, so a background of only those gets Hark's own four.
 */
export function matchColours(background: string[], light: boolean): string[] {
  const found = background.map(toHsl).filter(hasHue).slice(0, SOUND_COLOURS)
  if (found.length === 0) return DEFAULT_SOUND_COLOURS
  const [low, high] = light ? [0.45, 0.6] : [0.5, 0.7]
  return Array.from({ length: SOUND_COLOURS }, (_, i) => {
    const from = found[i % found.length]!
    const turn = TURNS[Math.floor(i / found.length)]!
    return toHex({
      h: (from.h + turn + 360) % 360,
      s: Math.max(0.55, from.s),
      l: within(from.l, low, high),
    })
  })
}

/** Colours the church chose, kept as they are but never too dark to see. */
export function chosenColours(colours: string[]): string[] {
  const all = colours.slice(0, SOUND_COLOURS).map(toHsl)
  const bright = all.filter((c) => !nearBlack(c))
  const used = bright.length > 0 ? bright : all
  if (used.length === 0) return DEFAULT_SOUND_COLOURS
  return Array.from({ length: SOUND_COLOURS }, (_, i) => {
    const c = used[i % used.length]!
    return toHex({ ...c, l: Math.max(0.5, c.l) })
  })
}

/** A background as this file needs it: its plain colours, or the picture to take them from. */
export interface BackgroundColours {
  colours: string[]
  picture: string | null
}

/** `picture` is where the background's picture is, for one that has a picture. */
export function backgroundColours(
  b: { type: string; color: string; gradient?: { stops: { color: string }[] } | null },
  picture: string | null | undefined,
): BackgroundColours {
  if (b.type === "solid") return { colours: [b.color], picture: null }
  if (b.type === "gradient" && b.gradient)
    return { colours: b.gradient.stops.map((s) => s.color), picture: null }
  return { colours: [], picture: (b.type === "image" && picture) || null }
}

const HUES = 12

/**
 * The strongest colours in a small copy of a picture, most common first.
 * `pixels` is RGBA. A picture with no real colour gives none.
 */
export function pictureColours(pixels: Uint8ClampedArray): string[] {
  const groups = Array.from({ length: HUES }, () => ({ weight: 0, r: 0, g: 0, b: 0 }))
  let total = 0
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    const [r, g, b, a] = [pixels[i]!, pixels[i + 1]!, pixels[i + 2]!, pixels[i + 3]!]
    if (a < 128) continue
    total++
    const c = toHsl(`rgb(${r},${g},${b})`)
    if (!hasHue(c)) continue
    const weight = c.s * (1 - Math.abs(2 * c.l - 1))
    const group = groups[Math.floor((c.h / 360) * HUES) % HUES]!
    group.weight += weight
    group.r += r * weight
    group.g += g * weight
    group.b += b * weight
  }
  return groups
    .filter((g) => g.weight > total * 0.01)
    .sort((a, b) => b.weight - a.weight)
    .slice(0, SOUND_COLOURS)
    .map((g) => {
      const hex = (v: number) =>
        Math.round(v / g.weight)
          .toString(16)
          .padStart(2, "0")
      return `#${hex(g.r)}${hex(g.g)}${hex(g.b)}`
    })
}
