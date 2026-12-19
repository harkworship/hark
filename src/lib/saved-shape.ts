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

const optional = (x: unknown, check: (y: unknown) => boolean) => x === undefined || check(x)
const isString = (x: unknown) => typeof x === "string"

/** Rich text as the slide view reads it: every paragraph has a list of runs with text. */
const isParagraph = (p: unknown) =>
  isObject(p) && arrayOf(p.runs, (r) => isObject(r) && isString(r.text))

/** Text without the element frame, as a shape or table cell holds it. Plain text splits `text` by line. */
const isTextBody = (b: unknown) =>
  isObject(b) && isString(b.text) && (b.paragraphs == null || arrayOf(b.paragraphs, isParagraph))

const isNumber = (n: unknown) => typeof n === "number" && Number.isFinite(n)

/** A table cell. Cells a span covers are null. */
const isCell = (c: unknown) => c === null || (isObject(c) && isTextBody(c.text))

/** A gradient stop as the shape view and the background style read it. */
const isStop = (s: unknown) => isObject(s) && typeof s.position === "number" && isString(s.color)

/** A gradient fill whose stops the shape view maps over. */
const isGradient = (g: unknown) =>
  g === null || (isObject(g) && optional(g.stops, (stops) => arrayOf(stops, isStop)))

/** A slide or master background. A gradient one maps its stops like a shape. */
const isBackground = (b: unknown) => isObject(b) && optional(b.gradient, isGradient)

/**
 * A slide element of a known type, with the fields the slide view and the
 * thumbnails read without a fallback. Text splits `text` by line and maps its
 * paragraphs, a shape reads each gradient stop's position and colour and its
 * text, a video or sound turns `path` into a URL, a table maps its rows and a
 * chart its series. An image or preview reads nothing that can throw.
 */
export function isSlideElement(e: unknown): boolean {
  if (!isObject(e)) return false
  switch (e.type) {
    case "text":
      return isString(e.text) && (e.paragraphs == null || arrayOf(e.paragraphs, isParagraph))
    case "shape":
      return (
        optional(e.fillGradient, isGradient) &&
        optional(e.path, isString) &&
        optional(e.text, isTextBody)
      )
    case "image":
    case "preview":
      return true
    case "video":
    case "audio":
      return optional(e.src, isString) && optional(e.path, isString)
    case "table":
      return (
        arrayOf(e.cols, isNumber) &&
        arrayOf(e.rows, isNumber) &&
        arrayOf(e.cells, (row) => arrayOf(row, isCell))
      )
    case "chart":
      return (
        arrayOf(e.categories, isString) &&
        arrayOf(e.series, (x) => isObject(x) && Array.isArray(x.values) && isString(x.color)) &&
        isObject(e.font) &&
        isString(e.font.family) &&
        isNumber(e.font.size) &&
        isString(e.font.color)
      )
    default:
      return false
  }
}

/** A slide as the slide view reads it: the background and the element list have no fallback. */
export const isSlide = (s: unknown): boolean =>
  isObject(s) &&
  typeof s.id === "string" &&
  isBackground(s.background) &&
  arrayOf(s.elements, isSlideElement)

/**
 * A deck master as the thumbnails and the slide builder read it. The text and
 * shape defaults may be missing: {@link withMasterDefaults} adds them.
 */
export const isMaster = (m: unknown): boolean =>
  isObject(m) &&
  isBackground(m.background) &&
  arrayOf(m.elements, isSlideElement) &&
  optional(m.textDefaults, isObject) &&
  optional(m.shapeDefaults, isObject)

/** Fill in the text and shape defaults the element inspector reads, for a master that passed {@link isMaster}. */
export function withMasterDefaults<M extends { textDefaults?: object; shapeDefaults?: object }>(
  m: M,
): M {
  if (m.textDefaults && m.shapeDefaults) return m
  return { ...m, textDefaults: m.textDefaults ?? {}, shapeDefaults: m.shapeDefaults ?? {} }
}

/** A deck as the library, the thumbnails and the slide builder read it. The master may be missing: the loader adds one. */
export const isPresentation = (x: unknown): boolean =>
  isObject(x) &&
  typeof x.id === "string" &&
  typeof x.title === "string" &&
  arrayOf(x.slides, isSlide) &&
  (x.master === undefined || isMaster(x.master))

/** A saved presentation theme, which the theme picker draws from its master. */
export const isPresentationTheme = (x: unknown): boolean =>
  isObject(x) &&
  typeof x.id === "string" &&
  typeof x.name === "string" &&
  (x.kind === undefined || typeof x.kind === "string") &&
  isMaster(x.master) &&
  isSummaryRoles((x.master as Record<string, unknown>).summary)

/**
 * The summary roles of a theme master. A theme saved before they existed has
 * none. Values this Hark doesn't know read as off (rolesOf), so they don't
 * cost the whole library.
 */
const isSummaryRoles = (x: unknown): boolean => x === undefined || isObject(x)

const isFiniteNumber = (n: unknown) => typeof n === "number" && Number.isFinite(n)
const isSize = (n: unknown) => isFiniteNumber(n) && (n as number) > 0
const isExtent = (n: unknown) => isFiniteNumber(n) && (n as number) >= 0

/**
 * A theme background gradient. Unlike a slide's, the theme renderer and the
 * theme editor read its stops and angle with no fallback.
 */
const isThemeGradient = (g: unknown) =>
  g === null || (isObject(g) && arrayOf(g.stops, isStop) && isFiniteNumber(g.angle))

/**
 * A theme overlay of a known type. The image collector and both renderers
 * read every entry, and a gradient fill builds a canvas gradient from the
 * box, which throws on a value that is not a finite number. An ellipse
 * throws on a negative width or height.
 */
const isThemeOverlay = (o: unknown) =>
  isObject(o) &&
  isFiniteNumber(o.x) &&
  isFiniteNumber(o.y) &&
  isExtent(o.w) &&
  isExtent(o.h) &&
  (o.type === "image"
    ? optional(o.src, isString)
    : o.type === "shape" && optional(o.fillGradient, isGradient))

/**
 * A saved clip with its volume made safe to play. Setting a video's volume
 * outside 0 to 1 throws, so a number outside that range is clamped and
 * anything that is not a finite number is dropped, which plays at full volume.
 */
export function withSavedVolume<M extends object>(m: M): M {
  const volume = (m as { volume?: unknown }).volume
  if (volume === undefined) return m
  if (typeof volume === "number" && Number.isFinite(volume)) {
    if (volume >= 0 && volume <= 1) return m
    return { ...m, volume: Math.min(1, Math.max(0, volume)) }
  }
  const rest: { volume?: unknown } = { ...m }
  delete rest.volume
  return rest as M
}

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
  optional(x.background.gradient, isThemeGradient) &&
  optional(x.overlays, (o) => arrayOf(o, isThemeOverlay)) &&
  isObject(x.textBox) &&
  isObject(x.verseText) &&
  isObject(x.verseNumbers) &&
  isObject(x.reference) &&
  isObject(x.layout) &&
  isObject(x.layout.padding) &&
  isFiniteNumber(x.layout.padding.top) &&
  isFiniteNumber(x.layout.padding.right) &&
  isFiniteNumber(x.layout.padding.bottom) &&
  isFiniteNumber(x.layout.padding.left)
