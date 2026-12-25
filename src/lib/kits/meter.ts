/**
 * Measuring and wrapping text for the kit layouts.
 *
 * `renderFrame` has to know how many lines a text takes before it draws it,
 * since it shrinks and splits to fit. A canvas gives real widths in the app
 * once the kit fonts are loaded (`loadKitFonts`). Where there is no canvas,
 * as in unit tests, an estimate per font keeps the same code path running.
 */

export interface Font {
  family: string
  weight: number
  italic: boolean
  size: number
  /** Extra space after each letter, px. */
  letterSpacing: number
}

/** The width of a string on one line, px. */
export type Meter = (text: string, font: Font) => number

// ─── Words with key marks ───────────────────────────────────────────────────

/** Text plus the character ranges that are key words. `*word*` in a string marks one. */
export interface Marked {
  text: string
  keys: [number, number][]
}

export function parseMarked(source: string): Marked {
  let text = ""
  const keys: [number, number][] = []
  const re = /\*([^*\n][^*]*?)\*/g
  let at = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(source))) {
    text += source.slice(at, m.index)
    keys.push([text.length, text.length + m[1]!.length])
    text += m[1]
    at = m.index + m[0].length
  }
  text += source.slice(at)
  // A stray asterisk that did not pair up is not a mark.
  return { text: text.replace(/\*/g, ""), keys }
}

export function markedString(m: Marked): string {
  let out = ""
  let at = 0
  for (const [a, b] of m.keys) {
    out += `${m.text.slice(at, a)}*${m.text.slice(a, b)}*`
    at = b
  }
  return out + m.text.slice(at)
}

/** The part of `m` from `a` to `b`, with the key ranges cut to fit. Edges are trimmed of spaces. */
export function sliceMarked(m: Marked, a: number, b: number): Marked {
  const raw = m.text.slice(a, b)
  const lead = raw.length - raw.trimStart().length
  const text = raw.trim()
  const from = a + lead
  const keys: [number, number][] = []
  for (const [s, e] of m.keys) {
    const x = Math.max(s, from) - from
    const y = Math.min(e, from + text.length) - from
    if (y > x) keys.push([x, y])
  }
  return { text, keys }
}

export const upperMarked = (m: Marked): Marked => ({ ...m, text: m.text.toUpperCase() })

// ─── Estimated widths ───────────────────────────────────────────────────────

/** Average advance per letter, as a fraction of the size, for each shipped face. */
const ADVANCE: Record<string, number> = {
  "Abril Fatface": 0.52,
  "Archivo Black": 0.63,
  "Instrument Serif": 0.4,
  "Cormorant Garamond": 0.41,
  "Libre Caslon Text": 0.5,
  "Source Serif 4 Display": 0.5,
  "Inter Variable": 0.56,
  "Barlow Condensed": 0.4,
}

function estimate(text: string, f: Font): number {
  const per = (ADVANCE[f.family] ?? 0.52) * (f.italic ? 0.95 : 1) * (f.weight >= 600 ? 1.04 : 1)
  let w = 0
  for (const ch of text) {
    const cap = ch !== ch.toLowerCase() ? 1.2 : 1
    const narrow = ch === " " ? 0.55 : /[ilj.,;:'|!]/.test(ch) ? 0.55 : 1
    w += per * f.size * cap * narrow + f.letterSpacing
  }
  return w
}

// ─── Canvas widths ──────────────────────────────────────────────────────────

let ctx: CanvasRenderingContext2D | null | undefined

function canvas(): CanvasRenderingContext2D | null {
  if (ctx === undefined) {
    try {
      ctx =
        typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d")
      // A jsdom stub has no real measureText.
      if (ctx && !(ctx.measureText("mm").width > 0)) ctx = null
    } catch {
      ctx = null
    }
  }
  return ctx
}

const cache = new Map<string, number>()

/** Real widths where a canvas exists, estimates where it does not. */
export const defaultMeter: Meter = (text, f) => {
  const c = canvas()
  if (!c) return estimate(text, f)
  const key = `${f.italic ? "i" : "n"}${f.weight} ${f.size} ${f.family}|${f.letterSpacing}|${text}`
  const hit = cache.get(key)
  if (hit !== undefined) return hit
  c.font = `${f.italic ? "italic " : ""}${f.weight} ${f.size}px "${f.family}"`
  const w = c.measureText(text).width + f.letterSpacing * [...text].length
  if (cache.size > 20000) cache.clear()
  cache.set(key, w)
  return w
}

// ─── Wrapping ───────────────────────────────────────────────────────────────

export interface Wrapped {
  lines: number
  /** The widest line, px. */
  widest: number
}

/** The font for the key words: the base with the key style over it. */
export type FontFor = (inKey: boolean) => Font

/**
 * Wrap `m` greedily into `width` px the way a browser does: at spaces, with
 * a hard break at each newline. A word wider than the box takes a line to
 * itself and makes `widest` exceed `width`.
 */
export function wrap(m: Marked, width: number, fontFor: FontFor, meter: Meter): Wrapped {
  let lines = 0
  let widest = 0
  let offset = 0
  for (const para of m.text.split("\n")) {
    let line = 0
    let started = false
    const re = /\S+/g
    let w: RegExpExecArray | null
    while ((w = re.exec(para))) {
      const at = offset + w.index
      const inKey = m.keys.some(([a, b]) => at >= a && at < b)
      const f = fontFor(inKey)
      const word = meter(w[0], f)
      const gap = started ? meter(" ", fontFor(false)) : 0
      if (started && line + gap + word > width) {
        widest = Math.max(widest, line)
        lines++
        line = word
      } else {
        line += gap + word
      }
      started = true
    }
    widest = Math.max(widest, line)
    lines++
    offset += para.length + 1
  }
  return { lines, widest }
}
