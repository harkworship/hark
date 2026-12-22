/** Telling displays apart, and what to call them. */
import { isOwnName, type Display } from "@/lib/screens"
import { displayLabel } from "@/lib/display-labels"

export function sizeOf(m: Display): string {
  return `${m.size.width}x${m.size.height}`
}

export function placeOf(m: Display): string {
  return `${m.position.x},${m.position.y} ${sizeOf(m)}`
}

/** The Screens dialog's value for a display: its name, place and size. */
export function displayKey(m: Display): string {
  return `${m.name ?? ""}@${placeOf(m)}`
}

export function sameDisplay(a: Display, b: Display): boolean {
  return displayKey(a) === displayKey(b)
}

export function sameSize(a: Display, b: Display): boolean {
  return a.size.width === b.size.width && a.size.height === b.size.height
}

/**
 * Where a picked display is in `list`, or -1. The display with its name,
 * place and size counts first. Failing that, a pick whose name was its own
 * when it was made (`nameUnique`) is found by that name and its size, so a
 * projector that moved to another port is still found. A name shared at the
 * pick, or a Windows slot name, never finds a display that moved, since
 * another display can have that name now. Two matches give -1. The backend's
 * `match_display` uses the same rule.
 */
export function matchDisplay(list: Display[], want: Display): number {
  const only = (is: (m: Display) => boolean) => {
    const found = list.flatMap((m, i) => (is(m) ? [i] : []))
    return found.length === 1 ? found[0] : found.length === 0 ? -1 : null
  }
  const exact = only((m) => sameDisplay(m, want))
  if (exact !== -1 || !want.nameUnique || !isOwnName(want.name)) return exact ?? -1
  return only((m) => m.name === want.name && sameSize(m, want)) ?? -1
}

/** The name the Screens dialog shows for the display. */
export function nameOf(m: Display, index: number): string {
  return displayLabel(m.name, `Display ${index + 1}`)
}
