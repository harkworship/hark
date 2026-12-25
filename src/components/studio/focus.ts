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

/**
 * A studio has closed: give the keys back to what had them when it opened. If
 * that has gone, they go to the dialog the studio was opened from, such as the
 * Library, and never to the page behind it.
 */
export function giveKeysBack(to: Element | null): void {
  if (to instanceof HTMLElement && to.isConnected) to.focus({ preventScroll: true })
  if (!focusLost()) return
  const open = '[data-slot="dialog-content"][data-state="open"]'
  const dialog = [...document.querySelectorAll<HTMLElement>(open)].at(-1)
  dialog?.focus({ preventScroll: true })
}
