/**
 * The faces the series kits draw with, shipped in public/fonts and declared
 * in src/index.css. Every window imports that stylesheet, so the slide editor,
 * thumbnails, the live output windows and NDI all have them without a deck
 * packing a copy. Barlow Condensed and Inter are already bundled and are not
 * listed here.
 *
 * This file stays apart from the kits themselves so the font picker can list
 * the families without loading every kit.
 */

export interface KitFace {
  family: string
  weight: number
  style: "normal" | "italic"
}

export const KIT_FACES: readonly KitFace[] = [
  { family: "Abril Fatface", weight: 400, style: "normal" },
  { family: "Archivo Black", weight: 400, style: "normal" },
  { family: "Instrument Serif", weight: 400, style: "normal" },
  { family: "Instrument Serif", weight: 400, style: "italic" },
  { family: "Cormorant Garamond", weight: 700, style: "normal" },
  { family: "Cormorant Garamond", weight: 700, style: "italic" },
  { family: "Libre Caslon Text", weight: 400, style: "normal" },
  { family: "Libre Caslon Text", weight: 400, style: "italic" },
  { family: "Libre Caslon Text", weight: 700, style: "normal" },
  { family: "Source Serif 4 Display", weight: 400, style: "normal" },
  { family: "Source Serif 4 Display", weight: 500, style: "normal" },
  { family: "Source Serif 4 Display", weight: 400, style: "italic" },
]

export const KIT_FONT_FAMILIES: readonly string[] = [...new Set(KIT_FACES.map((f) => f.family))]

/** Variable families: one file per style holds every weight. */
const VARIABLE = new Set(["Source Serif 4 Display"])

const slug = (family: string) => family.toLowerCase().replace(/ /g, "-")

/** The file in public/fonts that holds a face. */
export function kitFaceFile(f: KitFace): string {
  return VARIABLE.has(f.family)
    ? `${slug(f.family)}-${f.style}.woff2`
    : `${slug(f.family)}-${f.weight}-${f.style}.woff2`
}
