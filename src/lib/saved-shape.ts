/**
 * Checks for items read back from saved data files. A file can parse and
 * still hold items without the fields the panels read, from a hand edit or
 * an older build, and the first render would then throw. A loader that finds
 * one rejects, so startup reports the file and leaves it as it was.
 */

export const isObject = (x: unknown): x is Record<string, unknown> =>
  typeof x === "object" && x !== null

export const arrayOf = (x: unknown, check: (y: unknown) => boolean): boolean =>
  Array.isArray(x) && x.every(check)

/** Index of the first item that fails `check`, or -1. Throws if `items` is not a list. */
export function firstBad(items: unknown, what: string, check: (x: unknown) => boolean): number {
  if (!Array.isArray(items)) throw new Error(`The saved ${what} are not a list`)
  return items.findIndex((x) => !check(x))
}

const isSlide = (s: unknown) => isObject(s) && typeof s.id === "string" && Array.isArray(s.elements)

/** A deck as the library, the thumbnails and the slide builder read it. The master may be missing: the loader adds one. */
export const isPresentation = (x: unknown): boolean =>
  isObject(x) &&
  typeof x.id === "string" &&
  typeof x.title === "string" &&
  arrayOf(x.slides, isSlide) &&
  (x.master === undefined || isObject(x.master))

/** A media library entry as saved, before its display URL is made from `path`. */
export const isSavedMedia = (x: unknown): boolean =>
  isObject(x) &&
  typeof x.id === "string" &&
  typeof x.name === "string" &&
  typeof x.path === "string" &&
  (x.kind === "image" || x.kind === "video")

/** A scripture or song theme with the parts the renderer reads without a fallback. */
export const isBroadcastTheme = (x: unknown): boolean =>
  isObject(x) &&
  typeof x.id === "string" &&
  typeof x.name === "string" &&
  isObject(x.background) &&
  isObject(x.textBox) &&
  isObject(x.verseText) &&
  isObject(x.verseNumbers) &&
  isObject(x.reference) &&
  isObject(x.layout)
