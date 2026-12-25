/**
 * Fonts with the same letter widths, so lines break where they did in
 * PowerPoint. Hark bundles Carlito, Caladea, Liberation, Arimo and Tinos. The
 * URW and TeX Gyre fonts are used when the machine has them, as most Linux
 * systems do.
 */
const SUBSTITUTES: Record<string, string[]> = {
  calibri: ["Carlito"],
  cambria: ["Caladea"],
  arial: ["Liberation Sans", "Arimo"],
  "times new roman": ["Liberation Serif", "Tinos"],
  "courier new": ["Liberation Mono", "Cousine"],
  "bookman old style": ["URW Bookman", "TeX Gyre Bonum"],
  "palatino linotype": ["P052", "TeX Gyre Pagella"],
  "century schoolbook": ["C059", "TeX Gyre Schola"],
}

const SERIF =
  /serif|times|georgia|garamond|bookman|rockwell|cambria|palatino|baskerville|caslon|didot|bodoni|merriweather|playfair|lora|roman|minion|century|book antiqua|constantia|perpetua|californian|goudy|centaur|bell mt|calisto|bembo|sabon|cochin|hoefler|charter|high tower|footlight|elephant|sylfaen|cormorant|crimson|spectral|cardo|gelasio|domine|alegreya|bitter|arvo|\bslab\b/
const MONO = /mono|code|courier|consolas|menlo/

const GENERICS = new Set(["serif", "sans-serif", "monospace"])

const unquote = (family: string) => family.trim().replace(/^["']|["']$/g, "")
const quote = (name: string) => (/\s/.test(name) ? `"${name}"` : name)

/** The generic family that stands in for a font, guessed from its name. */
export function genericFamily(family: string): "serif" | "sans-serif" | "monospace" {
  const key = unquote(family).toLowerCase()
  if (MONO.test(key)) return "monospace"
  if (SERIF.test(key) && !key.includes("sans")) return "serif"
  return "sans-serif"
}

/** The fonts with the same letter widths as `family`, best first. */
export const substitutesFor = (family: string): string[] =>
  SUBSTITUTES[unquote(family).toLowerCase()] ?? []

/**
 * The CSS font-family for a name from a deck: the font itself, then the fonts
 * with its letter widths, then a generic family guessed from the name, so a
 * deck font the machine lacks never lands on the browser's default serif.
 * A font followed by a generic family keeps that generic. Other lists pass
 * through untouched.
 */
export function fontStack(family: string): string {
  const parts = family.split(",")
  // A PowerPoint import names its generic when the file declares one: keep
  // it, and still add the fonts with the same letter widths.
  const declared = parts.length === 2 && GENERICS.has(parts[1]!.trim()) ? parts[1]!.trim() : null
  if (parts.length > 1 && !declared) return family
  const first = unquote(parts[0]!)
  if (!first) return family
  const name = `"${first.replace(/["\\]/g, "")}"`
  return [name, ...substitutesFor(first).map(quote), declared ?? genericFamily(first)].join(", ")
}
