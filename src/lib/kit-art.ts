/**
 * Art that ships inside Hark for the series kits.
 *
 * A deck names a kit picture as `kit:<kit>/<name>`, for example
 * `kit:linocut/hero`. The ref goes wherever a `MediaRef` goes: a slide
 * background, an image element or an image fill. It resolves to the file the
 * installer carries at `/kits/<kit>/<name>.webp` (see `public/kits`).
 *
 * Why a ref and not a copy in the deck's media folder: the art is several megabytes,
 * and a deck that used it would either carry it into every `.harkpres` or
 * copy it into the app data folder on first use. A ref keeps the deck file a
 * few kilobytes, needs no copy step, and works offline from first launch on
 * every machine that has Hark, so a deck exported on one computer opens on
 * another. The packers and the sweep only follow `media/<hash>` and
 * `fonts/<hash>` names, so a kit ref is left alone by them.
 *
 * The art is part of a Hark version. A deck opened in a Hark that predates
 * the kit shows no picture for it, the same as any missing media.
 */

/** The files each kit ships, by name. Must match `public/kits`. */
const SERIES_ART = ["hero", "notes", "verse"] as const

export const KIT_ART = {
  linocut: ["hero", "hero-2", "notes", "verse", "blank", "blank-2", "side"],
  collage: ["hero", "hero-2", "notes", "verse", "blank", "side"],
  luminist: ["hero", "notes", "verse", "blank", "side"],
  engraving: ["hero", "notes", "verse", "blank", "side"],
  minimal: SERIES_ART,
  cinematic: SERIES_ART,
  luxury: SERIES_ART,
  editorial: SERIES_ART,
  gradient: SERIES_ART,
  nature: SERIES_ART,
  worship: SERIES_ART,
  kids: SERIES_ART,
} as const

export type KitId = keyof typeof KIT_ART
export type KitArtRef = string

const KIT_REF = /^kit:([a-z]+)\/([a-z0-9-]+)$/

/** The ref for a kit picture. */
export function kitArtRef(kit: KitId, name: string): KitArtRef {
  return `kit:${kit}/${name}`
}

/** True for a ref to art that ships with Hark and that this build has. */
export function isKitArtRef(src: string | null | undefined): src is KitArtRef {
  if (!src) return false
  const m = KIT_REF.exec(src)
  if (!m || !Object.hasOwn(KIT_ART, m[1]!)) return false
  return (KIT_ART[m[1] as KitId] as readonly string[]).includes(m[2]!)
}

/** The URL of a kit picture, served from the app's own files in every window. */
export function kitArtUrl(ref: KitArtRef): string {
  const m = KIT_REF.exec(ref)
  return m ? `/kits/${m[1]}/${m[2]}.webp` : ""
}
