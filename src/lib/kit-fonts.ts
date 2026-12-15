/**
 * The faces the series kits draw with, shipped in public/fonts and declared
 * in src/index.css. Every window imports that stylesheet, so the slide editor,
 * thumbnails, the live output windows and NDI all have them without a deck
 * packing a copy. Barlow Condensed, Inter and Source Serif 4 are already
 * bundled and are not listed here.
 *
 * A canvas or a text measurement never asks for a web font, so code that
 * needs real metrics calls `loadKitFonts` first.
 */

import { KITS, type KitId } from "@/lib/kits"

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
]

/**
 * Faces the kits also use that the app bundles through fontsource. They are
 * loaded here only so a measurement does not run before they arrive.
 */
const BUNDLED_FACES: readonly KitFace[] = [
  { family: "Barlow Condensed", weight: 600, style: "normal" },
  { family: "Inter Variable", weight: 600, style: "normal" },
  { family: "Source Serif 4 Variable", weight: 400, style: "normal" },
  { family: "Source Serif 4 Variable", weight: 500, style: "normal" },
  { family: "Source Serif 4 Variable", weight: 400, style: "italic" },
]

export const KIT_FONT_FAMILIES: readonly string[] = [...new Set(KIT_FACES.map((f) => f.family))]

const faceString = (f: KitFace) =>
  `${f.style === "italic" ? "italic " : ""}${f.weight} 40px "${f.family}"`

const loaded = new Map<string, Promise<void>>()

/** Collect the unique font faces a single kit's frames actually draw with. */
export function facesForKit(kitId: KitId): KitFace[] {
  const seen = new Set<string>()
  const faces: KitFace[] = []
  const add = (f: KitFace) => {
    const key = faceString(f)
    if (seen.has(key)) return
    seen.add(key)
    faces.push(f)
  }
  for (const frame of KITS[kitId].frames) {
    for (const layer of frame.layers) {
      if (layer.type !== "text") continue
      add({
        family: layer.style.family,
        weight: layer.style.weight,
        style: layer.style.italic ? "italic" : "normal",
      })
    }
  }
  return faces
}

/**
 * Load kit faces into this window. Pass a `kit` to load only the faces that
 * kit uses; omit it to load every kit face. One request per face, cached.
 */
export function loadKitFonts(kit?: KitId): Promise<void> {
  if (typeof document === "undefined" || !document.fonts?.load) return Promise.resolve()
  const faces = kit ? facesForKit(kit) : [...KIT_FACES, ...BUNDLED_FACES]
  return Promise.all(
    faces.map((f) => {
      const spec = faceString(f)
      let p = loaded.get(spec)
      if (!p) {
        p = document.fonts.load(spec).then(
          () => undefined,
          () => undefined,
        )
        loaded.set(spec, p)
      }
      return p
    }),
  ).then(() => undefined)
}
