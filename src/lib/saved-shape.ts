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

/** A slide as the slide view reads it: the background and the element list have no fallback. */
export const isSlide = (s: unknown): boolean =>
  isObject(s) && typeof s.id === "string" && isObject(s.background) && arrayOf(s.elements, isObject)

/** A deck master as the thumbnails and the slide builder read it. */
export const isMaster = (m: unknown): boolean =>
  isObject(m) && isObject(m.background) && arrayOf(m.elements, isObject)

/** A deck as the library, the thumbnails and the slide builder read it. The master may be missing: the loader adds one. */
export const isPresentation = (x: unknown): boolean =>
  isObject(x) &&
  typeof x.id === "string" &&
  typeof x.title === "string" &&
  arrayOf(x.slides, isSlide) &&
  (x.master === undefined || isMaster(x.master))

/** A saved presentation theme, which the theme picker draws from its master. */
export const isPresentationTheme = (x: unknown): boolean =>
  isObject(x) && typeof x.id === "string" && typeof x.name === "string" && isMaster(x.master)

const isSize = (n: unknown) => typeof n === "number" && Number.isFinite(n) && n > 0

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
  isObject(x.resolution) &&
  isSize(x.resolution.width) &&
  isSize(x.resolution.height) &&
  isObject(x.background) &&
  isObject(x.textBox) &&
  isObject(x.verseText) &&
  isObject(x.verseNumbers) &&
  isObject(x.reference) &&
  isObject(x.layout)
