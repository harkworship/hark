import type { TextParagraph } from "@/types/presentation"

const ROMAN: [number, string][] = [
  [1000, "m"],
  [900, "cm"],
  [500, "d"],
  [400, "cd"],
  [100, "c"],
  [90, "xc"],
  [50, "l"],
  [40, "xl"],
  [10, "x"],
  [9, "ix"],
  [5, "v"],
  [4, "iv"],
  [1, "i"],
]

function roman(n: number): string {
  if (n < 1 || n > 3999) return String(n)
  let rest = n
  let out = ""
  for (const [value, text] of ROMAN) {
    while (rest >= value) {
      out += text
      rest -= value
    }
  }
  return out
}

/** PowerPoint counts a, b, ... z, aa, bb, ... zz, aaa. */
function alpha(n: number): string {
  if (n < 1) return String(n)
  const letter = String.fromCharCode(97 + ((n - 1) % 26))
  return letter.repeat(Math.floor((n - 1) / 26) + 1)
}

const SCHEME = /^(arabic|alphaLc|alphaUc|romanLc|romanUc)(Period|ParenR|ParenBoth|Paren|Plain)?$/

/** The label for item `n` of a PowerPoint auto-number scheme, like "arabicPeriod" giving "3.". */
export function formatAutoNumber(scheme: string, n: number): string {
  const m = SCHEME.exec(scheme) ?? ["", "arabic", "Period"]
  const kind = m[1]
  const style = m[2] ?? "Plain"
  const base =
    kind === "arabic"
      ? String(n)
      : kind === "alphaLc"
        ? alpha(n)
        : kind === "alphaUc"
          ? alpha(n).toUpperCase()
          : kind === "romanLc"
            ? roman(n)
            : roman(n).toUpperCase()
  if (style === "Period") return `${base}.`
  if (style === "ParenR" || style === "Paren") return `${base})`
  if (style === "ParenBoth") return `(${base})`
  return base
}

/**
 * The number each paragraph shows, or null when it has no auto-number. Numbers
 * continue across paragraphs at the same level with the same scheme and start.
 * A paragraph at a shallower level, or one without a number at the same level,
 * ends the run. Deeper paragraphs don't. Empty paragraphs are skipped.
 */
export function autoNumbers(paragraphs: TextParagraph[]): (number | null)[] {
  const open = new Map<number, { auto: string; start: number; n: number }>()
  return paragraphs.map((p) => {
    if (p.runs.every((r) => r.text.length === 0)) return null
    const level = p.level ?? 0
    const auto = p.bullet?.auto
    if (!auto) {
      for (const l of [...open.keys()]) if (l >= level) open.delete(l)
      return null
    }
    const start = p.bullet?.start ?? 1
    const prev = open.get(level)
    const n = prev && prev.auto === auto && prev.start === start ? prev.n + 1 : start
    for (const l of [...open.keys()]) if (l > level) open.delete(l)
    open.set(level, { auto, start, n })
    return n
  })
}
