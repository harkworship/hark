/** Where the keyboard goes when a setup card opens or closes. */
import { focusHoldsKeys, keepFocus } from "@/engine/key-focus"
import { flushSync } from "react-dom"

/**
 * Puts focus on the setup heading when the screens open and nothing else has
 * focus, so a screen reader starts here. When they come back after the tour,
 * the tour has already handed focus back, and they leave it there.
 */
export function takeFocus(heading: HTMLElement | null) {
  const active = document.activeElement
  if (heading && (active === null || active === document.body)) heading.focus()
}

/**
 * The top bar control that stays when the screens go: Settings, or Done while
 * a desk is being edited.
 */
export function focusHome(): HTMLElement | null {
  return document.querySelector<HTMLElement>("[data-focus-home]")
}

/**
 * Close the screens from one of their buttons. They go, and the top bar was
 * out of reach until now, so focus moves to it once it is back. Without this
 * it drops to the page, where the next Space is Take.
 */
export function closeCard(close: () => void) {
  const held = focusHoldsKeys()
  flushSync(close)
  const to = focusHome()
  if (to) keepFocus(to, held)
}
