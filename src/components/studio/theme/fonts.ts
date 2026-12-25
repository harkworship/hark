/** The fonts the Theme Studio offers and how it sorts them. */
export interface FontInfo {
  family: string
  kind: "serif" | "sans" | "other"
}

/** Fonts that ship inside Hark, so they look the same on every computer. */
export const BUNDLED_FONTS: FontInfo[] = [
  { family: "Source Serif 4 Variable", kind: "serif" },
  { family: "Inter Variable", kind: "sans" },
  { family: "Geist Variable", kind: "sans" },
  { family: "Barlow Condensed", kind: "sans" },
  { family: "Geist Mono", kind: "other" },
  { family: "Caveat", kind: "other" },
  // The series kits' faces, see src/lib/kit-fonts.ts.
  { family: "Abril Fatface", kind: "serif" },
  { family: "Archivo Black", kind: "sans" },
  { family: "Instrument Serif", kind: "serif" },
  { family: "Cormorant Garamond", kind: "serif" },
  { family: "Libre Caslon Text", kind: "serif" },
  { family: "Source Serif 4 Display", kind: "serif" },
]

const SERIF_NAMES =
  /serif|georgia|times|garamond|baskerville|palatino|cambria|book antiqua|didot|bodoni|caslon|minion|lora|merriweather|playfair/i
const SANS_NAMES =
  /sans|arial|helvetica|verdana|tahoma|segoe|calibri|roboto|ubuntu|inter|geist|futura|gill|franklin|trebuchet|noto sans|open sans|lato|montserrat|dejavu sans|liberation sans/i

/** Sort a system font by its name. Names that say nothing land in "other". */
export function fontKind(family: string): FontInfo["kind"] {
  const bundled = BUNDLED_FONTS.find((f) => f.family === family)
  if (bundled) return bundled.kind
  if (/sans/i.test(family)) return "sans"
  if (SERIF_NAMES.test(family)) return "serif"
  if (SANS_NAMES.test(family)) return "sans"
  return "other"
}

/** The first family in a CSS font list, without quotes. */
export function familyName(font: string): string {
  return font.split(",")[0]!.replace(/["']/g, "").trim()
}

/** Fonts that pair a verse face with a reference face. */
export const FONT_PAIRS: { name: string; verse: string; reference: string }[] = [
  { name: "Classic", verse: "Source Serif 4 Variable", reference: "Geist Variable" },
  { name: "Clean", verse: "Inter Variable", reference: "Inter Variable" },
  { name: "Bold", verse: "Barlow Condensed", reference: "Inter Variable" },
  { name: "Modern", verse: "Geist Variable", reference: "Source Serif 4 Variable" },
]
