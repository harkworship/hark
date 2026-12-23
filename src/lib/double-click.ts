import type { MouseEvent } from "react"

const CONTROL = "button, input, textarea, select, a[href], [contenteditable]"

/**
 * For the double-click that shows a card in the room. One that lands on a
 * control inside the card, such as Rename or the name being typed, belongs to
 * that control: picking a word of a name must never put the item on air.
 */
export const unlessOnControl = (show: () => void) => (e: MouseEvent<HTMLElement>) => {
  const control = (e.target as Element).closest(CONTROL)
  if (control && control !== e.currentTarget && e.currentTarget.contains(control)) return
  show()
}
