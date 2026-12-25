/**
 * Deep equality for plain data: objects, arrays and primitives. A value left
 * out and one set to undefined are the same, as they are once saved.
 */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false
  const [x, y] = [a as Record<string, unknown>, b as Record<string, unknown>]
  return (
    Object.keys(x).every((k) => sameValue(x[k], y[k])) &&
    Object.keys(y).every((k) => k in x || y[k] === undefined)
  )
}
