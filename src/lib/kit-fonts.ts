/**
 * Loading the series kits' faces. The list itself lives in kit-faces.ts.
 *
 * A canvas or a text measurement never asks for a web font, so code that
 * needs real metrics calls `loadKitFonts` first.
 */

import { KITS, type KitId } from "@/lib/kits"
import { KIT_FACES, type KitFace } from "@/lib/kit-faces"

/**
 * Faces the kits also use that the app bundles through fontsource. They are
 * loaded here only so a measurement does not run before they arrive.
 */
const BUNDLED_FACES: readonly KitFace[] = [
  { family: "Barlow Condensed", weight: 600, style: "normal" },
  { family: "Inter Variable", weight: 600, style: "normal" },
]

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
