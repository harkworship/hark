import { refocusWhenLost } from "../focus"

const LAYER_ON_THE_SLIDE = '[data-pick-stage] button[aria-pressed="true"]:not(:disabled)'

/** The keys go to the picked layer when there is one, because the arrows move what has the focus. */
export function focusSlide() {
  document.querySelector<HTMLElement>("[data-pick-stage]")?.focus({ preventScroll: true })
  // A hidden layer takes no focus, and the slide keeps it.
  document.querySelector<HTMLElement>(LAYER_ON_THE_SLIDE)?.focus({ preventScroll: true })
}

/**
 * After something that removes the focused control (a side panel closing, the
 * library folding away, a look on trial ending), put focus on the slide, so
 * the arrows and undo keep working.
 */
export function refocusIfLost(): void {
  refocusWhenLost(focusSlide)
}

/** Something was just added and picked: once it is drawn, the arrows and Delete work on it. */
export function focusAdded(): void {
  requestAnimationFrame(focusSlide)
}

/** A ref for a control that goes away once it is used: the slide gets the keys then. */
export const keysToSlideWhenGone = () => refocusIfLost
