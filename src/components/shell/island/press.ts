/** A press on Show counts for the card it began on, not one that slid in under it. */
import type { Heard } from "@/engine/island"
import type { KeyboardEvent as ReactKeyboardEvent, MouseEvent as ReactMouseEvent } from "react"
import { island } from "@/engine/island"
import { actionFor } from "@/lib/hotkeys-live"

/**
 * The item on screen when a press on the card's buttons began, or null with
 * no press under way. Space clicks when the key comes up and a pointer when
 * it lifts, so the card can move on to the next item during a held press.
 * The click then does nothing, and the operator presses again for the new
 * item. A press that never clicks, because the keymap took its key or it was
 * dragged off, clears its mark after it is released: one task after a key,
 * and POINTER_GRACE_MS after a pointer, since a touch's click can come a task
 * or more after it lifts. A click with no press of its own, from a screen
 * reader say, then acts.
 */
let pressedOn: Heard | undefined | null = null
/** Counts presses, so a release clears only its own press's mark. */
let presses = 0

/**
 * A held Enter repeats its keydown, and each one presses the focused button
 * again. Show keeps focus as the card moves to the next item, so a held Enter
 * would put that one on air too once its settle time passes. Only the first
 * keydown of a press counts here, and it marks the item that press is for.
 * The keymap takes a press bound to an action, such as Shift+Enter for Show,
 * so it never clicks and is not marked.
 */
export function onPressKey(e: ReactKeyboardEvent) {
  if (e.key !== "Enter" && e.code !== "Space") return
  if (e.repeat) e.preventDefault()
  else if (!actionFor(e.nativeEvent)) markPress(["keyup"], e.code)
}

export function onPressPointer() {
  markPress(["pointerup", "pointercancel"], undefined, POINTER_GRACE_MS)
}

/** How long a pointer press keeps its mark after it lifts, waiting for its click. */
const POINTER_GRACE_MS = 500

/**
 * Mark the item on screen for this press. A key's click follows its release
 * in the same task, so its mark is cleared one task later. A pointer's mark
 * waits `grace` ms for its click. The window losing focus also ends the
 * press, since its release goes elsewhere.
 */
function markPress(releases: string[], code?: string, grace = 0) {
  const { heard, page } = island.get()
  pressedOn = heard[page]
  const id = ++presses
  const types = [...releases, "blur"]
  const release = (e: Event) => {
    if (e.type === "blur" && e.target !== window) return
    if (e instanceof KeyboardEvent && e.code !== code) return
    for (const type of types) window.removeEventListener(type, release, true)
    setTimeout(() => {
      if (presses === id) pressedOn = null
    }, grace)
  }
  for (const type of types) window.addEventListener(type, release, true)
}

/** A click for an item the card no longer shows goes nowhere. */
export function onPressClick(e: ReactMouseEvent) {
  const seen = pressedOn
  pressedOn = null
  if (seen !== null && !island.stillShows(seen)) e.stopPropagation()
}

/**
 * A button that is off but stays focusable. Enter on it never falls through to
 * Take, and the keys keep working while it has focus. Its click must check.
 */
export const ARIA_OFF = "aria-disabled:cursor-default aria-disabled:opacity-40"
