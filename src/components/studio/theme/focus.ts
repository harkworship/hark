import { refocusWhenLost } from "../focus"

/**
 * After something that removes the focused control (a side panel closing, the
 * library folding away, a look on trial ending), put focus on the slide, so
 * the arrows and undo keep working.
 */
export function refocusIfLost(): void {
  refocusWhenLost(() =>
    document.querySelector<HTMLElement>("[data-pick-stage]")?.focus({ preventScroll: true }),
  )
}
