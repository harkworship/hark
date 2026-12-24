import type { MouseEvent as Press } from "react"

const CONTROL = "button, input, textarea, select, a[href], [contenteditable]"

/** The longest gap between the two presses of a double click, on Windows. */
const DOUBLE_CLICK_MS = 500

/** What the first press of the newest click or double click was on, inside out. */
let first: EventTarget[] = []
/** What the newest press was on, and when. */
let last = { on: [] as EventTarget[], at: -DOUBLE_CLICK_MS }

if (typeof window !== "undefined") {
  window.addEventListener(
    "click",
    (e) => {
      // A key on a button clicks it with a count of 0. That is no press.
      if (e.detail === 0) return
      last = { on: e.composedPath(), at: performance.now() }
      if (e.detail === 1) first = last.on
    },
    true,
  )
}

/**
 * For the double click that shows a row in the room. It shows nothing when
 * the rows moved and the first press was on another one, since a browser
 * counts two presses at one spot whatever is under them. One that lands on a
 * control inside the row, such as Rename or the name being typed, belongs to
 * that control: picking a word of a name must never put the item on air.
 */
export const doublePress = (show: () => void) => (e: Press<HTMLElement>) => {
  const row = e.currentTarget
  const control = (e.target as Element).closest(CONTROL)
  if (control && control !== row && row.contains(control)) return
  if (first.length > 0 && !first.includes(row)) return
  show()
}

/**
 * The second press of a double click. A button that takes its own row away
 * leaves it alone: the next row has moved up under the pointer by then.
 */
export const isRepeat = (e: Press) => e.detail > 1

/**
 * Do something that moves the rows of `box`, such as a scroll, once a second
 * press can no longer come. Between the two presses the row under the pointer
 * must stay the one that was pressed. Returns how to call it off.
 */
export function afterPresses(box: Element, move: () => void): () => void {
  const wait = last.on.includes(box) ? last.at + DOUBLE_CLICK_MS - performance.now() : 0
  if (wait <= 0) {
    move()
    return () => {}
  }
  const timer = setTimeout(move, wait)
  return () => clearTimeout(timer)
}
