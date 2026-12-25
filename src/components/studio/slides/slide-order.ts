/** Pure helpers for reordering and picking slides in the grid and the strip. */

interface HasId {
  id: string
}

/**
 * The index `moveSlides` wants when `ids` are dropped into gap `at` of the
 * full list (0 is before the first slide, length is after the last). The
 * store counts without the moving slides, so slides above the gap come off.
 */
export function dropIndex(slides: HasId[], ids: string[], at: number): number {
  const want = new Set(ids)
  let above = 0
  for (let i = 0; i < Math.min(at, slides.length); i++) if (want.has(slides[i]!.id)) above++
  return at - above
}

/** The index `moveSlides` wants to shift the picked slides by `delta` places. */
export function shiftIndex(slides: HasId[], ids: string[], delta: number): number {
  const want = new Set(ids)
  const first = slides.findIndex((s) => want.has(s.id))
  if (first === -1) return 0
  const rest = slides.length - slides.filter((s) => want.has(s.id)).length
  return Math.max(0, Math.min(rest, first + delta))
}

/** Every slide id from `fromId` to `toId`, in deck order, for Shift selection. */
export function rangeIds(slides: HasId[], fromId: string | null, toId: string): string[] {
  const b = slides.findIndex((s) => s.id === toId)
  const a = fromId ? slides.findIndex((s) => s.id === fromId) : -1
  if (b === -1) return []
  if (a === -1) return [toId]
  const [lo, hi] = a < b ? [a, b] : [b, a]
  return slides.slice(lo, hi + 1).map((s) => s.id)
}

/** Which gap a pointer at `x` over a tile spanning `left` to `right` points at. */
export function gapAt(index: number, x: number, left: number, right: number): number {
  return x < (left + right) / 2 ? index : index + 1
}
