/** Where the keys go when the control that had them is gone. Shared by the studios. */

/**
 * Focus is on nothing in particular: the page, a control that has gone, or
 * the studio itself, where the dialog's focus trap puts a lost focus.
 */
export function focusLost(): boolean {
  const a = document.activeElement
  return !a || a === document.body || !a.isConnected || a.matches("[data-studio-root]")
}

/** Once the old control has gone, give the keys a place if they lost theirs. */
export function refocusWhenLost(place: () => void): void {
  requestAnimationFrame(() => {
    if (focusLost()) place()
  })
}
